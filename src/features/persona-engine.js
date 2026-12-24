// Persona management engine for SillyTavern & SillyBunny.
// Reads/writes power_user.personas, power_user.persona_descriptions, active mirrors,
// chat/character locks, and uploads new avatars via POST /api/avatars/upload.
// NEVER calls /api/avatars/delete so user avatar files are never destroyed.

import { EXT_DISPLAY } from '../constants.js';
import {
    getSTContext,
    getPowerUserSettings,
    getActivePersonaId,
    getHostPersonasModule,
    getRequestHeaders,
    supportsPersonaScenarioNotes,
    getPersonaAppendixScopeKey,
    emitPersonaUpdated,
    PERSONA_APPENDICES_DEFAULT_SCOPE_KEY,
} from '../core/st-bridge.js';
import { createBackup, getBackup, registerUndoStepHandler } from '../core/backup.js';
import { applySearchReplaceToField, _repairJSON, _ensureWrapped } from '../utils/util-text.js';
import { escHtml } from '../utils/util-dom.js';
import { _dbgAdd } from '../utils/util-debug.js';

export const PERSONA_POSITION_LABELS = {
    0: 'in_prompt',
    2: 'top_an',
    3: 'bottom_an',
    4: 'at_depth',
    9: 'none',
};

export const PERSONA_ROLE_LABELS = {
    0: 'system',
    1: 'user',
    2: 'assistant',
};

const POS_NAME_TO_NUM = {
    in_prompt: 0, after_char: 0, prompt: 0,
    top_an: 2, before_an: 2, an_top: 2,
    bottom_an: 3, after_an: 3, an_bottom: 3,
    at_depth: 4, depth: 4,
    none: 9, disabled: 9,
};

const ROLE_NAME_TO_NUM = {
    system: 0,
    user: 1,
    assistant: 2,
};

export function normalizePersonaPosition(pos) {
    if (pos === undefined || pos === null || pos === '') return undefined;
    if (typeof pos === 'number' && Number.isFinite(pos)) return pos;
    const s = String(pos).trim().toLowerCase();
    if (/^\d+$/.test(s)) return Number(s);
    return POS_NAME_TO_NUM[s];
}

export function normalizePersonaRole(role) {
    if (role === undefined || role === null || role === '') return undefined;
    if (typeof role === 'number' && Number.isFinite(role)) return role;
    const s = String(role).trim().toLowerCase();
    if (/^\d+$/.test(s)) return Number(s);
    return ROLE_NAME_TO_NUM[s];
}

function _deepClone(v) {
    try { return JSON.parse(JSON.stringify(v)); } catch (_) { return {}; }
}

// Valid minimal 1x1 transparent PNG (67 bytes) used as fallback avatar when creating a persona without a supplied image.
const MINIMAL_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

function _base64ToBlob(base64, mime = 'image/png') {
    const clean = String(base64 || MINIMAL_PNG_BASE64).replace(/^data:[^;]+;base64,/, '');
    if (typeof atob === 'function') {
        const bin = atob(clean);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return new Blob([bytes], { type: mime });
    }
    // Node.js fallback
    const buf = Buffer.from(clean, 'base64');
    return new Blob([buf], { type: mime });
}

let _noteIdSeq = 0;
export function createScenarioNoteId(name = 'appendix') {
    const slug = String(name || 'appendix')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48) || 'appendix';
    _noteIdSeq = (_noteIdSeq + 1) % 1000;
    return `${slug}-${Date.now()}${_noteIdSeq ? `-${_noteIdSeq}` : ''}`;
}

function _normalizeAppendicesList(rawList) {
    if (!Array.isArray(rawList)) return [];
    const usedIds = new Set();
    return rawList.map((item, idx) => {
        const name = String(item?.name || `Scenario Note ${idx + 1}`).trim() || `Scenario Note ${idx + 1}`;
        const fallbackId = `${createScenarioNoteId(name)}-${idx}`;
        let id = String(item?.id || fallbackId).trim() || fallbackId;
        while (usedIds.has(id)) id = `${id}-${idx}`;
        usedIds.add(id);
        return {
            id,
            name,
            description: String(item?.description ?? ''),
        };
    });
}

function _normalizeActiveAppendicesMap(rawMap, validIds = null) {
    const out = {};
    if (rawMap && typeof rawMap === 'object' && !Array.isArray(rawMap)) {
        for (const [scopeKey, ids] of Object.entries(rawMap)) {
            if (!Array.isArray(ids)) continue;
            const cleanScope = String(scopeKey || PERSONA_APPENDICES_DEFAULT_SCOPE_KEY);
            out[cleanScope] = ids
                .map(String)
                .filter((id, i, arr) => id && arr.indexOf(id) === i && (!validIds || validIds.has(id)));
        }
    }
    return out;
}

