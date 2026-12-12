import { DEFAULT_TOOLS_PROMPT, TOOL_CALL_FORMAT_BLOCK, TOOL_DEFINITIONS } from '../constants.js';
import { getSettings, getCurrentSession, getEffectiveSettings } from '../session.js';
import { getSessionPreset, readPresetItems } from './feature-preset-engine.js';
import { _ensureWrapped } from '../utils/util-text.js';
import { getCharInfo, getTagsForCharacter } from '../utils/util-st.js';
import { getWorldNames, getAllCharacters, getRequestHeaders } from '../core/st-bridge.js';
import { getWorkspaceLorebookNames, getWorkspaceCharacterEntities, getCharacterBoundLorebooks } from '../core/workspace.js';
import { fetchWorldInfoBook, getDisplayName, getActiveLorebookNames, wiEntriesToArray, isEntryOutlet, getEntryOutletName, getBookSourceType } from './feature-lorebook-engine.js';
import { getEffectiveCardGuideMode, getCardCraftGuideText, resolveCharacterByName, getCharFieldValue } from './feature-character-engine.js';
import { listPersonas, getPersona } from './persona-engine.js';

// Always available while the Copilot session has an attached preset, even with tools off:
// large presets are only outlined in context, so this is how the model reads exact text.
export const READ_PRESET_TOOL = {
    id: 'read_preset',
    name: 'read_preset',
    label: 'Read Attached Preset',
    icon: 'fa-sliders',
    description: 'Return the exact full text of prompts and/or regex scripts from the preset attached in this session. Use before editing a prompt whose text is only previewed. For a whole-preset review, pass {"all": true} once.',
    schema: {
        type: 'object',
        properties: {
            all: { type: 'boolean', description: 'Return every enabled prompt with text, in order (one call for a whole-preset review)' },
            include_disabled: { type: 'boolean', description: 'With all: also include disabled prompts' },
            prompts: { type: 'array', items: { type: 'string' }, description: 'Prompt ids (or exact names) to read' },
            regex: { type: 'array', items: { type: 'string' }, description: 'Regex script names (or ids) to read' },
        },
    },
};

export const GET_CARD_CRAFT_GUIDE_TOOL = {
    id: 'get_card_craft_guide',
    name: 'get_card_craft_guide',
    label: 'Get Card Craft Guide',
    icon: 'fa-book-bookmark',
    description: 'Load the user\'s Card Craft Guide before creating, reviewing, or heavily rewriting a character card.',
    schema: { type: 'object', properties: {} },
};

export function getToolsSystemPromptText(settings) {
    return (typeof settings?.toolsSystemPrompt === 'string' && settings.toolsSystemPrompt.trim())
        ? settings.toolsSystemPrompt
        : DEFAULT_TOOLS_PROMPT;
}

function _sessionHasPreset() {
    try { return !!getSessionPreset(getCurrentSession()); } catch (_) { return false; }
}

export function getEnabledTools() {
    const s = getSettings();
    const eff = getEffectiveSettings();
    const tools = s.toolsEnabled ? TOOL_DEFINITIONS.filter(t => s[t.settingKey] !== false) : [];
    if (_sessionHasPreset()) tools.push(READ_PRESET_TOOL);
    if (getEffectiveCardGuideMode(eff) === 'on_demand') tools.push(GET_CARD_CRAFT_GUIDE_TOOL);
    return tools;
}

