import { EXT_DISPLAY, EMBEDDED_BOOK_KEY, DEFAULT_LB_MANAGE_PROMPT, LB_FORMAT_BLOCK } from '../constants.js';
import { getSettings, getActiveSession, expandMacros } from '../session.js';
import { _dbgAdd } from '../utils/util-debug.js';
import {
    getHostWorldInfoModule,
    getHostUtilsModule,
    createWorldInfoEntry as bridgeCreateWIEntry,
    createWorldInfoBook,
    deleteWorldInfoBook,
    bindLorebookToCharacter,
} from '../core/st-bridge.js';
import { createBackup, getBackup, registerUndoStepHandler } from '../core/backup.js';
import { _repairJSON, applySearchReplaceToField } from '../utils/util-text.js';

export const wiCache = {};
export const wiPromises = {}; 
export let lastActiveEntries = [];
export function clearLastActiveEntries() {
    lastActiveEntries = [];
}

const _bookLocks = new Map();
export async function withBookLock(bookName, fn) {
    const key = String(bookName || '__default__');
    const prev = _bookLocks.get(key) || Promise.resolve();
    let release;
    const next = new Promise(resolve => { release = resolve; });
    const tail = prev.then(() => next);
    _bookLocks.set(key, tail);
    await prev;
    try {
        return await fn();
    } finally {
        release();
        if (_bookLocks.get(key) === tail) _bookLocks.delete(key);
    }
}

export function isEntryOutlet(entry) {
    if (!entry || typeof entry !== 'object') return false;
    const outletField = (entry.outlet || entry.outlet_name || entry.outletName || entry.automation_id || entry.automationId || entry.extensions?.outlet_name || '').trim();
    const isOutletPos = String(entry.position).toLowerCase() === 'outlet' || String(entry.position) === '7';
    return isOutletPos || outletField !== '';
}

export function getEntryOutletName(entry) {
    if (!entry || typeof entry !== 'object') return '';
    const outletField = (entry.outlet || entry.outlet_name || entry.outletName || entry.automation_id || entry.automationId || entry.extensions?.outlet_name || '').trim();
    const isOutletPos = String(entry.position).toLowerCase() === 'outlet' || String(entry.position) === '7';
    return outletField || (isOutletPos ? (entry.group || '').trim() : '');
}

const POSITION_NAME_MAP = {
    before_char: 0, before: 0,
    after_char: 1, after: 1,
    before_an: 2, an_top: 2,
    after_an: 3, an_bottom: 3,
    at_depth: 4, depth: 4,
    before_em: 5, em_top: 5,
    after_em: 6, em_bottom: 6,
    outlet: 7,
};

export function normalizeLBPosition(pos) {
    if (pos === undefined || pos === null || pos === '') return undefined;
    if (typeof pos === 'number' && Number.isFinite(pos)) return pos;
    const str = String(pos).trim().toLowerCase();
    if (/^\d+$/.test(str)) return Number(str);
    return POSITION_NAME_MAP[str];
}

let _wiExternalListenerBound = false;
export function setupExternalWIChangeListener() {
    if (_wiExternalListenerBound) return;
    _wiExternalListenerBound = true;
    const ctx = SillyTavern.getContext();
    const es = ctx.eventSource || window.eventSource;
    const et = ctx.event_types || window.event_types || {};
    if (!es) return;
    es.on(et.WORLDINFO_UPDATED || 'worldinfo_updated', (name) => {
        if (name) delete wiCache[name];
    });
    es.on(et.WORLDINFO_SETTINGS_UPDATED || 'worldinfo_settings_updated', () => {
        for (const key of Object.keys(wiCache)) delete wiCache[key];
    });
}

export async function fetchWorldInfoBook(name) {
    if (name === EMBEDDED_BOOK_KEY) return getEmbeddedCharBook();
    
    if (wiCache[name] && Date.now() - (wiCache[name]._ts || 0) < 30000) return wiCache[name];
    if (wiPromises[name]) return wiPromises[name];

    const ctx = SillyTavern.getContext();
    
    wiPromises[name] = (async () => {
        try {
            let data = null;
            if (typeof ctx.loadWorldInfo === 'function') {
                data = await ctx.loadWorldInfo(name);
            } else {
                const res = await fetch('/api/worldinfo/get', {
                    method: 'POST',
                    headers: { ...ctx.getRequestHeaders(), 'Content-Type': 'application/json' },
                    body: JSON.stringify({ name }),
                });
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                data = await res.json();
            }
            if (!data) return null;
            data._ts = Date.now();
            wiCache[name] = data;
            return data;
        } catch (e) {
            _dbgAdd('LB_LOAD_FILE_FAILED', { bookName: name, error: e.message });
            console.error(`[${EXT_DISPLAY}] WI load failed for "${name}":`, e);
            return null;
        } finally {
            delete wiPromises[name];
        }
    })();

    return wiPromises[name];
}

export function getEmbeddedCharBook() {
    const ctx = SillyTavern.getContext();
    const char = ctx.characters?.[ctx.characterId];
    const book = char?.data?.character_book;
    if (!book?.entries?.length) return null;
    
    const data = { entries: {}, _embedded: true, _ts: Date.now() };

    (book.entries || []).forEach((e, idx) => {
        const uid = e.id ?? idx;
        const keys = Array.isArray(e.keys) ? e.keys : (e.key || []);
        const outlet = e.automation_id || e.automationId || e.extensions?.outlet_name || e.outletName || e.outlet_name || e.outlet || '';
        const isOutlet = Boolean(outlet); 
        const isForceConstant = e.selective === false; 

        data.entries[uid] = {
            uid,
            key: keys,
            keysecondary: [],
            content: e.content || '',
            comment: e.name || '',
            disable: false,
            selective: true,
            constant: !isOutlet && (e.constant === true || isForceConstant),
            position: isOutlet ? 7 : (e.position ?? 0),
            displayIndex: uid,
            automation_id: outlet,
            outletName: outlet,
            outlet: e.outlet || e.outlet_name || e.outletName || '',
            group: e.group || (isOutlet ? outlet : ''),
            role: null,
            extensions: { outlet_name: outlet },
            order: e.order ?? 100,
            probability: e.probability ?? 100,
            groupWeight: e.groupWeight ?? 100,
            depth: 4,
            useProbability: true,
            addMemo: true,
            groupOverride: false,
            sticky: 0,
            cooldown: 0,
            delay: 0,
            excludeRecursion: false,
            preventRecursion: false,
            delayUntilRecursion: false,
            ignoreBudget: false,
            vectorized: false,
            scanDepth: null,
            caseSensitive: null,
            matchWholeWords: null,
            useGroupScoring: null,
            matchPersonaDescription: false,
            matchCharacterDescription: false,
            matchCharacterPersonality: false,
            matchCharacterDepthPrompt: false,
            matchScenario: false,
            matchCreatorNotes: false
        };
    });

    return data;
}

