// "Ask Copilot" quick-action button & popover on SillyTavern & SillyBunny chat messages (v3.1).
// Supports configurable placement ('bar' | 'menu' | 'off') and 4 actions:
//   1. Ask custom question… (opens Copilot, references message, focuses composer)
//   2. Rewrite / Polish (immediately runs targeted rewrite prompt for that message)
//   3. Check Continuity (immediately runs continuity/canon check for that message)
//   4. Pin / Unpin to Picked Context (toggles mesid in session.pickedChatIndices)

import { EXT_DISPLAY } from '../constants.js';
import { getSettings, getCurrentSession, getActiveSession } from '../session.js';
import { getSTContext } from '../core/st-bridge.js';
import { escHtml, autoResize } from '../utils/util-dom.js';
import { showWindow, bringWindowToFront } from '../ui/ui-window.js';
import { getPickedChatIndices, setPickedChatIndices, updateMsgCount } from '../ui/ui-chat.js';
import { renderContextPills } from '../ui/ui-composer.js';

const BTN_CLASS = 'scp-mes-ask-btn';
const POPOVER_ID = 'scp-mes-ask-popover';

let _observer = null;
let _syncTimer = null;
let _initialized = false;
let _activePopover = null;
let _outsideHandler = null;

export function normalizeChatMessageActionMode(mode) {
    const clean = String(mode || 'bar').trim().toLowerCase();
    if (clean === 'menu' || clean === 'off' || clean === 'bar') return clean;
    return 'bar';
}

export function getChatMessageByIndex(mesIndex) {
    const idx = Number(mesIndex);
    if (!Number.isInteger(idx) || idx < 0) return null;
    const ctx = getSTContext();
    const chat = Array.isArray(ctx.chat) ? ctx.chat : [];
    const msg = chat[idx];
    if (!msg) return null;
    return {
        index: idx,
        isUser: !!msg.is_user,
        speaker: msg.is_user ? (ctx.name1 || 'User') : (msg.name || ctx.name2 || 'Character'),
        text: typeof msg.mes === 'string' ? msg.mes : '',
    };
}

export function togglePickedMessageIndex(currentIndices, mesIndex) {
    const idx = Number(mesIndex);
    if (!Number.isInteger(idx) || idx < 0) return { next: Array.isArray(currentIndices) ? [...currentIndices] : [], pinned: false };
    const set = new Set((Array.isArray(currentIndices) ? currentIndices : []).map(Number).filter(n => Number.isInteger(n) && n >= 0));
    let pinned;
    if (set.has(idx)) {
        set.delete(idx);
        pinned = false;
    } else {
        set.add(idx);
        pinned = true;
    }
    return {
        next: [...set].sort((a, b) => a - b),
        pinned,
    };
}

export function buildMessageActionPrompt(action, msgInfo) {
    if (!msgInfo) return '';
    const num = msgInfo.index;
    const who = msgInfo.speaker || (msgInfo.isUser ? 'User' : 'Character');
    const raw = String(msgInfo.text || '').trim();
    const snippet = raw.length > 180 ? `${raw.slice(0, 180).replace(/\s+/g, ' ')}…` : raw.replace(/\s+/g, ' ');
    const refLine = `Regarding chat message #${num} (${who}): "${snippet}"`;

    if (action === 'ask') {
        return `Regarding chat message #${num} (${who}): `;
    }
    if (action === 'rewrite') {
        return `${refLine}\n\nPlease polish and rewrite chat message #${num} while preserving its intent, voice, and continuity. Propose the updated message as a chat edit so I can review and apply it.`;
    }
    if (action === 'continuity') {
        return `${refLine}\n\nCheck chat message #${num} for continuity, character-voice accuracy, and lore/canon consistency against the active character card(s), lorebooks, and any active Persona Scenario Notes. Flag contradictions and suggest targeted fixes if needed.`;
    }
    return refLine;
}

function _ensureMessageInContextWindow(mesIndex) {
    const ctx = getSTContext();
    const total = Array.isArray(ctx.chat) ? ctx.chat.length : 0;
    const settings = getSettings();
    const depth = Math.max(0, parseInt(settings.contextDepth) || 15);
    const picked = getPickedChatIndices();

    // If user already has picked messages OR target message falls outside current contextDepth, add it to pickedChatIndices
    const inDefaultTail = depth > 0 && mesIndex >= Math.max(0, total - depth);
    if (picked.length > 0 || !inDefaultTail) {
        if (!picked.includes(mesIndex)) {
            const { next } = togglePickedMessageIndex(picked, mesIndex);
            setPickedChatIndices(next);
            renderContextPills();
        }
    }
}

