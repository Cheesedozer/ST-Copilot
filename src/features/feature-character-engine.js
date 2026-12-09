import { EXT_DISPLAY, CHAR_EDIT_FORMAT_BLOCK, CHAR_CREATE_FORMAT_BLOCK, DEFAULT_CHAR_EDIT_DIRECTIVE, DEFAULT_CARD_GUIDE_PROMPT } from '../constants.js';
import { getSettings, saveSettings, getCurrentSession } from '../session.js';
import { _dbgAdd } from '../utils/util-debug.js';
import { escHtml } from '../utils/util-dom.js';
import { _sanitizeProposedTags, applySearchReplaceToField, _repairJSON, _ensureWrapped } from '../utils/util-text.js';
import { getTagsForCharacter, getUserPersona, getAuthorsNote } from '../utils/util-st.js';
import { _getAspectEvolutiaCharFields, _getAspectEvolutiaPersonaFields } from '../integrations/integ-evolutia.js';
import { createBackup, getBackup, registerUndoStepHandler } from '../core/backup.js';
import { refreshCharacter, getActivePersonaId, resolveCharacterEntity } from '../core/st-bridge.js';

export function getEffectiveCharField(settings, k) {
    const ovKey = 'charField_' + k;
    if (settings[ovKey] !== undefined) return settings[ovKey];
    return !!(settings.charEditFields || {})[k];
}

export function isCharacterExcluded(settings, charId) {
    return (settings.charMgrExcluded || []).includes(charId);
}

export function setCharacterExcluded(settings, charId, excluded) {
    if (!Array.isArray(settings.charMgrExcluded)) settings.charMgrExcluded = [];
    const idx = settings.charMgrExcluded.indexOf(charId);
    if (excluded && idx === -1) settings.charMgrExcluded.push(charId);
    else if (!excluded && idx !== -1) settings.charMgrExcluded.splice(idx, 1);
}

export function getCharFieldOverride(settings, charId, field) {
    return (settings.charMgrFieldOverrides || {})[charId]?.[field];
}

export function setCharFieldOverride(settings, charId, field, value) {
    if (!settings.charMgrFieldOverrides) settings.charMgrFieldOverrides = {};
    if (!settings.charMgrFieldOverrides[charId]) settings.charMgrFieldOverrides[charId] = {};
    if (value === undefined) delete settings.charMgrFieldOverrides[charId][field];
    else settings.charMgrFieldOverrides[charId][field] = value;
}

export function getEffectiveCharFieldForChar(settings, charId, field) {
    const ov = getCharFieldOverride(settings, charId, field);
    return ov !== undefined ? ov : getEffectiveCharField(settings, field);
}

export function getActiveCharacterEntities() {
    const ctx = SillyTavern.getContext();
    const entities = [];
    const seen = new Set();
    const pushChar = char => {
        if (char && !seen.has(char.avatar)) {
            seen.add(char.avatar);
            entities.push({ id: char.avatar, name: char.name, avatar: char.avatar, char, isPersona: false });
        }
    };

    if (ctx.groupId) {
        const group = (ctx.groups || []).find(g => g.id === ctx.groupId);
        (group?.members || []).forEach(m => {
            const avatarId = typeof m === 'string' ? m : (m?.avatar || m?.id);
            pushChar((ctx.characters || []).find(c => c.avatar === avatarId));
        });
    } else {
        pushChar(ctx.characters?.[ctx.characterId]);
    }
    return entities;
}
export function buildSingleCharacterBlock(settings, entity) {
    const ctx = SillyTavern.getContext();
    const { char, id: charId } = entity;
    const d = char.data || {};
    const parts = [];
    const eff = field => getEffectiveCharFieldForChar(settings, charId, field);

    const charTags = getTagsForCharacter(char);
    if (eff('tags') && charTags.length) parts.push(`<tags>\n${charTags.join(', ')}\n</tags>`);

    const sysPrompt = d.system_prompt || char.system_prompt;
    if (eff('system_prompt') && sysPrompt) parts.push(`<character_system_prompt_override>\n${sysPrompt}\n</character_system_prompt_override>`);

    const postHist = d.post_history_instructions || char.post_history_instructions;
    if (eff('post_history_instructions') && postHist) parts.push(`<post_history_instructions>\n${postHist}\n</post_history_instructions>`);

    const simple = {
        description: d.description || char.description,
        personality: d.personality || char.personality,
        scenario: d.scenario || char.scenario,
        first_mes: d.first_mes || char.first_mes,
        mes_example: d.mes_example || char.mes_example,
        creator_notes: d.creator_notes || char.creator_notes || char.creatorcomment,
    };

    const isMainChar = char.avatar === ctx.characters?.[ctx.characterId]?.avatar;
    if (isMainChar && getSettings().useAspectEvolutia) {
        const aeFields = _getAspectEvolutiaCharFields();
        if (aeFields && aeFields.length) {
            delete simple.description;
            aeFields.forEach(f => parts.push(`<evolutia_char_field name="${escHtml(f.name)}">\n${f.content}\n</evolutia_char_field>`));
        }
    }

    for (const [key, val] of Object.entries(simple)) {
        if (eff(key) && val) parts.push(`<${key}>\n${val}\n</${key}>`);
    }

    if (eff('alternate_greetings') && Array.isArray(d.alternate_greetings) && d.alternate_greetings.length) {
        const agMap = settings.altGreetingIndices || {};
        const indices = Array.isArray(agMap[charId]) ? agMap[charId] : d.alternate_greetings.map((_, i) => i);
        const filtered = indices.filter(i => i >= 0 && i < d.alternate_greetings.length);
        if (filtered.length) {
            const gs = filtered.map(i => `  <greeting id="${i+1}">\n${d.alternate_greetings[i]}\n  </greeting>`).join('\n');
            parts.push(`<alternate_greetings>\n${gs}\n</alternate_greetings>`);
        }
    }

    if (eff('authors_note') && isMainChar) {
        const an = getAuthorsNote();
        if (an) parts.push(`<authors_note>\n${an}\n</authors_note>`);
    }

    if (!parts.length) return '';
    return `<character name="${escHtml(char.name)}">\n${parts.join('\n\n')}\n</character>`;
}

export const buildSingleCharacterBlockForEntity = buildSingleCharacterBlock;

export function buildCharacterContextBlock(settings) {
    const entities = getActiveCharacterEntities();
    if (!entities.length) return '';
    const excluded = new Set(settings.charMgrExcluded || []);
    const blocks = entities
        .filter(ent => !excluded.has(ent.id))
        .map(ent => buildSingleCharacterBlock(settings, ent))
        .filter(Boolean);
    if (!blocks.length) return '';
    return `<characters>\n${blocks.join('\n\n')}\n</characters>`;
}

export function buildCharEditAIInstructions(settings) {
    if (!settings.charEditAIEnabled) return '';
    const baseFields = ['name', 'tags', 'description', 'personality', 'scenario', 'first_mes', 'mes_example', 'authors_note', 'alternate_greetings', 'system_prompt', 'post_history_instructions', 'creator_notes'];
    const fieldsList = baseFields.filter(k => k === 'name' || getEffectiveCharField(settings, k));
    const enabledFields = fieldsList.join(', ') || 'all fields';
    
    const aeCharFields = settings.useAspectEvolutia ? _getAspectEvolutiaCharFields() : null;
    const aeUserFields = settings.useAspectEvolutia && settings.includeUserPersonality ? _getAspectEvolutiaPersonaFields() : null;
    
    let evolutiaDocs = '';
    if (aeCharFields || aeUserFields) {
        evolutiaDocs = `\n\n<aspect_evolutia_integration>\nDynamic fields are currently managing descriptions. To edit them, target their specific virtual names.\n`;
        if (aeCharFields && aeCharFields.length) {
            evolutiaDocs += `Character Aspect Fields:\n` + aeCharFields.map(f => `- Field: "evolutia_char:${f.name}"`).join('\n') + `\n`;
        }
        if (aeUserFields && aeUserFields.length) {
            evolutiaDocs += `User Aspect Fields:\n` + aeUserFields.map(f => `- Field: "evolutia_user:${f.name}"`).join('\n') + `\n`;
        }
        evolutiaDocs += `Example: <replace field="evolutia_char:FieldName">...</replace>\n</aspect_evolutia_integration>`;
    }
    
    const base = (settings.charEditPrompt || DEFAULT_CHAR_EDIT_DIRECTIVE.trim())
        .replace('{{char_edit_fields}}', enabledFields)
        .replace('{{char_edit_format}}', CHAR_EDIT_FORMAT_BLOCK)
        .replace('{{char_create_format}}', CHAR_CREATE_FORMAT_BLOCK);
        
    return _ensureWrapped(`${base}${evolutiaDocs}`, 'character_management');
}

