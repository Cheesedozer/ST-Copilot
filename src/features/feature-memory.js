import { EXT_DISPLAY, DEFAULT_MEMORY_PROMPT, MEMORY_FORMAT_BLOCK } from '../constants.js';
import { getSettings, saveSettings, getCurrentSession, getActiveSession, getBindingKey } from '../session.js';
import { _dbgAdd } from '../utils/util-debug.js';
import { escHtml, showCustomDialog } from '../utils/util-dom.js';
import { _ensureWrapped } from '../utils/util-text.js';
import { resolveCharacterEntity, getWorldNames } from '../core/st-bridge.js';
import { getActiveLorebookNames } from './feature-lorebook-engine.js';

const VALID_MEMORY_SCOPES = ['global', 'canon', 'character', 'chat', 'session'];

export function genMemoryId() {
    return 'mem_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
}

export function getMemories() {
    const s = getSettings();
    if (!s.memories || typeof s.memories !== 'object') s.memories = {};
    return s.memories;
}

export function getActiveCanonEntitySets() {
    const { charId } = getBindingKey();
    const session = getActiveSession(false);
    const characters = new Set();
    const lorebooks = new Set();

    if (charId && charId !== '__home__') characters.add(charId);

    const wsItems = Array.isArray(session?.workspace?.items) ? session.workspace.items : [];
    for (const it of wsItems) {
        if (!it || it.mode === 'muted' || !it.id) continue;
        if (it.type === 'character') characters.add(String(it.id));
        else if (it.type === 'lorebook') lorebooks.add(String(it.id));
        else if (it.type === 'lorebook_entry' && it.bookName) lorebooks.add(String(it.bookName));
    }

    if (Array.isArray(session?.links?.characters)) {
        session.links.characters.forEach(c => c && characters.add(String(c)));
    }
    if (Array.isArray(session?.links?.lorebooks)) {
        session.links.lorebooks.forEach(b => b && lorebooks.add(String(b)));
    }

    try {
        for (const b of getActiveLorebookNames()) {
            if (b) lorebooks.add(String(b));
        }
    } catch (_) {}

    return { characters, lorebooks };
}

function _normalizeLinkedEntities(raw) {
    const characters = new Set();
    const lorebooks = new Set();

    const addChar = (val) => {
        const s = String(val || '').trim();
        if (!s) return;
        const resolved = resolveCharacterEntity(s);
        characters.add(resolved?.avatar || s);
    };
    const addBook = (val) => {
        const s = String(val || '').trim();
        if (s) lorebooks.add(s);
    };

    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        if (Array.isArray(raw.characters)) raw.characters.forEach(addChar);
        if (Array.isArray(raw.lorebooks)) raw.lorebooks.forEach(addBook);
    } else if (Array.isArray(raw)) {
        const knownBooks = new Set(getWorldNames().map(n => String(n).toLowerCase()));
        for (const item of raw) {
            const s = String(item || '').trim();
            if (!s) continue;
            if (knownBooks.has(s.toLowerCase())) {
                const exact = getWorldNames().find(n => String(n).toLowerCase() === s.toLowerCase()) || s;
                addBook(exact);
            } else {
                const resolved = resolveCharacterEntity(s);
                if (resolved?.avatar) characters.add(resolved.avatar);
                else lorebooks.add(s);
            }
        }
    }

    if (characters.size === 0 && lorebooks.size === 0) {
        const active = getActiveCanonEntitySets();
        active.characters.forEach(c => characters.add(c));
        active.lorebooks.forEach(b => lorebooks.add(b));
    }

    return {
        characters: [...characters],
        lorebooks: [...lorebooks],
    };
}

