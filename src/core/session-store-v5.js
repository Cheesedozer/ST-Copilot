// Centralized v5 Session Registry & Lazy Per-Session Storage Engine.
// Decouples Copilot sessions from single-chat metadata so sessions work on the
// Welcome/Home screen, link many-to-many across characters/lorebooks/chats/personas,
// support Session Pinning across chat switches, and lazily migrate legacy v4 buckets.

import { EXT_DISPLAY } from '../constants.js';
import { _dbgAdd } from '../utils/util-debug.js';
import { _repairJSON } from '../utils/util-text.js';

export const INDEX_FILE_ID = 'copilot_index_v5.json';

function _genId(prefix) {
    return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function _newSessionFileId(sessionId) {
    const clean = String(sessionId || _genId('sess')).replace(/[^a-zA-Z0-9_-]/g, '_');
    return `copilot_v5_${clean}.json`;
}

export function normalizeLinks(links = {}) {
    const uniq = arr => Array.isArray(arr) ? [...new Set(arr.map(x => String(x || '').trim()).filter(Boolean))] : [];
    return {
        characters: uniq(links?.characters),
        lorebooks: uniq(links?.lorebooks),
        chats: uniq(links?.chats),
        personas: uniq(links?.personas),
    };
}

export function isSessionMeaningful(sess) {
    if (!sess || typeof sess !== 'object') return false;
    return Boolean(
        sess._explicit
        || sess.isPinned
        || sess.isTemporary
        || (Array.isArray(sess.messages) && sess.messages.length > 0)
        || (sess.overrides && Object.keys(sess.overrides).length > 0)
        || !!sess.preset
        || (Array.isArray(sess.pickedChatIndices) && sess.pickedChatIndices.length > 0)
        || (Array.isArray(sess.workspace?.items) && sess.workspace.items.some(it => !it.autoLinked))
    );
}

// ─── Low-level File I/O (/api/files/*) ───────────────────────────────────────

export async function saveUserJsonFile(fileId, payload, useKeepalive = false) {
    const ctx = SillyTavern.getContext();
    try {
        const jsonStr = JSON.stringify(payload);
        const b64 = btoa(unescape(encodeURIComponent(jsonStr)));
        const headers = typeof ctx.getRequestHeaders === 'function' ? ctx.getRequestHeaders() : {};
        const res = await fetch('/api/files/upload', {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: fileId, data: b64 }),
            keepalive: useKeepalive,
        });
        return res.ok;
    } catch (e) {
        _dbgAdd('STORAGE_WRITE_FAILED', { file_id: fileId, error: e.message });
        console.error(`[${EXT_DISPLAY}] saveUserJsonFile error:`, e);
        return false;
    }
}

export async function deleteUserJsonFile(fileId) {
    if (!fileId) return false;
    const ctx = SillyTavern.getContext();
    try {
        const cleanName = String(fileId).replace(/^\/?user\/files\//, '');
        const headers = typeof ctx.getRequestHeaders === 'function' ? ctx.getRequestHeaders() : {};
        const res = await fetch('/api/files/delete', {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: `user/files/${cleanName}` }),
        });
        return res.ok || res.status === 404;
    } catch (e) {
        _dbgAdd('STORAGE_DELETE_FAILED', { file_id: fileId, error: e.message });
        return false;
    }
}

function _decodeBase64Utf8(b64) {
    return decodeURIComponent(escape(atob(b64)));
}

export function tryParseJsonPayload(text) {
    try { return JSON.parse(text); } catch (_) {}
    try { return JSON.parse(_decodeBase64Utf8(text)); } catch (_) {}
    try { return JSON.parse(_repairJSON(text)); } catch (_) {}
    try { return JSON.parse(_repairJSON(_decodeBase64Utf8(text))); } catch (_) {}
    return undefined;
}