export function getEffectiveCardGuideMode(settings) {
    if (!settings?.charEditAIEnabled) return 'off';
    if (settings.cardGuideMode === 'always' || settings.cardGuideMode === 'on_demand' || settings.cardGuideMode === 'off') {
        return settings.cardGuideMode;
    }
    return settings.cardGuideEnabled === false ? 'off' : 'always';
}

export function getCardCraftGuideText(settings) {
    return (typeof settings?.cardGuidePrompt === 'string' && settings.cardGuidePrompt.trim())
        ? settings.cardGuidePrompt.trim()
        : DEFAULT_CARD_GUIDE_PROMPT.trim();
}

// The card craft guide rides along with character editing: it only shapes how cards are
// written and reviewed, so it is pointless (and costs tokens) when editing is off.
export function buildCardGuideInstructions(settings) {
    const mode = getEffectiveCardGuideMode(settings);
    if (mode === 'off') return '';
    if (mode === 'on_demand') {
        return `<card_craft_guide_available>\nBefore creating, reviewing, or heavily rewriting a character card, call the \`get_card_craft_guide\` tool to load the user's card-craft standards.\n</card_craft_guide_available>`;
    }
    return _ensureWrapped(getCardCraftGuideText(settings), 'card_craft_guide');
}

function _levenshtein(a, b) {
    a = String(a); b = String(b);
    const m = a.length, n = b.length;
    if (!m) return n;
    if (!n) return m;
    const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
    for (let i = 0; i <= m; i++) dp[i][0] = i;
    for (let j = 0; j <= n; j++) dp[0][j] = j;
    for (let i = 1; i <= m; i++) {
        for (let j = 1; j <= n; j++) {
            dp[i][j] = a[i-1] === b[j-1] ? dp[i-1][j-1] : 1 + Math.min(dp[i-1][j], dp[i][j-1], dp[i-1][j-1]);
        }
    }
    return dp[m][n];
}

function _getSessionScopeCharacterEntities() {
    const ctx = SillyTavern.getContext();
    const active = getActiveCharacterEntities();
    const seen = new Set(active.map(e => e.id));
    const list = [...active];
    try {
        const sess = getCurrentSession?.() || null;
        const wsItems = Array.isArray(sess?.workspace?.items) ? sess.workspace.items : [];
        for (const it of wsItems) {
            if (it.type !== 'character' || !it.id || seen.has(it.id)) continue;
            const c = (ctx.characters || []).find(ch => ch && (ch.avatar === it.id || ch.name === it.id));
            if (c && !seen.has(c.avatar)) {
                seen.add(c.avatar);
                list.push({ id: c.avatar, name: c.name, avatar: c.avatar, char: c, isPersona: false });
            }
        }
    } catch (_) {}
    return list;
}

function _matchCharInList(aiName, list) {
    if (!aiName || !list?.length) return null;
    const normAi = aiName.toLowerCase().trim();
    const stem = s => String(s || '').replace(/\.png$/i, '').toLowerCase().trim();

    let found = list.find(e => e.char.name === aiName || e.char.avatar === aiName);
    if (found) return found.char;

    found = list.find(e => e.char.name?.toLowerCase().trim() === normAi || stem(e.char.avatar) === normAi);
    if (found) return found.char;

    found = list.find(e => {
        const n = (e.char.name || '').toLowerCase().trim();
        return n && (n.includes(normAi) || normAi.includes(n));
    });
    if (found) return found.char;

    let best = null, bestDist = Infinity;
    for (const e of list) {
        const dist = _levenshtein(normAi, (e.char.name || '').toLowerCase().trim());
        if (dist < bestDist) { bestDist = dist; best = e.char; }
    }
    if (best && bestDist <= 2) return best;
    return null;
}

export function resolveCharacterByName(aiName, entities = null, { allowGlobal = true } = {}) {
    if (!aiName) return null;
    const ctx = SillyTavern.getContext();
    const scopedList = entities || _getSessionScopeCharacterEntities();

    const scopedMatch = _matchCharInList(aiName, scopedList);
    if (scopedMatch) return scopedMatch;

    if (!entities && allowGlobal && Array.isArray(ctx.characters) && ctx.characters.length) {
        const globalEntities = ctx.characters
            .filter(c => c && c.avatar)
            .map(c => ({ id: c.avatar, name: c.name, avatar: c.avatar, char: c, isPersona: false }));
        const globalMatch = _matchCharInList(aiName, globalEntities);
        if (globalMatch) return globalMatch;
    }

    const normAi = aiName.toLowerCase().trim();
    if (scopedList.length === 1 && (!Array.isArray(ctx.characters) || ctx.characters.length <= 1)) {
        const userName = (ctx.name1 || '').toLowerCase().trim();
        if (normAi !== userName) return scopedList[0].char;
    }

    return null;
}

export function groupChangesByCharacter(changes) {
    const ctx = SillyTavern.getContext();
    const scopedEntities = _getSessionScopeCharacterEntities();
    const allCharsCount = Array.isArray(ctx.characters) ? ctx.characters.length : scopedEntities.length;
    const groups = new Map();

    for (const change of changes) {
        let resolvedChar = change.char ? resolveCharacterByName(change.char, null, { allowGlobal: true }) : null;
        if (!resolvedChar && change.char && (scopedEntities.length > 1 || allCharsCount > 1) && change.field !== 'user_persona') {
            // Never guess when multiple characters exist—writing into the wrong card corrupts canon.
            _dbgAdd('CHAR_ROUTE_UNRESOLVED', { char: change.char, field: change.field });
            if (typeof toastr !== 'undefined') toastr.warning(`[CharEdit] No character named "${escHtml(change.char)}"; skipped its "${escHtml(change.field)}" change.`, EXT_DISPLAY, { timeOut: 8000 });
            continue;
        }
        if (!resolvedChar) {
            if (scopedEntities.length === 1) resolvedChar = scopedEntities[0].char;
            else resolvedChar = ctx.characters?.[ctx.characterId] || scopedEntities[0]?.char || null;
        }
        if (!resolvedChar) continue;
        const key = resolvedChar.avatar;
        if (!groups.has(key)) groups.set(key, { char: resolvedChar, changes: [] });
        groups.get(key).changes.push(change);
    }
    return Array.from(groups.values());
}

