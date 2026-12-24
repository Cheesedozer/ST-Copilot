import { EXT_DISPLAY, I } from '../constants.js';
import { getCurrentSession, addMessage, saveSessionsToMetadata } from '../session.js';
import { escHtml } from '../utils/util-dom.js';
import { openTextDiffModal } from '../utils/util-diff.js';
import { applyChatChanges, stripChatChangesBlock, reconstructChatChangesBlock } from './feature-chatedit-engine.js';
import { describeChange, describeTarget, previewChatChange, shiftAfterDelete, targetIndices, validateChatChange } from './chat-changes.js';
import { renderChatChangeForm } from './chat-change-form.js';
import { bringWindowToFront } from '../ui/ui-window.js';
import { addHistoryToSwipe, appendLBHistoryEl } from '../ui/message-history.js';

function logChatEditHistory(changes, statusStr, afterMsgId = null) {
    if (!changes?.length) return;
    try {
        const session = getCurrentSession();
        const icon = statusStr === 'Applied' ? '✓' : (statusStr === 'Rejected' ? '✕' : '·');
        const actionText = statusStr === 'Applied' ? 'ACCEPTED' : (statusStr === 'Rejected' ? 'REJECTED' : 'DISMISSED');
        
        const newLines = changes.map(c => {
            let target = `\`#${escHtml(c.msg_index ?? c.msg_id ?? '?')}\``;
            if (c.msg_range && Array.isArray(c.msg_range)) target = `[${c.msg_range[0]}–${c.msg_range[1]}]`;
            if (Array.isArray(c.msg_indices) && c.msg_indices.length) target = `[${c.msg_indices.join(', ')}]`;
            let extras = c.affectedCount !== undefined ? ` (${c.affectedCount} affected)` : '';
            return `${icon} **${actionText}**: \`${escHtml(c.action)}\` on message ${target}${extras}`;
        });
        
        if (afterMsgId && addHistoryToSwipe(afterMsgId, newLines)) return;

        const histText = `**System Notification** — Chat message edits:\n${newLines.join('\n')}`;
        const msg = addMessage(session, 'system', histText, { isChatEditHistory: true, isLBHistory: true, appliedLines: [...newLines] });
        appendLBHistoryEl(msg);
    } catch(_) {}
}

const _icon = (name, label) => `<i class="fa-solid fa-${name}" style="margin-right: 4px;"></i> ${label}`;
const ACTION_LABELS = {
    add: _icon('square-plus', 'Add'),
    replace: _icon('pen-to-square', 'Replace'),
    overwrite: _icon('rotate', 'Overwrite'),
    prepend: _icon('arrow-up', 'Prepend'),
    append: _icon('arrow-down', 'Append'),
    bulk_replace: _icon('list-check', 'Bulk'),
    regex: _icon('terminal', 'Regex'),
    delete: _icon('trash', 'Delete'),
    hide: _icon('eye-slash', 'Hide'),
    unhide: _icon('eye', 'Unhide'),
    rename_chat: _icon('tag', 'Rename Chat'),
};
const EDITS_TEXT = ['replace', 'overwrite', 'bulk_replace', 'regex'];

const _chat = () => SillyTavern.getContext().chat || [];

function _el(tag, className, props = {}) {
    return Object.assign(document.createElement(tag), { className, ...props });
}

function _openDiff(change) {
    const chat = _chat();
    const targets = (targetIndices(change) || []).filter(i => chat[i]);
    if (!targets.length) {
        toastr.warning('Message(s) not found — chat may have changed since this proposal was generated.', EXT_DISPLAY, { timeOut: 7000 });
        return;
    }
    const edits = previewChatChange(change, chat);
    if (!edits.length) {
        toastr.info('No changes would be made to these messages.', EXT_DISPLAY);
        return;
    }
    const isSingle = targets.length === 1;
    const join = side => edits.map(e => (isSingle ? '' : `[Message #${e.index}]\n`) + e[side]).join(`\n\n${'—'.repeat(30)}\n\n`);
    const title = isSingle
        ? `Diff: ${chat[targets[0]].is_user ? 'User' : 'Copilot/Char'} Message #${targets[0]}`
        : `Diff: Messages [${targets.join(', ')}]`;
    openTextDiffModal(title, join('before'), join('after'));
}

