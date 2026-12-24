import { I } from '../constants.js';
import { deleteMsg, getCurrentSession, saveSessionsToMetadata } from '../session.js';
import { updateMsgCount } from './token-meter.js';
import { scrollToBottom } from './scroll.js';

export function renderLBHistoryContent(msg, contentEl) {
    contentEl.innerHTML = '';
    const lines = msg.appliedLines || [];
    const accepted = lines.filter(l => l.includes('ACCEPTED')).length;
    const rejected = lines.filter(l => l.includes('REJECTED')).length;
    const dismissed = lines.filter(l => l.includes('DISMISSED')).length;

    const summaryParts = [];
    if (accepted) summaryParts.push(`${accepted} applied`);
    if (rejected) summaryParts.push(`${rejected} rejected`);
    if (dismissed) summaryParts.push(`${dismissed} dismissed`);
    const summaryStr = summaryParts.length ? summaryParts.join(', ') : `${lines.length} change${lines.length !== 1 ? 's' : ''}`;

    const summaryRow = document.createElement('div');
    summaryRow.style.cssText = 'font-size:12px;font-weight:600;color:var(--scp-text);margin-bottom:4px';
    summaryRow.textContent = `System Notification: ${summaryStr}`;
    contentEl.appendChild(summaryRow);

    if (lines.length) {
        const details = document.createElement('details');
        details.className = 'scp-hist-details';
        const summary = document.createElement('summary');
        summary.className = 'scp-hist-summary';
        summary.textContent = 'Show details';
        details.appendChild(summary);

        const detailsBody = document.createElement('div');
        detailsBody.className = 'scp-hist-body';
        for (const line of lines) {
            const stripped = line.replace(/\*\*/g, '').replace(/`/g, '');
            const isAccepted = stripped.includes('ACCEPTED');
            const isRejected = stripped.includes('REJECTED') && !stripped.includes('DISMISSED');
            const dot = document.createElement('div');
            dot.className = 'scp-hist-item';
            dot.style.cssText = `display:flex;align-items:baseline;gap:6px;padding:2px 0;font-size:11px;color:${isAccepted ? 'var(--scp-success)' : isRejected ? 'var(--scp-danger)' : 'var(--scp-text-muted)'}`;
            const marker = document.createElement('span');
            marker.style.cssText = `width:5px;height:5px;border-radius:50%;background:currentColor;flex-shrink:0;margin-top:5px;display:inline-block`;
            const text = document.createElement('span');
            const m2 = stripped.match(/(?:ACCEPTED|REJECTED|DISMISSED[^:]*): (.+)/);
            text.textContent = m2 ? m2[1] : stripped;
            dot.appendChild(marker);
            dot.appendChild(text);
            detailsBody.appendChild(dot);
        }
        details.appendChild(detailsBody);
        contentEl.appendChild(details);
    }
}

export function appendLBHistoryEl(msg, afterMsgId = null) {
    const c = document.getElementById('scp-messages');
    if (!c) return;
    c.querySelector('.scp-empty-state')?.remove();

    const wrap = document.createElement('div');
    wrap.className = 'scp-msg scp-msg-lb-history';
    wrap.dataset.id = msg.id;

    const avatar = document.createElement('div');
    avatar.className = 'scp-msg-avatar scp-msg-avatar-lb';
    
    if (msg.isCharEditHistory) {
        avatar.innerHTML = '<i class="fa-solid fa-user-pen" style="font-size:14px; padding-left:1px;"></i>';
    } else if (msg.isPersonaEditHistory) {
        avatar.innerHTML = '<i class="fa-solid fa-id-card" style="font-size:14px; padding-left:1px;"></i>';
    } else if (msg.isChatEditHistory) {
        avatar.innerHTML = '<i class="fa-solid fa-comments" style="font-size:14px; padding-left:1px;"></i>';
    } else {
        avatar.innerHTML = I.book;
    }

    const body = document.createElement('div');
    body.className = 'scp-msg-body';

    const contentEl = document.createElement('div');
    contentEl.className = 'scp-msg-content scp-lb-history-content';
    renderLBHistoryContent(msg, contentEl);

    const meta = document.createElement('div');
    meta.className = 'scp-msg-meta';
    meta.textContent = new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    const closeBtn = document.createElement('button');
    closeBtn.className = 'scp-msg-btn scp-lb-history-close';
    closeBtn.innerHTML = I.x;
    closeBtn.title = 'Dismiss notification';
    closeBtn.addEventListener('click', () => {
        const session = getCurrentSession();
        deleteMsg(session, msg.id);
        wrap.remove();
        updateMsgCount(session);
    });

    body.appendChild(contentEl);
    body.appendChild(closeBtn);
    body.appendChild(meta);
    wrap.appendChild(avatar); wrap.appendChild(body);
    
    const anchor = afterMsgId
        ? (c.querySelector(`.scp-lb-proposal-card[data-for="${afterMsgId}"]`) || c.querySelector(`.scp-msg[data-id="${afterMsgId}"]`))
        : null;
    if (anchor) anchor.after(wrap);
    else c.appendChild(wrap);
    updateMsgCount(getCurrentSession());
    if (!anchor) scrollToBottom();
}

export function addHistoryToSwipe(msgId, newLines, charName = null) {
    if (!msgId) return false;
    const session = getCurrentSession();
    const msg = session.messages.find(m => m.id === msgId);
    if (!msg) return false;
    if (!msg.swipes) msg.swipes = [{ content: msg.content, reasoning: msg.reasoning }];
    const currentSwipe = msg.swipes[msg.swipeIndex || 0];
    if (!currentSwipe.historyLines) currentSwipe.historyLines = [];
    currentSwipe.historyLines.push(...newLines);
    if (charName && !currentSwipe._charName) currentSwipe._charName = charName;
    saveSessionsToMetadata();
    
    const msgEl = document.querySelector(`.scp-msg[data-id="${msgId}"]`);
    if (msgEl) {
        let body = msgEl.querySelector('.scp-msg-body');
        if (body) {
            let histWrap = body.querySelector('.scp-msg-hist-wrap');
            if (!histWrap) {
                histWrap = document.createElement('div');
                histWrap.className = 'scp-msg-hist-wrap';
                body.appendChild(histWrap);
            }
            const dummyMsg = { appliedLines: currentSwipe.historyLines };
            const contentEl = document.createElement('div');
            contentEl.className = 'scp-msg-content scp-lb-history-content';
            contentEl.style.marginTop = '10px';
            contentEl.style.padding = '8px 12px';
            contentEl.style.background = 'var(--scp-accent-bg)';
            contentEl.style.border = '1px solid var(--scp-accent-dim)';
            contentEl.style.borderRadius = '6px';
            
            renderLBHistoryContent(dummyMsg, contentEl);
            histWrap.replaceChildren(contentEl);

            const swipeBar = body.querySelector('.scp-swipe-bar');
            if (swipeBar) body.insertBefore(histWrap, swipeBar);
            else body.appendChild(histWrap);
        }
    }
    return true;
}