export async function saveWorldInfoBook(name, data) {
    if (data._embedded) { toastr.warning('Cannot save embedded character books directly.', EXT_DISPLAY); return; }
    const ctx = SillyTavern.getContext();
    const payload = { ...data };
    delete payload._ts;
    try {
        if (typeof ctx.saveWorldInfo === 'function') {
            await ctx.saveWorldInfo(name, payload);
        } else {
            const res = await fetch('/api/worldinfo/edit', {
                method: 'POST',
                headers: { ...ctx.getRequestHeaders(), 'Content-Type': 'application/json' },
                body: JSON.stringify({ name, data: payload }),
            });
            if (!res.ok) {
                const errText = await res.text().catch(() => res.statusText);
                throw new Error(`HTTP ${res.status}: ${errText}`);
            }
        }
    } catch (e) {
        _dbgAdd('LB_SAVE_FILE_FAILED', { bookName: name, error: e.message });
        console.error(`[${EXT_DISPLAY}] saveWorldInfoBook failed for "${name}":`, e);
        throw e;
    }
    delete wiCache[name];
    
    try {
        if (typeof ctx.reloadWorldInfoEditor === 'function') {
            ctx.reloadWorldInfoEditor(name, true);
        }
    } catch (_) {}
}

export function getDisplayName(name) {
    if (name === EMBEDDED_BOOK_KEY) {
        const ctx = SillyTavern.getContext();
        const char = ctx.characters?.[ctx.characterId];
        return `[${char?.name || 'Character'} Book]`;
    }
    return name;
}

export function getActiveLorebookNames() {
    const ctx = SillyTavern.getContext();
    const ST_WorldInfo = getHostWorldInfoModule();
    const ST_Utils = getHostUtilsModule();
    const names = new Set();

    const globalBooks = ST_WorldInfo?.selected_world_info || (typeof window !== 'undefined' && window.selected_world_info) || ctx.worldInfoSettings?.globalSelect || [];
    if (Array.isArray(globalBooks)) {
        globalBooks.forEach(n => n && names.add(n));
    }

    const charId = ctx.characterId;
    const character = ctx.characters?.[charId];
    if (character) {
        const baseWorldName = character.data?.extensions?.world || character.world;
        if (baseWorldName && typeof baseWorldName === 'string') names.add(baseWorldName);

        let fileName = character.avatar;
        if (ST_Utils && typeof ST_Utils.getCharaFilename === 'function') {
            fileName = ST_Utils.getCharaFilename(charId);
        }
        const charLoreList = ST_WorldInfo?.world_info?.charLore || (typeof window !== 'undefined' && window.world_info?.charLore) || ctx.world_info?.charLore;
        if (fileName && Array.isArray(charLoreList)) {
            const extraCharLore = charLoreList.find(e => e.name === fileName);
            if (extraCharLore && Array.isArray(extraCharLore.extraBooks)) {
                extraCharLore.extraBooks.forEach(book => book && names.add(book));
            }
        }
    }

    const wiKey = ST_WorldInfo?.METADATA_KEY || (typeof window !== 'undefined' && window.WI_METADATA_KEY) || 'world_info';
    const chatWorldName = ctx.chatMetadata?.[wiKey];
    if (chatWorldName && typeof chatWorldName === 'string') names.add(chatWorldName);

    const personaWorldName = ctx.powerUserSettings?.persona_description_lorebook;
    if (personaWorldName && typeof personaWorldName === 'string') names.add(personaWorldName);

    return [...names].filter(Boolean);
}

export function getBookSourceType(name) {
    if (name === EMBEDDED_BOOK_KEY) return 'embedded';
    const ctx = SillyTavern.getContext();
    const ST_WorldInfo = getHostWorldInfoModule();
    const ST_Utils = getHostUtilsModule();
    
    const globalBooks = ST_WorldInfo?.selected_world_info || (typeof window !== 'undefined' && window.selected_world_info) || [];
    if (Array.isArray(globalBooks) && globalBooks.includes(name)) {
        return 'global';
    }

    const charId = ctx.characterId;
    const character = ctx.characters?.[charId];
    if (character) {
        const baseWorldName = character.data?.extensions?.world || character.world;
        if (baseWorldName === name) return 'character';

        let fileName = character.avatar;
        if (ST_Utils && typeof ST_Utils.getCharaFilename === 'function') {
            fileName = ST_Utils.getCharaFilename(charId);
        }
        const charLoreList = ST_WorldInfo?.world_info?.charLore || (typeof window !== 'undefined' && window.world_info?.charLore) || ctx.world_info?.charLore;
        if (fileName && Array.isArray(charLoreList)) {
            const extraCharLore = charLoreList.find(e => e.name === fileName);
            if (extraCharLore?.extraBooks?.includes(name)) return 'character';
        }
    }

    const wiKey = ST_WorldInfo?.METADATA_KEY || (typeof window !== 'undefined' && window.WI_METADATA_KEY) || 'world_info';
    if (ctx.chatMetadata?.[wiKey] === name) return 'chat';
    
    if (ctx.powerUserSettings?.persona_description_lorebook === name) return 'persona';

    return 'manual';
}

export function wiEntriesToArray(data) {
    if (!data?.entries) return [];
    return Object.values(data.entries).sort((a, b) => (a.displayIndex ?? a.uid) - (b.displayIndex ?? b.uid));
}

export function keywordMatchEntry(keys, text) {
    if (!keys?.length || !text) return false;
    const lower = text.toLowerCase();
    return keys.some(k => {
        if (!k) return false;
        try {
            const m = k.match(/^\/(.+)\/([gimsuy]*)$/);
            if (m) return new RegExp(m[1], m[2]).test(text);
        } catch (_) {}
        return lower.includes(k.toLowerCase());
    });
}

export function getKeywordTriggeredEntries(allBooksData, text1, text2) {
    const scanText = [text1, text2].filter(Boolean).join('\n');
    const results = {};
    for (const [bookName, data] of Object.entries(allBooksData)) {
        const entries = wiEntriesToArray(data);
        const matched = entries.filter(e => !e.disable && (keywordMatchEntry(e.key, scanText) || keywordMatchEntry(e.keysecondary, scanText)));
        if (matched.length) results[bookName] = matched;
    }
    return results;
}