export function getVisibleMemories() {
    const { charId, chatId } = getBindingKey();
    const sessionId = getActiveSession(false)?.id || null;
    const all = Object.values(getMemories());
    const canonSets = getActiveCanonEntitySets();

    return all.filter(m => {
        if (m.disabled) return false;
        if (m.scope === 'global') return true;
        if (m.scope === 'canon') {
            const linkedChars = Array.isArray(m.linkedEntities?.characters) ? m.linkedEntities.characters : [];
            const linkedBooks = Array.isArray(m.linkedEntities?.lorebooks) ? m.linkedEntities.lorebooks : [];
            if (linkedChars.some(c => canonSets.characters.has(c))) return true;
            if (linkedBooks.some(b => canonSets.lorebooks.has(b))) return true;
            if (linkedChars.length === 0 && linkedBooks.length === 0) return m.charId === charId;
            return false;
        }
        if (m.scope === 'character') return m.charId === charId;
        if (m.scope === 'chat') return m.charId === charId && m.chatId === chatId;
        if (m.scope === 'session') return m.charId === charId && m.chatId === chatId && m.sessionId === sessionId;
        return m.charId === charId; // fallback
    });
}

export function addMemory(key, value, scope = 'character', extra = {}) {
    const { charId, chatId } = getBindingKey();
    const ctx = SillyTavern.getContext();
    let charName = charId || 'Unknown Character';
    if (charId.startsWith('group:')) {
        const gid = charId.slice(6);
        charName = ctx.groups?.find(g => String(g.id) === gid)?.name || charId;
    } else {
        const ch = ctx.characters?.find(c => c?.avatar === charId) || ctx.characters?.[ctx.characterId];
        if (ch?.name) charName = ch.name;
    }
    const chatName = chatId || 'Unknown Chat';
    const sessionObj = getCurrentSession();
    const sessionId = sessionObj?.id;
    const sessionName = sessionObj?.name || sessionId || 'Unknown Session';

    const normScope = VALID_MEMORY_SCOPES.includes(scope) ? scope : 'character';
    const id = genMemoryId();
    const record = {
        id,
        key: key.trim(),
        value: value.trim(),
        createdAt: Date.now(),
        scope: normScope,
        charId, charName,
        chatId, chatName,
        sessionId, sessionName,
        disabled: false,
    };
    if (normScope === 'canon') {
        record.linkedEntities = _normalizeLinkedEntities(extra?.linkedEntities || extra?.entities);
    }
    getMemories()[id] = record;
    saveSettings();
    updateMemoryDot();
    return id;
}

export function updateMemory(id, key, value, extra = null) {
    const mem = getMemories()[id];
    if (!mem) return;
    mem.key = key.trim();
    mem.value = value.trim();
    if (extra && extra.linkedEntities) {
        mem.linkedEntities = _normalizeLinkedEntities(extra.linkedEntities);
    }
    mem.updatedAt = Date.now();
    saveSettings();
}

export function deleteMemory(id) {
    _dbgAdd('MEM_DELETE', { id });
    delete getMemories()[id];
    saveSettings();
    updateMemoryDot();
}

export function clearAllMemories() {
    _dbgAdd('MEM_CLEAR_ALL');
    getSettings().memories = {};
    saveSettings();
    updateMemoryDot();
}

export function updateMemoryDot() {
    if (typeof document === 'undefined') return;
    const has = Object.keys(getMemories()).length > 0;
    document.getElementById('scp-sp-memory-dot')?.style.setProperty('display', has ? '' : 'none');
}

export function buildMemoryContextBlock(settings) {
    const s = settings || getSettings();
    if (!s.memoryEnabled || !s.memoryInject) return '';
    const mems = getVisibleMemories();
    if (!mems.length) return '';

    const lines = mems.map(m => `- [${m.scope.toUpperCase()}][${m.key}]: ${m.value}`).join('\n');
    return `\n\n<persistent_memory>\nThese are facts about the user and canon that you should remember and reference when relevant:\n${lines}\n</persistent_memory>`;
}

export function buildMemoryAIInstructions(settings) {
    const s = settings || getSettings();
    if (!s.memoryEnabled) return '';
    const rawPrompt = s.memoryManagePrompt || DEFAULT_MEMORY_PROMPT;

    const mems = getVisibleMemories();
    let memsText = 'None';
    if (mems.length > 0) {
        const grouped = {};
        for (const m of mems) {
            if (!grouped[m.scope]) grouped[m.scope] = [];
            grouped[m.scope].push(`"${m.key}"`);
        }
        memsText = Object.entries(grouped)
            .map(([scope, keys]) => `- ${scope.toUpperCase()}: ${keys.join(', ')}`)
            .join('\n');
    }

    const finalPrompt = rawPrompt
        .replace('{{memory_format}}', MEMORY_FORMAT_BLOCK)
        .replace('{{current_memories}}', memsText);

    return '\n\n' + _ensureWrapped(finalPrompt, 'memory_system');
}

