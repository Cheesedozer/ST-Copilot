// Single SillyTavern & SillyBunny API gateway.
// Centralizes context reads, persona ID resolution, file I/O, world-info calls,
// and character refreshes so feature modules stay decoupled from DOM & host internals.

let _stWorldInfo = null;
let _stUtils = null;
let _stPersonas = null;

export async function initHostModules() {
    if (!_stWorldInfo) {
        try { _stWorldInfo = await import('/scripts/world-info.js'); } catch (_) {}
    }
    if (!_stUtils) {
        try { _stUtils = await import('/scripts/utils.js'); } catch (_) {}
    }
    if (!_stPersonas) {
        try { _stPersonas = await import('/scripts/personas.js'); } catch (_) {}
    }
}

export function getHostWorldInfoModule() { return _stWorldInfo; }
export function getHostUtilsModule() { return _stUtils; }
export function getHostPersonasModule() { return _stPersonas; }

export function getSTContext() {
    return typeof SillyTavern !== 'undefined' ? SillyTavern.getContext() : {};
}

export function getRequestHeaders() {
    const ctx = getSTContext();
    return typeof ctx.getRequestHeaders === 'function' ? ctx.getRequestHeaders() : {};
}

export function getCurrentChatId() {
    const ctx = getSTContext();
    if (typeof ctx.getCurrentChatId === 'function') {
        try { return ctx.getCurrentChatId() || null; } catch (_) {}
    }
    return ctx.chatId || null;
}

/**
 * Resolve the currently active persona avatar ID across SillyTavern & SillyBunny.
 * Replaces 5 duplicate lookups previously scattered across the codebase.
 */
export function getActivePersonaId() {
    const ctx = getSTContext();
    let avatar = (typeof window !== 'undefined' && window.user_avatar)
        || ctx.user_avatar
        || ctx.userAvatar
        || ctx.personaId
        || ctx.activePersonaId
        || ctx.active_persona_id
        || ctx.powerUserSettings?.default_persona
        || null;

    if (!avatar && typeof document !== 'undefined') {
        const selected = document.querySelector(
            '#user_avatar_block .avatar-container.selected, #persona_container .avatar-container.selected, .persona_selected'
        );
        if (selected) {
            avatar = selected.getAttribute('data-avatar-id') || selected.dataset?.avatarId || null;
        }
    }

    if (typeof avatar === 'object' && avatar !== null) {
        avatar = avatar.avatarId || avatar.avatar_id || avatar.user_avatar || avatar.userAvatar || avatar.id || null;
    }

    if (!avatar && ctx.powerUserSettings?.personas && ctx.name1) {
        const match = Object.entries(ctx.powerUserSettings.personas).find(([, name]) => name === ctx.name1);
        if (match) avatar = match[0];
    }

    return avatar ? String(avatar) : '';
}

export function getPowerUserSettings() {
    const ctx = getSTContext();
    return ctx.powerUserSettings || (typeof window !== 'undefined' ? window.power_user : null) || {};
}

export function getActiveCharacter() {
    const ctx = getSTContext();
    if (ctx.characterId === undefined || ctx.characterId === null) return null;
    return ctx.characters?.[ctx.characterId] || null;
}

export function getAllCharacters() {
    const ctx = getSTContext();
    return Array.isArray(ctx.characters) ? ctx.characters : [];
}

export const PERSONA_APPENDICES_DEFAULT_SCOPE_KEY = '__default__';

/**
 * Detect whether ST-Copilot is running inside SillyBunny (which supports native Persona Scenario Notes).
 */
export function isSillyBunnyHost() {
    const ctx = getSTContext();
    if (ctx.isSillyBunny === true) return true;
    if (typeof window !== 'undefined' && (window.__isSillyBunny || window.SillyBunny)) return true;
    if (typeof document !== 'undefined') {
        if (
            document.getElementById('persona_appendices_heading')
            || document.getElementById('persona_appendices_list')
            || document.querySelector('[data-sillybunny], .sb-conversation-shell')
        ) {
            return true;
        }
    }
    return false;
}

/**
 * True when running on SillyBunny OR when existing persona descriptors already contain Scenario Notes metadata.
 */