export function getEntryOverrideKey(bookName, entry) {
    let entryName = String(entry.comment || entry.name || '').trim();
    if (!entryName && entry.key && entry.key.length) {
        entryName = entry.key.join('_').slice(0, 40);
    }
    entryName = String(entryName).replace(/[\r\n]+/g, ' ').trim();
    return entryName ? `${bookName}_${entryName}` : `${bookName}_${entry.uid}`;
}

export async function buildLorebookContextBlock(settings) {
    lastActiveEntries = [];
    const selectedBooks = settings.lorebookSelectedBooks || [];
    const excludedBooks = new Set(settings.lorebookExcludedBooks || []);
    try {
        const activeSess = getActiveSession(false);
        for (const it of (activeSess?.workspace?.items || [])) {
            if (it?.type === 'lorebook' && it.mode === 'muted' && it.id) {
                excludedBooks.add(it.id);
            }
        }
    } catch (_) {}
    const overrides = settings.lorebookEntryOverrides || {};
    const loadedBooks = {};
    const _activeNamesSet = new Set(getActiveLorebookNames());

    if (!_activeNamesSet.size) return '';

    await Promise.all([..._activeNamesSet].map(async name => {
        if (excludedBooks.has(name)) return;
        const data = await fetchWorldInfoBook(name);
        if (data) loadedBooks[name] = data;
    }));

    if (!Object.keys(loadedBooks).length) return '';

    let keywordEntries = {};
    if (settings.lorebookAutoKeyword) {
        const ctx = SillyTavern.getContext();
        const msgs = ctx.chat || [];
        let lastUser = '', lastChar = '';

        try {
            const session = getActiveSession(false);
            const picked = session?.pickedChatIndices;
            if (picked && picked.length > 0) {
                const pickedMsgs = picked.filter(i => i >= 0 && i < msgs.length).map(i => msgs[i]);
                lastUser = pickedMsgs.filter(m => m.is_user).map(m => m.mes).join('\n');
                lastChar = pickedMsgs.filter(m => !m.is_user).map(m => m.mes).join('\n');
            } else {
                const stDepth = Math.max(1, settings.lorebookSTScanDepth ?? 5);
                const recentMsgs = msgs.slice(-stDepth);
                lastUser = recentMsgs.filter(m => m.is_user).map(m => m.mes).join('\n');
                lastChar = recentMsgs.filter(m => !m.is_user).map(m => m.mes).join('\n');
            }
        } catch (_) {
            const stDepth = Math.max(1, settings.lorebookSTScanDepth ?? 5);
            const recentMsgs = msgs.slice(-stDepth);
            lastUser = recentMsgs.filter(m => m.is_user).map(m => m.mes).join('\n');
            lastChar = recentMsgs.filter(m => !m.is_user).map(m => m.mes).join('\n');
        }

        let copilotScanText = '';
        try {
            const session = getActiveSession(false);
            const copilotDepth = settings.lorebookCopilotScanDepth ?? 6;
            copilotScanText = (session?.messages || [])
                .filter(m => !m.isLBHistory)
                .slice(-copilotDepth)
                .map(m => m.content)
                .join('\n');
        } catch (_) {}

        keywordEntries = getKeywordTriggeredEntries(loadedBooks, lastUser + '\n' + lastChar, copilotScanText);
    }

    const toInject = {};
    const outletLines = [];

    for (const [bookName, data] of Object.entries(loadedBooks)) {
        for (const entry of wiEntriesToArray(data)) {
            if (!entry.content) continue;

            const oldKey = `${bookName}_${entry.uid}`;
            const newKey = getEntryOverrideKey(bookName, entry);
            const override = overrides[newKey] !== undefined ? overrides[newKey] : overrides[oldKey];
            if (override === false) continue;

            const isConstant = !!entry.constant && !entry.disable;
            const manualInclude = selectedBooks.includes(bookName);
            const keywordInclude = keywordEntries[bookName]?.some(e => e.uid === entry.uid);

            if (override === true || isConstant || manualInclude || keywordInclude) {
                const finalOutletName = getEntryOutletName(entry);
                const isOutlet = isEntryOutlet(entry);

                if (isOutlet) {
                    if (!entry.disable) {
                        outletLines.push(`### ${entry.comment || `Entry #${entry.uid}`} (uid: ${entry.uid}, book: "${getDisplayName(bookName)}") [outlet name: ${finalOutletName}]\n${entry.content}`);
                        lastActiveEntries.push({
                            bookName,
                            displayName: getDisplayName(bookName),
                            entryName: entry.comment || `#${entry.uid}`,
                            uid: entry.uid,
                        });
                    }
                    continue;
                }

                if (!toInject[bookName]) toInject[bookName] = [];
                toInject[bookName].push(entry);
            }
        }
    }

    if (!Object.keys(toInject).length && !outletLines.length) return '';

    let block = '\n\n<lorebook_context>\n';
    for (const [bookName, entries] of Object.entries(toInject)) {
        let hasValidEntries = false;
        let bookBlock = `## ${getDisplayName(bookName)}\n`;

        for (const e of entries) {
            hasValidEntries = true;
            bookBlock += `### ${e.comment || `Entry #${e.uid}`} (uid: ${e.uid})`;
            if (e.key?.length) bookBlock += ` [keys: ${e.key.slice(0, 5).join(', ')}]`;
            bookBlock += `\n${e.content}\n\n`;

            lastActiveEntries.push({
                bookName,
                displayName: getDisplayName(bookName),
                entryName: e.comment || `#${e.uid}`,
                uid: e.uid,
            });
        }
        if (hasValidEntries) block += bookBlock;
    }

    if (outletLines.length) {
        block += `## Outlet Entries (injected only where an outlet::<name> macro is manually placed elsewhere, not directly)\n${outletLines.join('\n\n')}\n\n`;
    }

    if (block === '\n\n<lorebook_context>\n') return '';

    block += '</lorebook_context>';
    return block;
}

export function buildLBAIInstructions(settings) {
    if (!settings.lorebookAIManageEnabled) return '';
    const excludedBooks = new Set(settings.lorebookExcludedBooks || []);
    const wsItems = Array.isArray(getActiveSession(false)?.workspace?.items) ? getActiveSession(false).workspace.items : [];
    const wsBooks = wsItems
        .filter(it => it && it.type === 'lorebook' && it.mode !== 'muted' && it.id && !excludedBooks.has(it.id))
        .map(it => getDisplayName(it.id));

    // Include ALL active non-excluded lorebooks (even when 0 entries triggered in this turn),
    // workspace-attached lorebooks, plus any books from lastActiveEntries so Copilot always knows exact book names.
    const activeSet = new Set([
        ...getActiveLorebookNames().filter(b => !excludedBooks.has(b)).map(b => getDisplayName(b)),
        ...wsBooks,
        ...lastActiveEntries.filter(e => !excludedBooks.has(e.bookName)).map(e => e.displayName || e.bookName),
    ]);
    const activeBooks = [...activeSet];
    const activeBooksStr = activeBooks.length > 0 ? activeBooks.map(b => `"${b}"`).join(', ') : 'None (you may still discover books with list_all_lorebooks or create a new one with create_book)';
    
    let rawPrompt = settings.lorebookManagePrompt || DEFAULT_LB_MANAGE_PROMPT;
    
    if (!rawPrompt.includes('{{active_lorebooks}}')) {
        if (rawPrompt.includes('Format requirment:')) {
            rawPrompt = rawPrompt.replace('Format requirment:', `Active lorebooks: {{active_lorebooks}}\n\nFormat requirment:`);
        } else {
            rawPrompt = `Active lorebooks: {{active_lorebooks}}\n\n` + rawPrompt;
        }
    }

    const prompt = rawPrompt
        .replace('{{active_lorebooks}}', activeBooksStr)
        .replace('{{lorebook_output}}', LB_FORMAT_BLOCK);
        
    return `<lorebook_management>\n${prompt}\n</lorebook_management>`;
}

export function _parseLBDiffPatch(str) {
    const m = str.match(/<<<<<<< (?:SEARCH|ANCHOR)\r?\n([\s\S]*?)\r?\n=+\r?\n([\s\S]*?)\r?\n>>>>>>> REPLACE/);
    return m ? { search: m[1], replace: m[2] } : null;
}

export function _sanitizeLBChanges(changes) {
    if (!Array.isArray(changes)) return null;
    const valid = [];
    for (const raw of changes) {
        if (!raw || typeof raw !== 'object') continue;
        const c = { ...raw };
        if (!['create_book', 'bind_character', 'unbind_character', 'add', 'edit', 'update', 'bulk_update', 'patch', 'prepend', 'append', 'delete'].includes(c.action)) continue;

        if (c.action === 'create_book') {
            c.worldName = String(c.worldName || c.name || c.book || '').trim();
            if (!c.worldName) continue;
            valid.push(c);
            continue;
        }
        if (c.action === 'bind_character' || c.action === 'unbind_character') {
            c.worldName = String(c.worldName || c.book || c.lorebook || '').trim();
            c.character = String(c.character || c.char || c.avatar || '').trim();
            c.slot = String(c.slot || 'primary').toLowerCase() === 'extra' ? 'extra' : 'primary';
            if (!c.worldName || !c.character) continue;
            valid.push(c);
            continue;
        }
        if (c.action === 'bulk_update') {
            if (!c.worldName || !Array.isArray(c.uids) || !c.uids.length || !c.set || typeof c.set !== 'object') continue;
            valid.push(c);
            continue;
        }
        if (!c.worldName && !c.name && c.uid == null) continue;
        if (c.triggers === 'original' || c.triggers === 'keep' || c.triggers === undefined || c.triggers === null) {
            c.triggers = null;
        } else if (!Array.isArray(c.triggers)) {
            c.triggers = String(c.triggers).split(',').map(s => s.trim()).filter(Boolean);
        }
        if (c.secondary_keys !== undefined && !Array.isArray(c.secondary_keys)) {
            c.secondary_keys = String(c.secondary_keys).split(',').map(s => s.trim()).filter(Boolean);
        }
        if (c.keysecondary !== undefined && !Array.isArray(c.keysecondary)) {
            c.keysecondary = String(c.keysecondary).split(',').map(s => s.trim()).filter(Boolean);
        }
        if (c.constant !== undefined) c.constant = !!c.constant;
        if (c.disable !== undefined) c.disable = !!c.disable;
        if (c.action === 'patch' && Array.isArray(c.patches)) {
            c.patches = c.patches.map(p => {
                if (typeof p === 'string') return _parseLBDiffPatch(p);
                if (p && typeof p === 'object') {
                    p.search = p.search || p.anchor;
                    if (p.search !== undefined) return p;
                }
                return null;
            }).filter(Boolean);
        }
        valid.push(c);
    }
    return valid.length ? valid : null;
}

export function parseLBChangesFromText(text) {
    let raw = null;
    const strict = text.match(/```lorebook-changes\s*([\s\S]*?)```/);
    if (strict) {
        raw = strict[1].trim();
    } else {
        const open = text.match(/```lorebook-changes\s*([\s\S]*?)(?=```|$)/);
        if (open) raw = open[1].trim();
    }
    if (!raw) return null;
    try {
        const data = JSON.parse(raw);
        if (Array.isArray(data.changes)) return _sanitizeLBChanges(data.changes);
    } catch (_) {}
    try {
        const repaired = _repairJSON(raw);
        const data = JSON.parse(repaired);
        if (Array.isArray(data.changes)) return _sanitizeLBChanges(data.changes);
    } catch (_) {}
    try {
        const lines = raw.split('\n');
        const fixed = lines.map(line => {
            return line.replace(/("(?:content|name|comment|search|replace|triggers)":\s*)"((?:[^"\\]|\\.)*)"/, (match, prefix, val) => {
                const escaped = val.replace(/(?<!\\)"/g, '\\"');
                return `${prefix}"${escaped}"`;
            });
        }).join('\n');
        const data = JSON.parse(fixed);
        if (Array.isArray(data.changes)) return _sanitizeLBChanges(data.changes);
    } catch (_) {}

    if (raw) _dbgAdd('LB_PROPOSAL_PARSING_FAILED', { rawText: raw.slice(0, 300) + (raw.length > 300 ? '...' : '') });
    return null;
}