export function parseMemoryBlockFromText(text) {
    const re = new RegExp('```memory-update\\s*([\\s\\S]*?)```', 'i');
    const m = text.match(re);
    if (!m) return null;
    try { return JSON.parse(m[1].trim()); } catch (_) {}
    try { const fixed = m[1].trim().replace(/,\s*]/g, ']').replace(/,\s*}/g, '}'); return JSON.parse(fixed); }
    catch (_) {
        _dbgAdd('MEM_AI_UPDATE_BLOCK_FAILED', { raw: m[1] });
        return null;
    }
}

export function stripMemoryBlock(text) {
    return text.replace(/```memory-update[\s\S]*?```/gi, '').trim();
}

export function processMemoryUpdates(text, msgId) {
    const s = getSettings();
    if (!s.memoryEnabled) return;
    const changes = parseMemoryBlockFromText(text);
    if (!changes?.length) return;
    const applied = [];
    for (const ch of changes) {
        if (ch.action === 'add' && ch.key && ch.value) {
            const targetScope = VALID_MEMORY_SCOPES.includes(ch.scope) ? ch.scope : 'character';
            const mem = getVisibleMemories().find(m => m.scope === targetScope && m.key === ch.key);

            if (mem) {
                const newVal = mem.value + '\n' + ch.value;
                updateMemory(mem.id, ch.key, newVal);
                applied.push({ action: 'update', key: ch.key, value: newVal });
            } else {
                const linkedEntities = ch.linkedEntities || ch.entities || (
                    (ch.characters || ch.lorebooks) ? { characters: ch.characters || [], lorebooks: ch.lorebooks || [] } : null
                );
                addMemory(ch.key, ch.value, targetScope, { linkedEntities });
                applied.push({ action: 'add', key: ch.key, value: ch.value });
            }
        } else if ((ch.action === 'edit' || ch.action === 'update') && ch.scope && ch.key && ch.value) {
            const mem = getVisibleMemories().find(m => m.scope === ch.scope && m.key === ch.key);
            if (mem) {
                updateMemory(mem.id, ch.key, ch.value);
                applied.push({ action: 'update', key: ch.key, value: ch.value });
            }
        } else if (ch.action === 'delete' && ch.scope && ch.key) {
            const mem = getVisibleMemories().find(m => m.scope === ch.scope && m.key === ch.key);
            if (mem) { applied.push({ action: 'delete', key: mem.key }); deleteMemory(mem.id); }
        } else {
            if (ch.action && !['add', 'edit', 'update', 'delete'].includes(ch.action)) {
                _dbgAdd('MEM_AI_ACTION_UNKNOWN', { action: ch.action });
            } else if (ch.scope && !VALID_MEMORY_SCOPES.includes(ch.scope)) {
                _dbgAdd('MEM_SCOPE_INVALID', { scope: ch.scope });
            }
        }
    }
    if (applied.length) {
        if (s.memoryNotify && typeof document !== 'undefined') showMemoryToast(applied);
        if (typeof document !== 'undefined' && document.getElementById('scp-sp-pane-memory')?.style.display !== 'none') renderMemoryList();
    }
}