export function supportsPersonaScenarioNotes() {
    if (isSillyBunnyHost()) return true;
    const pu = getPowerUserSettings();
    const descs = pu.persona_descriptions;
    if (descs && typeof descs === 'object') {
        for (const d of Object.values(descs)) {
            if (d && typeof d === 'object' && (Array.isArray(d.appendices) || (d.activeAppendices && typeof d.activeAppendices === 'object'))) {
                return true;
            }
        }
    }
    return false;
}

/**
 * Resolve SillyBunny's Scenario Note activation scope key (`selected_group || character.avatar || '__default__'`).
 * When `targetCharacter` is supplied, resolves that character's avatar (or group ID) for cross-canon edits.
 */
export function getPersonaAppendixScopeKey(targetCharacter = null) {
    const ctx = getSTContext();
    if (targetCharacter) {
        const clean = String(targetCharacter).trim();
        if (clean === PERSONA_APPENDICES_DEFAULT_SCOPE_KEY || clean.toLowerCase() === 'default') {
            return PERSONA_APPENDICES_DEFAULT_SCOPE_KEY;
        }
        const groups = Array.isArray(ctx.groups) ? ctx.groups : [];
        const matchedGroup = groups.find(g => g && (String(g.id) === clean || String(g.name || '').toLowerCase() === clean.toLowerCase()));
        if (matchedGroup?.id) return String(matchedGroup.id);

        const resolved = resolveCharacterEntity(clean);
        if (resolved?.avatar) return String(resolved.avatar);
        return clean;
    }

    const groupId = ctx.groupId || (typeof window !== 'undefined' ? window.selected_group : null);
    if (groupId) return String(groupId);

    const activeChar = getActiveCharacter();
    if (activeChar?.avatar) return String(activeChar.avatar);

    return PERSONA_APPENDICES_DEFAULT_SCOPE_KEY;
}

export async function emitPersonaUpdated(avatarId) {
    const ctx = getSTContext();
    const es = ctx.eventSource || (typeof window !== 'undefined' ? window.eventSource : null);
    const et = ctx.event_types || (typeof window !== 'undefined' ? window.event_types : null) || {};
    if (es && typeof es.emit === 'function') {
        try { await es.emit(et.PERSONA_UPDATED || 'persona_updated', avatarId); } catch (_) {}
    }
}

export async function refreshCharacter(avatar) {
    const ctx = getSTContext();
    let refreshed = false;
    if (avatar && typeof ctx.getOneCharacter === 'function') {
        try { await ctx.getOneCharacter(avatar); refreshed = true; } catch (_) {}
    }
    if (!refreshed && typeof ctx.getCharacters === 'function') {
        try { await ctx.getCharacters(); refreshed = true; } catch (_) {}
    }

    // Repopulate SillyTavern / SillyBunny's open Character Editor form (#form_create)
    // when the edited card is the currently active solo character. Without this,
    // getOneCharacter() only updates characters[] in memory while the open editor keeps
    // stale textareas that overwrite disk if the user clicks Save or triggers auto-save.
    if (refreshed && avatar && !ctx.groupId) {
        const freshCtx = getSTContext();
        const activeIdx = freshCtx.characterId;
        const activeChar = !freshCtx.groupId && activeIdx !== undefined && activeIdx !== null && String(activeIdx) !== ''
            ? freshCtx.characters?.[activeIdx]
            : null;
        if (activeChar && activeChar.avatar === avatar && typeof freshCtx.selectCharacterById === 'function') {
            try {
                await freshCtx.selectCharacterById(String(activeIdx), { switchMenu: false });
            } catch (_) {}
        }
    }

    return refreshed;
}

export function getWorldNames() {
    const ctx = getSTContext();
    if (Array.isArray(ctx.world_names)) return [...ctx.world_names];
    if (Array.isArray(_stWorldInfo?.world_names)) return [..._stWorldInfo.world_names];
    if (typeof window !== 'undefined' && Array.isArray(window.world_names)) return [...window.world_names];
    return [];
}