export async function loadUserJsonFile(fileId) {
    try {
        const cleanName = String(fileId).replace(/^\/?user\/files\//, '');
        const res = await fetch(`/user/files/${cleanName}`);
        if (res.status === 404) return null;
        if (!res.ok) throw new Error(`HTTP ${res.status}`);

        const text = await res.text();
        const trimmed = text.trim();
        if (!trimmed) return null;
        if (trimmed.startsWith('<') || trimmed.startsWith('<!DOCTYPE')) {
            _dbgAdd('STORAGE_LOAD_HTML_REDIRECT', { file_id: fileId });
            return null;
        }
        const parsed = tryParseJsonPayload(trimmed);
        if (parsed === undefined) throw new Error('Unrecoverable payload after base64/repair fallback');
        return parsed;
    } catch (e) {
        _dbgAdd('STORAGE_LOAD_ERROR', { file_id: fileId, error: e.message });
        console.error(`[${EXT_DISPLAY}] loadUserJsonFile error:`, e);
        return false;
    }
}

// ─── Centralized v5 Store State ──────────────────────────────────────────────

let _indexLoaded = false;
let _indexPersistedOnDisk = false;
let _index = {
    _version: 5,
    updatedAt: 0,
    lastActiveSessionId: null,
    sessions: [], // Array of lightweight index metadata entries
};

// Map<sessionId, FullSessionObject>
const _loadedSessions = new Map();

// Active view bucket { activeSessionId, sessions: FullSessionObject[] }
let _activeViewBucket = { activeSessionId: null, sessions: [] };
let _boundChatId = null;
let _boundCharId = null;
let _boundChatMeta = null;
let _initGeneration = 0;

// Debounced write queue: Map<fileId, { timer, payload }>
const _saveQueue = new Map();
const _pendingMetaSaves = new Set();

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('beforeunload', () => {
        for (const [fileId, item] of _saveQueue.entries()) {
            clearTimeout(item.timer);
            saveUserJsonFile(fileId, item.payload, true);
        }
    });
}

function _scheduleWrite(fileId, payload, force = false) {
    const existing = _saveQueue.get(fileId);
    if (existing) {
        clearTimeout(existing.timer);
        _saveQueue.delete(fileId);
    }
    if (force) {
        return saveUserJsonFile(fileId, payload);
    }
    const timer = setTimeout(() => {
        _saveQueue.delete(fileId);
        saveUserJsonFile(fileId, payload);
    }, 900);
    _saveQueue.set(fileId, { timer, payload });
    return Promise.resolve(true);
}

export async function flushAllPendingSaves() {
    const writes = [];
    for (const [fileId, item] of _saveQueue.entries()) {
        clearTimeout(item.timer);
        _saveQueue.delete(fileId);
        writes.push(saveUserJsonFile(fileId, item.payload));
    }
    if (_pendingMetaSaves.size) {
        writes.push(...Array.from(_pendingMetaSaves));
    }
    await Promise.all(writes);
}

function _persistChatMetadata(ctx) {
    if (typeof ctx?.saveMetadata !== 'function') return Promise.resolve();
    try {
        const p = Promise.resolve(ctx.saveMetadata()).catch(e => {
            _dbgAdd('METADATA_SAVE_FAILED', { error: e?.message || String(e) });
        });
        _pendingMetaSaves.add(p);
        p.finally(() => _pendingMetaSaves.delete(p));
        return p;
    } catch (_) {
        return Promise.resolve();
    }
}

// ─── Context Helpers ─────────────────────────────────────────────────────────

export function resolveCurrentContextIds() {
    const ctx = SillyTavern.getContext();
    let charId = null;
    const charAvatars = [];

    if (ctx.groupId) {
        charId = `group:${ctx.groupId}`;
        const group = (ctx.groups || []).find(g => String(g.id) === String(ctx.groupId));
        if (Array.isArray(group?.members)) {
            for (const m of group.members) {
                const av = typeof m === 'string' ? m : (m?.avatar || m?.id);
                if (av) charAvatars.push(String(av));
            }
        }
    } else {
        const chIdx = (ctx.characterId !== undefined && ctx.characterId !== null && String(ctx.characterId) !== '')
            ? ctx.characterId
            : null;
        const chars = ctx.characters;
        const ch = chIdx !== null ? chars?.[chIdx] : null;
        if (ch?.avatar) {
            charId = String(ch.avatar);
            charAvatars.push(charId);
        } else if (chIdx !== null) {
            charId = String(chIdx);
        }
    }

    let chatId = null;
    try {
        const raw = typeof ctx.getCurrentChatId === 'function' ? ctx.getCurrentChatId() : ctx.chatId;
        if (raw) chatId = String(raw);
    } catch (_) {}

    return { charId, charAvatars, chatId, chatMeta: ctx.chatMetadata || null };
}

function _toIndexRecord(sess, existingFileId = null) {
    const fileId = sess.fileId || existingFileId || _newSessionFileId(sess.id);
    sess.fileId = fileId;
    sess.links = normalizeLinks(sess.links);
    sess.updatedAt = sess.updatedAt || Date.now();
    return {
        id: sess.id,
        fileId,
        name: sess.name || 'Session',
        created: sess.created || Date.now(),
        updatedAt: sess.updatedAt,
        messageCount: Array.isArray(sess.messages) ? sess.messages.length : 0,
        isTemporary: !!sess.isTemporary,
        isPinned: !!sess.isPinned,
        links: normalizeLinks(sess.links),
    };
}