export function showMemoryToast(applied) {
    const existing = document.querySelector('.scp-memory-toast');
    if (existing) existing.remove();
    const toast = document.createElement('div');
    toast.className = 'scp-memory-toast';
    const icons = { add: '✦', update: '✎', delete: '✕' };
    const lines = applied.slice(0, 3).map(a => `${icons[a.action] || '·'} ${escHtml(a.key)}: ${escHtml((a.value || '(deleted)').slice(0, 60))}`).join("\n");
    const linesHtml = lines.split("\n").join("<br>");
    toast.innerHTML = `<span class="scp-memory-toast-icon"><i class="fa-solid fa-brain"></i></span><div class="scp-memory-toast-body"><div class="scp-memory-toast-title">Memory Updated (${applied.length})</div><div class="scp-memory-toast-text">${linesHtml}</div></div>`;
    document.body.appendChild(toast);
    toast.style.cursor = 'pointer';
    toast.addEventListener('click', () => {
        _dbgAdd('MEM_TOAST_DISMISS', { reason: 'click' });
        toast.remove();
    });
    setTimeout(() => {
        toast.style.animation = 'scp-toast-out 0.25s ease forwards';
        setTimeout(() => {
            _dbgAdd('MEM_TOAST_DISMISS', { reason: 'timeout' });
            toast.remove();
        }, 260);
    }, 12000);
}

let _memoryScopeFilter = 'all';