export async function loadWorldInfoBook(name) {
    const ctx = getSTContext();
    if (typeof ctx.loadWorldInfo === 'function') {
        return await ctx.loadWorldInfo(name);
    }
    if (typeof _stWorldInfo?.loadWorldInfo === 'function') {
        return await _stWorldInfo.loadWorldInfo(name);
    }
    const res = await fetch('/api/worldinfo/get', {
        method: 'POST',
        headers: { ...getRequestHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
}

export async function saveWorldInfoBook(name, data, immediately = true) {
    const ctx = getSTContext();
    const clean = { ...data };
    delete clean._ts;
    delete clean._embedded;
    if (typeof ctx.saveWorldInfo === 'function') {
        await ctx.saveWorldInfo(name, clean, immediately);
        return true;
    }
    if (typeof _stWorldInfo?.saveWorldInfo === 'function') {
        await _stWorldInfo.saveWorldInfo(name, clean, immediately);
        return true;
    }
    const res = await fetch('/api/worldinfo/edit', {
        method: 'POST',
        headers: { ...getRequestHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, data: clean }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text().catch(() => '')}`);
    return true;
}

export function createWorldInfoEntry(name, data) {
    const ctx = getSTContext();
    if (typeof ctx.createWorldInfoEntry === 'function') {
        try { return ctx.createWorldInfoEntry(name, data); } catch (_) {}
    }
    if (typeof _stWorldInfo?.createWorldInfoEntry === 'function') {
        try { return _stWorldInfo.createWorldInfoEntry(name, data); } catch (_) {}
    }
    return null;
}

export function reloadWorldInfoEditor(name) {
    const ctx = getSTContext();
    try {
        if (typeof ctx.reloadEditor === 'function') ctx.reloadEditor(name);
        else if (typeof ctx.reloadWorldInfoEditor === 'function') ctx.reloadWorldInfoEditor(name, true);
        else if (typeof _stWorldInfo?.reloadEditor === 'function') _stWorldInfo.reloadEditor(name);
    } catch (_) {}
}

export function resolveCharacterEntity(charOrAvatar) {
    if (!charOrAvatar) return getActiveCharacter();
    const chars = getAllCharacters();
    if (typeof charOrAvatar === 'object' && charOrAvatar.avatar) {
        return chars.find(c => c === charOrAvatar || c?.avatar === charOrAvatar.avatar) || charOrAvatar;
    }
    const q = String(charOrAvatar).trim();
    if (!q) return getActiveCharacter();
    const qLow = q.toLowerCase();
    const qNoExt = qLow.replace(/\.[^/.]+$/, '');
    return chars.find(c => c?.avatar === q)
        || chars.find(c => String(c?.avatar || '').toLowerCase() === qLow)
        || chars.find(c => String(c?.avatar || '').toLowerCase().replace(/\.[^/.]+$/, '') === qNoExt)
        || chars.find(c => String(c?.name || '').trim().toLowerCase() === qLow)
        || null;
}

export function getCharaFilenameForAvatar(avatar, charIdx = null) {
    if (!avatar) return '';
    if (typeof _stUtils?.getCharaFilename === 'function') {
        try {
            const fn = _stUtils.getCharaFilename(charIdx, { manualAvatarKey: avatar });
            if (fn) return fn;
        } catch (_) {}
    }
    return String(avatar).replace(/\.[^/.]+$/, '');
}

function _getWorldInfoSettingsContainer() {
    const ctx = getSTContext();
    if (_stWorldInfo?.world_info && typeof _stWorldInfo.world_info === 'object') return _stWorldInfo.world_info;
    if (typeof window !== 'undefined' && window.world_info && typeof window.world_info === 'object') return window.world_info;
    if (ctx.world_info && typeof ctx.world_info === 'object') return ctx.world_info;
    ctx.world_info = { charLore: [] };
    return ctx.world_info;
}

function _addBookToHostLists(bookName) {
    const ctx = getSTContext();
    const lists = [
        ctx.world_names,
        _stWorldInfo?.world_names,
        typeof window !== 'undefined' ? window.world_names : null,
    ];
    for (const arr of lists) {
        if (Array.isArray(arr) && !arr.includes(bookName)) {
            arr.push(bookName);
        }
    }
}

function _removeBookFromHostLists(bookName) {
    const ctx = getSTContext();
    const lists = [
        ctx.world_names,
        _stWorldInfo?.world_names,
        typeof window !== 'undefined' ? window.world_names : null,
    ];
    for (const arr of lists) {
        if (Array.isArray(arr)) {
            const idx = arr.indexOf(bookName);
            if (idx !== -1) arr.splice(idx, 1);
        }
    }
}

export async function createWorldInfoBook(name, initialData = { entries: {} }) {
    const bookName = String(name || '').trim();
    if (!bookName) throw new Error('Lorebook name cannot be empty');

    const ctx = getSTContext();
    const existing = getWorldNames();
    const alreadyExisted = existing.some(n => String(n).toLowerCase() === bookName.toLowerCase());
    const resolvedName = alreadyExisted
        ? existing.find(n => String(n).toLowerCase() === bookName.toLowerCase())
        : bookName;

    if (!alreadyExisted) {
        let createdViaHost = false;
        if (typeof ctx.createNewWorldInfo === 'function') {
            await ctx.createNewWorldInfo(resolvedName, { interactive: false });
            createdViaHost = true;
        } else if (typeof _stWorldInfo?.createNewWorldInfo === 'function') {
            await _stWorldInfo.createNewWorldInfo(resolvedName, { interactive: false });
            createdViaHost = true;
        } else if (typeof window !== 'undefined' && typeof window.createNewWorldInfo === 'function') {
            await window.createNewWorldInfo(resolvedName, { interactive: false });
            createdViaHost = true;
        }

        const payload = {
            entries: (initialData && typeof initialData.entries === 'object') ? { ...initialData.entries } : {},
            extensions: (initialData && typeof initialData.extensions === 'object') ? { ...initialData.extensions } : {},
        };

        if (!createdViaHost || Object.keys(payload.entries).length > 0) {
            await saveWorldInfoBook(resolvedName, payload, true);
        }
        _addBookToHostLists(resolvedName);
        if (typeof ctx.updateWorldInfoList === 'function') {
            try { await ctx.updateWorldInfoList(); } catch (_) {}
        }
    } else if (initialData && initialData.entries && Object.keys(initialData.entries).length > 0) {
        await saveWorldInfoBook(resolvedName, initialData, true);
    }

    return { ok: true, name: resolvedName, created: !alreadyExisted, alreadyExisted };
}

export async function deleteWorldInfoBook(name) {
    const bookName = String(name || '').trim();
    if (!bookName) return false;
    const ctx = getSTContext();
    try {
        if (typeof ctx.deleteWorldInfo === 'function') {
            await ctx.deleteWorldInfo(bookName);
        } else {
            const res = await fetch('/api/worldinfo/delete', {
                method: 'POST',
                headers: { ...getRequestHeaders(), 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: bookName }),
            });
            if (!res.ok && res.status !== 404) return false;
        }
        _removeBookFromHostLists(bookName);
        if (typeof ctx.updateWorldInfoList === 'function') {
            try { await ctx.updateWorldInfoList(); } catch (_) {}
        }
        return true;
    } catch (_) {
        return false;
    }
}

export function getCharacterLorebookBindings(charOrAvatar) {
    const char = resolveCharacterEntity(charOrAvatar);
    if (!char || !char.avatar) return null;
    const charaFileName = getCharaFilenameForAvatar(char.avatar);
    const primary = String(char.data?.extensions?.world ?? char.world ?? '').trim();
    const wiSettings = _getWorldInfoSettingsContainer();
    const charLore = Array.isArray(wiSettings.charLore) ? wiSettings.charLore : [];
    const rec = charLore.find(e => e && (e.name === charaFileName || e.name === char.avatar));
    const extraBooks = Array.isArray(rec?.extraBooks) ? [...rec.extraBooks] : [];
    return { char, avatar: char.avatar, charaFileName, primary, extraBooks };
}

function _persistExtraBooksForChar(char, nextExtraBooks) {
    const ctx = getSTContext();
    const charaFileName = getCharaFilenameForAvatar(char.avatar);
    const wiSettings = _getWorldInfoSettingsContainer();
    if (!Array.isArray(wiSettings.charLore)) wiSettings.charLore = [];
    const cleanNext = [...new Set((nextExtraBooks || []).map(b => String(b || '').trim()).filter(Boolean))];

    // Remove any existing records under either stem or full avatar name, then re-insert cleanly if non-empty
    wiSettings.charLore = wiSettings.charLore.filter(e => e && e.name !== charaFileName && e.name !== char.avatar);
    if (cleanNext.length > 0) {
        wiSettings.charLore.push({ name: charaFileName, extraBooks: cleanNext });
    }

    if (typeof _stWorldInfo?.saveWorldInfoSettings === 'function') _stWorldInfo.saveWorldInfoSettings();
    else if (typeof window !== 'undefined' && typeof window.saveWorldInfoSettings === 'function') window.saveWorldInfoSettings();
    ctx.saveSettingsDebounced?.();
    if (typeof _stWorldInfo?.printWorldInfoCharacters === 'function') _stWorldInfo.printWorldInfoCharacters();
    else if (typeof window !== 'undefined' && typeof window.printWorldInfoCharacters === 'function') window.printWorldInfoCharacters();
}

async function _persistPrimaryBookForChar(char, nextPrimary) {
    const worldVal = String(nextPrimary || '').trim();
    const existingExt = (char.data?.extensions && typeof char.data.extensions === 'object')
        ? { ...char.data.extensions }
        : {};
    existingExt.world = worldVal;

    const mergePayload = {
        avatar: char.avatar,
        world: worldVal,
        data: {
            extensions: existingExt,
        },
    };
    const res = await fetch('/api/characters/merge-attributes', {
        method: 'POST',
        headers: { ...getRequestHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify(mergePayload),
    });
    if (!res.ok) {
        const errText = await res.text().catch(() => res.statusText);
        throw new Error(`Failed to update character primary lorebook: HTTP ${res.status}: ${errText}`);
    }
    if (!char.data) char.data = {};
    char.data.extensions = existingExt;
    char.world = worldVal;
    await refreshCharacter(char.avatar);
}

export async function bindLorebookToCharacter(charOrAvatar, bookName, { slot = 'primary', action = 'bind' } = {}) {
    const cleanBook = String(bookName || '').trim();
    if (!cleanBook) throw new Error('Lorebook name is required for character binding');
    const bindings = getCharacterLorebookBindings(charOrAvatar);
    if (!bindings) throw new Error(`Target character "${charOrAvatar || '(active)'}" not found`);

    const { char, primary: prevPrimary, extraBooks: prevExtraBooks } = bindings;
    const normSlot = String(slot || 'primary').toLowerCase() === 'extra' ? 'extra' : 'primary';
    const normAct = String(action || 'bind').toLowerCase() === 'unbind' ? 'unbind' : 'bind';

    if (normSlot === 'primary') {
        const nextPrimary = normAct === 'unbind'
            ? (prevPrimary === cleanBook ? '' : prevPrimary)
            : cleanBook;
        await _persistPrimaryBookForChar(char, nextPrimary);
    } else {
        const nextExtra = normAct === 'unbind'
            ? prevExtraBooks.filter(b => b !== cleanBook)
            : (prevExtraBooks.includes(cleanBook) ? prevExtraBooks : [...prevExtraBooks, cleanBook]);
        _persistExtraBooksForChar(char, nextExtra);
    }

    return {
        ok: true,
        avatar: char.avatar,
        charName: char.name || char.avatar,
        bookName: cleanBook,
        slot: normSlot,
        action: normAct,
        prevPrimary,
        prevExtraBooks,
    };
}

export async function restoreCharacterLorebookBindings(charOrAvatar, { prevPrimary, prevExtraBooks } = {}) {
    const bindings = getCharacterLorebookBindings(charOrAvatar);
    if (!bindings) return false;
    const { char } = bindings;
    if (prevPrimary !== undefined) {
        await _persistPrimaryBookForChar(char, prevPrimary);
    }
    if (Array.isArray(prevExtraBooks)) {
        _persistExtraBooksForChar(char, prevExtraBooks);
    }
    return true;
}

export async function uploadUserFile(fileName, content, { isBase64 = false, keepalive = false } = {}) {
    const data = isBase64
        ? content
        : btoa(unescape(encodeURIComponent(typeof content === 'string' ? content : JSON.stringify(content))));
    const res = await fetch('/api/files/upload', {
        method: 'POST',
        headers: { ...getRequestHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: fileName, data }),
        keepalive,
    });
    return res.ok;
}

export async function deleteUserFile(fileName) {
    if (!fileName) return false;
    const cleanName = String(fileName).replace(/^\/?user\/files\//, '');
    const res = await fetch('/api/files/delete', {
        method: 'POST',
        headers: { ...getRequestHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: `user/files/${cleanName}` }),
    });
    return res.ok || res.status === 404;
}

export async function readUserFile(fileName) {
    const cleanName = String(fileName).replace(/^\/?user\/files\//, '');
    const res = await fetch(`/user/files/${cleanName}`);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
}