export function closeAskCopilotPopover() {
    if (_activePopover) {
        _activePopover.remove();
        _activePopover = null;
    }
    if (_outsideHandler) {
        document.removeEventListener('pointerdown', _outsideHandler, true);
        document.removeEventListener('keydown', _outsideHandler, true);
        _outsideHandler = null;
    }
}

async function _executeMessageAction(action, mesIndex) {
    closeAskCopilotPopover();
    const info = getChatMessageByIndex(mesIndex);
    if (!info) {
        if (typeof toastr !== 'undefined') toastr.warning(`Could not locate chat message #${mesIndex}.`, EXT_DISPLAY);
        return;
    }

    if (action === 'pin') {
        const picked = getPickedChatIndices();
        const { next, pinned } = togglePickedMessageIndex(picked, info.index);
        setPickedChatIndices(next);
        renderContextPills();
        updateMsgCount(getActiveSession(false));
        if (typeof toastr !== 'undefined') {
            toastr.info(
                pinned
                    ? `Pinned message #${info.index} (${info.speaker}) to Copilot picked context (${next.length} picked).`
                    : `Unpinned message #${info.index} from Copilot picked context (${next.length} picked).`,
                EXT_DISPLAY,
                { timeOut: 2200 }
            );
        }
        return;
    }

    showWindow();
    bringWindowToFront();
    _ensureMessageInContextWindow(info.index);

    const promptText = buildMessageActionPrompt(action, info);

    if (action === 'ask') {
        const input = document.getElementById('scp-input');
        if (input) {
            const existing = input.value.trim();
            input.value = existing ? `${existing}\n${promptText}` : promptText;
            input.focus();
            input.setSelectionRange(input.value.length, input.value.length);
            autoResize(input);
            updateMsgCount(getActiveSession(false));
        }
        return;
    }

    // Immediate preset actions ('rewrite' | 'continuity')
    try {
        const apiMod = await import('../api.js');
        const sess = getCurrentSession();
        apiMod.runGenerate(sess, promptText, true, []).catch(console.error);
    } catch (err) {
        console.error(`[${EXT_DISPLAY}] Ask Copilot action failed:`, err);
    }
}

function _openAskCopilotPopover(anchorEl, mesIndex) {
    closeAskCopilotPopover();
    const info = getChatMessageByIndex(mesIndex);
    if (!info) return;

    const picked = getPickedChatIndices();
    const isPinned = picked.includes(info.index);

    const pop = document.createElement('div');
    pop.id = POPOVER_ID;
    pop.className = 'scp-mes-ask-popover';
    pop.style.zIndex = '2147483060';
    pop.innerHTML = `
        <div class="scp-mes-ask-hdr">
            <span>Ask Copilot</span>
            <small>#${info.index} · ${escHtml(info.speaker)}</small>
        </div>
        <button type="button" class="scp-mes-ask-item" data-act="ask">
            <i class="fa-solid fa-comment-dots"></i>
            <span>Ask custom question…</span>
        </button>
        <button type="button" class="scp-mes-ask-item" data-act="rewrite">
            <i class="fa-solid fa-wand-magic-sparkles"></i>
            <span>Rewrite / Polish</span>
        </button>
        <button type="button" class="scp-mes-ask-item" data-act="continuity">
            <i class="fa-solid fa-magnifying-glass"></i>
            <span>Check Continuity</span>
        </button>
        <div class="scp-mes-ask-sep"></div>
        <button type="button" class="scp-mes-ask-item${isPinned ? ' active' : ''}" data-act="pin">
            <i class="fa-solid fa-thumbtack"></i>
            <span>${isPinned ? 'Unpin from Picked Context' : 'Pin to Picked Context'}</span>
        </button>
    `;

    pop.querySelectorAll('.scp-mes-ask-item').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            _executeMessageAction(btn.dataset.act, info.index);
        });
    });

    document.body.appendChild(pop);
    _activePopover = pop;

    const rect = anchorEl.getBoundingClientRect();
    const popRect = pop.getBoundingClientRect();
    let left = rect.right - popRect.width;
    let top = rect.bottom + 6;
    if (left < 8) left = Math.max(8, rect.left);
    if (left + popRect.width > window.innerWidth - 8) left = Math.max(8, window.innerWidth - popRect.width - 8);
    if (top + popRect.height > window.innerHeight - 8) top = Math.max(8, rect.top - popRect.height - 6);

    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;

    _outsideHandler = (e) => {
        if (e.type === 'keydown') {
            if (e.key === 'Escape') closeAskCopilotPopover();
            return;
        }
        if (pop.contains(e.target) || anchorEl.contains(e.target)) return;
        closeAskCopilotPopover();
    };
    setTimeout(() => {
        if (_activePopover === pop) {
            document.addEventListener('pointerdown', _outsideHandler, true);
            document.addEventListener('keydown', _outsideHandler, true);
        }
    }, 0);
}