export function renderMemoryList() {
    const listEl = document.getElementById('scp-sp-memory-list');
    const emptyEl = document.getElementById('scp-sp-memory-empty');
    if (!listEl) return;

    const allMemsRaw = Object.values(getMemories()).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    listEl.innerHTML = '';

    if (!allMemsRaw.length) {
        if (emptyEl) emptyEl.style.display = '';
        return;
    }
    if (emptyEl) emptyEl.style.display = 'none';

    // Scope filter pills bar
    const filterBar = document.createElement('div');
    filterBar.className = 'scp-mem-scope-filters';
    const filterOpts = [
        { id: 'all', label: 'All' },
        { id: 'global', label: 'Global' },
        { id: 'canon', label: 'Canon' },
        { id: 'character', label: 'Character' },
        { id: 'chat', label: 'Chat' },
        { id: 'session', label: 'Session' },
    ];
    for (const opt of filterOpts) {
        const cnt = opt.id === 'all' ? allMemsRaw.length : allMemsRaw.filter(m => (m.scope || 'global') === opt.id).length;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `scp-prop-pill${_memoryScopeFilter === opt.id ? ' active' : ''}`;
        btn.textContent = `${opt.label} (${cnt})`;
        btn.addEventListener('click', () => {
            _memoryScopeFilter = opt.id;
            renderMemoryList();
        });
        filterBar.appendChild(btn);
    }
    listEl.appendChild(filterBar);

    const allMems = _memoryScopeFilter === 'all'
        ? allMemsRaw
        : allMemsRaw.filter(m => (m.scope || 'global') === _memoryScopeFilter);

    if (!allMems.length) {
        const noMatch = document.createElement('div');
        noMatch.className = 'scp-sp-empty';
        noMatch.textContent = `No ${_memoryScopeFilter} memories stored.`;
        listEl.appendChild(noMatch);
        return;
    }

    const tree = { global: [], canon: [], characters: {} };

    allMems.forEach(m => {
        if (m.scope === 'global' || !m.scope) {
            tree.global.push(m);
        } else if (m.scope === 'canon') {
            tree.canon.push(m);
        } else {
            const charId = m.charId || 'unknown';
            if (!tree.characters[charId]) {
                tree.characters[charId] = { name: m.charName || charId, memories: [], chats: {} };
            }
            const charNode = tree.characters[charId];

            if (m.scope === 'character') {
                charNode.memories.push(m);
            } else {
                const chatId = m.chatId || 'unknown';
                if (!charNode.chats[chatId]) {
                    charNode.chats[chatId] = { name: m.chatName || chatId, memories: [], sessions: {} };
                }
                const chatNode = charNode.chats[chatId];

                if (m.scope === 'chat') {
                    chatNode.memories.push(m);
                } else if (m.scope === 'session') {
                    const sessionId = m.sessionId || 'unknown';
                    if (!chatNode.sessions[sessionId]) {
                        chatNode.sessions[sessionId] = { name: m.sessionName || sessionId, memories: [] };
                    }
                    chatNode.sessions[sessionId].memories.push(m);
                }
            }
        }
    });

    const createMemEl = (mem) => {
        const item = document.createElement('div');
        item.className = 'scp-memory-item';
        if (mem.disabled) item.style.opacity = '0.5';
        item.dataset.id = mem.id;

        const isNew = (Date.now() - (mem.createdAt || 0)) < 5000;
        if (isNew) {
            const dot = document.createElement('div');
            dot.className = 'scp-memory-new-badge';
            item.appendChild(dot);
        }

        const timeStr = mem.updatedAt
            ? `Updated ${new Date(mem.updatedAt).toLocaleString()}`
            : `Added ${new Date(mem.createdAt || 0).toLocaleString()}`;

        let linkedHtml = '';
        if (mem.scope === 'canon' && mem.linkedEntities) {
            const badges = [
                ...(mem.linkedEntities.characters || []).map(c => `<span class="scp-mem-entity-tag">🎭 ${escHtml(String(c).replace(/\.[^/.]+$/, ''))}</span>`),
                ...(mem.linkedEntities.lorebooks || []).map(b => `<span class="scp-mem-entity-tag">📚 ${escHtml(b)}</span>`),
            ];
            if (badges.length) {
                linkedHtml = `<div class="scp-mem-entity-tags">${badges.join('')}</div>`;
            }
        }

        item.innerHTML += `
            <div class="scp-memory-item-body">
                <div class="scp-memory-item-key">${escHtml(mem.key)}</div>
                <div class="scp-memory-item-val-ph"></div>
                ${linkedHtml}
                <div class="scp-memory-item-meta">${escHtml(timeStr)}</div>
            </div>
            <div class="scp-memory-item-actions">
                <button class="scp-memory-item-toggle" title="${mem.disabled ? 'Enable Memory' : 'Disable Memory'}">
                    <i class="fa-solid ${mem.disabled ? 'fa-toggle-off' : 'fa-toggle-on'}"></i>
                </button>
                <button class="scp-memory-item-edit" title="Edit"><i class="fa-solid fa-pen"></i></button>
                <button class="scp-memory-item-del" title="Delete"><i class="fa-solid fa-trash"></i></button>
            </div>
        `;
        const valEl = document.createElement('div');
        valEl.className = 'scp-memory-item-val';
        const isLong = mem.value.length > 120;
        valEl.textContent = isLong ? mem.value.slice(0, 120) + '…' : mem.value;
        if (isLong) {
            valEl.style.cursor = 'pointer';
            valEl.title = 'Click to expand';
            let expanded = false;
            valEl.addEventListener('click', e => {
                e.stopPropagation();
                expanded = !expanded;
                valEl.textContent = expanded ? mem.value : mem.value.slice(0, 120) + '…';
                valEl.title = expanded ? 'Click to collapse' : 'Click to expand';
            });
        }
        item.querySelector('.scp-memory-item-val-ph').replaceWith(valEl);

        item.querySelector('.scp-memory-item-toggle').addEventListener('click', e => {
            e.stopPropagation();
            mem.disabled = !mem.disabled;
            _dbgAdd('MEM_TOGGLE_DISABLE', { id: mem.id, disabled: mem.disabled });
            saveSettings();
            renderMemoryList();
        });

        item.querySelector('.scp-memory-item-edit').addEventListener('click', async e => {
            e.stopPropagation();
            await editMemoryDialog(mem.id);
        });

        item.querySelector('.scp-memory-item-del').addEventListener('click', async e => {
            e.stopPropagation();
            const ok = await showCustomDialog({ type: 'confirm', title: 'Delete Memory', message: `Delete memory "${mem.key}"?` });
            if (!ok) return;
            deleteMemory(mem.id);
            renderMemoryList();
        });
        return item;
    };

    const buildDetails = (title, icon, contentEls, open = false) => {
        if (!contentEls || contentEls.length === 0) return null;
        const det = document.createElement('details');
        det.className = 'scp-mem-tree-details';
        if (open) det.open = true;
        const sum = document.createElement('summary');
        sum.className = 'scp-mem-tree-summary';
        sum.innerHTML = `<i class="fa-solid fa-${icon}"></i> ${escHtml(title)}`;
        const content = document.createElement('div');
        content.className = 'scp-mem-tree-content';
        contentEls.forEach(el => content.appendChild(el));
        det.appendChild(sum);
        det.appendChild(content);
        return det;
    };

    if (tree.global.length > 0) {
        const globDet = buildDetails('Global', 'globe', tree.global.map(createMemEl), true);
        if (globDet) listEl.appendChild(globDet);
    }

    if (tree.canon.length > 0) {
        const canonDet = buildDetails('Canon / Shared Worlds', 'layer-group', tree.canon.map(createMemEl), true);
        if (canonDet) listEl.appendChild(canonDet);
    }

    const charKeys = Object.keys(tree.characters);
    if (charKeys.length > 0) {
        const charContent = [];

        charKeys.forEach(charId => {
            const cNode = tree.characters[charId];
            const nodeContent = [];

            cNode.memories.forEach(m => nodeContent.push(createMemEl(m)));

            const chatKeys = Object.keys(cNode.chats);
            if (chatKeys.length > 0) {
                const chatsWrapper = [];
                chatKeys.forEach(chatId => {
                    const chatNode = cNode.chats[chatId];
                    const chatContent = [];
                    chatNode.memories.forEach(m => chatContent.push(createMemEl(m)));

                    const sessKeys = Object.keys(chatNode.sessions);
                    if (sessKeys.length > 0) {
                        const sessWrapper = [];
                        sessKeys.forEach(sessId => {
                            const sNode = chatNode.sessions[sessId];
                            const sEls = sNode.memories.map(createMemEl);
                            const sDet = buildDetails(sNode.name, 'bolt', sEls);
                            if (sDet) sessWrapper.push(sDet);
                        });
                        if (sessWrapper.length > 0) {
                            const sMainDet = buildDetails('Sessions', 'layer-group', sessWrapper);
                            if (sMainDet) chatContent.push(sMainDet);
                        }
                    }

                    const cDet = buildDetails(chatNode.name, 'comments', chatContent);
                    if (cDet) chatsWrapper.push(cDet);
                });

                if (chatsWrapper.length > 0) {
                    const cMainDet = buildDetails('Chats', 'folder', chatsWrapper);
                    if (cMainDet) nodeContent.push(cMainDet);
                }
            }

            const charDet = buildDetails(cNode.name, 'user', nodeContent, true);
            if (charDet) charContent.push(charDet);
        });

        const charsMainDet = buildDetails('Characters', 'users', charContent, true);
        if (charsMainDet) listEl.appendChild(charsMainDet);
    }
}

