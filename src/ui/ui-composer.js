// Composer UX: Context Pills Tray, @Mentions Autocomplete, /Slash Command Palette,
// Chat Depth / Thinking Quick Popovers, and Interactive Token Budget Breakdown Popover (v3.0).

import { I, EXT_DISPLAY } from '../constants.js';
import {
    getSettings,
    saveSettings,
    getActiveSession,
    getCurrentSession,
} from '../session.js';
import {
    getEffectiveWorkspaceItems,
    attachWorkspaceItem,
    setWorkspaceItemMode,
    detachWorkspaceItem,
    getAtMentionCandidates,
} from '../core/workspace.js';
import { getPayloadTokenBreakdown } from '../llm/prompt-builder.js';
import { escHtml, autoResize } from '../utils/util-dom.js';
import { recordStat, SM } from '../features/feature-stats.js';
import { updateMsgCount } from './token-meter.js';

let _autocompleteState = {
    open: false,
    mode: null, // 'mention' | 'slash'
    triggerStart: -1,
    query: '',
    items: [],
    activeIndex: 0,
};

let _tokenPopoverOpen = false;
let _chatPopoverOpen = false;

function _slugCommand(qp) {
    if (qp.command && String(qp.command).trim()) {
        const c = String(qp.command).trim();
        return c.startsWith('/') ? c : `/${c}`;
    }
    const slug = String(qp.label || 'prompt')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'prompt';
    return `/${slug}`;
}

function _entityIcon(type) {
    if (type === 'character') return '🎭';
    if (type === 'lorebook') return '📚';
    if (type === 'lorebook_entry') return '🔖';
    if (type === 'persona') return '👤';
    return '•';
}

function _cycleMode(cur) {
    if (cur === 'index') return 'full';
    if (cur === 'full') return 'muted';
    return 'index';
}

function _modeLabel(mode) {
    if (mode === 'full') return 'Full';
    if (mode === 'muted') return 'Muted';
    return 'Idx';
}

// ─── Context Pills Tray ───────────────────────────────────────────────────────