function _normalizeDescObj(raw) {
    if (typeof raw === 'string') {
        return { description: raw, position: 0, depth: 2, role: 0, lorebook: '', title: '', connections: [] };
    }
    if (raw && typeof raw === 'object') {
        // Preserve unknown host fields (e.g., SillyBunny appendices, activeAppendices, future keys)
        const base = _deepClone(raw);
        const normalized = {
            ...base,
            description: String(raw.description || ''),
            position: raw.position ?? 0,
            depth: raw.depth ?? 2,
            role: raw.role ?? 0,
            lorebook: String(raw.lorebook || ''),
            title: String(raw.title || ''),
            connections: Array.isArray(raw.connections) ? _deepClone(raw.connections) : [],
        };
        if (Array.isArray(raw.appendices)) {
            normalized.appendices = _normalizeAppendicesList(raw.appendices);
            const validIds = new Set(normalized.appendices.map(a => a.id));
            if (raw.activeAppendices && typeof raw.activeAppendices === 'object') {
                normalized.activeAppendices = _normalizeActiveAppendicesMap(raw.activeAppendices, validIds);
            }
        } else if (raw.activeAppendices && typeof raw.activeAppendices === 'object') {
            normalized.activeAppendices = _normalizeActiveAppendicesMap(raw.activeAppendices, null);
        }
        return normalized;
    }
    return { description: '', position: 0, depth: 2, role: 0, lorebook: '', title: '', connections: [] };
}

function _getLegacyActiveIds(avatarId) {
    const ctx = getSTContext();
    const meta = ctx.chatMetadata?.persona_appendices;
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return [];
    return Array.isArray(meta[avatarId]) ? meta[avatarId].map(String) : [];
}

function _getActiveAppendixIdsForDesc(avatarId, descObj, scopeKey = null) {
    const key = scopeKey || getPersonaAppendixScopeKey();
    const notes = Array.isArray(descObj?.appendices) ? descObj.appendices : [];
    const validIds = new Set(notes.map(n => n.id));
    const selections = (descObj?.activeAppendices && typeof descObj.activeAppendices === 'object')
        ? descObj.activeAppendices
        : {};
    const rawIds = Object.prototype.hasOwnProperty.call(selections, key)
        ? (Array.isArray(selections[key]) ? selections[key] : [])
        : _getLegacyActiveIds(avatarId);
    return rawIds.map(String).filter((id, idx, arr) => validIds.has(id) && arr.indexOf(id) === idx);
}

/**
 * Retrieve structured SillyBunny Scenario Notes (appendices) and per-scope active status for a persona.
 */
export function getPersonaScenarioNotes(identifier = null, { targetCharacter = null } = {}) {
    const ctx = getSTContext();
    const pu = getPowerUserSettings();
    const avatarId = resolvePersonaAvatarId(identifier);
    const scopeKey = getPersonaAppendixScopeKey(targetCharacter);
    if (!avatarId) {
        return {
            avatarId: null,
            name: ctx.name1 || 'User',
            baseDescription: '',
            scopeKey,
            notes: [],
            activeIds: [],
            activeNotes: [],
            inactiveNotes: [],
        };
    }
    const activeAvatar = getActivePersonaId();
    const name = pu.personas?.[avatarId] || (avatarId === activeAvatar ? (ctx.name1 || avatarId) : avatarId.replace(/\.[^/.]+$/, ''));
    const d = _normalizeDescObj(pu.persona_descriptions?.[avatarId]);
    const notes = Array.isArray(d.appendices) ? d.appendices : [];
    const activeIds = _getActiveAppendixIdsForDesc(avatarId, d, scopeKey);
    const activeSet = new Set(activeIds);
    const annotated = notes.map(n => ({
        id: n.id,
        name: n.name,
        description: n.description,
        isActive: activeSet.has(n.id),
    }));
    const activeNotes = annotated.filter(n => n.isActive);
    const inactiveNotes = annotated.filter(n => !n.isActive);
    return {
        avatarId,
        name,
        baseDescription: d.description || '',
        scopeKey,
        notes: annotated,
        activeIds,
        activeNotes,
        inactiveNotes,
    };
}

/**
 * Compose the effective persona description matching SillyBunny's `composePersonaDescription(avatarId)`:
 * base description followed by active Scenario Notes wrapped as `(Note Name)\nNote text`.
 */
export function composePersonaDescription(avatarId = null, scopeKey = null) {
    const pu = getPowerUserSettings();
    const resolvedId = resolvePersonaAvatarId(avatarId);
    if (!resolvedId) return '';
    const d = _normalizeDescObj(pu.persona_descriptions?.[resolvedId]);
    const chunks = [];
    const baseDesc = String(d.description || '').trim();
    if (baseDesc) chunks.push(baseDesc);

    const activeIds = new Set(_getActiveAppendixIdsForDesc(resolvedId, d, scopeKey));
    const notes = Array.isArray(d.appendices) ? d.appendices : [];
    for (const note of notes) {
        if (!activeIds.has(note.id)) continue;
        const body = String(note.description || '').trim();
        if (body) chunks.push(`(${note.name})\n${body}`);
    }
    return chunks.join('\n\n');
}

/**
 * Build the structured `<user_persona>` XML block separating base persona description,
 * active Scenario Notes (full text), and inactive Scenario Notes (compact title-only index).
 */