function _normalizeFullSession(raw, fallbackLinks = {}) {
    const id = raw?.id || _genId('sess');
    const mergedLinks = normalizeLinks({
        characters: [...(raw?.links?.characters || []), ...(fallbackLinks.characters || [])],
        lorebooks: [...(raw?.links?.lorebooks || []), ...(fallbackLinks.lorebooks || [])],
        chats: [...(raw?.links?.chats || []), ...(fallbackLinks.chats || [])],
        personas: [...(raw?.links?.personas || []), ...(fallbackLinks.personas || [])],
    });
    return {
        ...raw,
        id,
        fileId: raw?.fileId || _newSessionFileId(id),
        name: raw?.name || 'Session 1',
        created: raw?.created || Date.now(),
        updatedAt: raw?.updatedAt || raw?.created || Date.now(),
        messages: Array.isArray(raw?.messages) ? raw.messages : [],
        isTemporary: !!raw?.isTemporary,
        isPinned: !!raw?.isPinned,
        links: mergedLinks,
        workspace: raw?.workspace && typeof raw.workspace === 'object'
            ? { items: Array.isArray(raw.workspace.items) ? raw.workspace.items : [] }
            : { items: [] },
    };
}

async function _ensureIndexLoaded() {
    if (_indexLoaded) return true;
    const loaded = await loadUserJsonFile(INDEX_FILE_ID);
    if (_indexLoaded) return true; // Another concurrent call finished first and modified state
    _indexLoaded = true;
    if (loaded && typeof loaded === 'object' && Array.isArray(loaded.sessions)) {
        _indexPersistedOnDisk = true;
        _index = {
            _version: 5,
            updatedAt: loaded.updatedAt || Date.now(),
            lastActiveSessionId: loaded.lastActiveSessionId || null,
            sessions: loaded.sessions.map(rec => ({
                ...rec,
                links: normalizeLinks(rec.links),
                isPinned: !!rec.isPinned,
                isTemporary: !!rec.isTemporary,
                messageCount: Number(rec.messageCount) || 0,
            })),
        };
    } else {
        _indexPersistedOnDisk = false;
        _index = { _version: 5, updatedAt: 0, lastActiveSessionId: null, sessions: [] };
    }
    return true;
}

async function _persistIndex(force = false) {
    // Lazy allocation: if there are zero meaningful sessions and no index existed on disk,
    // never upload an empty index file. If an index DID exist on disk and the last session
    // was deleted, delete the index file so disk stays clean.
    if (_index.sessions.length === 0) {
        const queued = _saveQueue.get(INDEX_FILE_ID);
        if (queued) { clearTimeout(queued.timer); _saveQueue.delete(INDEX_FILE_ID); }
        if (_indexPersistedOnDisk) {
            _indexPersistedOnDisk = false;
            await deleteUserJsonFile(INDEX_FILE_ID);
        }
        return true;
    }
    _index.updatedAt = Date.now();
    _indexPersistedOnDisk = true;
    const snapshot = JSON.parse(JSON.stringify(_index));
    return _scheduleWrite(INDEX_FILE_ID, snapshot, force);
}

export async function persistSession(sess, force = false) {
    if (!sess) return false;
    if (!isSessionMeaningful(sess)) return false;

    sess.updatedAt = Date.now();
    const rec = _toIndexRecord(sess);
    const idx = _index.sessions.findIndex(s => s.id === sess.id);
    if (idx >= 0) _index.sessions[idx] = rec;
    else _index.sessions.push(rec);

    if (_activeViewBucket.activeSessionId === sess.id) {
        _index.lastActiveSessionId = sess.id;
    }
    _loadedSessions.set(sess.id, sess);

    const sessPayload = {
        _version: 5,
        updatedAt: sess.updatedAt,
        session: JSON.parse(JSON.stringify(sess)),
    };

    const [okSess] = await Promise.all([
        _scheduleWrite(rec.fileId, sessPayload, force),
        _persistIndex(force),
    ]);
    return okSess;
}

async function _loadFullSessionById(sessionId) {
    if (_loadedSessions.has(sessionId)) return _loadedSessions.get(sessionId);
    const rec = _index.sessions.find(s => s.id === sessionId);
    if (!rec?.fileId) return null;
    const payload = await loadUserJsonFile(rec.fileId);
    if (!payload || payload === false) return payload; // null = missing, false = corrupted
    const rawSess = payload.session || payload;
    const full = _normalizeFullSession({ ...rawSess, id: rec.id, fileId: rec.fileId, isPinned: rec.isPinned ?? rawSess.isPinned }, rec.links);
    _loadedSessions.set(full.id, full);
    return full;
}

// ─── Legacy v4 & extensionSettings Migration ─────────────────────────────────