export function renderContextPills() {
    const tray = document.getElementById('scp-context-tray');
    if (!tray) return;

    const session = getActiveSession(false);
    const settings = getSettings();
    const items = getEffectiveWorkspaceItems(session);

    tray.innerHTML = '';

    // 1. [+ @ Context] button
    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'scp-ctx-pill scp-ctx-pill-add';
    addBtn.id = 'scp-ctx-add-btn';
    addBtn.title = 'Attach characters, lorebooks, entries, or personas via @mention';
    addBtn.innerHTML = `${I.atSign}<span>Context</span>`;
    addBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const input = document.getElementById('scp-input');
        if (!input) return;
        const val = input.value;
        const prefix = val && !/\s$/.test(val) ? `${val} @` : `${val}@`;
        input.value = prefix;
        input.focus();
        input.setSelectionRange(prefix.length, prefix.length);
        autoResize(input);
        _evaluateComposerTriggers(input);
    });
    tray.appendChild(addBtn);

    // 2. Active workspace entity pills
    for (const item of items) {
        const pill = document.createElement('div');
        pill.className = `scp-ctx-pill scp-ctx-pill--${item.mode || 'index'}${item.isActiveChatEntity ? ' scp-ctx-pill--primary' : ''}`;
        pill.dataset.type = item.type;
        pill.dataset.id = item.id;
        pill.title = `${item.label} (${item.mode === 'full' ? 'Tier 1: Full context' : item.mode === 'muted' ? 'Muted (0 tokens)' : 'Tier 2: Index manifest + tool discovery'}) — click to cycle Full / Idx / Muted`;

        const mainBtn = document.createElement('button');
        mainBtn.type = 'button';
        mainBtn.className = 'scp-ctx-pill-main';
        mainBtn.innerHTML = `<span class="scp-ctx-pill-ico">${_entityIcon(item.type)}</span><span class="scp-ctx-pill-lbl">${escHtml(item.label)}</span><span class="scp-ctx-pill-tier">${_modeLabel(item.mode)}</span>`;
        mainBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const sess = getCurrentSession();
            const nextMode = _cycleMode(item.mode);
            const existsInWs = (sess.workspace?.items || []).some(w => w.type === item.type && w.id === item.id);
            if (existsInWs) {
                setWorkspaceItemMode(sess, item.type, item.id, nextMode);
            } else {
                attachWorkspaceItem(sess, { type: item.type, id: item.id, label: item.label, mode: nextMode, meta: item.meta || {} });
            }
            renderContextPills();
            updateMsgCount(sess);
            if (_tokenPopoverOpen) renderTokenBreakdownPopover();
        });
        pill.appendChild(mainBtn);

        if (!item.isActiveChatEntity) {
            const rmBtn = document.createElement('button');
            rmBtn.type = 'button';
            rmBtn.className = 'scp-ctx-pill-rm';
            rmBtn.title = `Remove ${item.label} from session workspace`;
            rmBtn.textContent = '×';
            rmBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                const sess = getCurrentSession();
                detachWorkspaceItem(sess, item.type, item.id);
                renderContextPills();
                updateMsgCount(sess);
                if (_tokenPopoverOpen) renderTokenBreakdownPopover();
            });
            pill.appendChild(rmBtn);
        }

        tray.appendChild(pill);
    }

    // 3. [💬 Chat: N / Picked: M] pill (opens Chat Depth & Picker popover)
    const pickedCount = Array.isArray(session?.pickedChatIndices) ? session.pickedChatIndices.length : 0;
    const chatPill = document.createElement('button');
    chatPill.type = 'button';
    chatPill.className = `scp-ctx-pill scp-ctx-pill-meta${pickedCount > 0 ? ' scp-ctx-pill--full' : ''}`;
    chatPill.id = 'scp-chat-depth-pill';
    chatPill.title = 'Adjust main chat history depth or pick specific messages';
    chatPill.innerHTML = `<span>💬</span><span>${pickedCount > 0 ? `Picked: ${pickedCount}` : `Chat: ${settings.contextDepth ?? 15}`}</span>`;
    chatPill.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleChatContextPopover();
    });
    tray.appendChild(chatPill);

    // 4. [🧠 Think: ...] pill (cycles or reflects reasoningEffort)
    const effLabels = {
        follow_st: 'ST',
        off: 'Off',
        min: 'Min',
        low: 'Low',
        medium: 'Med',
        high: 'High',
        max: 'Max',
    };
    const effOrder = ['follow_st', 'off', 'min', 'low', 'medium', 'high', 'max'];
    const curEff = settings.reasoningEffort || 'follow_st';
    const thinkPill = document.createElement('button');
    thinkPill.type = 'button';
    thinkPill.className = 'scp-ctx-pill scp-ctx-pill-meta';
    thinkPill.id = 'scp-think-pill';
    thinkPill.title = 'Click to cycle Thinking Effort (or change in Chat/Think popover)';
    thinkPill.innerHTML = `<span>🧠</span><span>${effLabels[curEff] || curEff}</span>`;
    thinkPill.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = effOrder.indexOf(getSettings().reasoningEffort || 'follow_st');
        const next = effOrder[(idx + 1) % effOrder.length];
        getSettings().reasoningEffort = next;
        saveSettings();
        const sel = document.getElementById('scp-reasoning-effort-quick');
        if (sel) {
            sel.value = next;
            sel.dispatchEvent(new Event('change'));
        }
        renderContextPills();
    });
    tray.appendChild(thinkPill);
}

// ─── Chat Depth / Picker Popover ──────────────────────────────────────────────

export function toggleChatContextPopover(forceState = null) {
    const pop = document.getElementById('scp-chat-ctx-popover');
    if (!pop) return;
    _chatPopoverOpen = forceState !== null ? !!forceState : !_chatPopoverOpen;
    if (_chatPopoverOpen) {
        closeTokenBreakdownPopover();
        closeAutocomplete();
        pop.style.display = 'flex';
    } else {
        pop.style.display = 'none';
    }
}

// ─── Token Budget Breakdown Popover ───────────────────────────────────────────

export function closeTokenBreakdownPopover() {
    _tokenPopoverOpen = false;
    const pop = document.getElementById('scp-token-popover');
    if (pop) pop.style.display = 'none';
}