export function buildStructuredUserPersonaXml(identifier = null, fallbackText = '') {
    const ctx = getSTContext();
    const info = getPersonaScenarioNotes(identifier);
    const displayName = info.name || ctx.name1 || 'User';
    const baseDesc = String(info.baseDescription || '').trim();
    const hasNotes = info.notes.length > 0;

    if (!hasNotes) {
        const body = baseDesc || String(fallbackText || '').trim();
        const inner = body ? `<base_description>\n${body}\n</base_description>` : '';
        return inner
            ? `<user_persona name="${escHtml(displayName)}">\n${inner}\n</user_persona>`
            : `<user_persona name="${escHtml(displayName)}">\n</user_persona>`;
    }

    const sections = [];
    if (baseDesc) {
        sections.push(`<base_description>\n${baseDesc}\n</base_description>`);
    }
    if (info.activeNotes.length) {
        const activeXml = info.activeNotes.map(n =>
            `  <scenario_note id="${escHtml(n.id)}" name="${escHtml(n.name)}">\n${n.description}\n  </scenario_note>`
        ).join('\n');
        sections.push(`<active_scenario_notes scope="${escHtml(info.scopeKey)}">\n${activeXml}\n</active_scenario_notes>`);
    }
    if (info.inactiveNotes.length) {
        const idxLines = info.inactiveNotes.map(n =>
            `  - "${n.name}" (id="${n.id}", ${n.description.length} chars) — call \`get_persona\` to read full text`
        ).join('\n');
        sections.push(`<inactive_scenario_notes>\n${idxLines}\n</inactive_scenario_notes>`);
    }

    return `<user_persona name="${escHtml(displayName)}">\n${sections.join('\n\n')}\n</user_persona>`;
}

function _savePowerUser() {
    const ctx = getSTContext();
    if (typeof ctx.saveSettingsDebounced === 'function') ctx.saveSettingsDebounced();
    else if (typeof window !== 'undefined' && typeof window.saveSettingsDebounced === 'function') window.saveSettingsDebounced();
}

function _syncActivePersonaMirrors(avatarId, name, descObj) {
    const ctx = getSTContext();
    const pu = getPowerUserSettings();
    const activeId = getActivePersonaId();
    if (!activeId || activeId !== avatarId) return;

    const hasNotes = Array.isArray(descObj?.appendices) && descObj.appendices.length > 0;
    pu.persona_description = hasNotes ? composePersonaDescription(avatarId) : descObj.description;
    pu.persona_description_position = descObj.position;
    pu.persona_description_depth = descObj.depth;
    pu.persona_description_role = descObj.role;
    pu.persona_description_lorebook = descObj.lorebook;

    if (name && ctx) {
        try { ctx.name1 = name; } catch (_) {}
    }

    if (typeof document !== 'undefined') {
        const previewEl = document.getElementById('persona_effective_description_preview');
        if (previewEl) previewEl.textContent = pu.persona_description || '[No description]';
    }

    const hostMod = getHostPersonasModule();
    try { hostMod?.setPersonaDescription?.(); } catch (_) {}
    emitPersonaUpdated(avatarId);
}

/**
 * Copilot 3.1.0 and older could leave a nameless persona filed under the avatar "undefined".
 * No avatar file can have that name, so the entry is always junk.
 */
export function removeJunkPersona() {
    const { personas, persona_descriptions: descriptions } = getPowerUserSettings();
    const found = [personas, descriptions].filter(map => map && Object.hasOwn(map, 'undefined'));
    if (!found.length) return false;
    for (const map of found) delete map.undefined;
    _savePowerUser();
    _dbgAdd('PERSONA_JUNK_REMOVED', {});
    return true;
}

/**
 * List all configured personas with summary metadata, active indicator, Scenario Notes counts, and chat/character locks.
 */
export function listPersonas() {
    const ctx = getSTContext();
    const pu = getPowerUserSettings();
    const personasMap = pu.personas && typeof pu.personas === 'object' ? pu.personas : {};
    const descsMap = pu.persona_descriptions && typeof pu.persona_descriptions === 'object' ? pu.persona_descriptions : {};
    const activeAvatar = getActivePersonaId();
    const chatLockedAvatar = ctx.chatMetadata?.persona || null;
    const scopeKey = getPersonaAppendixScopeKey();

    const allIds = new Set([...Object.keys(personasMap), ...Object.keys(descsMap)]);
    if (activeAvatar) allIds.add(activeAvatar);

    const personas = [];
    for (const avatarId of allIds) {
        const name = personasMap[avatarId] || (avatarId === activeAvatar ? (ctx.name1 || avatarId) : avatarId.replace(/\.[^/.]+$/, ''));
        const d = _normalizeDescObj(descsMap[avatarId]);
        const descText = d.description || (avatarId === activeAvatar ? (pu.persona_description || '') : '');
        const notes = Array.isArray(d.appendices) ? d.appendices : [];
        const activeIds = _getActiveAppendixIdsForDesc(avatarId, d, scopeKey);
        const item = {
            avatarId,
            name,
            title: d.title || '',
            descriptionPreview: descText.length > 140 ? descText.slice(0, 140) + '…' : descText,
            charCount: descText.length,
            position: d.position,
            positionLabel: PERSONA_POSITION_LABELS[d.position] || String(d.position),
            depth: d.depth,
            role: d.role,
            roleLabel: PERSONA_ROLE_LABELS[d.role] || String(d.role),
            lorebook: d.lorebook || '',
            isActive: avatarId === activeAvatar,
            isChatLocked: avatarId === chatLockedAvatar,
            connectionsCount: d.connections.length,
        };
        if (notes.length > 0 || supportsPersonaScenarioNotes()) {
            item.scenarioNotesCount = notes.length;
            item.activeScenarioNotesCount = activeIds.length;
            item.scenarioNoteNames = notes.map(n => n.name);
        }
        personas.push(item);
    }

    return {
        activeAvatar: activeAvatar || null,
        chatLockedAvatar,
        currentScopeKey: scopeKey,
        supportsScenarioNotes: supportsPersonaScenarioNotes(),
        total: personas.length,
        personas,
    };
}

/**
 * Resolve a persona by avatarId or display name (defaults to the active persona).
 */
