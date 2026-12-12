import { 
    EXT_NAME, 
    EXT_DISPLAY, 
    THEME_PRESETS,
    KNOWN_DEFAULT_PROMPT_HASHES,
    CARD_REVIEW_QUICK_PROMPT,
    CANON_AUDIT_QUICK_PROMPT,
    GRILL_ME_QUICK_PROMPT,
} from './constants.js';
import { _dbgAdd, _dbgDiffSettings } from './utils/util-debug.js';
import { promptHash } from './utils/util-text.js';
import {
    INDEX_FILE_ID,
    saveUserJsonFile,
    deleteUserJsonFile,
    loadUserJsonFile,
    isContextCurrent,
    syncContextBucket,
    getActiveViewBucket,
    getSessionIndex,
    createCentralSession,
    commitActiveSessionChanges,
    loadAndActivateSession,
    deleteSessionSync,
    deleteSessionById,
    renameSessionById,
    setSessionPinned,
    isActiveSessionPinned,
    linkEntityToSession,
    unlinkEntityFromSession,
    listCentralSessions,
    clearAllCentralSessions,
    flushAllPendingSaves,
    resetSessionStoreForTests,
} from './core/session-store-v5.js';

export {
    INDEX_FILE_ID,
    getSessionIndex,
    loadAndActivateSession,
    deleteSessionById,
    renameSessionById,
    setSessionPinned,
    isActiveSessionPinned,
    linkEntityToSession,
    unlinkEntityFromSession,
    listCentralSessions,
    clearAllCentralSessions,
    flushAllPendingSaves,
    resetSessionStoreForTests,
};

