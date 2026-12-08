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
        else if (typeof _stWorldInfo?.reloadEditor === 'function') _stWorldInfo.reloadEditor(name);
    } catch (_) {}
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
