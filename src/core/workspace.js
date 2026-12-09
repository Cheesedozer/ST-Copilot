// Multi-Entity Session Workspace & Two-Tier Context Engine (v3.0).
// Manages the Working Set of Characters, Lorebooks, Lorebook Entries, and Personas
// attached to a Copilot session, supporting:
//   - Tier 1 ('full'): Full fields/entries injected directly into context
//   - Tier 2 ('index'): Compact ~40-token manifest line + on-demand tool retrieval
//   - 'muted': Retained in workspace pills without token cost
// Also provides @mention candidate discovery and per-category Token Budget Breakdown.

import { EMBEDDED_BOOK_KEY } from '../constants.js';
import { getSettings, getActiveSession, linkEntityToSession, unlinkEntityFromSession, saveSessionsToMetadata } from '../session.js';
import { getAllCharacters, getWorldNames, getActivePersonaId, getHostWorldInfoModule, getHostUtilsModule } from './st-bridge.js';
import { escHtml } from '../utils/util-dom.js';
import { getTagsForCharacter, getUserPersona } from '../utils/util-st.js';
import {
    getActiveCharacterEntities,
    isCharacterExcluded,
    buildSingleCharacterBlockForEntity,
    getCharFieldValue,
} from '../features/feature-character-engine.js';
import {
    getActiveLorebookNames,
    fetchWorldInfoBook,
    wiEntriesToArray,
    isEntryOutlet,
    getDisplayName,
} from '../features/feature-lorebook-engine.js';
import { listPersonas, getPersona } from '../features/persona-engine.js';

export function ensureSessionWorkspace(session) {
    if (!session) return { items: [] };
    if (!session.workspace || typeof session.workspace !== 'object') {
        session.workspace = { items: [] };
    }
    if (!Array.isArray(session.workspace.items)) {
        session.workspace.items = [];
    }
    return session.workspace;
}

export function workspaceItemKey(type, id) {
    return `${type}:${String(id || '').trim()}`;
}

export function getCharacterBoundLorebooks(char) {
    if (!char) return { primary: null, extra: [] };
    const ctx = SillyTavern.getContext();
    const ST_WorldInfo = getHostWorldInfoModule();
    const ST_Utils = getHostUtilsModule();
    const primary = char.data?.extensions?.world || char.world || null;

    let fileName = String(char.avatar || '').replace(/\.png$/i, '');
    const chIdx = (ctx.characters || []).findIndex(c => c?.avatar === char.avatar);
    if (chIdx >= 0 && ST_Utils && typeof ST_Utils.getCharaFilename === 'function') {
        try { fileName = ST_Utils.getCharaFilename(chIdx); } catch (_) {}
    }

    const charLoreList = ST_WorldInfo?.world_info?.charLore
        || (typeof window !== 'undefined' ? window.world_info?.charLore : null)
        || ctx.world_info?.charLore
        || [];

    let extra = [];
    if (Array.isArray(charLoreList)) {
        const match = charLoreList.find(e => e && (e.name === fileName || e.name === char.avatar));
        if (Array.isArray(match?.extraBooks)) extra = [...match.extraBooks];
    }
    return { primary: primary || null, extra };
}

/**
 * Attach or update an entity in the session's workspace and link it in the central v5 index.
 */
export function attachWorkspaceItem(session, { type, id, mode = 'index', label = '', meta = {}, autoLinked = false } = {}) {
    if (!session || !type || !id) return null;
    const cleanId = String(id).trim();
    if (!cleanId) return null;

    const ws = ensureSessionWorkspace(session);
    const key = workspaceItemKey(type, cleanId);
    const validMode = ['full', 'index', 'muted'].includes(mode) ? mode : 'index';
    let existing = ws.items.find(it => workspaceItemKey(it.type, it.id) === key);

    if (existing) {
        existing.mode = validMode;
        if (!autoLinked) existing.autoLinked = false;
        if (label) existing.label = label;
        if (meta && Object.keys(meta).length) existing.meta = { ...(existing.meta || {}), ...meta };
    } else {
        existing = {
            type,
            id: cleanId,
            mode: validMode,
            label: label || cleanId,
            autoLinked: !!autoLinked,
            meta: meta || {},
        };
        ws.items.push(existing);
    }

    if (!autoLinked) {
        session._explicit = true;
        if (type === 'character') linkEntityToSession(session, 'character', cleanId);
        else if (type === 'lorebook') linkEntityToSession(session, 'lorebook', cleanId);
        else if (type === 'lorebook_entry' && meta?.bookName) linkEntityToSession(session, 'lorebook', meta.bookName);
        else if (type === 'persona') linkEntityToSession(session, 'persona', cleanId);
        saveSessionsToMetadata();
    }
    return existing;
}