// ─── Settings ───────────────────────────────────────────────────────────────
export function getSettings() {
    const { extensionSettings } = SillyTavern.getContext();
    if (!extensionSettings[EXT_NAME]) extensionSettings[EXT_NAME] = {};
    const s = extensionSettings[EXT_NAME];
    const defaults = {
        enabled: true,
        performanceMode: false,
        windowVisible: false,
        windowMode: 'floating',
        chatMessageActionMode: 'bar',
        dockWidth: 420,
        sessionDropdownFilter: 'current',
        minimized: false,
        windowX: null, windowY: null,
        iconX: null, iconY: null,
        windowW: 440, windowH: 600,
        opacity: 95,
        hotkey: 'Alt+Shift+C',
        hotkeyEnabled: true,
        searchHotkey: 'Ctrl+F',
        searchHotkeyEnabled: true,
        contextDepth: 15,
        localHistoryLimit: 50,
        connectionSource: 'default',
        connectionProfileId: '',
        customUrl: 'http://localhost:5000/v1',
        customKey: '',
        customModel: '',
        maxTokens: 8200,
        includeSystemPrompt: false,
        includeUserPersonality: true,
        includeAlternateSwipes: false,
        includeActivePreset: false,
        systemPrompt: '',
        memoryManagePrompt: '',
        profiles: {},
        activeProfile: '',
        profileBindings: {},
        customTheme: { ...THEME_PRESETS.default },
        savedThemes: {},
        activeThemeProfile: '',
        sessions: {},
        lorebookAutoKeyword: true,
        lorebookSelectedBooks: [],
        lorebookEntryOverrides: {},
        lorebookAIManageEnabled: true,
        lorebookManagePrompt: '',
        lorebookSTScanDepth: 5,
        lorebookCopilotScanDepth: 6,
        floatingIconPersistent: false,
        reasoningTrimStrings: '',
        reasoningEffort: 'follow_st',
        reasoningBudgetTokens: 0,
        ghostModeOpacity: 15,
        ghostModeHotkey: 'Alt+Shift+G',
        ghostModeHotkeyEnabled: true,
        quickPromptsVisible: false,
        quickPrompts: [
            { id: 'qp_d1', label: 'Analyze', icon: '🔍', command: 'analyze', text: 'Analyze the current scene and character motivations in detail.' },
            { id: 'qp_d2', label: 'Ideas', icon: '💡', command: 'ideas', text: 'Give me 3 creative plot twist ideas for the current scene.' },
            { id: 'qp_d3', label: 'Summary', icon: '📋', command: 'summary', text: 'Summarize everything that has happened in the roleplay so far.' },
            { id: 'qp_d4', label: 'Feelings', icon: '💭', command: 'feelings', text: 'What is {{char}} likely feeling right now and why?' },
            { id: 'qp_d5', label: 'Next?', icon: '🎯', command: 'next', text: 'What are the most interesting directions the story could go next?' },
            { ...CARD_REVIEW_QUICK_PROMPT, command: 'card-review' },
            { ...CANON_AUDIT_QUICK_PROMPT },
            { ...GRILL_ME_QUICK_PROMPT },
        ],
        quickPromptSets: {},
        activeQuickPromptSet: '',
        promptPresets: {},
        stats: { g:{}, c:{}, ch:{} },
        changelogAutoShow: true,
        lastSeenVersion: '',
        starredMessages: {},
        forceStreaming: 'auto',
        applyRegexToContext: true,
        charEditAIEnabled: true,
        charEditPrompt: '',
        cardGuideEnabled: true,
        cardGuideMode: 'on_demand',
        cardGuidePrompt: '',
        charEditFields: _defaultCharEditFields(),
        completionSound: 'none',
        completionSoundVolume: 80,
        completionSoundOnlyWhenUnfocused: false,
        wobbleWindow: false,
        altGreetingIndices: {},
        chatEditAIEnabled: true,
        chatEditPrompt: '',
        personaEditAIEnabled: true,
        lorebookExcludedBooks: [],
        windowBgUrl: '',
        windowBgDim: 50,
        pickerPreviewLines: 1,
        pickerPreviewLastLines: 0,
        imageAnalysisMode: 'direct',
        memoryEnabled: true,
        memoryInject: true,
        memoryNotify: true,
        memories: {},
        toolsEnabled: true,
        toolsSystemPrompt: '',
        toolsMaxRounds: 5,
        toolsEnabled_search_chat: true,
        toolsEnabled_search_lorebook: true,
        toolsEnabled_get_lorebooks: true,
        toolsEnabled_list_all_lorebooks: true,
        toolsEnabled_list_lorebook_entries: true,
        toolsEnabled_get_lorebook_entries: true,
        toolsEnabled_ask_user: true,
        toolsEnabled_get_char_info: true,
        toolsEnabled_list_all_characters: true,
        toolsEnabled_get_chat_stats: true,
        toolsEnabled_get_recent_messages: true,
        toolsEnabled_list_personas: true,
        toolsEnabled_get_persona: true,
        includeSummaryception: true,
        useAspectEvolutia: true,
        autoExpandMacros: false,
        includeHiddenMessages: false,
    };
    for (const [k, v] of Object.entries(defaults)) {
        if (s[k] === undefined) s[k] = v;
    }
    if (Array.isArray(s.altGreetingIndices)) s.altGreetingIndices = {};
    _fillCharEditFields(s);
    _migrateCardReviewQuickPrompt(s);
    _migrateCanonAuditQuickPrompt(s);
    _migrateGrillMeQuickPrompt(s);
    _migrateDefaultPrompts(s);
    _migrateNumericBindingKeys(s);
    return s;
}

// A hoisted function rather than a const: getSettings() can run before this module's
// body finishes evaluating in the bundled build (circular imports).
function _defaultCharEditFields() {
    return {
        tags: true, description: true, personality: true,
        scenario: true, first_mes: true, mes_example: true,
        alternate_greetings: false, authors_note: true,
        system_prompt: true, post_history_instructions: true, name: false,
        creator_notes: false,
    };
}