/** One proposed change: what it does, and buttons to compare, edit, apply or reject it. */
function _createChangeItem(change, { onApply, onReject }) {
    const kind = change.action === 'delete' ? 'delete' : (['overwrite', 'bulk_replace', 'regex'].includes(change.action) ? 'edit' : 'add');
    const el = _el('div', `scp-lb-proposal-item scp-lb-proposal-${kind}`);

    const meta = _el('div', '');
    meta.style.cssText = 'display:flex;align-items:center;gap:8px;flex:1;flex-wrap:wrap;min-width:0';
    const targetEl = _el('span', 'scp-lb-proposal-name scp-lb-pn-target');
    const warnEl = _el('div', '', { title: 'Click to open the edit panel and fix manually' });
    warnEl.style.cssText = 'font-size:10px;color:var(--scp-danger);margin-top:4px;width:100%;display:none;cursor:pointer;';
    meta.append(_el('span', 'scp-lb-proposal-action', { innerHTML: ACTION_LABELS[change.action] || escHtml(change.action) }), targetEl, warnEl);

    const buttons = _el('div', 'scp-lb-proposal-item-btns');
    const addButton = (className, title, label, onClick) => {
        const button = _el('button', className, { title, innerHTML: label });
        button.addEventListener('click', e => { e.stopPropagation(); onClick(); });
        buttons.appendChild(button);
        return button;
    };

    let expanded = false;
    const previewEl = _el('div', 'scp-lb-proposal-preview');
    previewEl.style.cssText = 'white-space:pre-wrap;cursor:pointer';
    previewEl.addEventListener('click', e => { e.stopPropagation(); expanded = !expanded; refresh(); });

    if (EDITS_TEXT.includes(change.action)) addButton('scp-lb-proposal-diff-btn', 'View diff', I.diff, () => _openDiff(change));

    let form = null;
    if (change.action !== 'delete') {
        form = _el('div', 'scp-lb-proposal-edit-panel');
        form.style.display = 'none';
        const toggle = addButton('scp-lb-proposal-edit-toggle', 'Edit before applying', '✎', () => {
            const open = form.style.display === 'none';
            form.style.display = open ? 'flex' : 'none';
            previewEl.style.display = open ? 'none' : '';
            toggle.classList.toggle('active', open);
            if (open) renderChatChangeForm(form, change, refresh);
        });
        warnEl.addEventListener('click', e => { e.stopPropagation(); if (form.style.display === 'none') toggle.click(); });
    }
    const applyBtn = addButton('scp-lb-proposal-item-apply', 'Apply', '✓', onApply);
    addButton('scp-lb-proposal-item-reject', 'Reject', '✕', onReject);

    function refresh() {
        targetEl.textContent = describeTarget(change, _chat());
        const text = describeChange(change);
        previewEl.textContent = !expanded && text.length > 140 ? `${text.slice(0, 140)}…` : text;
        const { valid, reason } = validateChatChange(change, _chat());
        applyBtn.disabled = !valid;
        applyBtn.title = valid ? 'Apply' : reason;
        el.style.borderLeftColor = valid ? '' : 'var(--scp-danger)';
        warnEl.textContent = valid ? '' : `⚠ ${reason}`;
        warnEl.style.display = valid ? 'none' : 'block';
    }

    const header = _el('div', 'scp-lb-proposal-item-header');
    header.append(meta, buttons);
    el.append(header, previewEl);
    if (form) el.appendChild(form);
    refresh();

    return {
        el,
        refresh,
        setState(state) {
            el.classList.toggle('scp-lb-item-applied', state === 'applied');
            el.classList.toggle('scp-lb-item-rejected', state === 'rejected');
            el.querySelectorAll('button').forEach(b => { b.disabled = state !== 'pending'; });
            if (state === 'pending') refresh();
        },
    };
}

/** Replaces the changes block in the stored message with the changes still waiting for an answer. */
function _storePending(msgId, pending) {
    const msg = getCurrentSession().messages.find(m => m.id === msgId);
    if (!msg) return;
    const text = stripChatChangesBlock(msg.content);
    msg.content = pending.length ? `${text}\n\n${reconstructChatChangesBlock(pending)}` : text;
    if (msg.swipes) msg.swipes[msg.swipeIndex || 0].content = msg.content;
    saveSessionsToMetadata();
}