export function stripLBChangesBlock(text) {
    return text
        .replace(/```lorebook-changes[\s\S]*?```/g, '')
        .replace(/```lorebook-changes[\s\S]*/g, '')
        .trim();
}

export async function bindNewLorebookToCharacter(bookName) {
    try {
        const ctx = SillyTavern.getContext();
        const ST_WorldInfo = getHostWorldInfoModule();
        const ST_Utils = getHostUtilsModule();

        const allBooks = (typeof window !== 'undefined' && window.world_names) || ctx.world_names || ST_WorldInfo?.world_names || [];
        const isNew = !allBooks.includes(bookName);

        if (isNew) {
            if (typeof ctx.createNewWorldInfo === 'function') {
                await ctx.createNewWorldInfo(bookName);
            } else if (typeof ST_WorldInfo?.createNewWorldInfo === 'function') {
                await ST_WorldInfo.createNewWorldInfo(bookName);
            } else if (typeof window !== 'undefined' && typeof window.createNewWorldInfo === 'function') {
                await window.createNewWorldInfo(bookName);
            } else {
                const payload = { entries: {}, extensions: {} };
                await fetch('/api/worldinfo/edit', {
                    method: 'POST',
                    headers: { ...ctx.getRequestHeaders(), 'Content-Type': 'application/json' },
                    body: JSON.stringify({ name: bookName, data: payload }),
                });
                if (typeof ctx.updateWorldInfoList === 'function') await ctx.updateWorldInfoList();
                else if (typeof window !== 'undefined' && typeof window.loadWorldInfoList === 'function') await window.loadWorldInfoList();
            }
            if (typeof toastr !== 'undefined') toastr.success(`Lorebook "${bookName}" created successfully.`, EXT_DISPLAY);
        }

        delete wiCache[bookName];

        const charId = ctx.characterId;
        if (charId === undefined || charId === null) return;

        let fileName = ctx.characters?.[charId]?.avatar;
        if (ST_Utils && typeof ST_Utils.getCharaFilename === 'function') {
            fileName = ST_Utils.getCharaFilename(charId);
        } else if (typeof window !== 'undefined' && typeof window.getCharaFilename === 'function') {
            fileName = window.getCharaFilename(charId);
        }
        if (!fileName) return;

        let wiSettings = (typeof window !== 'undefined' && window.world_info) || ctx.world_info || ST_WorldInfo?.world_info;
        if (!wiSettings) return;

        if (!Array.isArray(wiSettings.charLore)) wiSettings.charLore = [];

        const charLoreList = wiSettings.charLore;
        let extraCharLore = charLoreList.find(e => e.name === fileName);
        if (!extraCharLore) {
            extraCharLore = { name: fileName, extraBooks: [] };
            charLoreList.push(extraCharLore);
        }
        if (!Array.isArray(extraCharLore.extraBooks)) extraCharLore.extraBooks = [];

        if (!extraCharLore.extraBooks.includes(bookName)) {
            extraCharLore.extraBooks.push(bookName);

            if (typeof ST_WorldInfo?.saveWorldInfoSettings === 'function') ST_WorldInfo.saveWorldInfoSettings();
            else if (typeof window !== 'undefined' && typeof window.saveWorldInfoSettings === 'function') window.saveWorldInfoSettings();

            ctx.saveSettingsDebounced?.();

            if (typeof ST_WorldInfo?.printWorldInfoCharacters === 'function') ST_WorldInfo.printWorldInfoCharacters();
            else if (typeof window !== 'undefined' && typeof window.printWorldInfoCharacters === 'function') window.printWorldInfoCharacters();
        }
    } catch (e) {
        _dbgAdd('LB_AUTO_BIND_NEW_BOOK_FAILED', { bookName, error: e.message });
        console.error(`[${EXT_DISPLAY}] Exception in bindNewLorebookToCharacter:`, e);
    }
}

export async function resolveLBChangeTarget(change, strictBook = false) {
    let bookName = change.worldName || '';
    let targetUid = change.uid;

    const fuzzyWorld = bookName.toLowerCase();
    const fuzzyName = (change.originalName || change.name || '').toLowerCase();
    
    if (fuzzyName && !strictBook) {
        const activeMatch = lastActiveEntries.find(le => {
            const wMatch = !fuzzyWorld || le.displayName.toLowerCase() === fuzzyWorld || le.bookName.toLowerCase() === fuzzyWorld;
            const nMatch = le.entryName.toLowerCase() === fuzzyName || le.entryName.toLowerCase().includes(fuzzyName) || fuzzyName.includes(le.entryName.toLowerCase());
            return wMatch && nMatch;
        });
        if (activeMatch) {
            if (targetUid == null) targetUid = activeMatch.uid;
            bookName = activeMatch.bookName;
        }
    }

    if (bookName === getDisplayName(EMBEDDED_BOOK_KEY)) bookName = EMBEDDED_BOOK_KEY;

    let data = await fetchWorldInfoBook(bookName);
    if (!data && bookName && !strictBook) {
        const allActive = getActiveLorebookNames();
        const match = allActive.find(n => n.toLowerCase() === fuzzyWorld || n.toLowerCase().includes(fuzzyWorld) || fuzzyWorld.includes(n.toLowerCase()));
        if (match) {
            bookName = match;
            data = await fetchWorldInfoBook(bookName);
        }
    }

    let origEntry = null;
    if (data && data.entries) {
        origEntry = Object.values(data.entries).find(en => {
            if (targetUid != null && String(en.uid) === String(targetUid)) return true;
            if (!fuzzyName) return false;
            const cStr = (en.comment || `Entry #${en.uid}`).trim().toLowerCase();
            if (cStr === fuzzyName) return true;
            return cStr.includes(fuzzyName) || fuzzyName.includes(cStr);
        });
    }

    if (!origEntry && /^\d+$/.test(fuzzyName) && data && data.entries[fuzzyName]) {
        origEntry = data.entries[fuzzyName];
    }

    if (!origEntry && fuzzyName && !strictBook) {
        for (const name of getActiveLorebookNames()) {
            if (name === bookName) continue;
            const bd = await fetchWorldInfoBook(name);
            if (!bd) continue;
            origEntry = Object.values(bd.entries).find(en => {
                const c = (en.comment || `Entry #${en.uid}`).trim().toLowerCase();
                return c === fuzzyName || c.includes(fuzzyName) || fuzzyName.includes(c);
            });
            if (origEntry) { bookName = name; data = bd; break; }
        }
    }

    if (!data) {
        console.warn(`[${EXT_DISPLAY}] resolveLBChangeTarget: no book data found`, {
            change, resolvedBookName: bookName, activeBooks: getActiveLorebookNames(), cacheKeys: Object.keys(wiCache)
        });
    } else if (!origEntry && change.action !== 'add') {
        console.warn(`[${EXT_DISPLAY}] resolveLBChangeTarget: entry not found`, {
            fuzzyName, fuzzyWorld, targetUid,
            entries: Object.values(data.entries || {}).map(e => ({ uid: e.uid, comment: e.comment, key: e.key?.slice(0, 3) }))
        });
    }
    return { bookName, data, origEntry };
}