export function resolvePersonaAvatarId(identifier) {
    const pu = getPowerUserSettings();
    const personasMap = pu.personas && typeof pu.personas === 'object' ? pu.personas : {};
    const descsMap = pu.persona_descriptions && typeof pu.persona_descriptions === 'object' ? pu.persona_descriptions : {};

    if (!identifier) return getActivePersonaId() || null;
    const raw = String(identifier).trim();
    if (!raw) return getActivePersonaId() || null;
    if (personasMap[raw] !== undefined || descsMap[raw] !== undefined) return raw;

    const lower = raw.toLowerCase();
    for (const [id, name] of Object.entries(personasMap)) {
        if (String(id).toLowerCase() === lower || String(name || '').trim().toLowerCase() === lower) {
            return id;
        }
    }
    for (const id of Object.keys(descsMap)) {
        if (String(id).toLowerCase() === lower) return id;
    }
    return null;
}

/**
 * Fetch full details of a single persona (by avatarId or name; defaults to active persona).
 */
export function getPersona(identifier = null) {
    const ctx = getSTContext();
    const pu = getPowerUserSettings();
    const avatarId = resolvePersonaAvatarId(identifier);
    if (!avatarId) return { error: identifier ? `Persona "${identifier}" not found.` : 'No active persona found.' };

    const activeAvatar = getActivePersonaId();
    const chatLockedAvatar = ctx.chatMetadata?.persona || null;
    const name = pu.personas?.[avatarId] || (avatarId === activeAvatar ? (ctx.name1 || avatarId) : avatarId.replace(/\.[^/.]+$/, ''));
    const d = _normalizeDescObj(pu.persona_descriptions?.[avatarId]);
    if (!d.description && avatarId === activeAvatar && pu.persona_description && !(Array.isArray(d.appendices) && d.appendices.length)) {
        d.description = String(pu.persona_description);
    }

    const scopeKey = getPersonaAppendixScopeKey();
    const notes = Array.isArray(d.appendices) ? d.appendices : [];
    const activeIds = _getActiveAppendixIdsForDesc(avatarId, d, scopeKey);
    const activeSet = new Set(activeIds);

    const out = {
        avatarId,
        name,
        title: d.title,
        description: d.description,
        position: d.position,
        positionLabel: PERSONA_POSITION_LABELS[d.position] || String(d.position),
        depth: d.depth,
        role: d.role,
        roleLabel: PERSONA_ROLE_LABELS[d.role] || String(d.role),
        lorebook: d.lorebook,
        connections: d.connections,
        isActive: avatarId === activeAvatar,
        isChatLocked: avatarId === chatLockedAvatar,
    };

    if (notes.length > 0 || supportsPersonaScenarioNotes()) {
        out.currentScopeKey = scopeKey;
        out.activeAppendixIds = activeIds;
        out.appendices = notes.map(n => ({
            id: n.id,
            name: n.name,
            description: n.description,
            isActive: activeSet.has(n.id),
        }));
    }

    return out;
}

/**
 * Create a new persona by uploading an avatar PNG via POST /api/avatars/upload
 * and registering its name + description metadata in power_user.
 * Only switches to the new persona if switchTo === true.
 * NEVER calls /api/avatars/delete.
 */