export async function renderTokenBreakdownPopover() {
    const pop = document.getElementById('scp-token-popover');
    if (!pop) return;
    pop.style.display = 'flex';
    pop.innerHTML = '<div class="scp-tok-pop-loading">Calculating token breakdown…</div>';

    try {
        const session = getActiveSession(false);
        const draftText = document.getElementById('scp-input')?.value || '';
        const bd = await getPayloadTokenBreakdown(session, null, draftText);
        const total = Math.max(1, bd.total || 0);

        const cats = [
            { key: 'system', label: 'System & Directives', tokens: bd.categories?.system || 0, color: '#8b7cf8' },
            { key: 'characters', label: 'Character Cards', tokens: bd.categories?.characters || 0, color: '#4ade80' },
            { key: 'lorebooks', label: 'Lorebooks & World Info', tokens: bd.categories?.lorebooks || 0, color: '#38bdf8' },
            { key: 'memories', label: 'Persistent Memory', tokens: bd.categories?.memories || 0, color: '#f472b6' },
            { key: 'rpChat', label: 'Main Chat History', tokens: bd.categories?.rpChat || 0, color: '#fbbf24' },
            { key: 'history', label: 'Copilot Session', tokens: bd.categories?.history || 0, color: '#a78bfa' },
            { key: 'draft', label: 'Current Input Draft', tokens: bd.categories?.draft || 0, color: '#94a3b8' },
        ];

        const barSegments = cats
            .filter(c => c.tokens > 0)
            .map(c => `<div class="scp-tok-bar-seg" style="width:${Math.max(2, (c.tokens / total) * 100).toFixed(1)}%;background:${c.color}" title="${escHtml(c.label)}: ~${c.tokens.toLocaleString()} tokens"></div>`)
            .join('');

        const catRows = cats.map(c => {
            const pct = Math.round((c.tokens / total) * 100);
            return `<div class="scp-tok-cat-row">
                <span class="scp-tok-dot" style="background:${c.color}"></span>
                <span class="scp-tok-cat-lbl">${escHtml(c.label)}</span>
                <span class="scp-tok-cat-val">~${c.tokens.toLocaleString()}t <small>(${pct}%)</small></span>
            </div>`;
        }).join('');

        pop.innerHTML = `
            <div class="scp-tok-pop-hdr">
                <span>Token Budget Breakdown</span>
                <span class="scp-tok-pop-total">~${(bd.total || 0).toLocaleString()} tkns</span>
                <button type="button" class="scp-hbtn scp-hbtn-close" id="scp-tok-pop-close">${I.x}</button>
            </div>
            <div class="scp-tok-bar">${barSegments || '<div class="scp-tok-bar-empty"></div>'}</div>
            <div class="scp-tok-cats">${catRows}</div>
            <div class="scp-tok-ws-hdr">Workspace Entities (click tier to adjust)</div>
            <div class="scp-tok-ws-list" id="scp-tok-ws-list"></div>
        `;

        pop.querySelector('#scp-tok-pop-close')?.addEventListener('click', (e) => {
            e.stopPropagation();
            closeTokenBreakdownPopover();
        });

        const wsListEl = pop.querySelector('#scp-tok-ws-list');
        if (wsListEl) {
            const wsEntities = bd.entities || [];
            if (!wsEntities.length) {
                wsListEl.innerHTML = '<div class="scp-tok-ws-empty">No workspace entities attached. Use @mentions to add characters or lorebooks.</div>';
            } else {
                for (const ent of wsEntities) {
                    const row = document.createElement('div');
                    row.className = 'scp-tok-ws-row';
                    row.innerHTML = `
                        <span class="scp-tok-ws-name">${_entityIcon(ent.type)} ${escHtml(ent.label)}</span>
                        <span class="scp-tok-ws-tkn">~${(ent.tokens || 0).toLocaleString()}t</span>
                        <div class="scp-tok-tier-seg">
                            <button type="button" data-mode="full" class="${ent.mode === 'full' ? 'active' : ''}">Full</button>
                            <button type="button" data-mode="index" class="${ent.mode === 'index' ? 'active' : ''}">Idx</button>
                            <button type="button" data-mode="muted" class="${ent.mode === 'muted' ? 'active' : ''}">Mute</button>
                        </div>
                    `;
                    row.querySelectorAll('.scp-tok-tier-seg button').forEach(btn => {
                        btn.addEventListener('click', (e) => {
                            e.stopPropagation();
                            const targetMode = btn.dataset.mode;
                            const sess = getCurrentSession();
                            const exists = (sess.workspace?.items || []).some(w => w.type === ent.type && w.id === ent.id);
                            if (exists) setWorkspaceItemMode(sess, ent.type, ent.id, targetMode);
                            else attachWorkspaceItem(sess, { type: ent.type, id: ent.id, label: ent.label, mode: targetMode, meta: ent.meta || {} });
                            renderContextPills();
                            updateMsgCount(sess);
                            renderTokenBreakdownPopover();
                        });
                    });
                    wsListEl.appendChild(row);
                }
            }
        }
    } catch (err) {
        pop.innerHTML = `<div class="scp-tok-pop-loading">Error estimating tokens: ${escHtml(err?.message || String(err))}</div>`;
    }
}