export async function expandOutletsAsync(text, depth = 0) {
    if (!text || typeof text !== 'string' || !text.includes('{{outlet::') || depth > 3) return text;

    const outletRegex = /\{\{outlet::(.*?)\}\}/gi;
    const matches = [...new Set([...text.matchAll(outletRegex)].map(m => m[1]))];
    
    if (!matches.length) return text;

    const activeNames = getActiveLorebookNames();
    
    if (!activeNames.includes(EMBEDDED_BOOK_KEY)) {
        activeNames.push(EMBEDDED_BOOK_KEY);
    }

    const loadedBooks = [];
    for (const name of activeNames) {
        const data = await fetchWorldInfoBook(name);
        if (data) loadedBooks.push(data);
    }

    let result = text;
    for (const name of matches) {
        const searchName = name.trim();
        const matchedEntries = [];

        for (const book of loadedBooks) {
            const entries = Object.values(book.entries || {});
            for (const e of entries) {
                const outletField = (e.outlet || e.outlet_name || e.outletName || e.automation_id || e.automationId || '').trim();
                const isOutletPos = String(e.position) === '7' || String(e.position).toLowerCase() === 'outlet';
                const finalOutletName = outletField || (isOutletPos ? (e.group || '').trim() : '');
                
                if (!e.disable && finalOutletName === searchName) {
                    matchedEntries.push(e);
                }
            }
        }

        const replacementText = matchedEntries.map(e => expandMacros(e.content || '')).join('\n');
        
        const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const regex = new RegExp(`\\{\\{outlet::${escapedName}\\}\\}`, 'g');
        
        result = result.replace(regex, replacementText);
    }

    if (result.includes('{{outlet::')) {
        result = await expandOutletsAsync(result, depth + 1);
    }

    return result;
}