// Fields added in later versions are missing from saved settings. Fill them with their
// defaults so the settings checkboxes (which treat "missing" as on) match what is sent.
function _fillCharEditFields(s) {
    if (!s.charEditFields || typeof s.charEditFields !== 'object') return;
    for (const [k, v] of Object.entries(_defaultCharEditFields())) {
        if (s.charEditFields[k] === undefined) s.charEditFields[k] = v;
    }
}

// Existing installs keep their saved quick prompt list, so the Card Review prompt is
// added once. A flag records that, so a user who deletes it doesn't get it back.
// Unmodified copies of an older shipped Card Review prompt are upgraded in place.
function _migrateCardReviewQuickPrompt(s) {
    if (!s.cardReviewQPAdded) {
        s.cardReviewQPAdded = true;
        if (Array.isArray(s.quickPrompts) && !s.quickPrompts.some(q => q && q.id === CARD_REVIEW_QUICK_PROMPT.id)) {
            s.quickPrompts.push({ ...CARD_REVIEW_QUICK_PROMPT, command: 'card-review' });
        }
    }
    const lists = [
        ...(Array.isArray(s.quickPrompts) ? [s.quickPrompts] : []),
        ...Object.values(s.quickPromptSets || {}).filter(Array.isArray),
    ];
    let known = null;
    let upgraded = false;
    for (const list of lists) {
        for (const q of list) {
            if (
                q && q.id === CARD_REVIEW_QUICK_PROMPT.id
                && typeof q.text === 'string'
                && q.text !== CARD_REVIEW_QUICK_PROMPT.text
            ) {
                if (!known) known = new Set(KNOWN_DEFAULT_PROMPT_HASHES);
                if (known.has(promptHash(q.text))) {
                    q.text = CARD_REVIEW_QUICK_PROMPT.text;
                    upgraded = true;
                }
            }
        }
    }
    if (upgraded) {
        _dbgAdd('QUICK_PROMPT_DEFAULTS_MIGRATED', { id: CARD_REVIEW_QUICK_PROMPT.id });
        SillyTavern.getContext().saveSettingsDebounced?.();
    }
}

function _migrateCanonAuditQuickPrompt(s) {
    if (s.canonAuditQPAdded) return;
    s.canonAuditQPAdded = true;
    if (!Array.isArray(s.quickPrompts)) return;
    if (!s.quickPrompts.some(q => q && q.id === CANON_AUDIT_QUICK_PROMPT.id)) {
        s.quickPrompts.push({ ...CANON_AUDIT_QUICK_PROMPT });
    }
}

function _migrateGrillMeQuickPrompt(s) {
    if (s.grillMeQPAdded) return;
    s.grillMeQPAdded = true;
    if (!Array.isArray(s.quickPrompts)) return;
    if (!s.quickPrompts.some(q => q && q.id === GRILL_ME_QUICK_PROMPT.id)) {
        s.quickPrompts.push({ ...GRILL_ME_QUICK_PROMPT });
    }
}

// Prompt settings where '' means "use the built-in default".
const PROMPT_SETTING_KEYS = ['systemPrompt', 'lorebookManagePrompt', 'memoryManagePrompt', 'toolsSystemPrompt', 'charEditPrompt', 'chatEditPrompt', 'cardGuidePrompt'];
let _promptsMigrated = false;

// Older versions saved the full default text, which froze users on outdated prompts.
// Unmodified copies of any shipped default are cleared so the current default applies.
function _migrateDefaultPrompts(s) {
    if (_promptsMigrated) return;
    _promptsMigrated = true;
    const known = new Set(KNOWN_DEFAULT_PROMPT_HASHES);
    const targets = [s, ...Object.values(s.profiles || {}).filter(p => p && typeof p === 'object')];
    const reset = [];
    for (const t of targets) {
        for (const k of PROMPT_SETTING_KEYS) {
            if (typeof t[k] === 'string' && t[k].trim() && known.has(promptHash(t[k]))) {
                t[k] = '';
                reset.push(k);
            }
        }
    }
    if (reset.length) {
        _dbgAdd('PROMPT_DEFAULTS_MIGRATED', { keys: reset });
        SillyTavern.getContext().saveSettingsDebounced?.();
    }
}