export function renderChatProposalCard(changes, msgEl, rerenderMessage) {
    if (!changes?.length) return;
    const msgId = msgEl.dataset.id;
    document.querySelector(`.scp-chat-proposal-card[data-for="${msgId}"]`)?.remove();

    const card = _el('div', 'scp-lb-proposal-card scp-chat-proposal-card');
    card.dataset.for = msgId;
    card.style.margin = '8px 0 0 0';

    const items = changes.map(original => {
        const item = { change: JSON.parse(JSON.stringify(original)), state: 'pending' };
        item.view = _createChangeItem(item.change, { onApply: () => apply([item]), onReject: () => reject([item]) });
        return item;
    });
    const pending = () => items.filter(it => it.state === 'pending');

    const countBadge = _el('span', 'scp-lb-proposal-count');
    const applyAllBtn = _el('button', 'scp-lb-proposal-apply', { textContent: 'Apply All' });
    const rejectAllBtn = _el('button', 'scp-lb-proposal-reject', { textContent: 'Reject All' });
    applyAllBtn.addEventListener('click', () => apply(pending()));
    rejectAllBtn.addEventListener('click', () => reject(pending()));

    const updateCount = () => {
        const count = pending().length;
        countBadge.textContent = `${count} pending`;
        applyAllBtn.style.display = rejectAllBtn.style.display = count ? '' : 'none';
    };
    const setState = (list, state) => {
        for (const item of list) {
            item.state = state;
            item.view.setState(state);
        }
        updateCount();
        _storePending(msgId, pending().map(it => it.change));
    };
    const closeIfDone = () => {
        if (pending().length) return;
        card.remove();
        const msg = getCurrentSession().messages.find(m => m.id === msgId);
        if (msg) rerenderMessage(msgEl, msg);
    };

    // One at a time: a delete moves the messages that the changes after it refer to.
    let queue = Promise.resolve();
    function apply(list) {
        if (!list.length) return;
        setState(list, 'applied'); // marked first, so a second click can't apply the same change again
        queue = queue.then(() => applyNow(list));
    }

    async function applyNow(list) {
        try {
            const { applied, deleted } = await applyChatChanges(list.map(it => it.change));
            list.forEach(it => { it.isDone = true; });
            logChatEditHistory(applied, 'Applied', msgId);
            for (const index of deleted) items.filter(it => !it.isDone).forEach(it => shiftAfterDelete(it.change, index));
            if (pending().length) setState(pending(), 'pending');
            if (items.every(it => it.isDone || it.state === 'rejected')) closeIfDone();
        } catch (err) {
            setState(list, 'pending');
            toastr.error(`Failed: ${err.message}`, EXT_DISPLAY);
        }
    }

    function reject(list) {
        setState(list, 'rejected');
        logChatEditHistory(list.map(it => it.change), 'Rejected', msgId);
        closeIfDone();
    }

    const title = _el('div', '', {
        innerHTML: `<span class="scp-lb-proposal-icon" style="color:var(--scp-accent);display:flex">${I.chatEdit}</span><span class="scp-lb-proposal-title">Proposed Chat Edits</span>`,
    });
    title.style.cssText = 'display:flex;align-items:center;gap:8px;flex:1;min-width:0';
    title.appendChild(countBadge);
    const dismissBtn = _el('button', 'scp-lb-proposal-dismiss', { innerHTML: I.x, title: 'Dismiss all' });
    dismissBtn.addEventListener('click', () => {
        logChatEditHistory(pending().map(it => it.change), 'Dismissed', msgId);
        _storePending(msgId, []);
        card.remove();
    });

    const header = _el('div', 'scp-lb-proposal-header');
    header.append(title, dismissBtn);
    const list = _el('div', 'scp-lb-proposal-list');
    list.append(...items.map(it => it.view.el));
    const footer = _el('div', 'scp-lb-proposal-footer');
    footer.append(applyAllBtn, rejectAllBtn);
    card.append(header, list, footer);
    updateCount();

    const body = msgEl.querySelector('.scp-msg-body');
    if (body) body.insertBefore(card, body.querySelector('.scp-swipe-bar'));
    else msgEl.after(card);
    bringWindowToFront();
}