// ─── Safe Write Engine, Full ST Settings, Backup & Undo ──────────────────────

function _createDefaultEntry(bookName, data, uid) {
    const stEntry = bridgeCreateWIEntry(bookName, data);
    if (stEntry && typeof stEntry === 'object') {
        return stEntry;
    }
    return {
        uid,
        key: [],
        keysecondary: [],
        comment: '',
        content: '',
        constant: false,
        vectorized: false,
        selective: true,
        selectiveLogic: 0,
        addMemo: true,
        order: 100,
        position: 0,
        disable: false,
        ignoreBudget: false,
        excludeRecursion: false,
        preventRecursion: false,
        delayUntilRecursion: false,
        probability: 100,
        useProbability: true,
        depth: 4,
        group: '',
        groupOverride: false,
        groupWeight: 100,
        scanDepth: null,
        caseSensitive: null,
        matchWholeWords: null,
        useGroupScoring: null,
        automationId: '',
        role: null,
        sticky: 0,
        cooldown: 0,
        delay: 0,
        displayIndex: uid,
        extensions: {},
    };
}

/**
 * Apply any subset of SillyTavern World Info fields onto an entry object.
 * Leaves unspecified fields completely intact.
 */
export function applyEntrySettings(entry, fields) {
    if (!entry || !fields || typeof fields !== 'object') return entry;
    if (fields.name !== undefined) entry.comment = String(fields.name);
    if (fields.comment !== undefined) entry.comment = String(fields.comment);
    if (fields.content !== undefined) entry.content = String(fields.content);

    const keys = fields.triggers !== undefined ? fields.triggers : fields.key;
    if (keys !== null && keys !== undefined) {
        entry.key = Array.isArray(keys)
            ? keys.map(String).map(s => s.trim()).filter(Boolean)
            : String(keys).split(',').map(s => s.trim()).filter(Boolean);
    }
    const secKeys = fields.secondary_keys !== undefined ? fields.secondary_keys : fields.keysecondary;
    if (secKeys !== null && secKeys !== undefined) {
        entry.keysecondary = Array.isArray(secKeys)
            ? secKeys.map(String).map(s => s.trim()).filter(Boolean)
            : String(secKeys).split(',').map(s => s.trim()).filter(Boolean);
    }

    if (fields.disable !== undefined) entry.disable = !!fields.disable;
    if (fields.enabled !== undefined) entry.disable = !fields.enabled;
    if (fields.constant !== undefined) entry.constant = !!fields.constant;
    if (fields.selective !== undefined) entry.selective = !!fields.selective;
    if (fields.selectiveLogic !== undefined) entry.selectiveLogic = Number(fields.selectiveLogic) || 0;
    if (fields.order !== undefined && Number.isFinite(Number(fields.order))) entry.order = Number(fields.order);
    if (fields.depth !== undefined && Number.isFinite(Number(fields.depth))) entry.depth = Math.max(0, Number(fields.depth));
    if (fields.probability !== undefined && Number.isFinite(Number(fields.probability))) {
        entry.probability = Math.max(0, Math.min(100, Number(fields.probability)));
        if (fields.useProbability === undefined) entry.useProbability = true;
    }
    if (fields.useProbability !== undefined) entry.useProbability = !!fields.useProbability;
    if (fields.role !== undefined) entry.role = fields.role === null ? null : Number(fields.role);
    if (fields.sticky !== undefined && Number.isFinite(Number(fields.sticky))) entry.sticky = Math.max(0, Number(fields.sticky));
    if (fields.cooldown !== undefined && Number.isFinite(Number(fields.cooldown))) entry.cooldown = Math.max(0, Number(fields.cooldown));
    if (fields.delay !== undefined && Number.isFinite(Number(fields.delay))) entry.delay = Math.max(0, Number(fields.delay));
    if (fields.group !== undefined) entry.group = String(fields.group || '');
    if (fields.position !== undefined) {
        const normPos = normalizeLBPosition(fields.position);
        if (normPos !== undefined) entry.position = normPos;
    }

    if (fields.outlet !== undefined || fields.outlet_name !== undefined) {
        const oName = String(fields.outlet_name || '').trim();
        if (!entry.extensions || typeof entry.extensions !== 'object') entry.extensions = {};
        if (fields.outlet || oName) {
            entry.position = 7;
            entry.automation_id = oName;
            entry.outletName = oName;
            entry.group = fields.group !== undefined ? String(fields.group || '') : oName;
            entry.constant = false;
            entry.extensions.outlet_name = oName;
        } else {
            if (entry.position === 7) entry.position = normalizeLBPosition(fields.position) ?? 0;
            entry.automation_id = '';
            entry.outletName = '';
            entry.extensions.outlet_name = '';
        }
    }
    return entry;
}