export function attachToWorkspace(item) {
    const session = getActiveSession(true);
    return attachWorkspaceItem(session, item);
}

export function setWorkspaceItemMode(session, type, id, mode) {
    if (!session || !type || !id) return false;
    const validMode = ['full', 'index', 'muted'].includes(mode) ? mode : 'index';
    const ws = ensureSessionWorkspace(session);
    const key = workspaceItemKey(type, id);
    const found = ws.items.find(it => workspaceItemKey(it.type, it.id) === key);
    if (found) {
        found.mode = validMode;
        found.autoLinked = false;
        session._explicit = true;
        saveSessionsToMetadata();
        return true;
    }
    // Allows overriding an auto-active character or lorebook into index/muted/full mode.
    attachWorkspaceItem(session, { type, id, mode: validMode, autoLinked: false });
    return true;
}

export function cycleWorkspaceItemMode(session, type, id) {
    const items = getEffectiveWorkspaceItems(session);
    const key = workspaceItemKey(type, id);
    const cur = items.find(it => workspaceItemKey(it.type, it.id) === key);
    const order = ['full', 'index', 'muted'];
    const next = order[(order.indexOf(cur?.mode || 'index') + 1) % order.length];
    setWorkspaceItemMode(session, type, id, next);
    return next;
}

export function removeWorkspaceItem(session, type, id) {
    if (!session || !type || !id) return false;
    const ws = ensureSessionWorkspace(session);
    const key = workspaceItemKey(type, id);
    const before = ws.items.length;
    ws.items = ws.items.filter(it => workspaceItemKey(it.type, it.id) !== key);
    if (ws.items.length !== before) {
        if (type === 'character') unlinkEntityFromSession(session, 'character', id);
        else if (type === 'lorebook') unlinkEntityFromSession(session, 'lorebook', id);
        else if (type === 'persona') unlinkEntityFromSession(session, 'persona', id);
        saveSessionsToMetadata();
        return true;
    }
    return false;
}

export const detachWorkspaceItem = removeWorkspaceItem;

/**
 * Compute the merged Working Set for the current session:
 * - Active chat character(s) default to 'full' (unless excluded or overridden in session.workspace)
 * - Active chat lorebooks default to 'auto' (handled by keyword scan + listed as active) unless overridden
 * - Explicitly attached characters/lorebooks/entries/personas default to 'index' (two-tier context!)
 */