export async function editMemoryDialog(id) {
    const mem = id ? getMemories()[id] : null;
    const isNew = !id;
    const activeSets = getActiveCanonEntitySets();
    const initialChars = mem?.linkedEntities?.characters || [...activeSets.characters];
    const initialBooks = mem?.linkedEntities?.lorebooks || [...activeSets.lorebooks];

    const result = await new Promise(resolve => {
        const overlay = document.createElement('div');
        overlay.className = 'scp-dialog-overlay';
        overlay.style.zIndex = '2147483050';

        const scopeOptions = [
            { val: 'global', text: 'Global (All chats & sessions)' },
            { val: 'canon', text: 'Canon (Shared across linked characters & lorebooks)' },
            { val: 'character', text: 'Character (All chats with this character)' },
            { val: 'chat', text: 'Chat (Only this specific chat)' },
            { val: 'session', text: 'Session (Only this Copilot session)' },
        ];
        const currentScope = mem?.scope || 'character';

        const scopeHtml = scopeOptions.map(o => `<option value="${o.val}" ${currentScope === o.val ? 'selected' : ''}>${o.text}</option>`).join('');

        overlay.innerHTML = `<div class="scp-dialog-box">
<div class="scp-dialog-title">${isNew ? 'Add Memory' : 'Edit Memory'}</div>
<div class="scp-dialog-msg">Category / Key:</div>
<input type="text" class="scp-dialog-input" id="scp-mem-key-inp" placeholder="e.g. Preferences, World Rules, Timeline..." value="${escHtml(mem?.key || '')}">
<div class="scp-dialog-msg" style="margin-top:4px">Value:</div>
<textarea class="scp-dialog-input" id="scp-mem-val-inp" rows="3" placeholder="What to remember..." style="height:auto;resize:vertical;margin-bottom:10px;">${escHtml(mem?.value || '')}</textarea>
<div class="scp-dialog-msg" style="margin-top:4px">Scope:</div>
<select class="scp-dialog-input" id="scp-mem-scope-inp" style="margin-bottom:10px;">
${scopeHtml}
</select>
<div id="scp-mem-canon-wrap" style="display:${currentScope === 'canon' ? 'block' : 'none'};margin-bottom:14px;">
  <div class="scp-dialog-msg" style="margin-top:4px">Linked Characters (comma-separated names/avatars):</div>
  <input type="text" class="scp-dialog-input" id="scp-mem-canon-chars" placeholder="e.g. Alice, Bob" value="${escHtml(initialChars.join(', '))}">
  <div class="scp-dialog-msg" style="margin-top:6px">Linked Lorebooks (comma-separated names):</div>
  <input type="text" class="scp-dialog-input" id="scp-mem-canon-books" placeholder="e.g. Guild Codex, WorldLore" value="${escHtml(initialBooks.join(', '))}">
</div>
<div class="scp-dialog-btns">
<button class="scp-dialog-btn scp-dialog-cancel">Cancel</button>
<button class="scp-dialog-btn scp-dialog-ok">${isNew ? 'Add' : 'Save'}</button>
</div></div>`;
        document.body.appendChild(overlay);
        const keyInp = overlay.querySelector('#scp-mem-key-inp');
        const valInp = overlay.querySelector('#scp-mem-val-inp');
        const scopeInp = overlay.querySelector('#scp-mem-scope-inp');
        const canonWrap = overlay.querySelector('#scp-mem-canon-wrap');
        const canonCharsInp = overlay.querySelector('#scp-mem-canon-chars');
        const canonBooksInp = overlay.querySelector('#scp-mem-canon-books');
        const okBtn = overlay.querySelector('.scp-dialog-ok');
        const cancelBtn = overlay.querySelector('.scp-dialog-cancel');
        scopeInp.addEventListener('change', () => {
            canonWrap.style.display = scopeInp.value === 'canon' ? 'block' : 'none';
        });
        const close = val => { overlay.classList.remove('visible'); setTimeout(() => overlay.remove(), 150); resolve(val); };
        keyInp.focus();
        okBtn.addEventListener('click', () => {
            const chars = canonCharsInp.value.split(',').map(s => s.trim()).filter(Boolean);
            const books = canonBooksInp.value.split(',').map(s => s.trim()).filter(Boolean);
            close({
                key: keyInp.value,
                value: valInp.value,
                scope: scopeInp.value,
                linkedEntities: { characters: chars, lorebooks: books },
            });
        });
        cancelBtn.addEventListener('click', () => close(null));
        overlay.addEventListener('click', e => { if (e.target === overlay) close(null); });
        keyInp.addEventListener('keydown', e => { if (e.key === 'Tab') { e.preventDefault(); valInp.focus(); } });
        requestAnimationFrame(() => overlay.classList.add('visible'));
    });

    if (!result?.key?.trim() || !result?.value?.trim()) return;

    _dbgAdd(isNew ? 'MEM_CREATE_MANUAL' : 'MEM_EDIT_MANUAL', { key: result.key, scope: result.scope });

    if (isNew) {
        addMemory(result.key, result.value, result.scope, { linkedEntities: result.linkedEntities });
    } else {
        const m = getMemories()[id];
        updateMemory(id, result.key, result.value, result.scope === 'canon' ? { linkedEntities: result.linkedEntities } : null);
        const scopeChanged = m.scope !== result.scope;
        m.scope = result.scope;
        if (result.scope === 'canon') {
            m.linkedEntities = _normalizeLinkedEntities(result.linkedEntities);
        }
        if (scopeChanged) {
            const { charId, chatId } = getBindingKey();
            const ctx = SillyTavern.getContext();
            if (!m.charId && result.scope !== 'global') {
                m.charId = charId;
                const ch = ctx.characters?.find(c => c?.avatar === charId) || ctx.characters?.[ctx.characterId];
                m.charName = ch?.name || charId;
            }
            if (!m.chatId && (result.scope === 'chat' || result.scope === 'session')) {
                m.chatId = chatId;
                m.chatName = chatId;
            }
            if (!m.sessionId && result.scope === 'session') {
                const sess = getCurrentSession();
                m.sessionId = sess?.id;
                m.sessionName = sess?.name;
            }
        }
        saveSettings();
    }
    renderMemoryList();
}