function _findEntryInBook(data, change) {
    if (!data?.entries) return null;
    if (change.uid !== undefined && change.uid !== null && change.uid !== '') {
        if (data.entries[change.uid]) return data.entries[change.uid];
        const byUid = Object.values(data.entries).find(e => String(e.uid) === String(change.uid));
        if (byUid) return byUid;
        // Explicit UID was given and does not exist — do NOT fall back to fuzzy title match!
        return null;
    }
    const targetName = String(change.originalName || change.name || '').trim().toLowerCase();
    if (!targetName) return null;
    const entries = Object.values(data.entries);
    return entries.find(e => String(e.comment || '').trim().toLowerCase() === targetName)
        || entries.find(e => {
            const c = String(e.comment || '').trim().toLowerCase();
            return c && (c.includes(targetName) || targetName.includes(c));
        })
        || null;
}

/**
 * Atomically apply a batch of lorebook changes grouped by book:
 * - Serializes writes per book via withBookLock()
 * - Invalidates cache and fetches fresh book state right before editing
 * - Snapshots pre-write backup for 1-click Undo
 * - Never silently converts `add` into `edit`
 * - Supports `add`, `edit`, `update` (partial), `patch`, `prepend`, `append`, `delete`, `bulk_update`
 * - Saves each modified book ONCE
 */