async function _migrateLegacyForCurrentContext(ctx, { charId, charAvatars, chatId, chatMeta }, getSettingsFn, saveSettingsFn, isSuperseded) {
    let importedSessions = [];
    const meta = chatMeta?.st_copilot;

    // 1. Migrate v4 or pre-v4 chatMetadata bucket file (non-destructively).
    if (chatId && meta && meta.file_id && !meta.migratedToV5) {
        // Only migrate if this chat matches meta.chat_id (or legacy format without chat_id),
        // or if branched chat carries non-empty sessions.
        const legacyPayload = await loadUserJsonFile(meta.file_id);
        if (isSuperseded()) return null;

        if (legacyPayload && legacyPayload !== false && Array.isArray(legacyPayload.bucket?.sessions)) {
            const isBranch = meta.format === 'v4' && meta.chat_id && meta.chat_id !== chatId;
            for (const oldSess of legacyPayload.bucket.sessions) {
                if (!isSessionMeaningful(oldSess)) continue;
                // If this chat was branched from another chat, clone session IDs so the branch gets independent copies;
                // otherwise preserve session ID if not already in _index.
                const alreadyExists = _index.sessions.some(s => s.id === oldSess.id);
                const nextId = (isBranch || alreadyExists) ? _genId('sess') : oldSess.id;
                const full = _normalizeFullSession(
                    { ...oldSess, id: nextId, fileId: _newSessionFileId(nextId), _explicit: true },
                    {
                        characters: charAvatars.length ? charAvatars : (charId && charId !== 'global' ? [charId] : []),
                        chats: [chatId],
                    },
                );
                importedSessions.push(full);
            }
            if (importedSessions.length > 0) {
                for (const s of importedSessions) {
                    await persistSession(s, true);
                    if (isSuperseded()) return null;
                }
                chatMeta.st_copilot = { ...meta, migratedToV5: true };
                await _persistChatMetadata(ctx);
                _dbgAdd('STORAGE_MIGRATED_V4_TO_V5', { chatId, count: importedSessions.length });
            } else if (isBranch) {
                delete chatMeta.st_copilot;
                await _persistChatMetadata(ctx);
            }
        }
    }

    // 2. Migrate ancient extensionSettings.sessions[charId] if present.
    if (typeof getSettingsFn === 'function') {
        const s = getSettingsFn();
        const key = charId || 'global';
        if (s?.sessions?.[key]) {
            const legacyBuckets = [];
            if (chatId && s.sessions[key][chatId]?.sessions?.length) {
                legacyBuckets.push({ subKey: chatId, list: s.sessions[key][chatId].sessions });
            }
            if (s.sessions[key].unified?.sessions?.length) {
                legacyBuckets.push({ subKey: 'unified', list: s.sessions[key].unified.sessions });
            }
            for (const b of legacyBuckets) {
                for (const oldSess of b.list) {
                    if (!isSessionMeaningful(oldSess)) continue;
                    const nextId = _genId('sess');
                    const full = _normalizeFullSession(
                        { ...oldSess, id: nextId, fileId: _newSessionFileId(nextId), _explicit: true },
                        {
                            characters: charAvatars.length ? charAvatars : (charId && charId !== 'global' ? [charId] : []),
                            chats: chatId ? [chatId] : [],
                        },
                    );
                    await persistSession(full, true);
                    importedSessions.push(full);
                }
                delete s.sessions[key][b.subKey];
            }
            if (legacyBuckets.length && typeof saveSettingsFn === 'function') {
                saveSettingsFn();
            }
        }
    }

    return importedSessions;
}

// ─── Context Matching & Bucket Synchronization ──────────────────────────────

function _recordMatchesContext(rec, { charId, charAvatars, chatId }) {
    const links = rec.links || {};
    if (chatId && Array.isArray(links.chats) && links.chats.includes(chatId)) {
        return true;
    }
    // If no chat is open (Welcome / Home screen), match unbound sessions (no chat & no character links).
    if (!chatId && !charId) {
        return (!links.chats?.length) && (!links.characters?.length);
    }
    // Note: sessions linked strictly to a DIFFERENT chat of the same character remain
    // accessible in the centralized "Character" / "All" session filters without polluting
    // a brand-new blank RP chat's default bucket unless they have no chat link (character-wide session).
    if (Array.isArray(links.characters) && links.characters.length > 0 && (!links.chats || links.chats.length === 0)) {
        if (charId && links.characters.includes(charId)) return true;
        if (charAvatars.some(av => links.characters.includes(av))) return true;
    }
    return false;
}

export function isContextCurrent() {
    const { chatId, charId } = resolveCurrentContextIds();
    return chatId === _boundChatId && charId === _boundCharId;
}