function _createAskButton(mesIndex) {
    const btn = document.createElement('div');
    btn.className = `mes_button ${BTN_CLASS} fa-solid fa-wand-magic-sparkles`;
    btn.title = 'Ask ST-Copilot about this message';
    btn.setAttribute('role', 'button');
    btn.setAttribute('tabindex', '0');
    btn.setAttribute('aria-label', 'Ask ST-Copilot about this message');
    btn.dataset.mesid = String(mesIndex);

    const trigger = (e) => {
        e.preventDefault();
        e.stopPropagation();
        const mesEl = btn.closest('.mes');
        const idx = Number(mesEl?.getAttribute('mesid') ?? btn.dataset.mesid);
        if (!Number.isInteger(idx) || idx < 0) return;
        if (_activePopover && _activePopover.dataset?.mesid === String(idx)) {
            closeAskCopilotPopover();
            return;
        }
        _openAskCopilotPopover(btn, idx);
        if (_activePopover) _activePopover.dataset.mesid = String(idx);
    };

    btn.addEventListener('click', trigger);
    btn.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') trigger(e);
    });
    return btn;
}

export function syncChatMessageActionButtons() {
    if (typeof document === 'undefined') return;
    const s = getSettings();
    const enabled = s.enabled !== false;
    const mode = enabled ? normalizeChatMessageActionMode(s.chatMessageActionMode) : 'off';

    const chatEl = document.getElementById('chat');
    if (!chatEl) return;

    const messages = chatEl.querySelectorAll('.mes[mesid]');
    messages.forEach(mesEl => {
        const mesid = Number(mesEl.getAttribute('mesid'));
        const existing = mesEl.querySelector(`.${BTN_CLASS}`);

        if (mode === 'off' || !Number.isInteger(mesid) || mesid < 0) {
            existing?.remove();
            return;
        }

        const targetBar = mode === 'menu'
            ? mesEl.querySelector('.extraMesButtons')
            : mesEl.querySelector('.mes_buttons');
        if (!targetBar) return;

        if (existing) {
            existing.dataset.mesid = String(mesid);
            if (existing.parentElement === targetBar) return;
            existing.remove();
        }

        const btn = _createAskButton(mesid);
        if (mode === 'bar') {
            const editBtn = targetBar.querySelector('.mes_edit');
            if (editBtn) targetBar.insertBefore(btn, editBtn);
            else targetBar.appendChild(btn);
        } else {
            targetBar.appendChild(btn);
        }
    });
}

function _scheduleSync() {
    clearTimeout(_syncTimer);
    _syncTimer = setTimeout(syncChatMessageActionButtons, 60);
}

export function initChatMessageActions() {
    if (_initialized || typeof document === 'undefined') return;
    _initialized = true;

    const ctx = getSTContext();
    const es = ctx.eventSource || (typeof window !== 'undefined' ? window.eventSource : null);
    const et = ctx.event_types || (typeof window !== 'undefined' ? window.event_types : null) || {};
    if (es && typeof es.on === 'function') {
        const evts = [
            et.CHAT_CHANGED || 'chat_id_changed',
            et.MESSAGE_RECEIVED || 'message_received',
            et.MESSAGE_SENT || 'message_sent',
            et.MESSAGE_EDITED || 'message_edited',
            et.MESSAGE_UPDATED || 'message_updated',
            et.MESSAGE_SWIPED || 'message_swiped',
            et.MORE_MESSAGES_LOADED || 'more_messages_loaded',
        ];
        evts.forEach(ev => {
            if (ev) es.on(ev, _scheduleSync);
        });
    }

    const chatEl = document.getElementById('chat');
    if (chatEl && typeof MutationObserver !== 'undefined') {
        _observer = new MutationObserver((mutations) => {
            for (const m of mutations) {
                if (m.addedNodes && m.addedNodes.length > 0) {
                    _scheduleSync();
                    break;
                }
            }
        });
        _observer.observe(chatEl, { childList: true });
    }

    syncChatMessageActionButtons();
}