export async function applyLBChangesEngine(changes, { createMissingBook = true } = {}) {
    if (!Array.isArray(changes) || !changes.length) {
        return { applied: [], failed: [], backupsByBook: {}, createdBooks: [], bindingChanges: [], undoSteps: [] };
    }

    const createBookOps = [];
    const entryOps = [];
    const bindOps = [];
    const failed = [];
    const applied = [];
    const backupsByBook = {};
    const createdBooks = [];
    const bindingChanges = [];
    const undoSteps = [];

    for (const rawChange of changes) {
        const change = { ...rawChange };
        if (change.action === 'create_book') {
            createBookOps.push(change);
        } else if (change.action === 'bind_character' || change.action === 'unbind_character') {
            bindOps.push(change);
        } else {
            entryOps.push(change);
        }
    }

    // 1) Create new lorebook files FIRST so subsequent `add` and `bind_character` ops can target them
    for (const change of createBookOps) {
        const bookName = String(change.worldName || change.name || '').trim();
        if (!bookName) {
            failed.push({ change, bookName: '', error: 'Missing worldName for create_book' });
            continue;
        }
        try {
            const res = await createWorldInfoBook(bookName, { entries: {}, extensions: {} });
            delete wiCache[res.name];
            if (res.created) {
                createdBooks.push(res.name);
                undoSteps.push({ kind: 'lorebook_created', bookName: res.name });
            }
            applied.push({
                change: { ...change, worldName: res.name },
                bookName: res.name,
                summary: res.created
                    ? `CREATE_BOOK "${res.name}"`
                    : `CREATE_BOOK "${res.name}" (already existed)`,
            });
        } catch (err) {
            failed.push({ change, bookName, error: err?.message || String(err) });
        }
    }

    // 2) Group entry operations by resolved book name (preserving input order per book)
    const grouped = new Map();
    const activeBooks = getActiveLorebookNames();

    for (const change of entryOps) {
        let bookName = change.worldName || '';
        if (bookName === getDisplayName(EMBEDDED_BOOK_KEY)) bookName = EMBEDDED_BOOK_KEY;
        if (!bookName && activeBooks.length === 1) bookName = activeBooks[0];
        if (!bookName) {
            failed.push({ change, bookName: '', error: 'Missing worldName' });
            continue;
        }
        if (bookName === EMBEDDED_BOOK_KEY) {
            failed.push({ change, bookName, error: 'Cannot save edits directly to embedded character books' });
            continue;
        }
        if (!grouped.has(bookName)) grouped.set(bookName, []);
        grouped.get(bookName).push(change);
    }

    for (const [bookName, bookChanges] of grouped.entries()) {
        await withBookLock(bookName, async () => {
            delete wiCache[bookName];
            let data = await fetchWorldInfoBook(bookName);
            let autoCreatedHere = false;
            if (!data && createMissingBook && bookChanges.some(c => c.action !== 'delete')) {
                const createRes = await createWorldInfoBook(bookName, { entries: {}, extensions: {} });
                if (createRes.created) {
                    autoCreatedHere = true;
                    createdBooks.push(createRes.name);
                    undoSteps.push({ kind: 'lorebook_created', bookName: createRes.name });
                }
                delete wiCache[bookName];
                data = await fetchWorldInfoBook(bookName);
                if (!data) data = { entries: {}, extensions: {} };
            }
            if (!data) {
                for (const c of bookChanges) {
                    failed.push({ change: c, bookName, error: `Lorebook "${bookName}" not found` });
                }
                return;
            }
            if (!data.entries || typeof data.entries !== 'object') data.entries = {};

            // Capture pre-write backup before mutating anything.
            const backupPayload = { ...data };
            delete backupPayload._ts;
            const backupId = createBackup(
                `lorebook:${bookName}`,
                `${bookChanges.length} change(s) to "${bookName}"`,
                backupPayload
            );

            let mutated = false;
            const bookApplied = [];

            for (const change of bookChanges) {
                const act = change.action;

                if (act === 'add') {
                    const existingUids = Object.keys(data.entries).map(Number).filter(Number.isFinite);
                    const nextUid = existingUids.length ? Math.max(...existingUids) + 1 : 0;
                    const entry = _createDefaultEntry(bookName, data, nextUid);
                    const uid = entry.uid ?? nextUid;
                    entry.uid = uid;
                    entry.displayIndex = uid;
                    const isOutlet = !!(change.outlet || change.outlet_name);
                    const addTriggers = isOutlet ? [] : (Array.isArray(change.triggers) ? change.triggers : (Array.isArray(change.key) ? change.key : []));
                    const autoConstant = !isOutlet && addTriggers.length === 0 && change.constant !== false;
                    applyEntrySettings(entry, {
                        ...change,
                        triggers: addTriggers,
                        constant: isOutlet ? false : (change.constant !== undefined ? !!change.constant : autoConstant),
                    });
                    data.entries[uid] = entry;
                    mutated = true;
                    bookApplied.push({ change: { ...change, uid }, bookName, uid, summary: `ADD "${entry.comment || `#${uid}`}" (uid ${uid}) in "${bookName}"` });
                    continue;
                }

                if (act === 'bulk_update') {
                    const uids = Array.isArray(change.uids) ? change.uids : [];
                    const patchFields = change.set && typeof change.set === 'object' ? change.set : {};
                    const updatedUids = [];
                    const missingUids = [];
                    for (const u of uids) {
                        const target = _findEntryInBook(data, { uid: u });
                        if (!target) { missingUids.push(u); continue; }
                        applyEntrySettings(target, patchFields);
                        updatedUids.push(target.uid);
                    }
                    if (updatedUids.length) {
                        mutated = true;
                        bookApplied.push({
                            change,
                            bookName,
                            uid: updatedUids[0],
                            summary: `BULK_UPDATE ${updatedUids.length} entr${updatedUids.length === 1 ? 'y' : 'ies'} in "${bookName}"`,
                        });
                    }
                    if (missingUids.length) {
                        failed.push({ change, bookName, error: `UIDs not found: ${missingUids.join(', ')}` });
                    }
                    continue;
                }

                const origEntry = _findEntryInBook(data, change);
                if (!origEntry) {
                    failed.push({ change, bookName, error: `Entry not found: "${change.name || change.originalName || `#${change.uid ?? '?'}`}"` });
                    continue;
                }

                if (act === 'edit' || act === 'update') {
                    applyEntrySettings(origEntry, change);
                    mutated = true;
                    bookApplied.push({ change, bookName, uid: origEntry.uid, summary: `${act.toUpperCase()} "${origEntry.comment || `#${origEntry.uid}`}" (uid ${origEntry.uid}) in "${bookName}"` });
                } else if (act === 'patch') {
                    let current = origEntry.content || '';
                    let patchErr = null;
                    for (const p of (change.patches || [])) {
                        const needle = p.search || p.anchor || '';
                        const { result, matched } = applySearchReplaceToField(current, needle, p.replace ?? '');
                        if (!matched) {
                            patchErr = `Anchor not found: "${needle.slice(0, 60)}"`;
                            break;
                        }
                        current = result;
                    }
                    if (patchErr) {
                        failed.push({ change, bookName, error: patchErr });
                        continue;
                    }
                    origEntry.content = current;
                    const { content: _c, patches: _p, ...restSettings } = change;
                    applyEntrySettings(origEntry, restSettings);
                    mutated = true;
                    bookApplied.push({ change, bookName, uid: origEntry.uid, summary: `PATCH "${origEntry.comment || `#${origEntry.uid}`}" (uid ${origEntry.uid}) in "${bookName}"` });
                } else if (act === 'prepend' || act === 'append') {
                    const current = origEntry.content || '';
                    origEntry.content = act === 'prepend' ? (change.content || '') + current : current + (change.content || '');
                    const { content: _c, ...restSettings } = change;
                    applyEntrySettings(origEntry, restSettings);
                    mutated = true;
                    bookApplied.push({ change, bookName, uid: origEntry.uid, summary: `${act.toUpperCase()} "${origEntry.comment || `#${origEntry.uid}`}" (uid ${origEntry.uid}) in "${bookName}"` });
                } else if (act === 'delete') {
                    const label = origEntry.comment || `#${origEntry.uid}`;
                    delete data.entries[origEntry.uid];
                    mutated = true;
                    bookApplied.push({ change, bookName, uid: origEntry.uid, summary: `DELETE "${label}" (uid ${origEntry.uid}) from "${bookName}"` });
                } else {
                    failed.push({ change, bookName, error: `Unknown action "${act}"` });
                }
            }

            if (mutated) {
                try {
                    await saveWorldInfoBook(bookName, data);
                    backupsByBook[bookName] = backupId;
                    if (!autoCreatedHere && !createdBooks.includes(bookName)) {
                        undoSteps.push({ kind: 'lorebook_edit', bookName, backupId });
                    }
                    applied.push(...bookApplied);
                } catch (e) {
                    for (const item of bookApplied) {
                        failed.push({ change: item.change, bookName, error: `Save failed: ${e.message}` });
                    }
                }
            }
        });
    }

    // 3) Character-Lorebook bindings LAST (so newly created books exist and card binds cleanly)
    for (const change of bindOps) {
        const bookName = String(change.worldName || change.book || '').trim();
        const character = String(change.character || change.char || change.avatar || '').trim();
        const slot = String(change.slot || 'primary').toLowerCase() === 'extra' ? 'extra' : 'primary';
        const bindAction = change.action === 'unbind_character' ? 'unbind' : 'bind';
        try {
            const res = await bindLorebookToCharacter(character, bookName, { slot, action: bindAction });
            bindingChanges.push(res);
            undoSteps.push({
                kind: 'lorebook_binding',
                avatar: res.avatar,
                bookName: res.bookName,
                slot: res.slot,
                prevPrimary: res.prevPrimary,
                prevExtraBooks: res.prevExtraBooks,
            });
            applied.push({
                change,
                bookName: res.bookName,
                summary: `${bindAction.toUpperCase()} "${res.bookName}" (${res.slot}) ${bindAction === 'bind' ? 'to' : 'from'} ${res.charName}`,
            });
        } catch (err) {
            failed.push({ change, bookName, error: err?.message || String(err) });
        }
    }

    return { applied, failed, backupsByBook, createdBooks, bindingChanges, undoSteps };
}

export async function undoLorebookEdit(bookName, backupId) {
    const record = getBackup(`lorebook:${bookName}`, backupId);
    if (!record || !record.snapshot) return false;
    return await withBookLock(bookName, async () => {
        try {
            await saveWorldInfoBook(bookName, record.snapshot);
            delete wiCache[bookName];
            return true;
        } catch (e) {
            _dbgAdd('LB_UNDO_FAILED', { bookName, backupId, error: e.message });
            return false;
        }
    });
}

registerUndoStepHandler('lorebook_edit', async (step) => {
    if (!step?.bookName || !step?.backupId) return false;
    return await undoLorebookEdit(step.bookName, step.backupId);
});

registerUndoStepHandler('lorebook_created', async (step) => {
    if (!step?.bookName) return false;
    delete wiCache[step.bookName];
    return await deleteWorldInfoBook(step.bookName);
});