export function saveSettings() {
    SillyTavern.getContext().saveSettingsDebounced();
    _dbgDiffSettings();
}

// ─── ST Context Helpers ─────────────────────────────────────────────────────

// Remaps legacy numeric character indices ("0", "1", ...) in memories, profile bindings,
// stats, and starred messages to stable character avatar filenames once characters load.
export function _migrateNumericBindingKeys(s) {
    if (!s || s.bindingKeysMigratedV2) return;
    const ctx = SillyTavern.getContext();
    const chars = ctx?.characters;
    if (!Array.isArray(chars) || !chars.length) return;
    s.bindingKeysMigratedV2 = true;
    const mapId = (id) => {
        if (typeof id !== 'string' || !/^\d+$/.test(id)) return null;
        const ch = chars[Number(id)];
        return ch?.avatar ? String(ch.avatar) : null;
    };
    let changed = false;

    if (s.memories && typeof s.memories === 'object') {
        for (const mem of Object.values(s.memories)) {
            if (!mem || typeof mem !== 'object') continue;
            const mapped = mapId(mem.charId);
            if (mapped) { mem.charId = mapped; changed = true; }
        }
    }

    if (s.profileBindings && typeof s.profileBindings === 'object') {
        const nextBindings = {};
        for (const [k, v] of Object.entries(s.profileBindings)) {
            const mChar = k.match(/^char_(\d+)$/);
            const mChat = k.match(/^chat_(\d+)_([\s\S]+)$/);
            if (mChar) {
                const mapped = mapId(mChar[1]);
                nextBindings[mapped ? `char_${mapped}` : k] = v;
                if (mapped) changed = true;
            } else if (mChat) {
                const mapped = mapId(mChat[1]);
                nextBindings[mapped ? `chat_${mapped}_${mChat[2]}` : k] = v;
                if (mapped) changed = true;
            } else {
                nextBindings[k] = v;
            }
        }
        if (changed) s.profileBindings = nextBindings;
    }

    if (s.stats && typeof s.stats === 'object') {
        if (s.stats.c && typeof s.stats.c === 'object') {
            for (const key of Object.keys(s.stats.c)) {
                const mapped = mapId(key);
                if (mapped && !s.stats.c[mapped]) {
                    s.stats.c[mapped] = s.stats.c[key];
                    delete s.stats.c[key];
                    changed = true;
                }
            }
        }
        if (s.stats.ch && typeof s.stats.ch === 'object') {
            for (const key of Object.keys(s.stats.ch)) {
                const sep = key.indexOf('\x1f');
                if (sep > 0) {
                    const mapped = mapId(key.slice(0, sep));
                    if (mapped) {
                        const nextKey = `${mapped}${key.slice(sep)}`;
                        if (!s.stats.ch[nextKey]) s.stats.ch[nextKey] = s.stats.ch[key];
                        delete s.stats.ch[key];
                        changed = true;
                    }
                }
            }
        }
    }

    if (s.starredMessages && typeof s.starredMessages === 'object') {
        for (const key of Object.keys(s.starredMessages)) {
            const sp = key.indexOf(' ');
            if (sp > 0) {
                const mapped = mapId(key.slice(0, sp));
                if (mapped) {
                    const nextKey = `${mapped}${key.slice(sp)}`;
                    if (!s.starredMessages[nextKey]) s.starredMessages[nextKey] = s.starredMessages[key];
                    delete s.starredMessages[key];
                    changed = true;
                }
            }
        }
    }

    if (changed) {
        _dbgAdd('BINDING_KEYS_MIGRATED_V2', {});
        ctx.saveSettingsDebounced?.();
    }
}

function _currentChatId(ctx) {
    try {
        const id = typeof ctx.getCurrentChatId === 'function' ? ctx.getCurrentChatId() : ctx.chatId;
        return id ? String(id) : null;
    } catch (_) { return null; }
}