export async function executeTool(toolName, toolInput) {
    const ctx = SillyTavern.getContext();
    switch (toolName) {
        case 'read_preset':
            return readPresetItems(getSessionPreset(getCurrentSession()), toolInput || {});
        case 'get_card_craft_guide':
            return { guide: getCardCraftGuideText(getEffectiveSettings()) };
        case 'search_chat': {
            const msgs = ctx.chat || [];
            let rawQueries = Array.isArray(toolInput.queries) ? toolInput.queries : (Array.isArray(toolInput.query) ? toolInput.query : [toolInput.query || '']);
            const parsedQueries = rawQueries.map(q => {
                const s = String(q);
                const regexMatch = s.match(/^\/(.+)\/([gimsuy]*)$/);
                if (regexMatch) {
                    try { return { type: 'regex', re: new RegExp(regexMatch[1], regexMatch[2]) }; } catch(_) {}
                }
                return { type: 'text', lq: s.toLowerCase() };
            });
            const role = toolInput.role || 'all';
            const fromIdx = toolInput.from_index ?? 0;
            const toIdx = toolInput.to_index ?? msgs.length - 1;
            const maxResults = Math.min(toolInput.max_results ?? 10, 50);
            const includeContent = toolInput.include_content !== false;
            
            const results = [];
            for (let i = Math.max(0, fromIdx); i <= Math.min(msgs.length - 1, toIdx); i++) {
                const m = msgs[i];
                if (role === 'user' && !m.is_user) continue;
                if (role === 'assistant' && m.is_user) continue;
                const text = m.mes || '';
                
                let matched = false;
                for (const pq of parsedQueries) {
                    if (pq.type === 'regex' && pq.re) {
                        pq.re.lastIndex = 0;
                        if (pq.re.test(text)) { matched = true; break; }
                    } else {
                        if (text.toLowerCase().includes(pq.lq)) { matched = true; break; }
                        const tokens = pq.lq.split(/\s+/).filter(Boolean);
                        if (tokens.length > 1 && tokens.every(t => text.toLowerCase().includes(t))) { matched = true; break; }
                    }
                }
                
                if (matched) {
                    const entry = { index: i, role: m.is_user ? 'user' : 'assistant', name: m.name || (m.is_user ? (ctx.name1 || 'User') : (ctx.name2 || 'Character')) };
                    if (includeContent) entry.content = text.length > 500 ? text.slice(0, 500) + '...[truncated]' : text;
                    results.push(entry);
                    if (results.length >= maxResults) break;
                }
            }
            return { found: results.length, results, note: `Use 'index' values in chat-changes proposals. Total messages searched: ${Math.min(msgs.length - 1, toIdx) - Math.max(0, fromIdx) + 1}` };
        }
        case 'list_lorebooks':
        case 'get_lorebooks': {
            const activeSet = new Set(getActiveLorebookNames());
            const wsBooks = getWorkspaceLorebookNames();
            const combined = [...new Set([...activeSet, ...wsBooks])];
            const books = [];
            for (const name of combined) {
                const data = await fetchWorldInfoBook(name).catch(() => null);
                const entries = data ? wiEntriesToArray(data) : [];
                let enabledCount = 0, disabledCount = 0, constantCount = 0, outletCount = 0;
                for (const e of entries) {
                    if (e.disable) disabledCount++;
                    else enabledCount++;
                    if (e.constant && !e.disable) constantCount++;
                    if (isEntryOutlet(e)) outletCount++;
                }
                books.push({
                    name,
                    displayName: getDisplayName(name),
                    source: activeSet.has(name) ? getBookSourceType(name) : 'workspace',
                    inWorkspace: wsBooks.includes(name),
                    entryCount: entries.length,
                    enabledCount,
                    disabledCount,
                    constantCount,
                    outletCount,
                });
            }
            return {
                books,
                total: books.length,
                note: 'Use list_all_lorebooks to discover unbound installed books, or list_lorebook_entries / search_lorebook_entries to inspect entries.',
            };
        }
        case 'list_all_lorebooks': {
            let diskNames = getWorldNames();
            if (!diskNames.length) {
                try {
                    const res = await fetch('/api/worldinfo/list', {
                        method: 'POST',
                        headers: { ...getRequestHeaders(), 'Content-Type': 'application/json' },
                        body: '{}',
                    });
                    if (res.ok) {
                        const listData = await res.json();
                        if (Array.isArray(listData)) diskNames = listData;
                    }
                } catch (_) {}
            }
            const activeSet = new Set(getActiveLorebookNames());
            const wsSet = new Set(getWorkspaceLorebookNames());
            const allNames = [...new Set([...diskNames, ...activeSet, ...wsSet])].sort((a, b) => String(a).localeCompare(String(b)));

            // Map bound characters for each lorebook
            const boundByBook = new Map();
            for (const c of getAllCharacters()) {
                if (!c?.name) continue;
                const { primary, extra } = getCharacterBoundLorebooks(c);
                if (primary) {
                    if (!boundByBook.has(primary)) boundByBook.set(primary, []);
                    boundByBook.get(primary).push(`${c.name} (primary)`);
                }
                for (const ex of extra) {
                    if (!boundByBook.has(ex)) boundByBook.set(ex, []);
                    boundByBook.get(ex).push(`${c.name} (extra)`);
                }
            }

            const lq = String(toolInput?.query || '').trim().toLowerCase();
            const filtered = allNames.filter(n => !lq || String(n).toLowerCase().includes(lq) || getDisplayName(n).toLowerCase().includes(lq));
            const offset = Math.max(0, Math.floor(Number(toolInput?.offset) || 0));
            const limit = Math.min(200, Math.max(1, Math.floor(Number(toolInput?.limit) || 50)));
            const page = filtered.slice(offset, offset + limit);

            return {
                total: filtered.length,
                offset,
                limit,
                hasMore: offset + page.length < filtered.length,
                books: page.map(name => ({
                    name,
                    displayName: getDisplayName(name),
                    isActive: activeSet.has(name),
                    inWorkspace: wsSet.has(name),
                    boundCharacters: boundByBook.get(name) || [],
                })),
            };
        }
        case 'list_lorebook_entries': {
            const knownBooks = [...new Set([...getActiveLorebookNames(), ...getWorkspaceLorebookNames(), ...getWorldNames()])];
            const requested = String(toolInput?.book_name || '').trim();
            const bookName = knownBooks.find(n => n === requested || getDisplayName(n) === requested)
                || knownBooks.find(n => n.toLowerCase() === requested.toLowerCase() || getDisplayName(n).toLowerCase() === requested.toLowerCase())
                || requested;
            if (!bookName) return { error: 'book_name is required. Call list_lorebooks or list_all_lorebooks first.' };
            const data = await fetchWorldInfoBook(bookName).catch(() => null);
            if (!data) return { error: `Lorebook "${requested}" not found.` };

            const allEntries = wiEntriesToArray(data);
            const filter = String(toolInput?.filter || 'all').toLowerCase();
            let filtered = allEntries.filter(e => {
                if (filter === 'enabled') return !e.disable;
                if (filter === 'disabled') return !!e.disable;
                if (filter === 'constant') return !!e.constant;
                if (filter === 'outlet') return isEntryOutlet(e);
                return true;
            });

            const sort = String(toolInput?.sort || 'order').toLowerCase();
            if (sort === 'uid') {
                filtered = [...filtered].sort((a, b) => Number(a.uid) - Number(b.uid));
            } else if (sort === 'name') {
                filtered = [...filtered].sort((a, b) => String(a.comment || '').localeCompare(String(b.comment || '')));
            } else {
                filtered = [...filtered].sort((a, b) => (Number(a.order ?? 100) - Number(b.order ?? 100)) || (Number(a.uid) - Number(b.uid)));
            }

            const offset = Math.max(0, Math.floor(Number(toolInput?.offset) || 0));
            const limit = Math.min(100, Math.max(1, Math.floor(Number(toolInput?.limit) || 50)));
            const previewChars = Math.min(300, Math.max(0, Math.floor(toolInput?.preview_chars ?? 100)));
            const page = filtered.slice(offset, offset + limit);

            return {
                bookName,
                displayName: getDisplayName(bookName),
                total: allEntries.length,
                filteredTotal: filtered.length,
                offset,
                limit,
                hasMore: offset + page.length < filtered.length,
                entries: page.map(e => {
                    const content = String(e.content || '');
                    const outlet = isEntryOutlet(e);
                    return {
                        uid: e.uid,
                        name: e.comment || `Entry #${e.uid}`,
                        keys: Array.isArray(e.key) ? e.key : [],
                        secondaryKeys: Array.isArray(e.keysecondary) ? e.keysecondary : [],
                        enabled: !e.disable,
                        constant: !!e.constant,
                        outlet,
                        outletName: outlet ? (getEntryOutletName(e) || null) : null,
                        order: e.order ?? 100,
                        position: e.position ?? 0,
                        depth: e.depth ?? 4,
                        probability: e.probability ?? 100,
                        preview: previewChars > 0
                            ? (content.length > previewChars ? content.slice(0, previewChars) + '…' : content)
                            : '',
                        charCount: content.length,
                    };
                }),
            };
        }
        case 'search_lorebook_entries':
        case 'search_lorebook_entry': {
            const targetBook = toolInput?.book_name ? String(toolInput.book_name).trim() : '';
            const scopeBooks = [...new Set([...getActiveLorebookNames(), ...getWorkspaceLorebookNames()])];
            const allKnown = [...new Set([...scopeBooks, ...getWorldNames()])];

            let booksToSearch = scopeBooks;
            if (targetBook) {
                const matched = allKnown.filter(b => b.toLowerCase().includes(targetBook.toLowerCase()) || getDisplayName(b).toLowerCase().includes(targetBook.toLowerCase()));
                booksToSearch = matched.length ? matched : [targetBook];
            }

            const rawQueries = Array.isArray(toolInput?.queries)
                ? toolInput.queries
                : (Array.isArray(toolInput?.query) ? toolInput.query : [toolInput?.query || '']);
            const parsedQueries = rawQueries
                .map(q => String(q || '').trim())
                .filter(Boolean)
                .map(s => {
                    const regexMatch = s.match(/^\/(.+)\/([gimsuy]*)$/);
                    if (regexMatch) {
                        try { return { type: 'regex', re: new RegExp(regexMatch[1], regexMatch[2]) }; } catch (_) {}
                    }
                    return { type: 'text', lq: s.toLowerCase() };
                });

            const searchIn = toolInput?.search_in || 'all';
            const filter = String(toolInput?.filter || 'all').toLowerCase();
            const onlyConstant = !!toolInput?.only_constant || filter === 'constant';
            const onlyOutlet = !!toolInput?.only_outlet || filter === 'outlet';
            const offset = Math.max(0, Math.floor(Number(toolInput?.offset) || 0));
            const limit = Math.min(100, Math.max(1, Math.floor(Number(toolInput?.limit) || 25)));
            const snippetChars = Math.min(400, Math.max(40, Math.floor(Number(toolInput?.snippet_chars) || 160)));

            const matches = [];
            for (const bookName of booksToSearch) {
                const data = await fetchWorldInfoBook(bookName).catch(() => null);
                if (!data) continue;
                for (const entry of wiEntriesToArray(data)) {
                    const entryOutlet = isEntryOutlet(entry);
                    if (onlyConstant && !entry.constant) continue;
                    if (onlyOutlet && !entryOutlet) continue;
                    if (filter === 'enabled' && entry.disable) continue;
                    if (filter === 'disabled' && !entry.disable) continue;

                    const name = String(entry.comment || '');
                    const keys = (Array.isArray(entry.key) ? entry.key : []).join(' ');
                    const secKeys = (Array.isArray(entry.keysecondary) ? entry.keysecondary : []).join(' ');
                    const allKeys = secKeys ? `${keys} ${secKeys}` : keys;
                    const text = String(entry.content || '');

                    let matched = parsedQueries.length === 0;
                    for (const pq of parsedQueries) {
                        if (pq.type === 'regex' && pq.re) {
                            pq.re.lastIndex = 0;
                            if (searchIn === 'all') matched = pq.re.test(name) || pq.re.test(allKeys) || pq.re.test(text);
                            else if (searchIn === 'name') matched = pq.re.test(name);
                            else if (searchIn === 'keys') matched = pq.re.test(allKeys);
                            else if (searchIn === 'content') matched = pq.re.test(text);
                        } else {
                            const lq = pq.lq;
                            if (searchIn === 'all') matched = name.toLowerCase().includes(lq) || allKeys.toLowerCase().includes(lq) || text.toLowerCase().includes(lq);
                            else if (searchIn === 'name') matched = name.toLowerCase().includes(lq);
                            else if (searchIn === 'keys') matched = allKeys.toLowerCase().includes(lq);
                            else if (searchIn === 'content') matched = text.toLowerCase().includes(lq);
                        }
                        if (matched) break;
                    }

                    if (matched) {
                        matches.push({
                            book: getDisplayName(bookName),
                            worldName: bookName,
                            uid: entry.uid,
                            name: name || `Entry #${entry.uid}`,
                            keys: Array.isArray(entry.key) ? entry.key : [],
                            enabled: !entry.disable,
                            disabled: !!entry.disable,
                            constant: !!entry.constant,
                            is_constant: !!entry.constant,
                            outlet: entryOutlet,
                            is_outlet: entryOutlet,
                            outlet_name: entryOutlet ? (getEntryOutletName(entry) || null) : null,
                            order: entry.order ?? 100,
                            position: entry.position ?? 0,
                            depth: entry.depth ?? 4,
                            probability: entry.probability ?? 100,
                            content_preview: text.length > snippetChars ? text.slice(0, snippetChars) + '…' : text,
                            charCount: text.length,
                        });
                    }
                }
            }

            const page = matches.slice(offset, offset + limit);
            return {
                found: page.length,
                totalMatches: matches.length,
                offset,
                limit,
                hasMore: offset + page.length < matches.length,
                results: page,
            };
        }
        case 'get_lorebook_entries': {
            const knownBooks = [...new Set([...getActiveLorebookNames(), ...getWorkspaceLorebookNames(), ...getWorldNames()])];
            const requested = String(toolInput?.book_name || '').trim();
            const bookName = knownBooks.find(n => n === requested || getDisplayName(n) === requested)
                || knownBooks.find(n => n.toLowerCase() === requested.toLowerCase() || getDisplayName(n).toLowerCase() === requested.toLowerCase())
                || requested;
            if (!bookName) return { error: 'book_name is required.' };
            const rawUids = Array.isArray(toolInput?.uids) ? toolInput.uids : (toolInput?.uid !== undefined ? [toolInput.uid] : []);
            if (!rawUids.length) return { error: 'uids array is required (max 20).' };
            const cappedUids = rawUids.slice(0, 20);
            const data = await fetchWorldInfoBook(bookName).catch(() => null);
            if (!data) return { error: `Lorebook "${requested}" not found.` };

            const allEntries = wiEntriesToArray(data);
            const byUid = new Map(allEntries.map(e => [String(e.uid), e]));
            const entries = [];
            const notFound = [];
            for (const u of cappedUids) {
                const e = byUid.get(String(u));
                if (!e) { notFound.push(u); continue; }
                const outlet = isEntryOutlet(e);
                entries.push({
                    uid: e.uid,
                    name: e.comment || `Entry #${e.uid}`,
                    keys: Array.isArray(e.key) ? e.key : [],
                    secondaryKeys: Array.isArray(e.keysecondary) ? e.keysecondary : [],
                    content: e.content || '',
                    enabled: !e.disable,
                    disable: !!e.disable,
                    constant: !!e.constant,
                    selective: e.selective !== false,
                    selectiveLogic: e.selectiveLogic ?? 0,
                    order: e.order ?? 100,
                    position: e.position ?? 0,
                    depth: e.depth ?? 4,
                    role: e.role ?? null,
                    probability: e.probability ?? 100,
                    useProbability: e.useProbability !== false,
                    sticky: e.sticky ?? 0,
                    cooldown: e.cooldown ?? 0,
                    delay: e.delay ?? 0,
                    group: e.group || '',
                    outlet,
                    outletName: outlet ? (getEntryOutletName(e) || null) : null,
                });
            }
            return {
                bookName,
                displayName: getDisplayName(bookName),
                entries,
                notFound,
                truncated: rawUids.length > 20,
            };
        }
        case 'ask_user': {
            return { __ask_user: true, question: toolInput.question, context: toolInput.context };
        }
        case 'list_all_characters': {
            const allChars = getAllCharacters().filter(c => c && c.avatar);
            const wsIds = new Set(getWorkspaceCharacterEntities().map(e => e.id));
            const lq = String(toolInput?.query || '').trim().toLowerCase();
            const tagFilter = String(toolInput?.tag || '').trim().toLowerCase();

            const filtered = allChars.filter(c => {
                const tags = getTagsForCharacter(c);
                if (tagFilter && !tags.some(t => t.toLowerCase() === tagFilter || t.toLowerCase().includes(tagFilter))) {
                    return false;
                }
                if (lq) {
                    const d = c.data || {};
                    const hay = [
                        c.name || '',
                        c.avatar || '',
                        tags.join(' '),
                        String(d.description || c.description || '').slice(0, 800),
                        String(d.creator_notes || c.creatorcomment || '').slice(0, 400),
                    ].join(' ').toLowerCase();
                    if (!hay.includes(lq)) return false;
                }
                return true;
            });

            const offset = Math.max(0, Math.floor(Number(toolInput?.offset) || 0));
            const limit = Math.min(100, Math.max(1, Math.floor(Number(toolInput?.limit) || 30)));
            const page = filtered.slice(offset, offset + limit);

            return {
                total: filtered.length,
                offset,
                limit,
                hasMore: offset + page.length < filtered.length,
                characters: page.map(c => {
                    const d = c.data || {};
                    const tags = getTagsForCharacter(c);
                    const { primary, extra } = getCharacterBoundLorebooks(c);
                    const descLen = String(d.description || c.description || '').length;
                    const persLen = String(d.personality || c.personality || '').length;
                    const scenLen = String(d.scenario || c.scenario || '').length;
                    const fmLen = String(d.first_mes || c.first_mes || '').length;
                    return {
                        name: c.name || '',
                        avatar: c.avatar,
                        tags,
                        inWorkspace: wsIds.has(c.avatar),
                        primaryLorebook: primary,
                        extraLorebooks: extra,
                        approxTokens: Math.ceil((descLen + persLen + scenLen + fmLen) / 3.5),
                        fieldChars: { description: descLen, personality: persLen, scenario: scenLen, first_mes: fmLen },
                    };
                }),
            };
        }
        case 'get_card_fields':
        case 'get_char_info': {
            let charCtx = null;
            if (toolInput?.character) {
                charCtx = resolveCharacterByName(toolInput.character, null, { allowGlobal: true });
                if (!charCtx) {
                    return { error: `Character "${toolInput.character}" not found. Call list_all_characters to see installed cards.` };
                }
            }
            if (!charCtx) {
                charCtx = ctx.characters?.[ctx.characterId] || getWorkspaceCharacterEntities()[0]?.char || null;
            }
            if (!charCtx) return { error: 'No active or workspace character specified.' };

            const requestedFields = Array.isArray(toolInput?.fields) && toolInput.fields.length
                ? toolInput.fields
                : ['description', 'personality', 'scenario'];
            const { primary, extra } = getCharacterBoundLorebooks(charCtx);
            const result = {
                name: charCtx.name || '',
                avatar: charCtx.avatar || '',
                bound_lorebooks: { primary, extra },
            };
            const d = charCtx.data || {};
            for (const f of requestedFields) {
                if (f === 'tags') result.tags = getTagsForCharacter(charCtx);
                else if (f === 'lorebooks') result.lorebooks = { primary, extra };
                else if (f === 'alternate_greetings') {
                    const arr = Array.isArray(d.alternate_greetings) ? d.alternate_greetings : [];
                    result.alternate_greetings = arr.map((text, idx) => ({ index: idx + 1, text }));
                } else if (f === 'authors_note') {
                    result.authors_note = getCharFieldValue(charCtx, 'authors_note');
                } else if (f === 'creator_notes') {
                    result.creator_notes = d.creator_notes || charCtx.creator_notes || charCtx.creatorcomment || '';
                } else if (f === 'creator') {
                    result.creator = d.creator || charCtx.creator || '';
                } else if (f === 'character_version') {
                    result.character_version = d.character_version || charCtx.character_version || '';
                } else if (f === 'depth_prompt') {
                    result.depth_prompt = d.extensions?.depth_prompt || null;
                } else {
                    result[f] = d[f] ?? charCtx[f] ?? '';
                }
            }
            return result;
        }
        case 'get_chat_stats': {
            const msgs = ctx.chat || [];
            const userMsgs = msgs.filter(m => m.is_user);
            const asMsgs = msgs.filter(m => !m.is_user);
            const totalChars = msgs.reduce((s, m) => s + (m.mes || '').length, 0);
            return {
                total_messages: msgs.length,
                user_messages: userMsgs.length,
                assistant_messages: asMsgs.length,
                approx_tokens: Math.ceil(totalChars / 3.5),
                first_message_index: 0,
                last_message_index: msgs.length - 1,
                char_name: ctx.name2 || 'Character',
                user_name: ctx.name1 || 'User',
            };
        }
        case 'get_recent_messages': {
            const msgs = ctx.chat || [];
            const count = Math.min(toolInput.count ?? 10, 50);
            const fromEnd = toolInput.from_end !== false;
            const role = toolInput.role || 'all';
            let filtered = msgs.map((m, i) => ({ ...m, _idx: i }));
            if (role === 'user') filtered = filtered.filter(m => m.is_user);
            if (role === 'assistant') filtered = filtered.filter(m => !m.is_user);
            if (fromEnd) filtered = filtered.slice(-count);
            else filtered = filtered.slice(0, count);
            return {
                messages: filtered.map(m => ({
                    index: m._idx,
                    role: m.is_user ? 'user' : 'assistant',
                    name: m.name || (m.is_user ? (ctx.name1 || 'User') : (ctx.name2 || 'Character')),
                    content: (m.mes || '').length > 600 ? m.mes.slice(0, 600) + '...[truncated]' : (m.mes || ''),
                })),
                note: 'Use "index" values in chat-changes proposals for precise targeting.',
            };
        }
        case 'list_personas': {
            return listPersonas();
        }
        case 'get_persona': {
            return getPersona(toolInput?.persona || toolInput?.name || toolInput?.avatarId || null);
        }
        default: return { error: `Unknown tool: ${toolName}` };
    }
}