export function setupMemorySettingsUI() {
    const s = getSettings();
    
    const bindCheck = (id, key) => {
        const el = document.getElementById(id); if (!el) return;
        const newEl = el.cloneNode(true); 
        el.parentNode.replaceChild(newEl, el);
        newEl.checked = !!s[key];
        newEl.addEventListener('change', () => {
            getSettings()[key] = newEl.checked;
            saveSettings();
            
            const stMap = {
                'memoryEnabled': 'scp-memory-enabled',
                'memoryInject': 'scp-memory-inject'
            };
            if (stMap[key]) {
                const stEl = document.getElementById(stMap[key]);
                if (stEl) stEl.checked = newEl.checked;
            }
        });
    };
    
    bindCheck('scp-sp-memory-enabled', 'memoryEnabled');
    bindCheck('scp-sp-memory-inject', 'memoryInject');
    bindCheck('scp-sp-memory-notify', 'memoryNotify');

    const promptEl = document.getElementById('scp-sp-memory-prompt');
    if (promptEl) {
        promptEl.value = s.memoryManagePrompt || DEFAULT_MEMORY_PROMPT;
        const newPromptEl = promptEl.cloneNode(true);
        promptEl.parentNode.replaceChild(newPromptEl, promptEl);
        newPromptEl.addEventListener('input', () => {
            getSettings().memoryManagePrompt = newPromptEl.value;
            saveSettings();
            const stEl = document.getElementById('scp-memory-prompt');
            if (stEl) stEl.value = newPromptEl.value;
        });
    }

    const resetBtn = document.getElementById('scp-sp-reset-memory-prompt');
    if (resetBtn) {
        const newResetBtn = resetBtn.cloneNode(true);
        resetBtn.parentNode.replaceChild(newResetBtn, resetBtn);
        newResetBtn.addEventListener('click', async () => {
            const ok = await showCustomDialog({ type: 'confirm', title: 'Reset Prompt', message: 'Reset memory prompt to default?' });
            if (!ok) return;
            getSettings().memoryManagePrompt = '';
            saveSettings();
            const el = document.getElementById('scp-sp-memory-prompt'); if (el) el.value = DEFAULT_MEMORY_PROMPT;
            const stEl = document.getElementById('scp-memory-prompt'); if (stEl) stEl.value = DEFAULT_MEMORY_PROMPT;
            toastr.success('Prompt reset.', EXT_DISPLAY);
        });
    }

    const addBtn = document.getElementById('scp-sp-memory-add-btn');
    if (addBtn) {
        const newAddBtn = addBtn.cloneNode(true);
        addBtn.parentNode.replaceChild(newAddBtn, addBtn);
        newAddBtn.addEventListener('click', async () => {
            await editMemoryDialog(null);
        });
    }
    
    const clearBtn = document.getElementById('scp-sp-memory-clear-all');
    if (clearBtn) {
        const newClearBtn = clearBtn.cloneNode(true);
        clearBtn.parentNode.replaceChild(newClearBtn, clearBtn);
        newClearBtn.addEventListener('click', async () => {
            const count = Object.keys(getMemories()).length;
            if (!count) { toastr.info('No memories to clear.', EXT_DISPLAY); return; }
            const ok = await showCustomDialog({ type: 'confirm', title: 'Clear All Memories', message: `Delete all ${count} stored memories? This cannot be undone.`, delayConfirm: 2 });
            if (!ok) return;
            clearAllMemories();
            renderMemoryList();
            toastr.success('All memories cleared.', EXT_DISPLAY);
        });
    }

    renderMemoryList();
    updateMemoryDot();
}