export function toggleTokenBreakdownPopover() {
    if (_tokenPopoverOpen) {
        closeTokenBreakdownPopover();
    } else {
        toggleChatContextPopover(false);
        closeAutocomplete();
        _tokenPopoverOpen = true;
        renderTokenBreakdownPopover();
    }
}

// ─── @Mentions & /Slash Command Autocomplete ──────────────────────────────────

export function closeAutocomplete() {
    _autocompleteState.open = false;
    _autocompleteState.mode = null;
    _autocompleteState.items = [];
    const pop = document.getElementById('scp-composer-popover');
    if (pop) {
        pop.style.display = 'none';
        pop.innerHTML = '';
    }
}

function _renderAutocompletePopover() {
    const pop = document.getElementById('scp-composer-popover');
    if (!pop) return;
    if (!_autocompleteState.open || !_autocompleteState.items.length) {
        closeAutocomplete();
        return;
    }

    pop.style.display = 'flex';
    pop.innerHTML = '';

    const hdr = document.createElement('div');
    hdr.className = 'scp-ac-hdr';
    hdr.textContent = _autocompleteState.mode === 'mention'
        ? 'Attach to Workspace — Enter: Index (compact) · Shift+Enter: Full'
        : 'Slash Commands (Quick Prompts) — Enter to insert';
    pop.appendChild(hdr);

    const list = document.createElement('div');
    list.className = 'scp-ac-list';

    _autocompleteState.items.forEach((item, idx) => {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = `scp-ac-item${idx === _autocompleteState.activeIndex ? ' active' : ''}`;
        if (_autocompleteState.mode === 'mention') {
            row.innerHTML = `
                <span class="scp-ac-ico">${_entityIcon(item.type)}</span>
                <span class="scp-ac-main">
                    <span class="scp-ac-title">${escHtml(item.label)}</span>
                    ${item.subtitle ? `<span class="scp-ac-sub">${escHtml(item.subtitle)}</span>` : ''}
                </span>
                <span class="scp-ac-badge">${escHtml(item.type === 'lorebook_entry' ? 'Entry' : item.type)}</span>
            `;
        } else {
            row.innerHTML = `
                <span class="scp-ac-ico">${escHtml(item.icon || '⚡')}</span>
                <span class="scp-ac-main">
                    <span class="scp-ac-title">${escHtml(item.command)} <small>${escHtml(item.label)}</small></span>
                    <span class="scp-ac-sub">${escHtml(item.preview)}</span>
                </span>
            `;
        }
        row.addEventListener('mousedown', (e) => {
            e.preventDefault(); // keep input focus
            _selectAutocompleteItem(idx, e.shiftKey);
        });
        list.appendChild(row);
    });

    pop.appendChild(list);
    const activeEl = list.children[_autocompleteState.activeIndex];
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
        activeEl.scrollIntoView({ block: 'nearest' });
    }
}

function _selectAutocompleteItem(idx, fullMode = false) {
    const input = document.getElementById('scp-input');
    const item = _autocompleteState.items[idx];
    if (!input || !item) return;

    const val = input.value;
    const caret = input.selectionStart ?? val.length;
    const before = val.slice(0, _autocompleteState.triggerStart);
    const after = val.slice(caret);

    if (_autocompleteState.mode === 'mention') {
        const sess = getCurrentSession();
        const mode = fullMode ? 'full' : (item.defaultMode || 'index');
        attachWorkspaceItem(sess, {
            type: item.type,
            id: item.id,
            label: item.label,
            mode,
            meta: item.meta || {},
        });
        const insertText = `@${item.label} `;
        input.value = `${before}${insertText}${after}`;
        const nextPos = before.length + insertText.length;
        input.setSelectionRange(nextPos, nextPos);
        autoResize(input);
        renderContextPills();
        updateMsgCount(sess);
        toastr.info(`Attached "${item.label}" (${mode === 'full' ? 'Full' : 'Index'}) to workspace.`, EXT_DISPLAY, { timeOut: 2200 });
    } else if (_autocompleteState.mode === 'slash') {
        const insertText = item.text || '';
        input.value = `${before}${insertText}${after}`;
        const nextPos = before.length + insertText.length;
        input.setSelectionRange(nextPos, nextPos);
        autoResize(input);
        recordStat(SM.qp);
        updateMsgCount(getActiveSession(false));
    }

    closeAutocomplete();
    input.focus();
}