export function parseToolCallsFromText(text) {
    const results = [];
    const re = /```tool_call\n?([\s\S]*?)(?:```|$)/gi;
    let m;
    while ((m = re.exec(text)) !== null) {
        const rawBlock = m[1].trim();
        if (!rawBlock) continue;

        let extracted = [];

        try {
            const parsed = JSON.parse(rawBlock);
            if (Array.isArray(parsed)) {
                extracted = parsed.filter(p => p && p.name).map(p => ({ name: p.name, input: p.input || {} }));
            } else if (parsed && parsed.name) {
                extracted.push({ name: parsed.name, input: parsed.input || {} });
            }
        } catch (_) {}

        if (!extracted.length) {
            try {
                const fixedRaw = '[' + rawBlock.replace(/}\s*{/g, '},{') + ']';
                const parsed = JSON.parse(fixedRaw);
                if (Array.isArray(parsed)) {
                    extracted = parsed.filter(p => p && p.name).map(p => ({ name: p.name, input: p.input || {} }));
                }
            } catch (_) {}
        }

        if (!extracted.length) {
            const lines = rawBlock.split('\n');
            for (const line of lines) {
                if (!line.trim()) continue;
                try {
                    const parsed = JSON.parse(line.trim());
                    if (parsed && parsed.name) {
                        extracted.push({ name: parsed.name, input: parsed.input || {} });
                    }
                } catch (_) {}
            }
        }

        if (!extracted.length) {
            const nameMatch = rawBlock.match(/"name"\s*:\s*"([^"]+)"/);
            if (nameMatch) {
                extracted.push({ name: nameMatch[1], input: {} });
            } else {
                extracted.push({ name: 'parsing...', input: {} });
            }
        }

        results.push(...extracted);
    }
    return results;
}