export function getEffectiveWorkspaceItems(session = null, settings = null) {
    const s = settings || getSettings();
    const sess = session || getActiveSession(false);
    const ws = sess ? ensureSessionWorkspace(sess) : { items: [] };
    const explicitMap = new Map(ws.items.map(it => [workspaceItemKey(it.type, it.id), it]));

    const allChars = getAllCharacters();
    const activeEntities = getActiveCharacterEntities();
    const activeBooks = getActiveLorebookNames();
    const out = [];
    const seen = new Set();

    // 1. Active chat characters
    for (const ent of activeEntities) {
        const key = workspaceItemKey('character', ent.id);
        seen.add(key);
        const explicit = explicitMap.get(key);
        const defaultMode = isCharacterExcluded(s, ent.id) ? 'muted' : 'full';
        out.push({
            type: 'character',
            id: ent.id,
            label: ent.name || ent.id,
            char: ent.char,
            mode: explicit ? explicit.mode : defaultMode,
            isActiveChatEntity: true,
            isExplicit: !!explicit && !explicit.autoLinked,
            meta: explicit?.meta || {},
        });
    }

    // 2. Active chat lorebooks
    for (const bookName of activeBooks) {
        const key = workspaceItemKey('lorebook', bookName);
        seen.add(key);
        const explicit = explicitMap.get(key);
        const excluded = (s.lorebookExcludedBooks || []).includes(bookName);
        // Active books use keyword-driven injection by default ('index' = keyword-triggered + summarized; 'full' = force all enabled entries)
        out.push({
            type: 'lorebook',
            id: bookName,
            label: getDisplayName(bookName),
            mode: explicit ? explicit.mode : (excluded ? 'muted' : 'index'),
            isActiveChatEntity: true,
            isExplicit: !!explicit && !explicit.autoLinked,
            meta: explicit?.meta || {},
        });
    }

    // 3. Explicit workspace attachments (non-active canon characters, extra lorebooks, specific entries, extra personas)
    for (const it of ws.items) {
        const key = workspaceItemKey(it.type, it.id);
        if (seen.has(key)) continue;
        seen.add(key);

        if (it.type === 'character') {
            const charObj = allChars.find(c => c && (c.avatar === it.id || c.name === it.id));
            if (!charObj) continue;
            out.push({
                type: 'character',
                id: charObj.avatar,
                label: charObj.name || charObj.avatar,
                char: charObj,
                mode: it.mode || 'index',
                isActiveChatEntity: false,
                isExplicit: true,
                meta: it.meta || {},
            });
        } else if (it.type === 'lorebook') {
            out.push({
                type: 'lorebook',
                id: it.id,
                label: it.label || getDisplayName(it.id),
                mode: it.mode || 'index',
                isActiveChatEntity: false,
                isExplicit: true,
                meta: it.meta || {},
            });
        } else if (it.type === 'lorebook_entry') {
            out.push({
                type: 'lorebook_entry',
                id: it.id,
                label: it.label || it.id,
                mode: it.mode || 'full',
                isActiveChatEntity: false,
                isExplicit: true,
                meta: it.meta || {},
            });
        } else if (it.type === 'persona') {
            out.push({
                type: 'persona',
                id: it.id,
                label: it.label || it.id,
                mode: it.mode || 'index',
                isActiveChatEntity: it.id === getActivePersonaId(),
                isExplicit: true,
                meta: it.meta || {},
            });
        }
    }

    return out;
}

/**
 * Returns all characters currently in scope for the session (non-muted workspace characters).
 */
export function getWorkspaceCharacterEntities(session = null, settings = null, { includeMuted = false } = {}) {
    const items = getEffectiveWorkspaceItems(session, settings);
    return items
        .filter(it => it.type === 'character' && it.char && (includeMuted || it.mode !== 'muted'))
        .map(it => ({
            id: it.char.avatar,
            name: it.char.name,
            avatar: it.char.avatar,
            char: it.char,
            mode: it.mode,
            isActiveChatEntity: it.isActiveChatEntity,
            isPersona: false,
        }));
}

/**
 * Returns all lorebook names currently in scope for the session (active + workspace-attached).
 */
export function getWorkspaceLorebookNames(session = null, settings = null, { includeMuted = false } = {}) {
    const items = getEffectiveWorkspaceItems(session, settings);
    return items
        .filter(it => it.type === 'lorebook' && (includeMuted || it.mode !== 'muted'))
        .map(it => it.id);
}

/**
 * Build Tier-1 ('full') character XML blocks + Tier-2 ('index') compact manifest across
 * all workspace entities (characters, lorebooks, pinned lorebook entries, extra personas).
 */