const _chatBaseName = id => String(id || '').replace(/\.jsonl$/i, '');

/**
 * Sessions are linked to chats by name, so a renamed chat needs its sessions relinked.
 * Takes the payload of the host's CHAT_RENAMED event. Returns whether anything changed.
 */
export async function relinkRenamedChat({ oldFileName, newFileName, avatarId = null, groupId = null } = {}) {
    const from = _chatBaseName(oldFileName);
    // SillyTavern reports the name as typed; the server drops characters a file name cannot hold.
    const to = _chatBaseName(newFileName).replace(/[/?<>\\:*|"\x00-\x1f\x80-\x9f]/g, '');
    if (!from || !to || from === to) return false;

    await _ensureIndexLoaded();
    const isGroup = groupId !== null && groupId !== undefined;
    const records = _index.sessions.filter(rec => rec.links?.chats?.some(id => _chatBaseName(id) === from)
        // Different characters can have chats with the same name.
        && (isGroup || !avatarId || !rec.links.characters?.length || rec.links.characters.includes(avatarId)));
    if (!records.length) return false;

    for (const rec of records) {
        const sess = await _loadFullSessionById(rec.id);
        const links = normalizeLinks({ ...rec.links, chats: rec.links.chats.map(id => _chatBaseName(id) === from ? to : id) });
        rec.links = links;
        if (sess) {
            sess.links = links;
            await persistSession(sess);
        }
    }
    await _persistIndex();
    _boundChatId = null; // the chat already reloaded under its new name, before its sessions were linked
    return true;
}

export async function syncContextBucket({ forceReset = false, getSettingsFn = null, saveSettingsFn = null } = {}) {
    const gen = ++_initGeneration;
    const ctx = SillyTavern.getContext();
    const ctxIds = resolveCurrentContextIds();
    const { charId, chatId, chatMeta } = ctxIds;
    const superseded = () => gen !== _initGeneration || (chatMeta && SillyTavern.getContext().chatMetadata !== chatMeta);

    // Same-context re-entrant CHAT_CHANGED check (keeps unsaved in-memory edits intact).
    if (!forceReset && _indexLoaded && chatId === _boundChatId && charId === _boundCharId && chatMeta === _boundChatMeta) {
        _dbgAdd('STORAGE_SAME_CONTEXT_SKIP', { chatId, charId });
        return;
    }

    // Check if the currently active session is PINNED before flushing/switching.
    const currentActive = _activeViewBucket.sessions.find(s => s.id === _activeViewBucket.activeSessionId) || null;
    const keepPinnedSession = !forceReset && currentActive && currentActive.isPinned;

    await flushAllPendingSaves();
    if (superseded()) return;

    await _ensureIndexLoaded();
    if (superseded()) return;

    if (forceReset) {
        // Delete all sessions linked to this current context (or currently in _activeViewBucket).
        const idsToRemove = new Set(_activeViewBucket.sessions.map(s => s.id));
        for (const rec of _index.sessions) {
            if (_recordMatchesContext(rec, ctxIds)) idsToRemove.add(rec.id);
        }
        for (const id of idsToRemove) {
            const rec = _index.sessions.find(s => s.id === id);
            if (rec?.fileId) {
                const q = _saveQueue.get(rec.fileId);
                if (q) { clearTimeout(q.timer); _saveQueue.delete(rec.fileId); }
                await deleteUserJsonFile(rec.fileId);
            }
            _loadedSessions.delete(id);
        }
        _index.sessions = _index.sessions.filter(s => !idsToRemove.has(s.id));
        if (idsToRemove.has(_index.lastActiveSessionId)) _index.lastActiveSessionId = null;
        await _persistIndex(true);

        if (chatMeta?.st_copilot) {
            if (chatMeta.st_copilot.file_id) await deleteUserJsonFile(chatMeta.st_copilot.file_id);
            delete chatMeta.st_copilot;
            await _persistChatMetadata(ctx);
        }

        _boundChatId = chatId;
        _boundCharId = charId;
        _boundChatMeta = chatMeta;
        _activeViewBucket = { activeSessionId: null, sessions: [] };
        _dbgAdd('SESSION_FORCE_RESET_V5', { charId, chatId, removed: idsToRemove.size });
        return;
    }

    // Perform lazy non-destructive v4 -> v5 migration if this chat still carries v4 metadata.
    await _migrateLegacyForCurrentContext(ctx, ctxIds, getSettingsFn, saveSettingsFn, superseded);
    if (superseded()) return;

    // Gather matching index entries for the current context.
    const matchingRecords = _index.sessions
        .filter(rec => _recordMatchesContext(rec, ctxIds))
        .sort((a, b) => (a.created || 0) - (b.created || 0));

    const loadedList = [];
    for (const rec of matchingRecords) {
        const full = await _loadFullSessionById(rec.id);
        if (superseded()) return;
        if (full && full !== false) {
            loadedList.push(full);
        } else if (full === false && typeof toastr !== 'undefined') {
            _dbgAdd('STORAGE_V5_CORRUPT_SESSION', { id: rec.id, fileId: rec.fileId });
            toastr.error(`Copilot session "${rec.name}" could not be parsed; its file was left on disk for recovery.`, EXT_DISPLAY);
        }
    }

    // If a session was pinned across the chat switch, keep it in the active view and keep it active!
    if (keepPinnedSession) {
        if (!loadedList.some(s => s.id === currentActive.id)) {
            loadedList.unshift(currentActive);
        }
        _boundChatId = chatId;
        _boundCharId = charId;
        _boundChatMeta = chatMeta;
        _activeViewBucket = {
            activeSessionId: currentActive.id,
            sessions: loadedList,
        };
        _dbgAdd('STORAGE_PINNED_SESSION_KEPT', { sessionId: currentActive.id, chatId, charId });
        return;
    }

    // Clean up any temporary session that was left behind in the previous view bucket.
    if (currentActive && currentActive.isTemporary) {
        await deleteSessionById(currentActive.id);
        if (superseded()) return;
    }

    let nextActiveId = null;
    if (loadedList.length > 0) {
        const preferred = loadedList.find(s => s.id === _index.lastActiveSessionId);
        nextActiveId = preferred ? preferred.id : loadedList[loadedList.length - 1].id;
    }

    _boundChatId = chatId;
    _boundCharId = charId;
    _boundChatMeta = chatMeta;
    _activeViewBucket = {
        activeSessionId: nextActiveId,
        sessions: loadedList,
    };
    _dbgAdd('STORAGE_V5_CONTEXT_READY', { charId, chatId, count: loadedList.length, activeSessionId: nextActiveId });
}

// ─── Public Bucket & Centralized Session Operations ──────────────────────────

export function getActiveViewBucket() {
    return _activeViewBucket;
}

export function getSessionIndex() {
    return _index;
}

export function autoLinkSessionToCurrentContext(sess) {
    if (!sess) return;
    const { charId, charAvatars, chatId } = resolveCurrentContextIds();
    const chars = charAvatars.length ? charAvatars : (charId && charId !== 'global' ? [charId] : []);
    sess.links = normalizeLinks({
        characters: [...(sess.links?.characters || []), ...chars],
        lorebooks: sess.links?.lorebooks || [],
        chats: [...(sess.links?.chats || []), ...(chatId ? [chatId] : [])],
        personas: sess.links?.personas || [],
    });
}

export function createCentralSession(name, isTemporary = false, explicit = true) {
    const id = _genId('sess');
    const sess = _normalizeFullSession({
        id,
        fileId: _newSessionFileId(id),
        name: name || `Session ${_activeViewBucket.sessions.length + 1}`,
        created: Date.now(),
        updatedAt: Date.now(),
        messages: [],
        isTemporary: !!isTemporary,
        isPinned: false,
    });
    if (explicit) sess._explicit = true;
    autoLinkSessionToCurrentContext(sess);

    if (explicit) {
        const prev = _activeViewBucket.sessions.find(s => s.id === _activeViewBucket.activeSessionId);
        if (prev && prev.isTemporary) {
            deleteSessionById(prev.id);
        }
    }

    _activeViewBucket.sessions.push(sess);
    _activeViewBucket.activeSessionId = sess.id;
    _loadedSessions.set(sess.id, sess);

    if (explicit) {
        persistSession(sess, false);
    }
    return sess;
}

export function commitActiveSessionChanges(force = false) {
    const active = _activeViewBucket.sessions.find(s => s.id === _activeViewBucket.activeSessionId);
    const promises = [];
    if (active && isSessionMeaningful(active)) {
        // Ensure lazy draft gets linked to current context on its very first meaningful write if still unlinked.
        if (!active.links?.chats?.length && !active.links?.characters?.length) {
            autoLinkSessionToCurrentContext(active);
        }
        promises.push(persistSession(active, force));
    }
    // Also persist any other modified meaningful sessions in the view bucket.
    for (const s of _activeViewBucket.sessions) {
        if (s.id !== active?.id && isSessionMeaningful(s)) {
            promises.push(persistSession(s, force));
        }
    }
    if (!promises.length) return Promise.resolve(false);
    return Promise.all(promises).then(arr => arr.every(Boolean));
}

export async function loadAndActivateSession(sessionId) {
    await _ensureIndexLoaded();
    let target = _activeViewBucket.sessions.find(s => s.id === sessionId) || await _loadFullSessionById(sessionId);
    if (!target || target === false) return null;

    const prev = _activeViewBucket.sessions.find(s => s.id === _activeViewBucket.activeSessionId);
    if (prev && prev.isTemporary && prev.id !== sessionId) {
        await deleteSessionById(prev.id);
    }

    if (!_activeViewBucket.sessions.some(s => s.id === target.id)) {
        _activeViewBucket.sessions.push(target);
    }
    _activeViewBucket.activeSessionId = target.id;
    _index.lastActiveSessionId = target.id;
    if (isSessionMeaningful(target)) {
        await _persistIndex(false);
    }
    _dbgAdd('SESSION_ACTIVATED_V5', { id: target.id, isPinned: target.isPinned });
    return target;
}

export function deleteSessionSync(sessionId) {
    if (!sessionId) return { nextSession: null, cleanupPromise: Promise.resolve() };
    const rec = _index.sessions.find(s => s.id === sessionId);
    const inBucket = _activeViewBucket.sessions.find(s => s.id === sessionId);
    const fileId = rec?.fileId || inBucket?.fileId || null;

    _activeViewBucket.sessions = _activeViewBucket.sessions.filter(s => s.id !== sessionId);
    _index.sessions = _index.sessions.filter(s => s.id !== sessionId);
    _loadedSessions.delete(sessionId);

    if (_activeViewBucket.activeSessionId === sessionId) {
        _activeViewBucket.activeSessionId = _activeViewBucket.sessions.length
            ? _activeViewBucket.sessions[_activeViewBucket.sessions.length - 1].id
            : null;
    }
    if (_index.lastActiveSessionId === sessionId) {
        _index.lastActiveSessionId = _activeViewBucket.activeSessionId;
    }

    const cleanupPromise = (async () => {
        if (fileId) {
            const queued = _saveQueue.get(fileId);
            if (queued) { clearTimeout(queued.timer); _saveQueue.delete(fileId); }
            await deleteUserJsonFile(fileId);
        }
        await _persistIndex(true);
    })();
    _dbgAdd('SESSION_DELETED_V5', { id: sessionId });
    const nextSession = _activeViewBucket.sessions.find(s => s.id === _activeViewBucket.activeSessionId) || null;
    return { nextSession, cleanupPromise };
}

export async function deleteSessionById(sessionId) {
    const { nextSession, cleanupPromise } = deleteSessionSync(sessionId);
    await cleanupPromise;
    return nextSession;
}

export function renameSessionById(sessionId, newName) {
    const trimmed = String(newName || '').trim();
    if (!trimmed) return false;
    const full = _loadedSessions.get(sessionId) || _activeViewBucket.sessions.find(s => s.id === sessionId);
    const rec = _index.sessions.find(s => s.id === sessionId);
    if (full) {
        full.name = trimmed;
        full._explicit = true;
        persistSession(full, false);
        return true;
    }
    if (rec) {
        rec.name = trimmed;
        rec.updatedAt = Date.now();
        _persistIndex(false);
        return true;
    }
    return false;
}

export function setSessionPinned(sessionId, pinned) {
    const full = _loadedSessions.get(sessionId) || _activeViewBucket.sessions.find(s => s.id === sessionId);
    const rec = _index.sessions.find(s => s.id === sessionId);
    const nextVal = !!pinned;
    if (full) {
        full.isPinned = nextVal;
        if (nextVal) full._explicit = true;
        persistSession(full, false);
    } else if (rec) {
        rec.isPinned = nextVal;
        rec.updatedAt = Date.now();
        _persistIndex(false);
    }
    return nextVal;
}

export function isActiveSessionPinned() {
    const active = _activeViewBucket.sessions.find(s => s.id === _activeViewBucket.activeSessionId);
    return !!(active && active.isPinned);
}

export function linkEntityToSession(session, type, id) {
    if (!session || !id) return false;
    const cleanId = String(id).trim();
    if (!cleanId) return false;
    session.links = normalizeLinks(session.links);
    const map = {
        character: 'characters',
        characters: 'characters',
        lorebook: 'lorebooks',
        lorebooks: 'lorebooks',
        chat: 'chats',
        chats: 'chats',
        persona: 'personas',
        personas: 'personas',
    };
    const key = map[type];
    if (!key) return false;
    if (!session.links[key].includes(cleanId)) {
        session.links[key].push(cleanId);
        if (isSessionMeaningful(session)) persistSession(session, false);
        return true;
    }
    return false;
}

export function unlinkEntityFromSession(session, type, id) {
    if (!session || !id || !session.links) return false;
    const cleanId = String(id).trim();
    const map = {
        character: 'characters', characters: 'characters',
        lorebook: 'lorebooks', lorebooks: 'lorebooks',
        chat: 'chats', chats: 'chats',
        persona: 'personas', personas: 'personas',
    };
    const key = map[type];
    if (!key || !Array.isArray(session.links[key])) return false;
    const before = session.links[key].length;
    session.links[key] = session.links[key].filter(x => x !== cleanId);
    if (session.links[key].length !== before) {
        if (isSessionMeaningful(session)) persistSession(session, false);
        return true;
    }
    return false;
}

export function listCentralSessions({ filter = 'all', query = '', charId = null, lorebook = null } = {}) {
    const ctxIds = resolveCurrentContextIds();
    const effCharId = charId ?? ctxIds.charId;
    const effAvatars = charId ? [charId] : ctxIds.charAvatars;
    const lq = String(query || '').trim().toLowerCase();

    // Include both persisted index records and any unsaved explicit/active view sessions.
    const mergedMap = new Map();
    for (const rec of _index.sessions) {
        mergedMap.set(rec.id, { ...rec, links: normalizeLinks(rec.links) });
    }
    for (const s of _activeViewBucket.sessions) {
        if (isSessionMeaningful(s) || s.id === _activeViewBucket.activeSessionId) {
            mergedMap.set(s.id, {
                id: s.id,
                fileId: s.fileId || null,
                name: s.name || 'Session',
                created: s.created || Date.now(),
                updatedAt: s.updatedAt || s.created || Date.now(),
                messageCount: Array.isArray(s.messages) ? s.messages.length : 0,
                isTemporary: !!s.isTemporary,
                isPinned: !!s.isPinned,
                links: normalizeLinks(s.links),
            });
        }
    }

    let list = Array.from(mergedMap.values());

    if (filter === 'pinned') {
        list = list.filter(rec => rec.isPinned);
    } else if (filter === 'current') {
        list = list.filter(rec => {
            if (rec.id === _activeViewBucket.activeSessionId) return true;
            if (rec.isPinned) return true;
            if (ctxIds.chatId && rec.links.chats.includes(ctxIds.chatId)) return true;
            if (effCharId && rec.links.characters.includes(effCharId)) return true;
            if (effAvatars.some(av => rec.links.characters.includes(av))) return true;
            if (!ctxIds.chatId && !effCharId && !rec.links.chats.length && !rec.links.characters.length) return true;
            return false;
        });
    } else if (filter === 'character' && effCharId) {
        list = list.filter(rec =>
            rec.links.characters.includes(effCharId)
            || effAvatars.some(av => rec.links.characters.includes(av))
        );
    } else if (filter === 'lorebook' && lorebook) {
        list = list.filter(rec => rec.links.lorebooks.includes(lorebook));
    }

    if (lq) {
        list = list.filter(rec => {
            const hay = [
                rec.name,
                ...rec.links.characters,
                ...rec.links.lorebooks,
                ...rec.links.chats,
            ].join(' ').toLowerCase();
            return hay.includes(lq);
        });
    }

    return list.sort((a, b) => {
        if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
        return (b.updatedAt || b.created || 0) - (a.updatedAt || a.created || 0);
    });
}

export async function clearAllCentralSessions() {
    await _ensureIndexLoaded();
    for (const [fileId, item] of _saveQueue.entries()) {
        clearTimeout(item.timer);
        _saveQueue.delete(fileId);
    }
    const deletions = _index.sessions
        .filter(rec => rec.fileId)
        .map(rec => deleteUserJsonFile(rec.fileId));
    await Promise.all(deletions);

    _index.sessions = [];
    _index.lastActiveSessionId = null;
    _loadedSessions.clear();
    _activeViewBucket = { activeSessionId: null, sessions: [] };
    await _persistIndex(true);

    const ctx = SillyTavern.getContext();
    if (ctx?.chatMetadata?.st_copilot) {
        delete ctx.chatMetadata.st_copilot;
        await _persistChatMetadata(ctx);
    }
}

export function resetSessionStoreForTests() {
    for (const [, item] of _saveQueue.entries()) clearTimeout(item.timer);
    _saveQueue.clear();
    _indexLoaded = false;
    _indexPersistedOnDisk = false;
    _index = { _version: 5, updatedAt: 0, lastActiveSessionId: null, sessions: [] };
    _loadedSessions.clear();
    _activeViewBucket = { activeSessionId: null, sessions: [] };
    _boundChatId = null;
    _boundCharId = null;
    _boundChatMeta = null;
    _initGeneration = 0;
}