// ─── Lenient parsing for running tools ───────────────────────────────────────
// Models do not always use the exact ```tool_call format. Gemini tends to write ```tool_code
// with a Python-style call, Hermes/Qwen-style models use <tool_call> tags, and some put JSON
// with "arguments" in a ```json block. These are only accepted for known tool names.

const KNOWN_TOOL_NAMES = () => new Set([
    ...TOOL_DEFINITIONS.map(t => t.name),
    'get_lorebooks',
    'search_lorebook_entry',
    'get_char_info',
    READ_PRESET_TOOL.name,
    GET_CARD_CRAFT_GUIDE_TOOL.name,
]);

function _normalizeCall(obj, known) {
    if (!obj || typeof obj !== 'object') return null;
    const fn = obj.function && typeof obj.function === 'object' ? obj.function : obj;
    const name = fn.name || obj.tool || obj.tool_name;
    if (!name || !known.has(name)) return null;
    let input = fn.input ?? fn.arguments ?? fn.parameters ?? fn.args ?? obj.input ?? {};
    if (typeof input === 'string') { try { input = JSON.parse(input); } catch (_) { input = {}; } }
    return { name, input: input && typeof input === 'object' ? input : {} };
}

// Python-ish value: True/False/None, quotes, numbers, lists, dicts.
function _pyValue(raw) {
    const v = raw.trim()
        .replace(/\bTrue\b/g, 'true').replace(/\bFalse\b/g, 'false').replace(/\bNone\b/g, 'null')
        .replace(/'([^'\\]*(?:\\.[^'\\]*)*)'/g, (_, x) => JSON.stringify(x));
    return JSON.parse(v);
}

function _splitTopLevel(str) {
    const parts = [];
    let depth = 0, quote = null, cur = '';
    for (let i = 0; i < str.length; i++) {
        const ch = str[i];
        if (quote) { cur += ch; if (ch === '\\') { cur += str[++i] ?? ''; } else if (ch === quote) quote = null; continue; }
        if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
        if ('([{'.includes(ch)) depth++;
        if (')]}'.includes(ch)) depth--;
        if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; continue; }
        cur += ch;
    }
    if (cur.trim()) parts.push(cur);
    return parts;
}