export function getBindingKey() {
    const ctx = SillyTavern.getContext();
    let charId = 'global';
    if (ctx.groupId) {
        charId = `group:${ctx.groupId}`;
    } else {
        const chIdx = (ctx.characterId !== undefined && ctx.characterId !== null)
            ? ctx.characterId
            : (typeof window.this_chid !== 'undefined' && window.this_chid !== null ? window.this_chid : null);
        const chars = ctx.characters || (typeof window !== 'undefined' ? window.characters : null);
        const ch = chIdx !== null ? chars?.[chIdx] : null;
        if (ch?.avatar) {
            charId = String(ch.avatar);
        } else if (chIdx !== null) {
            charId = String(chIdx);
        }
    }

    let chatId = _currentChatId(ctx) || 'default';
    try {
        if (chatId === 'default' || !chatId) {
            if (typeof window.chat_file_name === 'string' && window.chat_file_name) {
                chatId = String(window.chat_file_name);
            } else if (typeof window.chat_id !== 'undefined' && window.chat_id !== null) {
                chatId = String(window.chat_id);
            }
        }
    } catch (_) {}

    return { charId, chatId };
}

// ─── Session Override System ─────────────────────────────────────────────────
export function getSessionOverrides() {
    try { return getActiveSession(false)?.overrides || {}; } catch(_) { return {}; }
}

export function getEffectiveSettings() {
    return { ...getSettings(), ...getSessionOverrides() };
}

export function setSessionOverride(key, value) {
    try {
        const sess = getCurrentSession();
        if (!sess) return;
        if (!sess.overrides) sess.overrides = {};
        if (value === undefined || value === null) delete sess.overrides[key];
        else sess.overrides[key] = value;
        saveSessionsToMetadata();
        import('./ui/ui-settings.js').then(m => m.updateSessionOverrideIndicator());
    } catch(_) {}
}

export function clearAllSessionOverrides() {
    try {
        const sess = getCurrentSession();
        if (!sess) return;
        sess.overrides = {};
        saveSessionsToMetadata();
        import('./ui/ui-settings.js').then(m => m.updateSessionOverrideIndicator());
    } catch(_) {}
}

export function hasSessionOverrides() {
    try { const o = getActiveSession(false)?.overrides; return !!(o && Object.keys(o).length > 0); }
    catch(_) { return false; }
}

// ─── Storage Subsystem (v5 Centralized Registry) ─────────────────────────────

export async function saveSessionFile(file_id, payload, useKeepalive = false) {
    return saveUserJsonFile(file_id, payload, useKeepalive);
}

export async function deleteSessionFile(file_id) {
    return deleteUserJsonFile(file_id);
}

export async function loadSessionFile(file_id) {
    return loadUserJsonFile(file_id);
}

export function isBucketForCurrentChat() {
    return isContextCurrent();
}

export async function initChatBucket({ forceReset = false } = {}) {
    return syncContextBucket({
        forceReset,
        getSettingsFn: getSettings,
        saveSettingsFn: saveSettings,
    });
}

export async function commitBucketChanges(force = false) {
    return commitActiveSessionChanges(force);
}

export function saveSessionsToMetadata() {
    commitActiveSessionChanges(false);
}

export function getChatBucket() {
    return getActiveViewBucket();
}

// ─── Session Helpers ─────────────────────────────────────────────────────────