export async function createPersona({
    name,
    description = '',
    position = 0,
    depth = 2,
    role = 0,
    lorebook = '',
    title = '',
    avatarBase64 = null,
    switchTo = false,
} = {}) {
    const cleanName = String(name || '').trim();
    if (!cleanName) throw new Error('Persona name is required.');

    const pu = getPowerUserSettings();
    if (!pu.personas || typeof pu.personas !== 'object') pu.personas = {};
    if (!pu.persona_descriptions || typeof pu.persona_descriptions !== 'object') pu.persona_descriptions = {};

    const slug = cleanName.toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'persona';
    const baseName = `${slug}_${Date.now().toString(36)}.png`;

    const formData = new FormData();
    formData.append('avatar', _base64ToBlob(avatarBase64), baseName);
    formData.append('overwrite_name', baseName);

    const headers = { ...getRequestHeaders() };
    delete headers['Content-Type'];

    const res = await fetch('/api/avatars/upload', {
        method: 'POST',
        headers,
        body: formData,
    });
    if (!res.ok) {
        const errText = await res.text().catch(() => res.statusText);
        throw new Error(`Avatar upload failed: HTTP ${res.status}: ${errText}`);
    }
    const body = await res.json().catch(() => ({}));
    const avatarId = String(body?.path || body?.avatar || baseName).replace(/^\/?User Avatars\//i, '').trim() || baseName;

    const normPos = normalizePersonaPosition(position) ?? 0;
    const normRole = normalizePersonaRole(role) ?? 0;
    const normDepth = Number.isFinite(Number(depth)) ? Math.max(0, Number(depth)) : 2;

    pu.personas[avatarId] = cleanName;
    pu.persona_descriptions[avatarId] = {
        description: String(description || ''),
        position: normPos,
        depth: normDepth,
        role: normRole,
        lorebook: String(lorebook || ''),
        title: String(title || ''),
        connections: [],
    };
    _savePowerUser();

    const hostMod = getHostPersonasModule();
    try { await hostMod?.getUserAvatars?.(false); } catch (_) {}

    if (switchTo === true) {
        try {
            if (typeof hostMod?.setUserAvatar === 'function') {
                await hostMod.setUserAvatar(avatarId);
            } else {
                const ctx = getSTContext();
                if (typeof window !== 'undefined') window.user_avatar = avatarId;
                ctx.name1 = cleanName;
                _syncActivePersonaMirrors(avatarId, cleanName, pu.persona_descriptions[avatarId]);
            }
        } catch (e) {
            _dbgAdd('PERSONA_SWITCH_FAILED', { avatarId, error: e.message });
        }
    }

    return {
        avatarId,
        name: cleanName,
        switched: switchTo === true,
        metadata: pu.persona_descriptions[avatarId],
    };
}

function _findScenarioNote(notes, identifier) {
    if (!Array.isArray(notes) || !notes.length || !identifier) return null;
    const raw = String(identifier).trim();
    if (!raw) return null;
    let found = notes.find(n => n.id === raw);
    if (found) return found;
    found = notes.find(n => n.name === raw);
    if (found) return found;
    const lower = raw.toLowerCase();
    found = notes.find(n => String(n.id || '').toLowerCase() === lower || String(n.name || '').trim().toLowerCase() === lower);
    if (found) return found;
    const partials = notes.filter(n => String(n.name || '').toLowerCase().includes(lower));
    return partials.length === 1 ? partials[0] : null;
}

function _ensureAppendicesState(descObj, avatarId, scopeKey) {
    if (!Array.isArray(descObj.appendices)) descObj.appendices = [];
    if (!descObj.activeAppendices || typeof descObj.activeAppendices !== 'object' || Array.isArray(descObj.activeAppendices)) {
        descObj.activeAppendices = {};
    }
    if (scopeKey && !Object.prototype.hasOwnProperty.call(descObj.activeAppendices, scopeKey)) {
        const validIds = new Set(descObj.appendices.map(n => n.id));
        const legacy = _getLegacyActiveIds(avatarId).filter(id => validIds.has(id));
        descObj.activeAppendices[scopeKey] = legacy;
    }
}

/**
 * Edit an existing persona with pre-write backup for 1-click Undo.
 * Syncs live active-persona mirrors when editing the active persona.
 */
export async function editPersona(identifier, ops) {
    if (!Array.isArray(ops) || !ops.length) {
        return { applied: [], failed: [], backupId: null, avatarId: null };
    }

    const ctx = getSTContext();
    const pu = getPowerUserSettings();
    const avatarId = resolvePersonaAvatarId(identifier);
    if (!avatarId) {
        return {
            applied: [],
            failed: ops.map(op => ({ op, error: `Persona "${identifier || '(active)'}" not found` })),
            backupId: null,
            avatarId: null,
        };
    }

    if (!pu.personas || typeof pu.personas !== 'object') pu.personas = {};
    if (!pu.persona_descriptions || typeof pu.persona_descriptions !== 'object') pu.persona_descriptions = {};

    const origName = pu.personas[avatarId] ?? (avatarId === getActivePersonaId() ? (ctx.name1 || '') : '');
    const origDesc = _normalizeDescObj(pu.persona_descriptions[avatarId]);
    if (!origDesc.description && avatarId === getActivePersonaId() && pu.persona_description && !(Array.isArray(origDesc.appendices) && origDesc.appendices.length)) {
        origDesc.description = String(pu.persona_description);
    }
    const origChatLock = ctx.chatMetadata?.persona ?? null;
    const origLegacyAppendices = ctx.chatMetadata?.persona_appendices
        ? _deepClone(ctx.chatMetadata.persona_appendices)
        : undefined;

    const backupId = createBackup(
        `persona:${avatarId}`,
        `${ops.length} edit(s) to persona "${origName || avatarId}"`,
        {
            avatarId,
            name: origName,
            descObj: _deepClone(origDesc),
            chatLock: origChatLock,
            legacyAppendices: origLegacyAppendices,
        }
    );

    const nextDesc = _deepClone(origDesc);
    let nextName = origName;
    let chatLockMutated = false;
    const applied = [];
    const failed = [];

    for (const rawOp of ops) {
        const op = rawOp && typeof rawOp === 'object' ? rawOp : null;
        if (!op) { failed.push({ op: rawOp, error: 'Invalid op' }); continue; }
        const kind = String(op.op || op.action || '').trim().toLowerCase();
        try {
            switch (kind) {
                case 'set_name': {
                    const n = String(op.name ?? op.value ?? '').trim();
                    if (!n) throw new Error('Persona name cannot be empty');
                    nextName = n;
                    break;
                }
                case 'set_description':
                case 'overwrite':
                    nextDesc.description = String(op.description ?? op.value ?? '');
                    break;
                case 'prepend_description':
                    nextDesc.description = String(op.value ?? op.text ?? '') + (nextDesc.description ? '\n\n' + nextDesc.description : '');
                    break;
                case 'append_description':
                    nextDesc.description = (nextDesc.description ? nextDesc.description + '\n\n' : '') + String(op.value ?? op.text ?? '');
                    break;
                case 'patch_description':
                case 'replace': {
                    let cur = nextDesc.description || '';
                    const patches = Array.isArray(op.patches) ? op.patches : (op.anchor || op.search ? [{ search: op.anchor || op.search, replace: op.replace ?? '' }] : []);
                    if (!patches.length) throw new Error('No patches supplied');
                    for (const p of patches) {
                        const needle = p.search || p.anchor || '';
                        const { result, matched } = applySearchReplaceToField(cur, needle, p.replace ?? '');
                        if (!matched) throw new Error(`Anchor not found in persona description: "${needle.slice(0, 60)}"`);
                        cur = result;
                    }
                    nextDesc.description = cur;
                    break;
                }
                case 'set_position': {
                    const p = normalizePersonaPosition(op.position ?? op.value);
                    if (p === undefined) throw new Error(`Invalid persona position "${op.position ?? op.value}"`);
                    nextDesc.position = p;
                    break;
                }
                case 'set_depth': {
                    const d = Number(op.depth ?? op.value);
                    if (!Number.isFinite(d) || d < 0) throw new Error(`Invalid depth "${op.depth ?? op.value}"`);
                    nextDesc.depth = Math.floor(d);
                    break;
                }
                case 'set_role': {
                    const r = normalizePersonaRole(op.role ?? op.value);
                    if (r === undefined) throw new Error(`Invalid role "${op.role ?? op.value}"`);
                    nextDesc.role = r;
                    break;
                }
                case 'set_lorebook':
                    nextDesc.lorebook = String(op.lorebook ?? op.value ?? '');
                    break;
                case 'set_title':
                    nextDesc.title = String(op.title ?? op.value ?? '');
                    break;
                case 'lock_to_chat':
                    if (!ctx.chatMetadata) ctx.chatMetadata = {};
                    ctx.chatMetadata.persona = avatarId;
                    chatLockMutated = true;
                    break;
                case 'unlock_from_chat':
                    if (ctx.chatMetadata && ctx.chatMetadata.persona === avatarId) {
                        delete ctx.chatMetadata.persona;
                        chatLockMutated = true;
                    }
                    break;
                case 'lock_to_character': {
                    const charAvatar = String(op.character_avatar || op.avatar || ctx.characters?.[ctx.characterId]?.avatar || '').trim();
                    if (!charAvatar) throw new Error('No target character avatar to lock persona to');
                    if (!nextDesc.connections.some(c => c.type === 'character' && c.id === charAvatar)) {
                        nextDesc.connections.push({ type: 'character', id: charAvatar });
                    }
                    break;
                }
                case 'unlock_from_character': {
                    const charAvatar = String(op.character_avatar || op.avatar || ctx.characters?.[ctx.characterId]?.avatar || '').trim();
                    nextDesc.connections = nextDesc.connections.filter(c => !(c.type === 'character' && c.id === charAvatar));
                    break;
                }
                case 'add_scenario_note': {
                    const noteName = String(op.name ?? op.label ?? '').trim();
                    if (!noteName) throw new Error('Scenario Note name is required');
                    const noteDesc = String(op.description ?? op.value ?? op.text ?? '');
                    const scopeKey = getPersonaAppendixScopeKey(op.target_character || op.character || null);
                    _ensureAppendicesState(nextDesc, avatarId, scopeKey);
                    let noteId = String(op.id || createScenarioNoteId(noteName)).trim();
                    const existingIds = new Set(nextDesc.appendices.map(n => n.id));
                    while (existingIds.has(noteId)) noteId = `${noteId}-${nextDesc.appendices.length}`;
                    nextDesc.appendices.push({ id: noteId, name: noteName, description: noteDesc });
                    if (op.activate !== false) {
                        const list = Array.isArray(nextDesc.activeAppendices[scopeKey]) ? nextDesc.activeAppendices[scopeKey] : [];
                        if (!list.includes(noteId)) list.push(noteId);
                        nextDesc.activeAppendices[scopeKey] = list;
                    }
                    break;
                }
                case 'edit_scenario_note': {
                    const lookup = op.id || op.note || op.note_name || op.name;
                    const target = _findScenarioNote(nextDesc.appendices, lookup);
                    if (!target) throw new Error(`Scenario Note "${lookup || '(unspecified)'}" not found`);
                    const nextLabel = op.new_name !== undefined
                        ? String(op.new_name).trim()
                        : ((op.id || op.note) && op.name !== undefined ? String(op.name).trim() : null);
                    if (nextLabel !== null) {
                        if (!nextLabel) throw new Error('Scenario Note name cannot be empty');
                        target.name = nextLabel;
                    }
                    if (op.description !== undefined || op.value !== undefined || op.text !== undefined) {
                        target.description = String(op.description ?? op.value ?? op.text ?? '');
                    }
                    break;
                }
                case 'patch_scenario_note': {
                    const lookup = op.id || op.note || op.note_name || op.name;
                    const target = _findScenarioNote(nextDesc.appendices, lookup);
                    if (!target) throw new Error(`Scenario Note "${lookup || '(unspecified)'}" not found`);
                    let cur = target.description || '';
                    const patches = Array.isArray(op.patches) ? op.patches : (op.anchor || op.search ? [{ search: op.anchor || op.search, replace: op.replace ?? '' }] : []);
                    if (!patches.length) throw new Error('No patches supplied for Scenario Note');
                    for (const p of patches) {
                        const needle = p.search || p.anchor || '';
                        const { result, matched } = applySearchReplaceToField(cur, needle, p.replace ?? '');
                        if (!matched) throw new Error(`Anchor not found in Scenario Note "${target.name}": "${needle.slice(0, 60)}"`);
                        cur = result;
                    }
                    target.description = cur;
                    break;
                }
                case 'delete_scenario_note': {
                    const lookup = op.id || op.note || op.note_name || op.name;
                    const target = _findScenarioNote(nextDesc.appendices, lookup);
                    if (!target) throw new Error(`Scenario Note "${lookup || '(unspecified)'}" not found`);
                    nextDesc.appendices = nextDesc.appendices.filter(n => n.id !== target.id);
                    if (nextDesc.activeAppendices && typeof nextDesc.activeAppendices === 'object') {
                        for (const [sKey, ids] of Object.entries(nextDesc.activeAppendices)) {
                            if (Array.isArray(ids)) {
                                nextDesc.activeAppendices[sKey] = ids.filter(id => id !== target.id);
                            }
                        }
                    }
                    if (ctx.chatMetadata?.persona_appendices && Array.isArray(ctx.chatMetadata.persona_appendices[avatarId])) {
                        ctx.chatMetadata.persona_appendices[avatarId] = ctx.chatMetadata.persona_appendices[avatarId].filter(id => id !== target.id);
                        chatLockMutated = true;
                    }
                    break;
                }
                case 'set_scenario_note_active':
                case 'activate_scenario_note':
                case 'deactivate_scenario_note': {
                    const lookup = op.id || op.note || op.note_name || op.name;
                    const target = _findScenarioNote(nextDesc.appendices, lookup);
                    if (!target) throw new Error(`Scenario Note "${lookup || '(unspecified)'}" not found`);
                    const shouldActivate = kind === 'activate_scenario_note'
                        ? true
                        : kind === 'deactivate_scenario_note'
                            ? false
                            : Boolean(op.active ?? op.value ?? true);
                    const scopeKey = getPersonaAppendixScopeKey(op.target_character || op.character || null);
                    _ensureAppendicesState(nextDesc, avatarId, scopeKey);
                    const list = Array.isArray(nextDesc.activeAppendices[scopeKey]) ? nextDesc.activeAppendices[scopeKey] : [];
                    if (shouldActivate) {
                        if (!list.includes(target.id)) list.push(target.id);
                        nextDesc.activeAppendices[scopeKey] = list;
                    } else {
                        nextDesc.activeAppendices[scopeKey] = list.filter(id => id !== target.id);
                    }
                    break;
                }
                default:
                    throw new Error(`Unknown persona op "${kind}"`);
            }
            applied.push(op);
        } catch (err) {
            failed.push({ op, error: err.message });
        }
    }

    if (applied.length > 0) {
        if (nextName) pu.personas[avatarId] = nextName;
        pu.persona_descriptions[avatarId] = nextDesc;
        _syncActivePersonaMirrors(avatarId, nextName, nextDesc);
        _savePowerUser();
        if (chatLockMutated && typeof ctx.saveMetadata === 'function') {
            try { await ctx.saveMetadata(); } catch (_) {}
        }
    }

    return {
        applied,
        failed,
        backupId: applied.length > 0 ? backupId : null,
        avatarId,
    };
}

/**
 * Restore a persona to its exact pre-edit snapshot from backup.
 */
export async function undoPersonaEdit(avatarId, backupId) {
    if (!avatarId || !backupId) return false;
    const record = getBackup(`persona:${avatarId}`, backupId);
    if (!record || !record.snapshot) return false;

    const ctx = getSTContext();
    const pu = getPowerUserSettings();
    const snap = record.snapshot;
    if (!pu.personas || typeof pu.personas !== 'object') pu.personas = {};
    if (!pu.persona_descriptions || typeof pu.persona_descriptions !== 'object') pu.persona_descriptions = {};

    if (snap.name) pu.personas[avatarId] = snap.name;
    pu.persona_descriptions[avatarId] = _deepClone(snap.descObj);
    _syncActivePersonaMirrors(avatarId, snap.name, pu.persona_descriptions[avatarId]);
    _savePowerUser();

    if (ctx.chatMetadata) {
        if (snap.chatLock === null || snap.chatLock === undefined) delete ctx.chatMetadata.persona;
        else ctx.chatMetadata.persona = snap.chatLock;
        if (snap.legacyAppendices !== undefined) {
            ctx.chatMetadata.persona_appendices = _deepClone(snap.legacyAppendices);
        }
        if (typeof ctx.saveMetadata === 'function') {
            try { await ctx.saveMetadata(); } catch (_) {}
        }
    }
    return true;
}

registerUndoStepHandler('persona', async (step) => {
    if (!step?.avatarId || !step?.backupId) return false;
    return await undoPersonaEdit(step.avatarId, step.backupId);
});

// ─── Proposal Block Parsing & AI Instructions ────────────────────────────────

export const PERSONA_FORMAT_BLOCK = `\`\`\`persona-changes
{
  "changes": [
    {
      "action": "create",
      "name": "Persona Name",
      "title": "Optional short tag",
      "description": "Persona description injected into prompts",
      "position": "in_prompt",
      "depth": 2,
      "role": "system",
      "lorebook": ""
    },
    {
      "action": "edit",
      "persona": "Existing Persona Name or avatar.png (omit for active persona)",
      "ops": [
        {"op": "set_description", "description": "Full updated description"},
        {"op": "patch_description", "patches": [{"anchor": "first || last", "replace": "new text"}]},
        {"op": "set_name", "name": "New Name"},
        {"op": "set_position", "position": "in_prompt"},
        {"op": "set_depth", "depth": 2},
        {"op": "set_role", "role": "system"},
        {"op": "set_lorebook", "lorebook": "OptionalLorebookName"},
        {"op": "lock_to_chat"}
      ]
    }
  ]
}
\`\`\``;

export const PERSONA_SCENARIO_NOTES_FORMAT_BLOCK = `\`\`\`persona-changes
{
  "changes": [
    {
      "action": "create",
      "name": "Persona Name",
      "title": "Optional short tag",
      "description": "Base persona description injected into prompts",
      "position": "in_prompt",
      "depth": 2,
      "role": "system",
      "lorebook": ""
    },
    {
      "action": "edit",
      "persona": "Existing Persona Name or avatar.png (omit for active persona)",
      "ops": [
        {"op": "set_description", "description": "Full updated base description"},
        {"op": "patch_description", "patches": [{"anchor": "first || last", "replace": "new text"}]},
        {"op": "add_scenario_note", "name": "5 Years Later", "description": "Route- or character-specific persona details", "activate": true},
        {"op": "edit_scenario_note", "note": "5 Years Later", "new_name": "Optional renamed label", "description": "Full updated Scenario Note text"},
        {"op": "patch_scenario_note", "note": "5 Years Later", "patches": [{"anchor": "first || last", "replace": "new text"}]},
        {"op": "set_scenario_note_active", "note": "5 Years Later", "active": true},
        {"op": "delete_scenario_note", "note": "Obsolete Note"},
        {"op": "set_name", "name": "New Name"},
        {"op": "set_position", "position": "in_prompt"},
        {"op": "set_depth", "depth": 2},
        {"op": "set_role", "role": "system"},
        {"op": "set_lorebook", "lorebook": "OptionalLorebookName"},
        {"op": "lock_to_chat"}
      ]
    }
  ]
}
\`\`\``;

export function parsePersonaChangesFromText(text) {
    if (typeof text !== 'string' || !text) return null;
    const strict = text.match(/```persona-changes[^\S\r\n]*\r?\n?([\s\S]*?)```/i);
    const open = !strict ? text.match(/```persona-changes[^\S\r\n]*\r?\n?([\s\S]*)$/i) : null;
    const raw = (strict ? strict[1] : open?.[1])?.trim();
    if (!raw) return null;

    let parsed = null;
    try { parsed = JSON.parse(raw); } catch (_) {
        try { parsed = JSON.parse(_repairJSON(raw)); } catch (_2) { return null; }
    }
    if (!parsed || typeof parsed !== 'object') return null;

    const list = Array.isArray(parsed)
        ? parsed
        : (Array.isArray(parsed.changes) ? parsed.changes : [parsed]);

    const valid = [];
    for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        const act = String(item.action || '').trim().toLowerCase();
        if (act === 'create') {
            if (!String(item.name || '').trim()) continue;
            valid.push({
                action: 'create',
                name: String(item.name).trim(),
                title: String(item.title || ''),
                description: String(item.description || ''),
                position: item.position ?? 'in_prompt',
                depth: item.depth ?? 2,
                role: item.role ?? 'system',
                lorebook: String(item.lorebook || ''),
                switchTo: false,
            });
        } else if (act === 'edit' || Array.isArray(item.ops)) {
            const ops = Array.isArray(item.ops) ? item.ops.filter(o => o && typeof o === 'object') : [];
            if (!ops.length) continue;
            valid.push({
                action: 'edit',
                persona: item.persona || item.avatarId || item.name || null,
                ops,
            });
        }
    }
    return valid.length ? valid : null;
}

export function stripPersonaChangesBlock(text) {
    if (typeof text !== 'string') return '';
    return text
        .replace(/```persona-changes[\s\S]*?```/gi, '')
        .replace(/```persona-changes[\s\S]*/gi, '')
        .trim();
}

export function buildPersonaAIInstructions(settings) {
    if (!settings || settings.personaEditAIEnabled === false) return '';
    const active = getPersona();
    const hasScenarioNotes = supportsPersonaScenarioNotes();
    const notesMeta = hasScenarioNotes && active && !active.error && Array.isArray(active.appendices)
        ? `, scenario_notes=${active.appendices.length} (${active.activeAppendixIds?.length || 0} active for current character/group)`
        : '';
    const activeSummary = active && !active.error
        ? `Active persona: "${active.name}" (${active.avatarId}, position=${active.positionLabel}, depth=${active.depth}, role=${active.roleLabel}${active.isChatLocked ? ', locked to chat' : ''}${notesMeta}).`
        : 'Active persona: none detected.';

    const scenarioNoteGuidance = hasScenarioNotes
        ? `\nScenario Notes (SillyBunny): Personas can hold multiple modular Scenario Notes attached to a character/group without altering the base persona or static character scenario. Prefer \`add_scenario_note\` / \`edit_scenario_note\` / \`patch_scenario_note\` / \`set_scenario_note_active\` when adding route-, alternate-greeting-, or character-specific details for \`{{user}}\`. Optional \`target_character\` lets you activate/deactivate a note for a specific canon character.`
        : '';

    const body = `<context>
You can inspect, create, and edit the Human's user personas (\`{{user}}\` profiles). Use \`list_personas\` and \`get_persona\` to inspect existing personas before editing.
${activeSummary}
</context>

<how_it_works>
End your reply with a \`persona-changes\` JSON block. The Human reviews every change before it is applied, with automatic pre-write backup and 1-click Undo. New personas are NOT automatically switched to unless the Human opts in on the proposal card. Never attempt to delete persona avatar files.${scenarioNoteGuidance}
Positions: \`in_prompt\` (0), \`top_an\` (2), \`bottom_an\` (3), \`at_depth\` (4), \`none\` (9).
Roles: \`system\` (0), \`user\` (1), \`assistant\` (2).
</how_it_works>

<output_format>
${hasScenarioNotes ? PERSONA_SCENARIO_NOTES_FORMAT_BLOCK : PERSONA_FORMAT_BLOCK}
</output_format>`;

    return _ensureWrapped(body, 'persona_management');
}