export async function buildWorkspaceContextBlocks(session, settings) {
    const items = getEffectiveWorkspaceItems(session, settings);
    const fullCharBlocks = [];
    const indexLines = [];
    const pinnedEntryBlocks = [];
    const extraPersonaBlocks = [];

    for (const it of items) {
        if (it.mode === 'muted') continue;

        if (it.type === 'character' && it.char) {
            if (it.mode === 'full') {
                const block = buildSingleCharacterBlockForEntity(settings, { id: it.char.avatar, char: it.char });
                if (block) fullCharBlocks.push(block);
            } else if (it.mode === 'index') {
                const d = it.char.data || {};
                const tags = getTagsForCharacter(it.char);
                const descLen = String(d.description || it.char.description || '').length;
                const persLen = String(d.personality || it.char.personality || '').length;
                const scenLen = String(d.scenario || it.char.scenario || '').length;
                const agCount = Array.isArray(d.alternate_greetings) ? d.alternate_greetings.length : 0;
                const { primary, extra } = getCharacterBoundLorebooks(it.char);
                const booksNote = [primary ? `primary="${primary}"` : '', extra.length ? `extra=[${extra.join(', ')}]` : ''].filter(Boolean).join(', ');
                indexLines.push(
                    `- [Character: "${it.char.name}"] avatar="${it.char.avatar}"`
                    + (tags.length ? ` | tags: ${tags.slice(0, 8).join(', ')}` : '')
                    + ` | sizes: desc=${descLen}ch, pers=${persLen}ch, scen=${scenLen}ch, alt_greetings=${agCount}`
                    + (booksNote ? ` | lorebooks: ${booksNote}` : '')
                    + ` → Call \`get_card_fields\` with character="${it.char.name}" to read exact text before editing.`
                );
            }
        } else if (it.type === 'lorebook') {
            const data = await fetchWorldInfoBook(it.id).catch(() => null);
            const entries = data ? wiEntriesToArray(data) : [];
            if (it.mode === 'full' && !it.isActiveChatEntity) {
                // Force-inject all enabled non-outlet entries of an explicitly 'full'-pinned inactive book
                const enabledEntries = entries.filter(e => !e.disable && !isEntryOutlet(e));
                if (enabledEntries.length) {
                    const body = enabledEntries.map(e => {
                        const kw = Array.isArray(e.key) && e.key.length ? ` triggers="${escHtml(e.key.join(', '))}"` : '';
                        return `  <entry uid="${e.uid}" name="${escHtml(e.comment || `Entry #${e.uid}`)}"${kw}>\n${e.content || ''}\n  </entry>`;
                    }).join('\n');
                    pinnedEntryBlocks.push(`<workspace_lorebook name="${escHtml(it.id)}" mode="full">\n${body}\n</workspace_lorebook>`);
                }
            } else if (it.mode === 'index' && !it.isActiveChatEntity) {
                let enabledCount = 0, constantCount = 0, outletCount = 0;
                for (const e of entries) {
                    if (!e.disable) enabledCount++;
                    if (e.constant && !e.disable) constantCount++;
                    if (isEntryOutlet(e)) outletCount++;
                }
                indexLines.push(
                    `- [Lorebook: "${it.id}"] ${entries.length} entries (${enabledCount} enabled, ${constantCount} constant, ${outletCount} outlets)`
                    + ` → Call \`list_lorebook_entries\` or \`search_lorebook_entries\` with book_name="${it.id}" to inspect entries.`
                );
            }
        } else if (it.type === 'lorebook_entry') {
            const bookName = it.meta?.bookName || String(it.id).split('::')[0];
            const uid = it.meta?.uid ?? String(it.id).split('::')[1];
            if (bookName && uid !== undefined) {
                const data = await fetchWorldInfoBook(bookName).catch(() => null);
                const entries = data ? wiEntriesToArray(data) : [];
                const entry = entries.find(e => String(e.uid) === String(uid));
                if (entry) {
                    const kw = Array.isArray(entry.key) ? entry.key.join(', ') : '';
                    pinnedEntryBlocks.push(
                        `<referenced_lorebook_entry book="${escHtml(bookName)}" uid="${entry.uid}" name="${escHtml(entry.comment || '')}" triggers="${escHtml(kw)}">\n${entry.content || ''}\n</referenced_lorebook_entry>`
                    );
                }
            }
        } else if (it.type === 'persona' && !it.isActiveChatEntity) {
            const p = getPersona(it.id);
            if (p && !p.error) {
                if (it.mode === 'full') {
                    extraPersonaBlocks.push(`<workspace_persona name="${escHtml(p.name)}" avatar="${escHtml(p.avatarId)}">\n${p.description || ''}\n</workspace_persona>`);
                } else {
                    indexLines.push(
                        `- [Persona: "${p.name}"] avatar="${p.avatarId}" (${String(p.description || '').length} chars)`
                        + ` → Call \`get_persona\` with persona="${p.avatarId}" to read full description.`
                    );
                }
            }
        }
    }

    const charactersXml = fullCharBlocks.length
        ? `<characters>\n${fullCharBlocks.join('\n\n')}\n</characters>`
        : '';

    const workspaceIndexXml = indexLines.length
        ? `\n\n<workspace_index>\nThe following additional canon entities are attached to this session in lightweight index mode to save tokens. Use your read/search tools to inspect their full text on demand, and you may target any of them in your proposed changes:\n${indexLines.join('\n')}\n</workspace_index>`
        : '';

    const extraLoreXml = pinnedEntryBlocks.length
        ? `\n\n${pinnedEntryBlocks.join('\n\n')}`
        : '';

    const extraPersonaXml = extraPersonaBlocks.length
        ? `\n\n${extraPersonaBlocks.join('\n\n')}`
        : '';

    return {
        charactersXml,
        workspaceIndexXml,
        extraLoreXml,
        extraPersonaXml,
    };
}