function _parsePythonCall(src, known) {
    // First call to a known tool name, e.g. inside print(default_api.read_preset(all=True)).
    let name = null, argStart = -1;
    for (const m of src.matchAll(/(\w+)\s*\(/g)) {
        if (known.has(m[1])) { name = m[1]; argStart = m.index + m[0].length; break; }
    }
    if (!name) return null;
    let depth = 1, i = argStart, quote = null;
    for (; i < src.length && depth > 0; i++) {
        const ch = src[i];
        if (quote) { if (ch === '\\') i++; else if (ch === quote) quote = null; continue; }
        if (ch === '"' || ch === "'") quote = ch;
        else if (ch === '(') depth++;
        else if (ch === ')') depth--;
    }
    const args = src.slice(argStart, depth === 0 ? i - 1 : i);
    const input = {};
    for (const part of _splitTopLevel(args)) {
        const kv = part.match(/^\s*(\w+)\s*=\s*([\s\S]+)$/);
        if (!kv) continue;
        try { input[kv[1]] = _pyValue(kv[2]); } catch (_) { input[kv[1]] = kv[2].trim().replace(/^['"]|['"]$/g, ''); }
    }
    return { name, input };
}

function _parseCallBody(body, known) {
    const raw = body.trim();
    if (!raw) return [];
    try {
        const parsed = JSON.parse(raw);
        return (Array.isArray(parsed) ? parsed : [parsed]).map(x => _normalizeCall(x, known)).filter(Boolean);
    } catch (_) { /* not JSON */ }
    const py = _parsePythonCall(raw, known);
    return py ? [py] : [];
}

// Tool calls to run for a reply: the standard format first, then common variants.
export function parseToolCallsLenient(text) {
    if (typeof text !== 'string' || !text) return [];
    const known = KNOWN_TOOL_NAMES();
    const strict = parseToolCallsFromText(text).filter(c => c.name !== 'parsing...');
    if (strict.length) return strict;
    const calls = [];
    const fence = /```(?:tool_code|tool_use|tool_calls?|function_call|tool|python|json)[^\n]*\n([\s\S]*?)```/gi;
    for (const m of text.matchAll(fence)) calls.push(..._parseCallBody(m[1], known));
    const tags = /<(tool_call|function_call|tool_use)>([\s\S]*?)<\/\1>/gi;
    for (const m of text.matchAll(tags)) calls.push(..._parseCallBody(m[2], known));
    return calls;
}

// Whether a reply looks like it meant to call a tool (for diagnostics when nothing parsed).
export function mentionsToolCall(text) {
    if (typeof text !== 'string' || !text) return false;
    if (/```tool|<tool_call>|<function_call>/i.test(text)) return true;
    return [...KNOWN_TOOL_NAMES()].some(n => text.includes(n));
}

export function stripToolCallsFromText(text) {
    return text.replace(/```tool_call[\s\S]*?```/gi, '').trim();
}

export function buildToolCallsSystemBlock() {
    const tools = getEnabledTools();
    if (!tools.length) return '';
    const s = getSettings();

    const fmtType = (prop) => {
        if (!prop) return 'any';
        if (Array.isArray(prop.enum)) return prop.enum.map(v => JSON.stringify(v)).join('|');
        if (prop.type === 'array') return `${prop.items?.type || 'any'}[]`;
        return prop.type || 'any';
    };

    const formatSignature = (schema) => {
        const props = schema?.properties;
        if (!props || Object.keys(props).length === 0) return '()';
        const req = new Set(schema?.required || []);
        const parts = Object.entries(props).map(([k, p]) => `${k}${req.has(k) ? '' : '?'}: ${fmtType(p)}`);
        return `(${parts.join(', ')})`;
    };

    const toolsList = tools.map(t =>
        `- **${t.name}**${formatSignature(t.schema)} — ${t.description}`
    ).join('\n');

    let prompt = getToolsSystemPromptText(s);
    if (!prompt.includes('{{tools_list}}')) {
        prompt += '\n\nTools available:\n{{tools_list}}';
    }
    if (!prompt.includes('{{tool_call_format}}')) {
        prompt = prompt.replace('Format requirement:', 'Format requirement:\n{{tool_call_format}}');
    }

    const finalPrompt = prompt
        .replace('{{tools_list}}', toolsList)
        .replace('{{tool_call_format}}', TOOL_CALL_FORMAT_BLOCK);

    return '\n\n' + _ensureWrapped(finalPrompt, 'tool_calls_system');
}