async function _evaluateComposerTriggers(input) {
    const val = input.value || '';
    const caret = input.selectionStart ?? val.length;
    const beforeCaret = val.slice(0, caret);

    // 1. Check /slash command at start of input
    const slashMatch = beforeCaret.match(/^\/([^\s]*)$/);
    if (slashMatch) {
        const q = slashMatch[1].toLowerCase();
        const prompts = getSettings().quickPrompts || [];
        const matches = prompts
            .map(qp => ({
                command: _slugCommand(qp),
                label: qp.label || '',
                icon: qp.icon || '⚡',
                text: qp.text || '',
                preview: String(qp.text || '').replace(/\s+/g, ' ').slice(0, 80),
            }))
            .filter(p => !q || p.command.toLowerCase().includes(q) || p.label.toLowerCase().includes(q));

        if (matches.length > 0) {
            _autocompleteState = {
                open: true,
                mode: 'slash',
                triggerStart: 0,
                query: q,
                items: matches,
                activeIndex: 0,
            };
            _renderAutocompletePopover();
            return;
        }
        closeAutocomplete();
        return;
    }

    // 2. Check @mention anywhere preceded by start or whitespace
    const mentionMatch = beforeCaret.match(/(?:^|\s)@([^\s@]*)$/);
    if (mentionMatch) {
        const q = mentionMatch[1] || '';
        const triggerStart = caret - q.length - 1;
        const candidates = await getAtMentionCandidates(q, { limit: 16 });
        if (candidates.length > 0) {
            _autocompleteState = {
                open: true,
                mode: 'mention',
                triggerStart,
                query: q,
                items: candidates,
                activeIndex: 0,
            };
            _renderAutocompletePopover();
            return;
        }
        closeAutocomplete();
        return;
    }

    if (_autocompleteState.open) closeAutocomplete();
}

export function isAutocompleteOpen() {
    return _autocompleteState.open;
}

export function handleComposerKeydown(e) {
    if (!_autocompleteState.open) return false;
    if (e.key === 'ArrowDown') {
        e.preventDefault();
        _autocompleteState.activeIndex = (_autocompleteState.activeIndex + 1) % _autocompleteState.items.length;
        _renderAutocompletePopover();
        return true;
    }
    if (e.key === 'ArrowUp') {
        e.preventDefault();
        _autocompleteState.activeIndex = (_autocompleteState.activeIndex - 1 + _autocompleteState.items.length) % _autocompleteState.items.length;
        _renderAutocompletePopover();
        return true;
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        e.stopPropagation();
        _selectAutocompleteItem(_autocompleteState.activeIndex, e.shiftKey);
        return true;
    }
    if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeAutocomplete();
        return true;
    }
    return false;
}

export function setupComposerListeners() {
    const input = document.getElementById('scp-input');
    if (input && !input.dataset.scpComposerBound) {
        input.dataset.scpComposerBound = '1';
        input.addEventListener('input', () => {
            _evaluateComposerTriggers(input);
        });
        input.addEventListener('keydown', (e) => {
            handleComposerKeydown(e);
        }, true); // capture phase so Enter selects autocomplete BEFORE sending!
    }

    const tokenEl = document.getElementById('scp-token-count');
    if (tokenEl && !tokenEl.dataset.scpPopBound) {
        tokenEl.dataset.scpPopBound = '1';
        tokenEl.classList.add('scp-token-count--clickable');
        tokenEl.title = 'Click for interactive Token Budget Breakdown & Tier controls';
        tokenEl.addEventListener('click', (e) => {
            e.stopPropagation();
            toggleTokenBreakdownPopover();
        });
    }

    document.addEventListener('click', (e) => {
        if (_tokenPopoverOpen) {
            const pop = document.getElementById('scp-token-popover');
            const tok = document.getElementById('scp-token-count');
            if (pop && !pop.contains(e.target) && e.target !== tok) {
                closeTokenBreakdownPopover();
            }
        }
        if (_chatPopoverOpen) {
            const pop = document.getElementById('scp-chat-ctx-popover');
            const pill = document.getElementById('scp-chat-depth-pill');
            if (pop && !pop.contains(e.target) && !pill?.contains(e.target)) {
                toggleChatContextPopover(false);
            }
        }
        if (_autocompleteState.open) {
            const pop = document.getElementById('scp-composer-popover');
            const inp = document.getElementById('scp-input');
            const addBtn = document.getElementById('scp-ctx-add-btn');
            if (pop && !pop.contains(e.target) && e.target !== inp && !addBtn?.contains(e.target)) {
                closeAutocomplete();
            }
        }
    });

    renderContextPills();
}