// ─── @Mention Discovery & Inline Parsing ─────────────────────────────────────

export async function getAtMentionCandidates(query = '') {
    const lq = String(query || '').trim().toLowerCase();
    const candidates = [];

    // 1. Characters
    for (const c of getAllCharacters()) {
        if (!c || !c.avatar) continue;
        const tags = getTagsForCharacter(c);
        const hay = `${c.name || ''} ${c.avatar} ${tags.join(' ')}`.toLowerCase();
        if (!lq || hay.includes(lq)) {
            candidates.push({
                type: 'character',
                id: c.avatar,
                label: c.name || c.avatar,
                subtitle: tags.slice(0, 4).join(', ') || c.avatar,
                icon: '🎭',
            });
        }
    }

    // 2. Lorebooks (all installed + active)
    const allBookNames = new Set([...getWorldNames(), ...getActiveLorebookNames()]);
    for (const bookName of allBookNames) {
        if (!bookName || bookName === EMBEDDED_BOOK_KEY) continue;
        const disp = getDisplayName(bookName);
        if (!lq || disp.toLowerCase().includes(lq) || bookName.toLowerCase().includes(lq)) {
            candidates.push({
                type: 'lorebook',
                id: bookName,
                label: disp,
                subtitle: 'Lorebook',
                icon: '📚',
            });
        }
    }

    // 3. Specific Lorebook Entries (when user types a slash like "Eldoria/Guard" or >=2 chars matching loaded/active books)
    if (lq.length >= 2) {
        const slashIdx = lq.indexOf('/');
        const bookFilter = slashIdx > 0 ? lq.slice(0, slashIdx).trim() : '';
        const entryFilter = slashIdx > 0 ? lq.slice(slashIdx + 1).trim() : lq;
        const booksToScan = [...allBookNames]
            .filter(b => b && b !== EMBEDDED_BOOK_KEY && (!bookFilter || b.toLowerCase().includes(bookFilter)))
            .slice(0, 6);

        for (const bName of booksToScan) {
            const data = await fetchWorldInfoBook(bName).catch(() => null);
            if (!data) continue;
            for (const e of wiEntriesToArray(data)) {
                const eName = e.comment || `Entry #${e.uid}`;
                const keys = Array.isArray(e.key) ? e.key.join(', ') : '';
                if (!entryFilter || eName.toLowerCase().includes(entryFilter) || keys.toLowerCase().includes(entryFilter)) {
                    candidates.push({
                        type: 'lorebook_entry',
                        id: `${bName}::${e.uid}`,
                        label: `${bName} / ${eName}`,
                        subtitle: keys ? `Keys: ${keys.slice(0, 40)}` : `UID #${e.uid}`,
                        icon: '📄',
                        meta: { bookName: bName, uid: e.uid, entryName: eName },
                    });
                    if (candidates.length >= 45) break;
                }
            }
            if (candidates.length >= 45) break;
        }
    }

    // 4. Personas
    try {
        const pRes = listPersonas();
        for (const p of (pRes?.personas || [])) {
            if (!lq || String(p.name || '').toLowerCase().includes(lq) || String(p.avatarId || '').toLowerCase().includes(lq)) {
                candidates.push({
                    type: 'persona',
                    id: p.avatarId,
                    label: p.name || p.avatarId,
                    subtitle: p.isActive ? 'Active Persona' : 'Persona',
                    icon: '👤',
                });
            }
        }
    } catch (_) {}

    return candidates.slice(0, 40);
}