export function genId(prefix) { return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`; }

export function createSession(name, isTemporary = false, recordStats = true) {
    const sess = createCentralSession(name, isTemporary, !!recordStats);
    if (recordStats) {
        import('./features/feature-stats.js').then(m => m.recordStat(m.SM.sess)).catch(() => {});
    }
    _dbgAdd('SESSION_CREATED', { id: sess.id, name: sess.name, isTemporary, explicit: !!recordStats });
    return sess;
}

export function getActiveSession(autoCreate = true) {
    const bucket = getChatBucket();
    if (!bucket.sessions.length || !bucket.activeSessionId) {
        return autoCreate ? createSession(undefined, false, false) : null;
    }
    const sess = bucket.sessions.find(s => s.id === bucket.activeSessionId);
    if (sess) return sess;
    return autoCreate ? createSession(undefined, false, false) : null;
}

export function setActiveSession(sessionId) {
    const bucket = getChatBucket();
    const found = bucket.sessions.find(s => s.id === sessionId);
    if (!found) {
        // Load asynchronously from central v5 registry if not in the active view bucket yet.
        loadAndActivateSession(sessionId);
        return;
    }
    const prev = bucket.sessions.find(s => s.id === bucket.activeSessionId);
    if (prev && prev.isTemporary && prev.id !== sessionId) {
        deleteSessionSync(prev.id);
    }
    bucket.activeSessionId = sessionId;
    saveSessionsToMetadata();
    _dbgAdd('SESSION_SWITCHED', { id: sessionId });
}

export function deleteCurrentSession() {
    const bucket = getChatBucket();
    if (!bucket.sessions.length || !bucket.activeSessionId) return getActiveSession(false);
    const { nextSession } = deleteSessionSync(bucket.activeSessionId);
    return nextSession;
}

export function getCurrentSession() {
    return getActiveSession(true);
}

export function addMessage(session, role, content, extra = {}) {
    const msg = { id: genId('msg'), role, content, timestamp: Date.now(), ...extra };
    session.messages.push(msg); 
    if (session.messages.length > 400) session.messages = session.messages.slice(-400);
    saveSessionsToMetadata(); 
    return msg;
}

export function insertMessageAfter(session, afterMsgId, role, content, extra = {}) {
    const msg = { id: genId('msg'), role, content, timestamp: Date.now(), ...extra };
    const idx = afterMsgId ? session.messages.findIndex(m => m.id === afterMsgId) : -1;
    if (idx !== -1) session.messages.splice(idx + 1, 0, msg);
    else session.messages.push(msg);
    if (session.messages.length > 400) session.messages = session.messages.slice(-400);
    saveSessionsToMetadata();
    return msg;
}

export function updateMessage(session, msgId, newContent) {
    const msg = session.messages.find(m => m.id === msgId);
    if (msg) { msg.content = newContent; saveSessionsToMetadata(); }
}

export function truncateAfter(session, msgId) {
    const idx = session.messages.findIndex(m => m.id === msgId);
    if (idx !== -1) { session.messages.splice(idx + 1); saveSessionsToMetadata(); }
}

export function deleteMsg(session, msgId) {
    const idx = session.messages.findIndex(m => m.id === msgId);
    if (idx !== -1) { session.messages.splice(idx, 1); saveSessionsToMetadata(); }
}

export function truncateFrom(session, msgId) {
    const idx = session.messages.findIndex(m => m.id === msgId);
    if (idx !== -1) { session.messages.splice(idx); saveSessionsToMetadata(); }
}

// ─── Macro Expansion Helper ────────────────────────────────────────────────

export function expandMacros(text) {
    if (!text) return text;
    try {
        const ctx = SillyTavern.getContext();
        if (typeof ctx.substituteParams === 'function') {
            return ctx.substituteParams(text);
        }
        if (typeof window.substituteParams === 'function') {
            return window.substituteParams(text, ctx.name1, ctx.name2);
        }
    } catch (e) {
        console.warn(`[${EXT_DISPLAY}] Macro expansion error:`, e);
    }
    try {
        const ctx = SillyTavern.getContext();
        const char = ctx.characters?.[ctx.characterId];
        const d = char?.data || {};
        const now = new Date();
        return text
            .replace(/\{\{user\}\}/gi, ctx.name1 || 'User')
            .replace(/\{\{char\}\}/gi, char?.name || ctx.name2 || 'Character')
            .replace(/\{\{time\}\}/gi, now.toLocaleTimeString())
            .replace(/\{\{date\}\}/gi, now.toLocaleDateString())
            .replace(/\{\{isodate\}\}/gi, now.toISOString().split('T')[0])
            .replace(/\{\{isotime\}\}/gi, now.toTimeString().slice(0, 5))
            .replace(/\{\{lastMessage\}\}/gi, () => {
                const msgs = ctx.chat;
                return msgs?.[msgs.length - 1]?.mes || '';
            })
            .replace(/\{\{lastUserMessage\}\}/gi, () => {
                const msgs = ctx.chat;
                if (!msgs) return '';
                for (let i = msgs.length - 1; i >= 0; i--) {
                    if (msgs[i].is_user) return msgs[i].mes || '';
                }
                return '';
            })
            .replace(/\{\{lastCharMessage\}\}/gi, () => {
                const msgs = ctx.chat;
                if (!msgs) return '';
                for (let i = msgs.length - 1; i >= 0; i--) {
                    if (!msgs[i].is_user) return msgs[i].mes || '';
                }
                return '';
            })
            .replace(/\{\{description\}\}/gi, d.description || char?.description || '')
            .replace(/\{\{personality\}\}/gi, d.personality || char?.personality || '')
            .replace(/\{\{scenario\}\}/gi, d.scenario || char?.scenario || '');
    } catch (_) {
        return text;
    }
}

import { showCustomDialog, escHtml } from './utils/util-dom.js';

export function exportCurrentSession() {
    try {
        const sess = getCurrentSession();
        const ctx = SillyTavern.getContext();
        const charName = ctx.characters?.[ctx.characterId]?.name || 'workspace';
        const exportData = {
            version: 2,
            exported: new Date().toISOString(),
            charName,
            session: JSON.parse(JSON.stringify(sess)),
        };
        const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        const safeName = sess.name.replace(/[^a-z0-9]/gi, '_').slice(0, 40) || 'session';
        a.download = `st-copilot-session-${safeName}.json`;
        a.click();
        URL.revokeObjectURL(url);
        toastr.success('Session exported.', EXT_DISPLAY);
    } catch (e) {
        toastr.error(`Export failed: ${e.message}`, EXT_DISPLAY);
    }
}

export function importSession(onSuccessCallback) {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = '.json';
    inp.onchange = async () => {
        const file = inp.files?.[0]; if (!file) return;
        try {
            const text = await file.text();
            const data = JSON.parse(text);
            if (!data.session || !data.session.id || !Array.isArray(data.session.messages)) {
                toastr.error('Invalid session file.', EXT_DISPLAY); return;
            }
            const ok = await showCustomDialog({
                type: 'confirm',
                title: 'Import Session',
                message: `Import session "${data.session.name || 'unnamed'}"${data.charName ? ` (from ${data.charName})` : ''}? It will be added to your centralized session library.`,
            });
            if (!ok) return;
            const created = createCentralSession(`${data.session.name || 'Imported'} (imported)`, false, true);
            created.messages = Array.isArray(data.session.messages) ? data.session.messages : [];
            if (data.session.overrides) created.overrides = data.session.overrides;
            if (data.session.workspace) created.workspace = data.session.workspace;
            if (Array.isArray(data.session.starredIds)) created.starredIds = [...data.session.starredIds];
            if (data.session.links) {
                for (const ch of (data.session.links.characters || [])) linkEntityToSession(created, 'character', ch);
                for (const lb of (data.session.links.lorebooks || [])) linkEntityToSession(created, 'lorebook', lb);
            }
            await commitActiveSessionChanges(true);
            toastr.success(`Session "${escHtml(created.name)}" imported.`, EXT_DISPLAY);
            if (onSuccessCallback) onSuccessCallback();
        } catch (e) {
            toastr.error(`Import failed: ${e.message}`, EXT_DISPLAY);
        }
    };
    inp.click();
}

export function showSessionDialog({ defaultName = '' } = {}) {
    return new Promise(resolve => {
        const overlay = document.createElement('div');
        overlay.className = 'scp-dialog-overlay';
        overlay.style.zIndex = '2147483050';
        overlay.innerHTML = `
            <div class="scp-dialog-box">
                <div class="scp-dialog-title">New Session</div>
                <div class="scp-dialog-msg">Session name:</div>
                <input type="text" class="scp-dialog-input" value="${escHtml(defaultName)}" placeholder="${escHtml(defaultName)}">
                <label class="scp-sess-tmp-label">
                    <div class="scp-lb-toggle" id="scp-sess-tmp-toggle"><div class="scp-lb-toggle-knob"></div></div>
                    <span>Temporary — auto-delete when switching</span>
                </label>
                <div class="scp-dialog-btns">
                    <button class="scp-dialog-btn scp-dialog-cancel">Cancel</button>
                    <button class="scp-dialog-btn scp-dialog-ok">Create</button>
                </div>
            </div>`;
        document.body.appendChild(overlay);
        let isTemporary = false;
        const toggle = overlay.querySelector('#scp-sess-tmp-toggle');
        toggle.addEventListener('click', () => {
            isTemporary = !isTemporary;
            toggle.classList.toggle('active', isTemporary);
        });
        const input = overlay.querySelector('.scp-dialog-input');
        const okBtn = overlay.querySelector('.scp-dialog-ok');
        const cancelBtn = overlay.querySelector('.scp-dialog-cancel');
        const close = val => { overlay.classList.remove('visible'); setTimeout(() => overlay.remove(), 150); resolve(val); };
        input.focus(); input.select();
        okBtn.addEventListener('click', () => close({ name: input.value, isTemporary }));
        cancelBtn.addEventListener('click', () => close(null));
        let _mdTarget = null;
        overlay.addEventListener('mousedown', e => { _mdTarget = e.target; });
        overlay.addEventListener('click', e => { if (e.target === overlay && _mdTarget === overlay) close(null); });
        input.addEventListener('keydown', e => {
            if (e.key === 'Enter') { e.preventDefault(); close({ name: input.value, isTemporary }); }
            if (e.key === 'Escape') close(null);
        });
        requestAnimationFrame(() => overlay.classList.add('visible'));
    });
}

export function getSessionFavKey() {
    const { charId, chatId } = getBindingKey();
    return `${charId} ${chatId}`;
}

export function getStarredMessages() {
    const s = getSettings();
    const key = getSessionFavKey();
    const legacy = Array.isArray(s.starredMessages?.[key]) ? s.starredMessages[key] : [];
    const sess = getActiveSession(false);
    const sessStars = Array.isArray(sess?.starredIds) ? sess.starredIds : [];
    return [...new Set([...legacy, ...sessStars])];
}

export function isMessageStarred(msgId) {
    return getStarredMessages().includes(msgId);
}

export function toggleStarMessage(msgId) {
    const s = getSettings();
    const key = getSessionFavKey();
    const sess = getActiveSession(false);
    const currentlyStarred = isMessageStarred(msgId);

    if (currentlyStarred) {
        if (Array.isArray(s.starredMessages?.[key])) {
            s.starredMessages[key] = s.starredMessages[key].filter(id => id !== msgId);
            saveSettings();
        }
        if (sess && Array.isArray(sess.starredIds)) {
            sess.starredIds = sess.starredIds.filter(id => id !== msgId);
            saveSessionsToMetadata();
        }
        return false;
    }

    if (sess) {
        if (!Array.isArray(sess.starredIds)) sess.starredIds = [];
        if (!sess.starredIds.includes(msgId)) sess.starredIds.push(msgId);
        sess._explicit = true;
        saveSessionsToMetadata();
    } else {
        if (!s.starredMessages[key]) s.starredMessages[key] = [];
        s.starredMessages[key].push(msgId);
        saveSettings();
    }
    return true;
}

export function togglePinActiveSession() {
    const sess = getCurrentSession();
    if (!sess) return false;
    const next = !sess.isPinned;
    setSessionPinned(sess.id, next);
    return next;
}