// Accepts double-quoted, single-quoted and unquoted attribute values.
function _parseTagAttrs(attrStr) {
    const attrs = {};
    const re = /([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
    let m;
    while ((m = re.exec(attrStr || '')) !== null) attrs[m[1]] = m[2] ?? m[3] ?? m[4];
    if (attrs.field) attrs.field = _normalizeFieldName(attrs.field);
    return attrs;
}

// Common names models use for card fields, mapped to the internal field ids.
const FIELD_ALIASES = {
    first_message: 'first_mes', greeting: 'first_mes',
    example_dialogue: 'mes_example', example_dialogues: 'mes_example', mes_examples: 'mes_example', examples: 'mes_example',
    main_prompt: 'system_prompt', system_prompt_override: 'system_prompt',
    post_history: 'post_history_instructions', jailbreak: 'post_history_instructions',
    persona: 'user_persona', persona_description: 'user_persona',
    alternate_greeting: 'alternate_greetings', alt_greetings: 'alternate_greetings',
    author_note: 'authors_note', authors_notes: 'authors_note',
    creator_note: 'creator_notes', creators_notes: 'creator_notes', creator_comment: 'creator_notes', creatorcomment: 'creator_notes',
};

function _normalizeFieldName(field) {
    const f = String(field).trim();
    if (/^evolutia_(char|user):/.test(f)) return f;
    const key = f.toLowerCase().replace(/[\s-]+/g, '_');
    return FIELD_ALIASES[key] || key;
}

function _matchTagsWithAttrs(xml, tagName) {
    const re = new RegExp(`<${tagName}(\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}\\s*>`, 'g');
    const out = [];
    let m;
    while ((m = re.exec(xml)) !== null) out.push({ attrs: _parseTagAttrs(m[1]), content: m[2] });
    return out;
}

// Block names the model may use. The prompt asks for the first one; the others are
// tolerated because older prompts (and some models) use them.
const CHAR_CHANGES_BLOCK = '(?:character-changes|character-edits?)(?![\\w-])';
const CHAR_CREATE_BLOCK = '(?:character-creation|character-create)(?![\\w-])';

function _extractFencedBlock(text, namePattern) {
    const strict = text.match(new RegExp('```' + namePattern + '[^\\S\\r\\n]*\\r?\\n?([\\s\\S]*?)```'));
    if (strict) return strict[1];
    const open = text.match(new RegExp('```' + namePattern + '[^\\S\\r\\n]*\\r?\\n?([\\s\\S]*)$'));
    return open ? open[1] : null;
}

const HAS_DIFF_MARKER_RE = /<{5,}[ \t]*(?:SEARCH|ANCHOR)/;

// Parses "<<<<<<< ANCHOR / ======= / >>>>>>> REPLACE" patches. Tolerates the anchor on the
// same line as the marker, extra spaces, and a missing closing marker.
export function parseAnchorPatches(content) {
    const re = /<{5,}[ \t]*(?:SEARCH|ANCHOR)[ \t]*\r?\n?([\s\S]*?)\r?\n?[ \t]*={5,}[ \t]*\r?\n?([\s\S]*?)(?:\r?\n?[ \t]*>{5,}[ \t]*REPLACE[ \t]*|(?=<{5,}[ \t]*(?:SEARCH|ANCHOR))|$)/g;
    const patches = [];
    let m;
    while ((m = re.exec(content)) !== null) {
        if (m[0] === '') { re.lastIndex++; continue; }
        const search = m[1].trim();
        if (!search) continue;
        patches.push({ search, replace: m[2].replace(/^\r?\n/, '').replace(/\r?\n[ \t]*$/, '') });
    }
    return patches;
}

function _normalizeStructuredOp(rawOp, defaultChar) {
    if (!rawOp || typeof rawOp !== 'object') return null;
    const charName = rawOp.char || rawOp.character || defaultChar || null;
    const op = String(rawOp.op || rawOp.action || '').trim().toLowerCase();
    const field = rawOp.field ? _normalizeFieldName(rawOp.field) : null;

    const normPatches = (arr, singleAnchor, singleReplace) => {
        if (Array.isArray(arr)) {
            return arr
                .filter(p => p && typeof p === 'object')
                .map(p => ({ search: String(p.search || p.anchor || ''), replace: String(p.replace ?? '') }))
                .filter(p => p.search);
        }
        if (singleAnchor) return [{ search: String(singleAnchor), replace: String(singleReplace ?? '') }];
        return [];
    };

    const normTagsArr = (t) => {
        if (Array.isArray(t)) return t.map(x => String(x || '').trim()).filter(Boolean);
        if (typeof t === 'string') return _sanitizeProposedTags(t).split(',').map(s => s.trim()).filter(Boolean);
        return [];
    };

    switch (op) {
        case 'set_field':
        case 'overwrite': {
            if (!field) return null;
            if (field === 'tags') {
                return { field: 'tags', action: 'set_tags', tags: normTagsArr(rawOp.value ?? rawOp.tags), value: normTagsArr(rawOp.value ?? rawOp.tags).join(', '), char: charName };
            }
            const item = { field, action: 'overwrite', value: rawOp.value ?? '', char: charName };
            if (rawOp.index !== undefined) item.index = parseInt(rawOp.index, 10);
            return item;
        }
        case 'patch_field':
        case 'replace': {
            if (!field) return null;
            const patches = normPatches(rawOp.patches, rawOp.anchor || rawOp.search, rawOp.replace);
            if (!patches.length) return null;
            const item = { field, action: 'replace', patches, char: charName };
            if (rawOp.index !== undefined) item.index = parseInt(rawOp.index, 10);
            return item;
        }
        case 'prepend_field':
        case 'prepend': {
            if (!field) return null;
            const item = { field, action: 'prepend', value: String(rawOp.value ?? rawOp.text ?? ''), char: charName };
            if (rawOp.index !== undefined) item.index = parseInt(rawOp.index, 10);
            return item;
        }
        case 'append_field':
        case 'append_text': {
            if (!field) return null;
            const item = { field, action: 'append_text', value: String(rawOp.value ?? rawOp.text ?? ''), char: charName };
            if (rawOp.index !== undefined) item.index = parseInt(rawOp.index, 10);
            return item;
        }
        case 'add_greeting':
        case 'append': {
            if (op === 'append' && field && field !== 'alternate_greetings') {
                return { field, action: 'append_text', value: String(rawOp.value ?? rawOp.text ?? ''), char: charName };
            }
            return { field: 'alternate_greetings', action: 'add_greeting', value: String(rawOp.text ?? rawOp.value ?? ''), char: charName };
        }
        case 'replace_greeting': {
            const index = parseInt(rawOp.index, 10);
            if (!Number.isFinite(index) || index < 1) return null;
            return { field: 'alternate_greetings', action: 'replace_greeting', index, value: String(rawOp.text ?? rawOp.value ?? ''), char: charName };
        }
        case 'patch_greeting': {
            const index = parseInt(rawOp.index, 10);
            const patches = normPatches(rawOp.patches, rawOp.anchor || rawOp.search, rawOp.replace);
            if (!Number.isFinite(index) || index < 1 || !patches.length) return null;
            return { field: 'alternate_greetings', action: 'patch_greeting', index, patches, char: charName };
        }
        case 'remove_greeting':
        case 'delete_greeting': {
            const index = parseInt(rawOp.index, 10);
            if (!Number.isFinite(index) || index < 1) return null;
            return { field: 'alternate_greetings', action: 'remove_greeting', index, char: charName };
        }
        case 'reorder_greetings': {
            if (!Array.isArray(rawOp.order) || !rawOp.order.length) return null;
            const order = rawOp.order.map(n => parseInt(n, 10)).filter(Number.isFinite);
            if (!order.length) return null;
            return { field: 'alternate_greetings', action: 'reorder_greetings', order, char: charName };
        }
        case 'add_tags':
            return { field: 'tags', action: 'add_tags', tags: normTagsArr(rawOp.tags ?? rawOp.value), char: charName };
        case 'remove_tags':
            return { field: 'tags', action: 'remove_tags', tags: normTagsArr(rawOp.tags ?? rawOp.value), char: charName };
        case 'set_tags':
            return { field: 'tags', action: 'set_tags', tags: normTagsArr(rawOp.tags ?? rawOp.value), char: charName };
        case 'rename_character':
        case 'rename': {
            const newName = String(rawOp.name ?? rawOp.value ?? '').trim();
            if (!newName) return null;
            return { field: 'name', action: 'rename_character', value: newName, char: charName };
        }
        default:
            return null;
    }
}

function _parseStructuredCharChangesJSON(raw) {
    const trimmed = raw.trim();
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
    let parsed = null;
    try { parsed = JSON.parse(trimmed); } catch (_) {
        try { parsed = JSON.parse(_repairJSON(trimmed)); } catch (_2) { return null; }
    }
    if (!parsed || typeof parsed !== 'object') return null;

    const out = [];
    const consumeGroup = (grp) => {
        if (!grp || typeof grp !== 'object') return;
        const defaultChar = grp.character || grp.char || null;
        if (Array.isArray(grp.ops)) {
            for (const op of grp.ops) {
                const n = _normalizeStructuredOp(op, defaultChar);
                if (n) out.push(n);
            }
        } else if (Array.isArray(grp.changes)) {
            for (const op of grp.changes) {
                const n = _normalizeStructuredOp(op, defaultChar);
                if (n) out.push(n);
            }
        } else if (grp.op || grp.action) {
            const n = _normalizeStructuredOp(grp, defaultChar);
            if (n) out.push(n);
        }
    };

    if (Array.isArray(parsed)) {
        for (const entry of parsed) consumeGroup(entry);
    } else if (Array.isArray(parsed.characters)) {
        for (const entry of parsed.characters) consumeGroup(entry);
    } else {
        consumeGroup(parsed);
    }
    return out.length ? out : null;
}

export function parseCharChangesFromText(text) {
    const raw = _extractFencedBlock(text, CHAR_CHANGES_BLOCK);
    if (!raw) return null;

    // Prefer structured JSON format when the block is JSON; fall back to legacy XML.
    const structured = _parseStructuredCharChangesJSON(raw);
    if (structured) return structured;

    const xml = _repairCharChangesXML(raw);
    const changes = [];

    const replaceByKey = {};
    for (const { attrs, content } of _matchTagsWithAttrs(xml, 'replace')) {
        const field = attrs.field;
        if (!field) continue;
        const charName = attrs.char || null;
        const index = attrs.index ? parseInt(attrs.index, 10) : undefined;
        const key = `${charName || ''}::${field}${index !== undefined ? `_${index}` : ''}`;

        const patches = parseAnchorPatches(content).map(p => field === 'tags'
            ? { search: _sanitizeProposedTags(p.search), replace: _sanitizeProposedTags(p.replace) }
            : p);
        if (!patches.length && HAS_DIFF_MARKER_RE.test(content)) {
            // A broken patch must never fall through to a full overwrite of the field.
            // (Also the normal state of a patch that is still streaming in.)
            _dbgAdd('CHAR_PATCH_UNPARSEABLE', { field, content: content.slice(0, 300) });
            continue;
        }
        if (!patches.length) {
            let val = content.trim();
            if (field === 'tags') val = _sanitizeProposedTags(val);
            const item = { field, action: 'overwrite', value: val, char: charName };
            if (index !== undefined) item.index = index;
            changes.push(item);
            continue;
        }
        if (!replaceByKey[key]) {
            const item = { field, action: 'replace', patches, char: charName };
            if (index !== undefined) item.index = index;
            replaceByKey[key] = item;
        } else {
            replaceByKey[key].patches.push(...patches);
        }
    }
    for (const item of Object.values(replaceByKey)) changes.push(item);

    for (const { attrs, content } of _matchTagsWithAttrs(xml, 'overwrite')) {
        if (!attrs.field) continue;
        let val = content.trim();
        if (attrs.field === 'tags') val = _sanitizeProposedTags(val);
        const item = { field: attrs.field, action: 'overwrite', value: val, char: attrs.char || null };
        if (attrs.index) item.index = parseInt(attrs.index, 10);
        changes.push(item);
    }

    for (const { attrs, content } of _matchTagsWithAttrs(xml, 'append')) {
        if (!attrs.field) continue;
        let val = content.trim();
        if (attrs.field === 'tags') val = _sanitizeProposedTags(val);
        // <append> adds a new entry for alternate_greetings; for text fields it means append_text.
        const action = attrs.field === 'alternate_greetings' ? 'append' : 'append_text';
        changes.push({ field: attrs.field, action, value: val, char: attrs.char || null });
    }

    for (const { attrs, content } of _matchTagsWithAttrs(xml, 'prepend')) {
        if (!attrs.field) continue;
        let val = content.trim();
        if (attrs.field === 'tags') val = _sanitizeProposedTags(val);
        const item = { field: attrs.field, action: 'prepend', value: val, char: attrs.char || null };
        if (attrs.index) item.index = parseInt(attrs.index, 10);
        changes.push(item);
    }

    for (const { attrs, content } of _matchTagsWithAttrs(xml, 'append_text')) {
        if (!attrs.field) continue;
        let val = content.trim();
        if (attrs.field === 'tags') val = _sanitizeProposedTags(val);
        const item = { field: attrs.field, action: 'append_text', value: val, char: attrs.char || null };
        if (attrs.index) item.index = parseInt(attrs.index, 10);
        changes.push(item);
    }

    return changes.length ? changes : null;
}

export function _repairCharChangesXML(raw) {
    let s = raw;
    const TAGS = ['replace', 'overwrite', 'append_text', 'append', 'prepend'];

    for (const tag of TAGS) {
        const openRe = new RegExp(`<${tag}(\\s[^>]*)?>`, 'g');
        const closeRe = new RegExp(`</${tag}>`, 'g');
        const parts = [];
        let lastIdx = 0;
        let openMatch;
        openRe.lastIndex = 0;
        const opens = [];
        while ((openMatch = openRe.exec(s)) !== null) opens.push(openMatch.index);

        if (opens.length === 0) continue;
        const closes = [];
        let cm;
        closeRe.lastIndex = 0;
        while ((cm = closeRe.exec(s)) !== null) closes.push(cm.index);

        if (opens.length <= closes.length) continue;

        const result = [];
        let cursor = 0;
        for (let i = 0; i < opens.length; i++) {
            const openStart = opens[i];
            const nextOpen = opens[i + 1] ?? Infinity;
            const closeAfterOpen = closes.find(ci => ci > openStart && ci < nextOpen);
            if (closeAfterOpen === undefined) {
                const insertAt = nextOpen === Infinity ? s.length : nextOpen;
                s = s.slice(0, insertAt) + `</${tag}>` + s.slice(insertAt);
                const shift = tag.length + 3;
                for (let j = i + 1; j < opens.length; j++) opens[j] += shift;
                for (let j = 0; j < closes.length; j++) { if (closes[j] >= insertAt) closes[j] += shift; }
                closes.push(insertAt);
                closes.sort((a, b) => a - b);
            }
        }
    }

    return s;
}

export function stripCharChangesBlock(text) {
    return text
        .replace(new RegExp('```' + CHAR_CHANGES_BLOCK + '[\\s\\S]*?```', 'g'), '')
        .replace(new RegExp('```' + CHAR_CHANGES_BLOCK + '[\\s\\S]*', 'g'), '')
        .trim();
}

export function parseCharCreationFromText(text) {
    const raw = _extractFencedBlock(text, CHAR_CREATE_BLOCK)?.trim();
    if (!raw) return null;
    try {
        const data = JSON.parse(raw);
        if (typeof data !== 'object' || Array.isArray(data)) return null;
        if (data.tags) {
            data.tags = _sanitizeProposedTags(Array.isArray(data.tags) ? JSON.stringify(data.tags) : String(data.tags));
        }
        return data;
    } catch (_) {}
    try {
        const data = JSON.parse(_repairJSON(raw));
        if (typeof data !== 'object' || Array.isArray(data)) return null;
        if (data.tags) {
            data.tags = _sanitizeProposedTags(Array.isArray(data.tags) ? JSON.stringify(data.tags) : String(data.tags));
        }
        return data;
    } catch (_) { return null; }
}

export function stripCharCreationBlock(text) {
    return text
        .replace(new RegExp('```' + CHAR_CREATE_BLOCK + '[\\s\\S]*?```', 'g'), '')
        .replace(new RegExp('```' + CHAR_CREATE_BLOCK + '[\\s\\S]*', 'g'), '')
        .trim();
}

export function getCharFieldValue(char, fieldId) {
    if (fieldId === 'user_persona') return getUserPersona();
    if (fieldId === 'tags') return getTagsForCharacter(char).join(', ');

    if (fieldId.startsWith('evolutia_char:')) {
        const aeName = fieldId.split('evolutia_char:')[1];
        const fields = _getAspectEvolutiaCharFields();
        const f = fields?.find(x => String(x.name).trim().toLowerCase() === String(aeName).trim().toLowerCase());
        return f ? f.content : '';
    }
    if (fieldId.startsWith('evolutia_user:')) {
        const aeName = fieldId.split('evolutia_user:')[1];
        const fields = _getAspectEvolutiaPersonaFields();
        const f = fields?.find(x => String(x.name).trim().toLowerCase() === String(aeName).trim().toLowerCase());
        return f ? f.content : '';
    }

    if (!char) return '';
    if (fieldId === 'name') return char.name || '';
    const d = char.data || {};
    if (fieldId === 'authors_note') return getAuthorsNote();
    if (fieldId === 'alternate_greetings') return Array.isArray(d.alternate_greetings) ? [...d.alternate_greetings] : [];
    if (fieldId === 'system_prompt') return d.system_prompt || char.system_prompt || '';
    if (fieldId === 'post_history_instructions') return d.post_history_instructions || char.post_history_instructions || '';
    if (fieldId === 'creator_notes') return d.creator_notes || char.creator_notes || char.creatorcomment || '';
    if (fieldId === 'creator') return d.creator || char.creator || '';
    if (fieldId === 'character_version') return d.character_version || char.character_version || '';
    if (fieldId === 'depth_prompt') return d.extensions?.depth_prompt || null;
    return d[fieldId] || char[fieldId] || '';
}

function _emitCharacterEdited(ctx, char) {
    const es = ctx.eventSource || (typeof window !== 'undefined' ? window.eventSource : null);
    const et = ctx.event_types || (typeof window !== 'undefined' ? window.event_types : null);
    if (!es || !et?.CHARACTER_EDITED) return;
    const id = (ctx.characters || []).findIndex(c => c.avatar === char.avatar);
    es.emit(et.CHARACTER_EDITED, { detail: { id: id >= 0 ? id : ctx.characterId, character: char } });
}

// Renaming a character makes SillyTavern rename its card file too (Old.png -> New.png).
// Point the caller's character object at the new file so later edits don't target the
// old, now missing, file (which the server answers with HTTP 500).
export function _adoptRenamedCard(char, newAvatar, newName) {
    if (!newAvatar) {
        const list = SillyTavern.getContext().characters || [];
        const oldAvatar = char.avatar;
        const stem = s => String(s || '').replace(/\.png$/i, '').replace(/\d+$/, '').toLowerCase();
        const candidates = list.filter(c => c && c.name === newName && c.avatar !== oldAvatar);
        const match = candidates.length === 1 ? candidates[0]
            : candidates.find(c => stem(c.avatar) === newName.toLowerCase());
        if (match) newAvatar = match.avatar;
    }
    if (newAvatar) char.avatar = newAvatar;
    char.name = newName;
    if (char.data) char.data.name = newName;
}

const V1_MIRROR_FIELDS = new Set(['description', 'personality', 'scenario', 'first_mes', 'mes_example']);
const V3_ARRAY_STRING_FIELDS = new Set(['group_only_greetings', 'source']);
const V3_OBJECT_FIELDS = new Set(['creator_notes_multilingual']);
const V3_READONLY_COMPLEX_FIELDS = new Set(['assets', 'character_book']);

/**
 * Validate a character card object before committing to SillyTavern.
 * Rejects corrupted shapes (such as non-array alternate_greetings/group_only_greetings or non-string items)
 * and checks V1/V2/V3 mirror consistency.
 */
export function validateCharacterCard(card) {
    const errors = [];
    if (!card || typeof card !== 'object') {
        return { ok: false, errors: ['Card object is missing'] };
    }
    const effectiveName = typeof card.name === 'string' && card.name.trim()
        ? card.name
        : (typeof card.data?.name === 'string' ? card.data.name : '');
    if (!effectiveName.trim()) {
        errors.push('Character name must be a non-empty string');
    }
    if (!card.data || typeof card.data !== 'object') {
        errors.push('Card V2/V3 data object is missing');
    } else {
        if (card.data.alternate_greetings !== undefined) {
            if (!Array.isArray(card.data.alternate_greetings)) {
                errors.push('data.alternate_greetings must be an array of strings');
            } else if (!card.data.alternate_greetings.every(g => typeof g === 'string')) {
                errors.push('Every entry in data.alternate_greetings must be a string');
            }
        }
        if (card.data.group_only_greetings !== undefined && card.data.group_only_greetings !== null) {
            if (!Array.isArray(card.data.group_only_greetings)) {
                errors.push('data.group_only_greetings must be an array of strings');
            } else if (!card.data.group_only_greetings.every(g => typeof g === 'string')) {
                errors.push('Every entry in data.group_only_greetings must be a string');
            }
        }
        if (card.data.nickname !== undefined && card.data.nickname !== null && typeof card.data.nickname !== 'string') {
            errors.push('data.nickname must be a string');
        }
        if (card.data.tags !== undefined) {
            if (!Array.isArray(card.data.tags)) {
                errors.push('data.tags must be an array of strings');
            } else if (!card.data.tags.every(t => typeof t === 'string')) {
                errors.push('Every entry in data.tags must be a string');
            }
        }
        for (const f of V1_MIRROR_FIELDS) {
            if (card[f] !== undefined && card.data[f] !== undefined && card[f] !== card.data[f]) {
                errors.push(`V1/V2 mismatch on "${f}"`);
            }
        }
        if (card.creatorcomment !== undefined && card.data.creator_notes !== undefined && card.creatorcomment !== card.data.creator_notes) {
            errors.push('V1/V2 mismatch between creatorcomment and data.creator_notes');
        }
    }
    return { ok: errors.length === 0, errors };
}

function _deepCloneSafe(obj) {
    try { return JSON.parse(JSON.stringify(obj)); } catch (_) { return {}; }
}

function _snapshotCard(char) {
    const d = char?.data && typeof char.data === 'object' ? _deepCloneSafe(char.data) : {};
    return {
        avatar: char.avatar,
        name: char.name || d.name || '',
        description: d.description ?? char.description ?? '',
        personality: d.personality ?? char.personality ?? '',
        scenario: d.scenario ?? char.scenario ?? '',
        first_mes: d.first_mes ?? char.first_mes ?? '',
        mes_example: d.mes_example ?? char.mes_example ?? '',
        creatorcomment: d.creator_notes ?? char.creatorcomment ?? '',
        tags: Array.isArray(d.tags) ? [...d.tags] : getTagsForCharacter(char),
        data: d,
    };
}

function _syncTagsInHost(ctx, char, newTagsNames) {
    const avatar = char.avatar;
    if (ctx.tagMap && ctx.tags) {
        const currentTagIds = ctx.tagMap[avatar] || [];
        const toUnlink = currentTagIds.filter(id => {
            const tagObj = ctx.tags.find(t => t.id === id);
            if (!tagObj) return false;
            return !newTagsNames.some(n => n.toLowerCase() === tagObj.name.toLowerCase());
        });
        if (toUnlink.length > 0) {
            ctx.tagMap[avatar] = currentTagIds.filter(id => !toUnlink.includes(id));
            if (typeof ctx.saveSettingsDebounced === 'function') ctx.saveSettingsDebounced();
            else if (typeof window !== 'undefined' && typeof window.saveSettingsDebounced === 'function') window.saveSettingsDebounced();
        }
    }
}

async function _renameCharacterOnServer(ctx, char, trimmedName) {
    const isSelected = ctx.characters?.[ctx.characterId]?.avatar === char.avatar;
    if (isSelected && typeof ctx.executeSlashCommandsWithOptions === 'function') {
        const safeName = trimmedName.replace(/"/g, '\\"');
        await ctx.executeSlashCommandsWithOptions(`/rename-char silent=true chats=true "${safeName}"`);
        const fresh = SillyTavern.getContext();
        const renamed = fresh.characters?.[fresh.characterId];
        _adoptRenamedCard(char, renamed?.name === trimmedName ? renamed.avatar : null, trimmedName);
        return;
    }

    const renameRes = await fetch('/api/characters/rename', {
        method: 'POST',
        headers: { ...ctx.getRequestHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ avatar_url: char.avatar, new_name: trimmedName }),
    });
    if (!renameRes.ok) {
        const errText = await renameRes.text().catch(() => renameRes.statusText);
        throw new Error(`Rename failed: HTTP ${renameRes.status}: ${errText}`);
    }
    const renameBody = await renameRes.json().catch(() => null);
    if (typeof ctx.getCharacters === 'function') await ctx.getCharacters().catch(() => {});
    else if (typeof window !== 'undefined' && typeof window.getCharacters === 'function') await window.getCharacters().catch(() => {});
    _adoptRenamedCard(char, renameBody?.avatar || null, trimmedName);
    _emitCharacterEdited(ctx, char);
    if (typeof window !== 'undefined' && typeof window.PrintCharacterList === 'function') window.PrintCharacterList();
}

/**
 * Atomically apply a batch of character card operations:
 * - Captures a pre-write backup for 1-click Undo
 * - Computes all field, tag, and alternate_greetings edits on a cloned working card
 * - Preserves data.character_book and unknown data.extensions untouched
 * - Runs validateCharacterCard() before writing
 * - Commits all card-file edits in ONE POST /api/characters/merge-attributes call
 * - Runs rename_character last so file paths remain valid throughout
 */
export async function applyCardOpsEngine(char, ops) {
    if (!char || !Array.isArray(ops) || !ops.length) {
        return { applied: [], failed: Array.isArray(ops) ? ops.map(op => ({ op, error: 'No active character' })) : [], backupId: null, char };
    }

    const ctx = SillyTavern.getContext();
    const origAvatar = char.avatar;
    const preSnapshot = _snapshotCard(char);
    const backupId = createBackup(`card:${origAvatar}`, `${ops.length} edit(s) to "${char.name || origAvatar}"`, preSnapshot);

    const applied = [];
    const failed = [];

    const srcData = char.data && typeof char.data === 'object' ? char.data : {};
    // Clone working card state so failed validation never mutates the live card.
    // Prefer authoritative V2/V3 data.* fields over legacy V1 top-level fields, which on
    // imported V3 cards are often empty or stale and would otherwise cause false V1/V2 mismatches.
    const working = _deepCloneSafe({
        avatar: char.avatar,
        spec: char.spec,
        spec_version: char.spec_version,
        name: char.name || srcData.name || '',
        description: srcData.description ?? char.description ?? '',
        personality: srcData.personality ?? char.personality ?? '',
        scenario: srcData.scenario ?? char.scenario ?? '',
        first_mes: srcData.first_mes ?? char.first_mes ?? '',
        mes_example: srcData.mes_example ?? char.mes_example ?? '',
        creatorcomment: srcData.creator_notes ?? char.creatorcomment ?? '',
        tags: Array.isArray(srcData.tags) ? [...srcData.tags] : getTagsForCharacter(char),
        data: srcData,
    });
    if (!Array.isArray(working.data.alternate_greetings)) {
        working.data.alternate_greetings = typeof working.data.alternate_greetings === 'string' && working.data.alternate_greetings
            ? [working.data.alternate_greetings]
            : [];
    }
    if (!Array.isArray(working.data.tags)) {
        working.data.tags = [...working.tags];
    }

    const mergePayload = { avatar: char.avatar, data: {} };
    let hasCardMutation = false;
    let tagsMutated = false;
    const pendingCardOps = [];
    const renameOps = [];
    const sideChannelOps = [];

    for (const op of ops) {
        if (!op || !op.field) {
            failed.push({ op, error: 'Missing field' });
            continue;
        }
        if (op.field === 'name' || op.action === 'rename_character') {
            renameOps.push(op);
        } else if (op.field === 'authors_note' || op.field === 'user_persona' || op.field.startsWith('evolutia_user:')) {
            sideChannelOps.push(op);
        } else {
            pendingCardOps.push(op);
        }
    }

    const setFieldOnWorking = (field, value) => {
        if (V3_READONLY_COMPLEX_FIELDS.has(field)) {
            throw new Error(`"${field}" is a structured card object and cannot be overwritten as plain text`);
        }
        if (V3_ARRAY_STRING_FIELDS.has(field)) {
            if (!Array.isArray(value)) {
                throw new Error(`"${field}" must be an array of strings`);
            }
            const arr = value.map(item => String(item ?? ''));
            working.data[field] = arr;
            mergePayload.data[field] = arr;
            hasCardMutation = true;
            return;
        }
        if (V3_OBJECT_FIELDS.has(field)) {
            if (!value || typeof value !== 'object' || Array.isArray(value)) {
                throw new Error(`"${field}" must be a plain object`);
            }
            const cloned = _deepCloneSafe(value);
            working.data[field] = cloned;
            mergePayload.data[field] = cloned;
            hasCardMutation = true;
            return;
        }
        if (field === 'creator_notes') {
            const s = String(value ?? '');
            working.data.creator_notes = s;
            working.creatorcomment = s;
            mergePayload.data.creator_notes = s;
            mergePayload.creatorcomment = s;
        } else if (V1_MIRROR_FIELDS.has(field)) {
            const s = String(value ?? '');
            working.data[field] = s;
            working[field] = s;
            mergePayload.data[field] = s;
            mergePayload[field] = s;
        } else if (field === 'depth_prompt') {
            if (!working.data.extensions || typeof working.data.extensions !== 'object') working.data.extensions = {};
            const dp = typeof value === 'object' && value !== null
                ? { ...(working.data.extensions.depth_prompt || {}), ...value }
                : { ...(working.data.extensions.depth_prompt || { depth: 4, role: 'system' }), prompt: String(value ?? '') };
            working.data.extensions.depth_prompt = dp;
            if (!mergePayload.data.extensions) mergePayload.data.extensions = {};
            mergePayload.data.extensions.depth_prompt = dp;
        } else {
            const s = String(value ?? '');
            working.data[field] = s;
            mergePayload.data[field] = s;
        }
        hasCardMutation = true;
    };

    const cardOpsSucceeded = [];

    for (const op of pendingCardOps) {
        const { field, action } = op;
        try {
            if (field.startsWith('evolutia_char:')) {
                const aeName = field.split('evolutia_char:')[1];
                const AE_KEY = 'st-description-swap-fields';
                if (!working.data.extensions) working.data.extensions = {};
                const aeState = working.data.extensions[AE_KEY];
                if (!aeState) throw new Error('Evolutia state missing');
                const activeId = aeState.activeAlterEgoId || 'base';
                const alterEgos = Array.isArray(aeState.alterEgos) ? aeState.alterEgos : [];
                const activeEgo = alterEgos.find(a => a.id === activeId) || alterEgos[0];
                const fields = Array.isArray(activeEgo?.fields) ? activeEgo.fields : (Array.isArray(aeState.fields) ? aeState.fields : []);
                const target = fields.find(x => {
                    const targetKey = String(aeName).trim().toLowerCase();
                    return String(x.name || '').trim().toLowerCase() === targetKey || String(x.id || '').trim().toLowerCase() === targetKey;
                });
                if (!target) throw new Error(`Aspect field "${aeName}" not found`);

                let nextVal = String(target.content || '');
                if (action === 'overwrite') nextVal = String(op.value ?? '');
                else if (action === 'prepend') nextVal = String(op.value ?? '') + (nextVal ? '\n\n' + nextVal : '');
                else if (action === 'append_text') nextVal = (nextVal ? nextVal + '\n\n' : '') + String(op.value ?? '');
                else if (action === 'replace') {
                    for (const p of (op.patches || [])) {
                        const { result, matched } = applySearchReplaceToField(nextVal, p.search || p.anchor || '', p.replace ?? '');
                        if (!matched) throw new Error(`Anchor not found in "${field}": "${(p.search || '').slice(0, 50)}"`);
                        nextVal = result;
                    }
                }
                target.content = nextVal;
                if (!mergePayload.data.extensions) mergePayload.data.extensions = {};
                mergePayload.data.extensions[AE_KEY] = aeState;
                hasCardMutation = true;
                cardOpsSucceeded.push(op);
                continue;
            }

            if (field === 'alternate_greetings') {
                const greetings = working.data.alternate_greetings;
                if (action === 'append' || action === 'add_greeting') {
                    greetings.push(String(op.value ?? op.text ?? ''));
                } else if (action === 'remove_greeting') {
                    const idx = (parseInt(op.index, 10) || 0) - 1;
                    if (idx < 0 || idx >= greetings.length) throw new Error(`Greeting index ${op.index} out of range (1..${greetings.length})`);
                    greetings.splice(idx, 1);
                } else if (action === 'reorder_greetings') {
                    const order = Array.isArray(op.order) ? op.order : [];
                    if (order.length !== greetings.length) throw new Error(`reorder_greetings length (${order.length}) must match greetings count (${greetings.length})`);
                    const seen = new Set();
                    const reordered = [];
                    for (const pos of order) {
                        const idx = pos - 1;
                        if (idx < 0 || idx >= greetings.length || seen.has(idx)) throw new Error(`Invalid greeting index ${pos} in reorder_greetings`);
                        seen.add(idx);
                        reordered.push(greetings[idx]);
                    }
                    working.data.alternate_greetings = reordered;
                } else if (action === 'set_all_greetings' && Array.isArray(op.value)) {
                    working.data.alternate_greetings = op.value.map(g => String(g ?? ''));
                } else {
                    const idx = (parseInt(op.index, 10) || 1) - 1;
                    if (idx < 0 || idx >= greetings.length) throw new Error(`Greeting index ${op.index} out of range (1..${greetings.length})`);
                    if (action === 'overwrite' || action === 'replace_greeting') {
                        greetings[idx] = String(op.value ?? op.text ?? '');
                    } else if (action === 'prepend') {
                        greetings[idx] = String(op.value ?? '') + (greetings[idx] ? '\n\n' + greetings[idx] : '');
                    } else if (action === 'append_text') {
                        greetings[idx] = (greetings[idx] ? greetings[idx] + '\n\n' : '') + String(op.value ?? '');
                    } else if (action === 'replace' || action === 'patch_greeting') {
                        let current = greetings[idx];
                        for (const patch of (op.patches || [])) {
                            const { result, matched } = applySearchReplaceToField(current, patch.search || patch.anchor || '', patch.replace ?? '');
                            if (!matched) throw new Error(`Anchor not found in greeting #${op.index}`);
                            current = result;
                        }
                        greetings[idx] = current;
                    } else {
                        throw new Error(`Unsupported alternate_greetings action "${action}"`);
                    }
                }
                mergePayload.data.alternate_greetings = [...working.data.alternate_greetings];
                hasCardMutation = true;
                cardOpsSucceeded.push(op);
                continue;
            }

            if (field === 'tags') {
                let currentTags = [...working.data.tags];
                const toArr = (v) => Array.isArray(v)
                    ? v.map(x => String(x || '').trim()).filter(Boolean)
                    : _sanitizeProposedTags(String(v || '')).split(',').map(s => s.trim()).filter(Boolean);

                if (action === 'set_tags' || action === 'overwrite') {
                    currentTags = toArr(op.tags ?? op.value);
                } else if (action === 'add_tags' || action === 'append_text') {
                    const existingLower = new Set(currentTags.map(t => t.toLowerCase()));
                    for (const t of toArr(op.tags ?? op.value)) {
                        if (!existingLower.has(t.toLowerCase())) {
                            currentTags.push(t);
                            existingLower.add(t.toLowerCase());
                        }
                    }
                } else if (action === 'remove_tags') {
                    const rmLower = new Set(toArr(op.tags ?? op.value).map(t => t.toLowerCase()));
                    currentTags = currentTags.filter(t => !rmLower.has(t.toLowerCase()));
                } else if (action === 'prepend') {
                    const toAdd = toArr(op.tags ?? op.value);
                    const addLower = new Set(toAdd.map(t => t.toLowerCase()));
                    currentTags = [...toAdd, ...currentTags.filter(t => !addLower.has(t.toLowerCase()))];
                } else if (action === 'replace') {
                    let tagStr = currentTags.join(', ');
                    for (const patch of (op.patches || [])) {
                        const { result, matched } = applySearchReplaceToField(tagStr, patch.search || patch.anchor || '', patch.replace ?? '');
                        if (!matched) throw new Error(`Anchor not found in tags`);
                        tagStr = result;
                    }
                    currentTags = toArr(tagStr);
                }
                working.data.tags = currentTags;
                working.tags = [...currentTags];
                mergePayload.data.tags = [...currentTags];
                mergePayload.tags = [...currentTags];
                hasCardMutation = true;
                tagsMutated = true;
                cardOpsSucceeded.push(op);
                continue;
            }

            // Standard text/V2 fields
            const currentVal = field === 'creator_notes'
                ? String(working.data.creator_notes ?? working.creatorcomment ?? '')
                : String(working.data[field] ?? working[field] ?? '');

            if (action === 'overwrite' || action === 'set_field') {
                setFieldOnWorking(field, op.value ?? '');
            } else if (action === 'prepend' || action === 'prepend_field') {
                setFieldOnWorking(field, String(op.value ?? '') + (currentVal ? '\n\n' + currentVal : ''));
            } else if (action === 'append_text' || action === 'append_field') {
                setFieldOnWorking(field, (currentVal ? currentVal + '\n\n' : '') + String(op.value ?? ''));
            } else if (action === 'replace' || action === 'patch_field') {
                let nextVal = currentVal;
                for (const patch of (op.patches || [])) {
                    const { result, matched } = applySearchReplaceToField(nextVal, patch.search || patch.anchor || '', patch.replace ?? '');
                    if (!matched) throw new Error(`Anchor not found in "${field}": "${(patch.search || '').slice(0, 60)}"`);
                    nextVal = result;
                }
                setFieldOnWorking(field, nextVal);
            } else {
                throw new Error(`Unsupported action "${action}" on "${field}"`);
            }
            cardOpsSucceeded.push(op);
        } catch (err) {
            failed.push({ op, error: err.message });
        }
    }

    // Validate & commit ALL card-file mutations in ONE atomic request.
    if (hasCardMutation) {
        const validation = validateCharacterCard(working);
        if (!validation.ok) {
            const msg = `Card validation failed: ${validation.errors.join('; ')}`;
            for (const op of cardOpsSucceeded) failed.push({ op, error: msg });
        } else {
            try {
                const res = await fetch('/api/characters/merge-attributes', {
                    method: 'POST',
                    headers: { ...ctx.getRequestHeaders(), 'Content-Type': 'application/json' },
                    body: JSON.stringify(mergePayload),
                });
                if (!res.ok) {
                    const errText = await res.text().catch(() => res.statusText);
                    throw new Error(`HTTP ${res.status}: ${errText}`);
                }

                // Sync live in-memory char object cleanly (preserving character_book & unknown extensions).
                if (!char.data) char.data = {};
                for (const [k, v] of Object.entries(mergePayload.data)) {
                    if (k === 'extensions' && v && typeof v === 'object') {
                        char.data.extensions = { ...(char.data.extensions || {}), ...v };
                    } else {
                        char.data[k] = v;
                    }
                }
                for (const f of V1_MIRROR_FIELDS) {
                    if (mergePayload[f] !== undefined) char[f] = mergePayload[f];
                }
                if (mergePayload.creatorcomment !== undefined) char.creatorcomment = mergePayload.creatorcomment;
                if (tagsMutated) {
                    char.tags = [...working.tags];
                    _syncTagsInHost(ctx, char, working.tags);
                    if (typeof ctx.importTags === 'function') {
                        try { await ctx.importTags(char, { importSetting: 3 }); } catch (_) {}
                    }
                }

                await refreshCharacter(char.avatar);
                _emitCharacterEdited(ctx, char);
                applied.push(...cardOpsSucceeded);
            } catch (e) {
                for (const op of cardOpsSucceeded) failed.push({ op, error: e.message });
            }
        }
    }

    // Side-channel ops (authors_note, evolutia_user, legacy user_persona)
    for (const op of sideChannelOps) {
        try {
            let nextVal = String(getCharFieldValue(char, op.field) || '');
            if (op.action === 'overwrite') nextVal = String(op.value ?? '');
            else if (op.action === 'prepend') nextVal = String(op.value ?? '') + (nextVal ? '\n\n' + nextVal : '');
            else if (op.action === 'append_text') nextVal = (nextVal ? nextVal + '\n\n' : '') + String(op.value ?? '');
            else if (op.action === 'replace') {
                for (const patch of (op.patches || [])) {
                    const { result, matched } = applySearchReplaceToField(nextVal, patch.search || patch.anchor || '', patch.replace ?? '');
                    if (!matched) throw new Error(`Anchor not found in "${op.field}"`);
                    nextVal = result;
                }
            }
            await saveCharacterField(char, op.field, nextVal);
            applied.push(op);
        } catch (e) {
            failed.push({ op, error: e.message });
        }
    }

    // Rename ops LAST so all preceding merge-attributes calls target the original avatar filename.
    for (const op of renameOps) {
        try {
            let nextName = String(op.value ?? '').trim();
            if (op.action === 'prepend') nextName = String(op.value ?? '') + (char.name || '');
            else if (op.action === 'append_text') nextName = (char.name || '') + String(op.value ?? '');
            else if (op.action === 'replace') {
                let cur = char.name || '';
                for (const patch of (op.patches || [])) {
                    const { result, matched } = applySearchReplaceToField(cur, patch.search || patch.anchor || '', patch.replace ?? '');
                    if (!matched) throw new Error('Anchor not found in name');
                    cur = result;
                }
                nextName = cur.trim();
            }
            if (!nextName) throw new Error('Character name cannot be empty');
            await _renameCharacterOnServer(ctx, char, nextName);
            applied.push(op);
        } catch (e) {
            failed.push({ op, error: e.message });
        }
    }

    return { applied, failed, backupId: applied.length > 0 ? backupId : null, char };
}

export async function undoCardEdit(char, backupId) {
    if (!char || !backupId) return false;
    const record = getBackup(`card:${char.avatar}`, backupId);
    if (!record || !record.snapshot) return false;

    const ctx = SillyTavern.getContext();
    const snap = record.snapshot;
    const mergePayload = {
        avatar: char.avatar,
        description: snap.description,
        personality: snap.personality,
        scenario: snap.scenario,
        first_mes: snap.first_mes,
        mes_example: snap.mes_example,
        creatorcomment: snap.creatorcomment,
        tags: Array.isArray(snap.tags) ? [...snap.tags] : [],
        data: _deepCloneSafe(snap.data || {}),
    };

    try {
        const res = await fetch('/api/characters/merge-attributes', {
            method: 'POST',
            headers: { ...ctx.getRequestHeaders(), 'Content-Type': 'application/json' },
            body: JSON.stringify(mergePayload),
        });
        if (!res.ok) return false;

        char.description = snap.description;
        char.personality = snap.personality;
        char.scenario = snap.scenario;
        char.first_mes = snap.first_mes;
        char.mes_example = snap.mes_example;
        char.creatorcomment = snap.creatorcomment;
        char.tags = Array.isArray(snap.tags) ? [...snap.tags] : [];
        char.data = _deepCloneSafe(snap.data || {});

        _syncTagsInHost(ctx, char, char.tags);
        if (typeof ctx.importTags === 'function') {
            try { await ctx.importTags(char, { importSetting: 3 }); } catch (_) {}
        }
        await refreshCharacter(char.avatar);
        _emitCharacterEdited(ctx, char);
        return true;
    } catch (e) {
        _dbgAdd('CARD_UNDO_FAILED', { avatar: char.avatar, backupId, error: e.message });
        return false;
    }
}

registerUndoStepHandler('card', async (step) => {
    const char = resolveCharacterEntity(step?.avatar);
    if (!char || !step?.backupId) return false;
    return await undoCardEdit(char, step.backupId);
});

export async function saveCharacterField(char, fieldId, newValue) {
    const ctx = SillyTavern.getContext();

    if (fieldId.startsWith('evolutia_user:')) {
        const aeName = fieldId.split('evolutia_user:')[1];
        const pu = (typeof window !== 'undefined' && window.power_user) || ctx.powerUserSettings || {};
        const personaId = getActivePersonaId();
        const AE_KEY = 'st-description-swap-fields';
        const personaState = pu[AE_KEY]?.personaDynamicFields?.[personaId];
        if (!personaState) throw new Error('Evolutia persona state missing');
        const activeId = personaState.activeAlterEgoId || 'base';
        const alterEgos = Array.isArray(personaState.alterEgos) ? personaState.alterEgos : [];
        const activeEgo = alterEgos.find(a => a.id === activeId) || alterEgos[0];
        const fields = Array.isArray(activeEgo?.fields) ? activeEgo.fields : (Array.isArray(personaState.fields) ? personaState.fields : []);
        const f = fields.find(x => {
            const searchTarget = String(aeName).trim().toLowerCase();
            return String(x.name || '').trim().toLowerCase() === searchTarget || String(x.id || '').trim().toLowerCase() === searchTarget;
        });
        if (!f) throw new Error(`Aspect persona field "${aeName}" not found`);
        f.content = newValue;
        if (typeof ctx.saveSettingsDebounced === 'function') ctx.saveSettingsDebounced();
        else if (typeof window !== 'undefined' && typeof window.saveSettingsDebounced === 'function') window.saveSettingsDebounced();
        return;
    }

    if (fieldId === 'user_persona') {
        // Safe persona fallback (no broken /api/characters/merge-attributes call).
        const pu = (typeof window !== 'undefined' && window.power_user) || ctx.powerUserSettings || {};
        const avatar = getActivePersonaId();
        if (avatar) {
            if (!pu.persona_descriptions || typeof pu.persona_descriptions !== 'object') pu.persona_descriptions = {};
            const existing = pu.persona_descriptions[avatar];
            if (existing && typeof existing === 'object') {
                existing.description = newValue;
            } else {
                pu.persona_descriptions[avatar] = { description: newValue, position: 0, depth: 2, role: 0, lorebook: '', title: '' };
            }
        }
        pu.persona_description = newValue;
        if (typeof ctx.saveSettingsDebounced === 'function') ctx.saveSettingsDebounced();
        else if (typeof window !== 'undefined' && typeof window.saveSettingsDebounced === 'function') window.saveSettingsDebounced();
        return;
    }

    if (fieldId === 'authors_note') {
        ctx.chatMetadata = ctx.chatMetadata || {};
        ctx.chatMetadata.note_prompt = newValue;
        if (typeof ctx.saveMetadata === 'function') ctx.saveMetadata();
        else saveSettings();
        if (typeof document !== 'undefined') {
            ['note_prompt', 'note_textarea', 'chat_anote_textarea', 'anote_textarea', 'extension_floating_prompt'].forEach(id => {
                const el = document.getElementById(id);
                if (el) { el.value = newValue; el.dispatchEvent(new Event('input', { bubbles: true })); }
            });
        }
        return;
    }

    if (fieldId === 'name') {
        const trimmedName = (newValue || '').trim();
        if (!trimmedName) throw new Error('Character name cannot be empty');
        await _renameCharacterOnServer(ctx, char, trimmedName);
        return;
    }

    // Route all other card fields through the atomic validated engine.
    const op = fieldId === 'alternate_greetings'
        ? { field: 'alternate_greetings', action: 'set_all_greetings', value: Array.isArray(newValue) ? newValue : [] }
        : (fieldId === 'tags'
            ? { field: 'tags', action: 'set_tags', tags: Array.isArray(newValue) ? newValue : String(newValue || '').split(',').map(s => s.trim()).filter(Boolean) }
            : { field: fieldId, action: 'overwrite', value: newValue });
    const res = await applyCardOpsEngine(char, [op]);
    if (res.failed.length) {
        throw new Error(res.failed[0].error || `Failed to save "${fieldId}"`);
    }
}

export async function createCharacterAPI(data) {
    const ctx = SillyTavern.getContext();
    _dbgAdd('CHAR_CREATE_START', { data });

    const tagsArray = Array.isArray(data.tags)
        ? data.tags.map(t => String(t || '').trim()).filter(Boolean)
        : (typeof data.tags === 'string' ? _sanitizeProposedTags(data.tags).split(',').map(t => t.trim()).filter(Boolean) : []);
    const tagsString = tagsArray.join(', ');

    const formData = new FormData();
    formData.append('ch_name', data.name || data.name_suggestion || 'New Character');
    formData.append('description', data.description || '');
    formData.append('personality', data.personality || '');
    formData.append('scenario', data.scenario || '');
    formData.append('first_mes', data.first_mes || '');
    formData.append('mes_example', data.mes_example || '');
    formData.append('tags', tagsString);
    if (data.creator_notes) formData.append('creator_notes', data.creator_notes);

    const headers = { ...(ctx.getRequestHeaders ? ctx.getRequestHeaders() : {}) };
    delete headers['Content-Type'];

    let res;
    try {
        res = await fetch('/api/characters/create', {
            method: 'POST',
            headers,
            body: formData,
            cache: 'no-cache',
        });
    } catch (err) {
        _dbgAdd('CHAR_CREATE_NET_ERR', { error: err.message, stack: err.stack });
        throw err;
    }

    if (!res.ok) {
        const errText = await res.text().catch(() => res.statusText);
        _dbgAdd('CHAR_CREATE_HTTP_ERR', { status: res.status, text: errText });
        throw new Error(`HTTP ${res.status}: ${errText}`);
    }

    const newAvatar = (await res.text()).trim();
    _dbgAdd('CHAR_CREATE_SERVER_OK', { avatar: newAvatar });

    // Follow up with /api/characters/merge-attributes for full V2 fields that /api/characters/create ignores.
    const v2Data = {};
    const mergePayload = { avatar: newAvatar, data: v2Data };
    let needsMerge = false;

    if (Array.isArray(data.alternate_greetings) && data.alternate_greetings.length) {
        v2Data.alternate_greetings = data.alternate_greetings.map(g => String(g ?? ''));
        needsMerge = true;
    }
    if (data.system_prompt) { v2Data.system_prompt = String(data.system_prompt); needsMerge = true; }
    if (data.post_history_instructions) { v2Data.post_history_instructions = String(data.post_history_instructions); needsMerge = true; }
    if (data.creator) { v2Data.creator = String(data.creator); needsMerge = true; }
    if (data.character_version) { v2Data.character_version = String(data.character_version); needsMerge = true; }
    if (data.creator_notes) {
        v2Data.creator_notes = String(data.creator_notes);
        mergePayload.creatorcomment = String(data.creator_notes);
        needsMerge = true;
    }
    if (data.depth_prompt && typeof data.depth_prompt === 'object') {
        v2Data.extensions = { depth_prompt: data.depth_prompt };
        needsMerge = true;
    }
    if (tagsArray.length) {
        v2Data.tags = tagsArray;
        mergePayload.tags = tagsArray;
        needsMerge = true;
    }

    if (needsMerge && newAvatar) {
        const mergeRes = await fetch('/api/characters/merge-attributes', {
            method: 'POST',
            headers: { ...(ctx.getRequestHeaders ? ctx.getRequestHeaders() : {}), 'Content-Type': 'application/json' },
            body: JSON.stringify(mergePayload),
        });
        if (!mergeRes.ok) {
            const errText = await mergeRes.text().catch(() => mergeRes.statusText);
            _dbgAdd('CHAR_CREATE_V2_MERGE_ERR', { avatar: newAvatar, status: mergeRes.status, errText });
        }
    }

    try {
        if (typeof ctx.getCharacters === 'function') await ctx.getCharacters();
        else if (typeof window !== 'undefined' && typeof window.getCharacters === 'function') await window.getCharacters();
    } catch (e) {
        _dbgAdd('CHAR_CREATE_RELOAD_ERR', { error: e.message });
    }

    const chars = ctx.characters || (typeof window !== 'undefined' ? window.characters : []) || [];
    const foundChar = chars.find(c => c.avatar === newAvatar);
    if (foundChar && typeof ctx.importTags === 'function') {
        try { await ctx.importTags(foundChar, { importSetting: 3 }); } catch (_) {}
    }

    try {
        if (typeof window !== 'undefined' && typeof window.PrintCharacterList === 'function') window.PrintCharacterList();
        const es = ctx.eventSource || (typeof window !== 'undefined' ? window.eventSource : null);
        const et = ctx.event_types || (typeof window !== 'undefined' ? window.event_types : null);
        if (es && et?.CHARACTERS_UPDATED) es.emit(et.CHARACTERS_UPDATED);
    } catch (_) {}

    return newAvatar || true;
}