// ─── Interactive Token Budget Breakdown ──────────────────────────────────────

export async function calculateTokenBreakdown(session, settings, estimateTokensFn, { rpChatText = '', memoryText = '', systemBaseText = '', historyText = '', draftText = '' } = {}) {
    const est = typeof estimateTokensFn === 'function' ? estimateTokensFn : (async t => Math.ceil(String(t || '').length / 3.5));
    const items = getEffectiveWorkspaceItems(session, settings);

    const entityBreakdowns = [];
    let charTokens = 0;
    let lbTokens = 0;

    for (const it of items) {
        let tk = 0;
        if (it.mode === 'muted') {
            tk = 0;
        } else if (it.type === 'character' && it.char) {
            if (it.mode === 'full') {
                const blk = buildSingleCharacterBlockForEntity(settings, { id: it.char.avatar, char: it.char });
                tk = await est(blk);
            } else {
                tk = 42; // compact index manifest line
            }
            charTokens += tk;
        } else if (it.type === 'lorebook') {
            if (it.mode === 'full') {
                const data = await fetchWorldInfoBook(it.id).catch(() => null);
                const entries = data ? wiEntriesToArray(data).filter(e => !e.disable && !isEntryOutlet(e)) : [];
                const txt = entries.map(e => `${e.comment || ''}\n${e.content || ''}`).join('\n');
                tk = await est(txt);
            } else {
                tk = 36;
            }
            lbTokens += tk;
        } else if (it.type === 'lorebook_entry') {
            const bookName = it.meta?.bookName || String(it.id).split('::')[0];
            const uid = it.meta?.uid ?? String(it.id).split('::')[1];
            const data = bookName ? await fetchWorldInfoBook(bookName).catch(() => null) : null;
            const entry = data ? wiEntriesToArray(data).find(e => String(e.uid) === String(uid)) : null;
            tk = entry ? await est(entry.content || '') : 0;
            lbTokens += tk;
        } else if (it.type === 'persona') {
            const p = getPersona(it.id);
            tk = it.mode === 'full' ? await est(p?.description || '') : 28;
            charTokens += tk;
        }

        entityBreakdowns.push({
            type: it.type,
            id: it.id,
            label: it.label,
            mode: it.mode,
            isActiveChatEntity: it.isActiveChatEntity,
            meta: it.meta || {},
            tokens: tk,
        });
    }

    const [sysTk, rpTk, memTk, histTk, draftTk] = await Promise.all([
        est(systemBaseText),
        est(rpChatText),
        est(memoryText),
        est(historyText),
        draftText ? est(draftText) : Promise.resolve(0),
    ]);

    const total = sysTk + charTokens + lbTokens + rpTk + memTk + histTk + draftTk;

    return {
        categories: {
            system: sysTk,
            characters: charTokens,
            lorebooks: lbTokens,
            rpChat: rpTk,
            memories: memTk,
            history: histTk,
            draft: draftTk,
        },
        total,
        entities: entityBreakdowns,
    };
}
