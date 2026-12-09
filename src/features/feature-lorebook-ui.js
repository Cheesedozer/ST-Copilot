import { EXT_DISPLAY, I, THEME_PRESETS, EMBEDDED_BOOK_KEY } from '../constants.js';
import { state } from '../state.js';
import { getSettings, saveSettings, getCurrentSession, addMessage, deleteMsg, saveSessionsToMetadata } from '../session.js';
import { _dbgAdd } from '../utils/util-debug.js';
import { escHtml, showCustomDialog, copyText } from '../utils/util-dom.js';
import {
    fetchWorldInfoBook, saveWorldInfoBook, wiEntriesToArray, getDisplayName,
    getActiveLorebookNames, getEntryOverrideKey, buildLorebookContextBlock,
    stripLBChangesBlock, resolveLBChangeTarget, applyLBChangesEngine,
    undoLorebookEdit, wiCache, lastActiveEntries,
} from './feature-lorebook-engine.js';
import { getActivePersonaId, getHostWorldInfoModule, getHostUtilsModule, getWorldNames, createWorldInfoBook } from '../core/st-bridge.js';
import { createChangeset, undoChangeset } from '../core/backup.js';
import { attachToWorkspace, getEffectiveWorkspaceItems, attachWorkspaceItem, setWorkspaceItemMode, detachWorkspaceItem } from '../core/workspace.js';
import { applySearchReplaceToField } from '../utils/util-text.js';
import { openTextDiffModal } from '../utils/util-diff.js';
import { createGroupedProposalCard } from '../ui/proposal-card.js';
import { renderContextPills } from '../ui/ui-composer.js';

import { applyCustomTheme, bringWindowToFront } from '../ui/ui-window.js';
import { updateMsgCount, scrollToBottom, _renderMsgBodyContent, addHistoryToSwipe } from '../ui/ui-chat.js';
import { recordStat, SM } from './feature-stats.js';

export function reconstructLBChangesBlock(pendingChanges) {
    if (!pendingChanges.length) return '';
    return '```lorebook-changes\n{"changes": ' + JSON.stringify(pendingChanges, null, 2) + '}\n```';
}

export function openDiffModal(change, originalEntry) {
    const originalContent = originalEntry?.content || '';
    let newContent = change.content || '';
    
    if (change.action === 'patch' && originalEntry) {
        let current = originalContent;
        for (const patch of (change.patches || [])) {
            const { result } = applySearchReplaceToField(current, patch.search || patch.anchor || '', patch.replace || '');
            current = result;
        }
        newContent = current;
    } else if (change.action === 'prepend' && originalEntry) {
        newContent = (change.content || '') + originalContent;
    } else if (change.action === 'append' && originalEntry) {
        newContent = originalContent + (change.content || '');
    }
    
    const entryName = change.name || originalEntry?.comment || `Entry #${change.uid || '?'}`;
    const title = `Diff: "${entryName}" in ${change.worldName || '?'}`;
    openTextDiffModal(title, originalContent, newContent);
}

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

export function logLBHistoryChanges(changes, statusStr, afterMsgId = null) {
    if (!changes || !changes.length) return;
    try {
        const session = getCurrentSession();
        const icons = {
            create_book: '📚',
            bind_character: '🔗',
            unbind_character: '⛓️‍💥',
            add: '✚',
            edit: '✎',
            update: '⚙',
            bulk_update: '⚙',
            patch: '✂',
            prepend: '⬆',
            append: '⬇',
            delete: '✕',
        };
        const statusIcon = statusStr === 'Accepted' ? '✓' : (statusStr === 'Rejected' ? '✕' : '·');
        const actionText = statusStr === 'Accepted' ? 'ACCEPTED' : (statusStr === 'Rejected' ? 'REJECTED' : 'DISMISSED (ignored)');

        const newLines = changes.map(c => {
            const act = (c.action || 'edit').toUpperCase();
            if (c.action === 'create_book') {
                return `${statusIcon} **${actionText}**: 📚 CREATE_BOOK \`${escHtml(c.worldName || '?')}\``;
            }
            if (c.action === 'bind_character' || c.action === 'unbind_character') {
                return `${statusIcon} **${actionText}**: 🔗 ${act} \`${escHtml(c.worldName || '?')}\` (${escHtml(c.slot || 'primary')}) ↔ ${escHtml(c.character || '?')}`;
            }
            const label = c.action === 'bulk_update'
                ? `${(c.uids || []).length} entries`
                : `"${escHtml(c.name || c.originalName || `Entry #${c.uid ?? '?'}`)}"`;
            return `${statusIcon} **${actionText}**: ${icons[c.action] || '·'} ${act} ${label} in \`${escHtml(c.worldName || '?')}\``;
        });

        if (afterMsgId && addHistoryToSwipe(afterMsgId, newLines)) return;

        const histText = `**System Notification** — User interaction with proposed lorebook changes:\n${newLines.join('\n')}`;
        const histMsg = addMessage(session, 'system', histText, { isLBHistory: true, appliedLines: [...newLines] });
        appendLBHistoryEl(histMsg);
    } catch (_) {}
}

export async function applyLBChanges(changes, afterMsgId = null) {
    const result = await applyLBChangesEngine(changes, { createMissingBook: true });
    if (result.failed.length > 0) {
        for (const f of result.failed.slice(0, 3)) {
            toastr.warning(`[LB] ${f.error}`, EXT_DISPLAY, { timeOut: 8000 });
        }
    }
    if (result.createdBooks?.length) {
        for (const bn of result.createdBooks) {
            try { attachToWorkspace({ type: 'lorebook', id: bn, label: bn, mode: 'index' }); } catch (_) {}
        }
    }
    if (result.applied.length > 0) {
        recordStat(SM.lb, result.applied.length);
        logLBHistoryChanges(result.applied.map(a => a.change), 'Accepted', afterMsgId);
    }
    return result;
}

function _summarizeLBChange(c) {
    const parts = [];
    if (c.action === 'create_book') {
        parts.push('New World Info file');
        return parts.join(' · ');
    }
    if (c.action === 'bind_character' || c.action === 'unbind_character') {
        parts.push(`Character: ${c.character || '?'}`);
        parts.push(`slot: ${c.slot || 'primary'}`);
        return parts.join(' · ');
    }
    if (c.worldName) parts.push(`in ${getDisplayName(c.worldName)}`);
    if (c.action === 'bulk_update') {
        parts.push(`UIDs: ${(c.uids || []).slice(0, 8).join(', ')}${(c.uids || []).length > 8 ? ` (+${c.uids.length - 8})` : ''}`);
        const setKeys = Object.entries(c.set || {}).map(([k, v]) => `${k}=${JSON.stringify(v)}`);
        if (setKeys.length) parts.push(setKeys.join(', '));
    } else {
        if (c.uid != null) parts.push(`uid #${c.uid}`);
        if (Array.isArray(c.triggers) && c.triggers.length) parts.push(`keys: ${c.triggers.slice(0, 4).join(', ')}`);
        if (c.constant) parts.push('constant');
        if (c.disable) parts.push('disabled');
        if (c.outlet || c.outlet_name) parts.push(`outlet: ${c.outlet_name || '(auto)'}`);
        if (c.order !== undefined) parts.push(`order ${c.order}`);
        if (c.position !== undefined) parts.push(`pos ${c.position}`);
        if (c.depth !== undefined) parts.push(`depth ${c.depth}`);
        if (c.probability !== undefined) parts.push(`prob ${c.probability}%`);
    }
    return parts.join(' · ');
}

function _previewLBChange(c) {
    if (c.action === 'create_book') {
        return `Create new standalone lorebook "${c.worldName}"`;
    }
    if (c.action === 'bind_character') {
        return `Bind "${c.worldName}" to ${c.character} (${c.slot || 'primary'} slot)`;
    }
    if (c.action === 'unbind_character') {
        return `Unbind "${c.worldName}" from ${c.character} (${c.slot || 'primary'} slot)`;
    }
    if (c.action === 'bulk_update') {
        const setStr = Object.entries(c.set || {}).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join(', ');
        return `Apply to ${(c.uids || []).length} entries: ${setStr}`;
    }
    if (c.action === 'patch' && Array.isArray(c.patches) && c.patches.length) {
        const first = c.patches[0];
        return `${c.patches.length} patch(es): "${(first.search || first.anchor || '').slice(0, 60)}" → "${(first.replace || '').slice(0, 60)}"`;
    }
    if (c.content) {
        const s = String(c.content);
        return s.length > 160 ? s.slice(0, 160) + '…' : s;
    }
    return '';
}

export function renderProposalCard(changes, msgEl) {
    if (!changes?.length) return;
    const msgId = msgEl.dataset.id;
    _dbgAdd('LB_PROPOSAL_CARD_RENDER', { msgId, changesCount: changes.length });

    document.querySelector(`.scp-lb-proposal-card[data-for="${msgId}"]`)?.remove();

    const actionLabels = {
        create_book: '+ Book',
        bind_character: '🔗 Bind',
        unbind_character: 'Unbind',
        add: '+ Add',
        edit: '✎ Edit',
        update: '⚙ Update',
        bulk_update: '⚙ Bulk',
        patch: '✂ Patch',
        prepend: '⬆ Prepend',
        append: '⬇ Append',
        delete: '✕ Delete',
    };

    const items = changes.map((c, idx) => {
        const copy = { ...c };
        let title = copy.name || copy.originalName || `Entry #${copy.uid ?? '?'}`;
        if (copy.action === 'bulk_update') title = `Bulk update (${(copy.uids || []).length} entries)`;
        else if (copy.action === 'create_book') title = `Create Lorebook: ${copy.worldName}`;
        else if (copy.action === 'bind_character') title = `Bind "${copy.worldName}" → ${copy.character}`;
        else if (copy.action === 'unbind_character') title = `Unbind "${copy.worldName}" × ${copy.character}`;
        return {
            id: `lb_${idx}`,
            action: copy.action || 'edit',
            actionLabel: actionLabels[copy.action] || (copy.action || 'edit').toUpperCase(),
            title,
            subtitle: _summarizeLBChange(copy),
            preview: _previewLBChange(copy),
            selected: true,
            hasDiff: ['edit', 'update', 'patch', 'prepend', 'append'].includes(copy.action),
            data: copy,
        };
    });

    const syncPendingToMessage = (remainingChanges) => {
        const session = getCurrentSession();
        const msg = session.messages.find(m => m.id === msgId);
        if (!msg) return;
        const stripped = stripLBChangesBlock(msg.content);
        msg.content = remainingChanges.length === 0
            ? stripped
            : stripped + '\n\n' + reconstructLBChangesBlock(remainingChanges);
        if (msg.swipes) msg.swipes[msg.swipeIndex || 0].content = msg.content;
        saveSessionsToMetadata();
    };

    // Track remaining pending changes & transactional undo steps for 1-click Undo.
    let pendingSet = new Set(items.map(it => it.id));

    const card = createGroupedProposalCard({
        cardClass: 'scp-lb-proposal-card',
        msgId,
        iconHtml: I.book,
        title: 'Proposed Lorebook Changes',
        items,
        onDiff: async (item) => {
            const c = item.data;
            const { origEntry } = await resolveLBChangeTarget(c);
            if (!origEntry) {
                toastr.warning('Could not find original entry to compare against.', EXT_DISPLAY);
                return;
            }
            openDiffModal(c, origEntry);
        },
        renderEditPanel: (item, container) => {
            const c = item.data;
            if (c.action === 'delete') {
                container.textContent = 'This item will delete the target entry (pre-write backup is saved for 1-click Undo).';
                return;
            }
            const mkRow = (labelText, el) => {
                const row = document.createElement('div');
                row.className = 'scp-lb-pe-row';
                const lbl = document.createElement('label');
                lbl.className = 'scp-lb-pe-label';
                lbl.textContent = labelText;
                row.append(lbl, el);
                return row;
            };
            if (c.action === 'create_book') {
                const bnInp = document.createElement('input');
                bnInp.type = 'text';
                bnInp.className = 'scp-lb-pe-input';
                bnInp.value = c.worldName || '';
                bnInp.addEventListener('input', () => { c.worldName = bnInp.value; });
                container.appendChild(mkRow('Book Name', bnInp));
                return;
            }
            if (c.action === 'bind_character' || c.action === 'unbind_character') {
                const bnInp = document.createElement('input');
                bnInp.type = 'text';
                bnInp.className = 'scp-lb-pe-input';
                bnInp.value = c.worldName || '';
                bnInp.addEventListener('input', () => { c.worldName = bnInp.value; });
                const chInp = document.createElement('input');
                chInp.type = 'text';
                chInp.className = 'scp-lb-pe-input';
                chInp.value = c.character || '';
                chInp.addEventListener('input', () => { c.character = chInp.value; });
                const slotSel = document.createElement('select');
                slotSel.className = 'scp-lb-pe-input';
                ['primary', 'extra'].forEach(s => {
                    const o = document.createElement('option');
                    o.value = s; o.textContent = s === 'primary' ? 'Primary Lorebook' : 'Additional Lorebook (Extra)';
                    if ((c.slot || 'primary') === s) o.selected = true;
                    slotSel.appendChild(o);
                });
                slotSel.addEventListener('change', () => { c.slot = slotSel.value; });
                container.append(mkRow('Lorebook', bnInp), mkRow('Character', chInp), mkRow('Slot', slotSel));
                return;
            }

            const activeBooks = getActiveLorebookNames();
            const bookSelect = document.createElement('select');
            bookSelect.className = 'scp-lb-pe-input';
            const opts = [...new Set([c.worldName, ...activeBooks].filter(Boolean))];
            for (const b of opts) {
                const o = document.createElement('option');
                o.value = b;
                o.textContent = getDisplayName(b);
                if (b === c.worldName) o.selected = true;
                bookSelect.appendChild(o);
            }
            bookSelect.addEventListener('change', () => { c.worldName = bookSelect.value; });
            container.appendChild(mkRow('Lorebook', bookSelect));

            if (c.action === 'bulk_update') {
                const uidsInp = document.createElement('input');
                uidsInp.type = 'text';
                uidsInp.className = 'scp-lb-pe-input';
                uidsInp.value = (c.uids || []).join(', ');
                uidsInp.addEventListener('input', () => {
                    c.uids = uidsInp.value.split(',').map(s => Number(s.trim())).filter(Number.isFinite);
                });
                container.appendChild(mkRow('UIDs', uidsInp));

                const setTa = document.createElement('textarea');
                setTa.className = 'scp-lb-pe-textarea';
                setTa.rows = 3;
                setTa.value = JSON.stringify(c.set || {}, null, 2);
                setTa.addEventListener('input', () => {
                    try { c.set = JSON.parse(setTa.value); } catch (_) {}
                });
                container.appendChild(mkRow('Fields (JSON)', setTa));
                return;
            }

            const nameInput = document.createElement('input');
            nameInput.type = 'text';
            nameInput.className = 'scp-lb-pe-input';
            nameInput.value = c.name || '';
            nameInput.addEventListener('input', () => { c.name = nameInput.value; });
            container.appendChild(mkRow('Name', nameInput));

            const trigInput = document.createElement('input');
            trigInput.type = 'text';
            trigInput.className = 'scp-lb-pe-input';
            trigInput.value = Array.isArray(c.triggers) ? c.triggers.join(', ') : '';
            trigInput.placeholder = c.triggers === null ? '(keep existing)' : 'comma-separated keywords';
            trigInput.addEventListener('input', () => {
                const v = trigInput.value.trim();
                c.triggers = v === '' ? null : v.split(',').map(s => s.trim()).filter(Boolean);
            });
            container.appendChild(mkRow('Keys', trigInput));

            if (c.action === 'patch') {
                (c.patches || []).forEach((patch) => {
                    const searchTa = document.createElement('textarea');
                    searchTa.className = 'scp-lb-pe-textarea';
                    searchTa.rows = 2;
                    searchTa.value = patch.search || patch.anchor || '';
                    searchTa.addEventListener('input', () => { patch.search = searchTa.value; });
                    const replaceTa = document.createElement('textarea');
                    replaceTa.className = 'scp-lb-pe-textarea';
                    replaceTa.rows = 3;
                    replaceTa.value = patch.replace || '';
                    replaceTa.addEventListener('input', () => { patch.replace = replaceTa.value; });
                    container.appendChild(mkRow('Anchor', searchTa));
                    container.appendChild(mkRow('Replace', replaceTa));
                });
            } else {
                const contentTa = document.createElement('textarea');
                contentTa.className = 'scp-lb-pe-textarea';
                contentTa.rows = 4;
                contentTa.value = c.content || '';
                contentTa.addEventListener('input', () => { c.content = contentTa.value; });
                container.appendChild(mkRow('Content', contentTa));
            }

            // Compact row for Order / Depth / Position / Probability
            const settingsRow = document.createElement('div');
            settingsRow.style.cssText = 'display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-top:4px;';
            const mkNum = (ph, key) => {
                const inp = document.createElement('input');
                inp.type = 'number';
                inp.className = 'scp-lb-pe-input';
                inp.placeholder = ph;
                if (c[key] !== undefined && c[key] !== null) inp.value = String(c[key]);
                inp.addEventListener('input', () => {
                    if (inp.value === '') delete c[key];
                    else c[key] = Number(inp.value);
                });
                return inp;
            };
            settingsRow.append(
                mkNum('Order', 'order'),
                mkNum('Depth', 'depth'),
                mkNum('Pos 0-7', 'position'),
                mkNum('Prob %', 'probability'),
            );
            container.appendChild(mkRow('Settings', settingsRow));

            const flagsWrap = document.createElement('div');
            flagsWrap.style.cssText = 'display:flex;gap:12px;flex-wrap:wrap;margin-top:4px;';
            const mkCb = (lbl, checked, onChange) => {
                const w = document.createElement('label');
                w.className = 'scp-sp-check';
                const cb = document.createElement('input');
                cb.type = 'checkbox';
                cb.checked = !!checked;
                cb.addEventListener('change', () => onChange(cb.checked));
                w.append(cb, Object.assign(document.createElement('span'), { textContent: lbl }));
                return w;
            };
            flagsWrap.append(
                mkCb('Constant', c.constant, v => { c.constant = v; }),
                mkCb('Disabled', c.disable, v => { c.disable = v; }),
                mkCb('Outlet', c.outlet || !!c.outlet_name, v => { c.outlet = v; }),
            );
            container.appendChild(flagsWrap);
        },
        onApply: async (selectedItems) => {
            const selectedChanges = selectedItems.map(it => it.data);
            const res = await applyLBChanges(selectedChanges, msgId);

            // Map results back to their exact card item instances.
            const changeToItem = new Map(selectedItems.map(it => [it.data, it]));
            const appliedItems = [];
            const failedItems = [];
            const appliedDataSet = new Set();

            for (const a of res.applied) {
                const origItem = selectedItems.find(it => it.data === a.change)
                    || selectedItems.find(it => it.data.action === a.change.action && it.data.name === a.change.name && it.data.worldName === a.change.worldName);
                if (origItem) {
                    appliedItems.push({ item: origItem, summary: a.summary });
                    appliedDataSet.add(origItem.id);
                    pendingSet.delete(origItem.id);
                }
            }
            for (const f of res.failed) {
                const origItem = changeToItem.get(f.change)
                    || selectedItems.find(it => !appliedDataSet.has(it.id) && it.data.worldName === f.bookName);
                if (origItem) failedItems.push({ item: origItem, error: f.error });
            }

            const remaining = items.filter(it => pendingSet.has(it.id)).map(it => it.data);
            syncPendingToMessage(remaining);

            const csId = res.undoSteps?.length
                ? createChangeset(`Lorebook batch (${appliedItems.length})`, res.undoSteps)
                : null;
            if (appliedItems.length > 0) {
                toastr.success(`[LB] Applied ${appliedItems.length} change${appliedItems.length === 1 ? '' : 's'}.`, EXT_DISPLAY);
            }

            return {
                applied: appliedItems,
                failed: failedItems,
                backupId: csId,
            };
        },
        onUndo: async (changesetId) => {
            const res = await undoChangeset(changesetId);
            if (res.ok) {
                toastr.info('[LB] Reverted lorebook changes from backup.', EXT_DISPLAY);
            }
            return res.ok;
        },
        onDismiss: () => {
            const dismissed = items.filter(it => pendingSet.has(it.id)).map(it => it.data);
            _dbgAdd('LB_PROPOSAL_ACTION', { action: 'dismissed', msgId, dismissedCount: dismissed.length });
            if (dismissed.length > 0) logLBHistoryChanges(dismissed, 'Dismissed', msgId);
            pendingSet.clear();
            syncPendingToMessage([]);
        },
    });

    card.style.margin = '8px 0 0 0';
    const body = msgEl.querySelector('.scp-msg-body');
    if (body) body.insertBefore(card, body.querySelector('.scp-swipe-bar'));
    else msgEl.after(card);
    bringWindowToFront();
}

export async function openLorebookManager() {
    const overlay = document.getElementById('scp-lb-overlay');
    if (!overlay) return;
    _dbgAdd('LB_UI_OPEN');
    applyCustomTheme(getSettings().customTheme || THEME_PRESETS.default);
    overlay.style.display = 'flex';
    bringWindowToFront();
    const s = getSettings();
    if (document.getElementById('scp-lb-search')) document.getElementById('scp-lb-search').value = state.lbSearchQuery;
    
    // wiCache clear logic
    Object.keys(wiCache).forEach(k => delete wiCache[k]);
    
    await buildLorebookContextBlock(s).catch(() => {});
    await refreshLorebookList().catch(e => console.error(`[${EXT_DISPLAY}] LB list:`, e));
    if (state.lbActiveBook) await renderEntryList(state.lbActiveBook, state.lbSearchQuery).catch(() => {});
}

export function closeLorebookManager() {
    document.getElementById('scp-lb-overlay').style.display = 'none';
    _dbgAdd('LB_UI_CLOSE');
}

export function _applyLBBookCheckState(item, name, s) {
    const isSelected = s.lorebookSelectedBooks.includes(name);
    const isExcluded = (s.lorebookExcludedBooks || []).includes(name);
    const check = item.querySelector('.scp-lb-book-check');
    if (!check) return;
    check.classList.remove('checked', 'excluded');
    if (isSelected) check.classList.add('checked');
    else if (isExcluded) check.classList.add('excluded');
    check.title = isSelected ? 'Selected: all entries included — click to exclude' : isExcluded ? 'Excluded: all entries blocked — click to reset' : 'Default — click to include all';
    item.classList.toggle('selected', isSelected);
    item.classList.toggle('lb-excluded', isExcluded);
    const isForced = isSelected || isExcluded;
    if (item.classList.contains('lb-book-open')) {
        const entriesEl = document.getElementById('scp-lb-entries');
        if (entriesEl) entriesEl.classList.toggle('lb-entries-dimmed', isForced);
    }
}

let _lbScope = 'active'; // 'active' | 'all'
let _lbBookSearch = '';

function _getBookWorkspaceMode(bookName) {
    const sess = getCurrentSession();
    const ws = getEffectiveWorkspaceItems(sess);
    const found = ws.find(it => it.type === 'lorebook' && it.id === bookName);
    return found ? found.mode : null;
}

export async function refreshLorebookList() {
    const listEl = document.getElementById('scp-lb-book-list');
    if (!listEl) return;
    const ctx = SillyTavern.getContext();
    if (typeof ctx.updateWorldInfoList === 'function') ctx.updateWorldInfoList().catch(() => {});

    document.querySelectorAll('#scp-lb-scope-tabs .scp-mgr-scope-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.scope === _lbScope);
    });

    const activeNamesArray = getActiveLorebookNames();
    const activeSet = new Set(activeNamesArray);
    const wsBooks = getEffectiveWorkspaceItems(getCurrentSession())
        .filter(it => it.type === 'lorebook' && it.id)
        .map(it => it.id);
    const allBooks = _lbScope === 'all'
        ? [...new Set([...activeNamesArray, ...wsBooks, ...getWorldNames()])]
        : [...new Set([...activeNamesArray, ...wsBooks])];

    const q = _lbBookSearch.trim().toLowerCase();
    const visibleNames = q
        ? allBooks.filter(n => getDisplayName(n).toLowerCase().includes(q) || n.toLowerCase().includes(q))
        : allBooks;

    const s = getSettings();
    listEl.innerHTML = '';

    if (!visibleNames.length) {
        listEl.innerHTML = `<div class="scp-lb-loading">${q ? 'No lorebooks match that filter.' : (_lbScope === 'active' ? 'No active lorebooks found.<br><small style="opacity:.5">Switch to "All Books" or click + to create a new lorebook.</small>' : 'No lorebooks installed yet.<br><small style="opacity:.5">Click + above to create one.</small>')}</div>`;
        return;
    }

    await Promise.all(visibleNames.slice(0, 40).map(name => fetchWorldInfoBook(name).catch(() => null)));

    const ST_WorldInfo = getHostWorldInfoModule();
    const ST_Utils = getHostUtilsModule();

    const globalBooks = ST_WorldInfo?.selected_world_info || (ctx.worldInfoSettings?.globalSelect || []);
    const chatMetadata = window.chat_metadata || ctx.chatMetadata || {};
    const chatBook = chatMetadata.world_info || null;

    const pu = window.power_user || ctx.powerUserSettings || {};
    let personaBook = pu.persona_description_lorebook || null;
    if (!personaBook) {
        const personaId = getActivePersonaId();
        if (personaId && pu.persona_descriptions?.[personaId]?.lorebook) {
            personaBook = pu.persona_descriptions[personaId].lorebook;
        }
    }

    const charBooks = new Set();
    const chars = window.characters || ctx.characters || [];
    const targetIndices = [];
    if (ctx.groupId && Array.isArray(ctx.groups)) {
        const grp = ctx.groups.find(g => g.id === ctx.groupId);
        const members = new Set(grp?.members || []);
        chars.forEach((c, idx) => { if (c && members.has(c.avatar)) targetIndices.push(idx); });
    } else if (ctx.characterId !== undefined && ctx.characterId !== null && chars[ctx.characterId]) {
        targetIndices.push(ctx.characterId);
    }

    for (const idx of targetIndices) {
        const char = chars[idx];
        if (!char) continue;
        if (char.data?.extensions?.world) charBooks.add(char.data.extensions.world);
        if (ST_WorldInfo?.world_info?.charLore && Array.isArray(ST_WorldInfo.world_info.charLore)) {
            let fileName = char.avatar ? char.avatar.replace(/\.[^/.]+$/, '') : null;
            if (ST_Utils && typeof ST_Utils.getCharaFilename === 'function') {
                fileName = ST_Utils.getCharaFilename(idx);
            }
            const charLore = ST_WorldInfo.world_info.charLore.find(e => e.name === fileName);
            if (charLore && Array.isArray(charLore.extraBooks)) {
                charLore.extraBooks.forEach(b => charBooks.add(b));
            }
        }
    }

    const getSourceInfo = (name) => {
        if (name === EMBEDDED_BOOK_KEY) return { cls: 'scp-lb-src-character', label: 'C', title: 'Embedded Character Lorebook' };
        if (name === chatBook) return { cls: 'scp-lb-src-chat', label: 'Ch', title: 'Chat Lorebook' };
        if (name === personaBook) return { cls: 'scp-lb-src-persona', label: 'P', title: 'Persona Lorebook' };
        if (charBooks.has(name)) return { cls: 'scp-lb-src-character', label: 'C', title: 'Character Lorebook (Primary or Additional)' };
        if (globalBooks.includes(name)) return { cls: 'scp-lb-src-global', label: 'G', title: 'Global Lorebook' };
        return { cls: 'scp-lb-src-unbound', label: 'U', title: 'Unbound Installed Lorebook' };
    };

    const frag = document.createDocumentFragment();
    for (const name of visibleNames) {
        const displayName = getDisplayName(name);
        const isSelected = s.lorebookSelectedBooks.includes(name);
        const isExcluded = (s.lorebookExcludedBooks || []).includes(name);
        const item = document.createElement('div');
        item.className = `scp-lb-book-item${isSelected ? ' selected' : ''}${isExcluded ? ' lb-excluded' : ''}${state.lbActiveBook === name ? ' lb-book-open' : ''}`;
        item.dataset.name = name;

        const cached = wiCache[name];
        const entryCount = cached ? Object.keys(cached.entries || {}).length : '…';

        const srcInfo = getSourceInfo(name);
        const checkState = isSelected ? 'checked' : isExcluded ? 'excluded' : '';
        const wsMode = _getBookWorkspaceMode(name);

        item.innerHTML = `
            <div class="scp-lb-book-check${checkState ? ' ' + checkState : ''}" data-book="${escHtml(name)}"></div>
            <div class="scp-lb-book-info">
                <span class="scp-lb-book-name">${escHtml(displayName)}</span>
                <span class="scp-lb-book-meta">${entryCount} entries</span>
            </div>
            <button type="button" class="scp-mgr-ws-pill${wsMode ? ` scp-mgr-ws-pill--${wsMode}` : ''}" title="${wsMode ? `In session workspace (${wsMode}) — click to cycle` : 'Attach lorebook to active session workspace'}">${wsMode === 'full' ? 'Full' : wsMode === 'index' ? 'Idx' : wsMode === 'muted' ? 'Mute' : '+ Sess'}</button>
            <span class="scp-lb-src-badge ${srcInfo.cls}" title="${srcInfo.title}">${srcInfo.label}</span>`;

        item.querySelector('.scp-lb-book-check').addEventListener('click', e => { e.stopPropagation(); toggleLorebookSelection(name); });
        item.querySelector('.scp-mgr-ws-pill').addEventListener('click', e => {
            e.stopPropagation();
            const sess = getCurrentSession();
            const cur = _getBookWorkspaceMode(name);
            if (!cur) {
                attachWorkspaceItem(sess, { type: 'lorebook', id: name, label: displayName, mode: 'index' });
            } else if (cur === 'index') {
                setWorkspaceItemMode(sess, 'lorebook', name, 'full');
            } else if (cur === 'full') {
                if (activeSet.has(name)) setWorkspaceItemMode(sess, 'lorebook', name, 'index');
                else detachWorkspaceItem(sess, 'lorebook', name);
            } else {
                setWorkspaceItemMode(sess, 'lorebook', name, 'index');
            }
            renderContextPills();
            refreshLorebookList();
        });
        item.addEventListener('click', () => viewLorebookEntries(name));
        frag.appendChild(item);
    }

    listEl.appendChild(frag);
    updateLBFooterInfo();
}

export async function toggleLorebookSelection(name) {
    const s = getSettings();
    const isSelected = s.lorebookSelectedBooks.includes(name);
    const isExcluded = (s.lorebookExcludedBooks || []).includes(name);

    if (!isSelected && !isExcluded) {
        s.lorebookSelectedBooks.push(name);
        s.lorebookExcludedBooks = (s.lorebookExcludedBooks || []).filter(b => b !== name);
    } else if (isSelected) {
        s.lorebookSelectedBooks = s.lorebookSelectedBooks.filter(b => b !== name);
        if (!s.lorebookExcludedBooks) s.lorebookExcludedBooks = [];
        s.lorebookExcludedBooks.push(name);
    } else {
        s.lorebookExcludedBooks = s.lorebookExcludedBooks.filter(b => b !== name);
    }
    saveSettings();
    await buildLorebookContextBlock(s);
    const item = document.querySelector(`.scp-lb-book-item[data-name="${CSS.escape(name)}"]`);
    if (item) _applyLBBookCheckState(item, name, s);
    updateLBFooterInfo();
    updateMsgCount(getCurrentSession());
    if (state.lbActiveBook) renderEntryList(state.lbActiveBook, state.lbSearchQuery);
}

export async function viewLorebookEntries(name) {
    state.lbActiveBook = name;
    document.querySelectorAll('.scp-lb-book-item').forEach(el => el.classList.toggle('lb-book-open', el.dataset.name === name));
    document.getElementById('scp-lb-main-actions').style.display = '';
    document.getElementById('scp-lb-ctx-legend').style.display = '';
    document.getElementById('scp-lb-entry-detail').style.display = 'none';
    document.getElementById('scp-lb-entries').style.display = '';
    const s = getSettings();
    const isForced = s.lorebookSelectedBooks.includes(name) || (s.lorebookExcludedBooks || []).includes(name);
    const entriesEl = document.getElementById('scp-lb-entries');
    if (entriesEl) entriesEl.classList.toggle('lb-entries-dimmed', isForced);
    await renderEntryList(name, state.lbSearchQuery);
}

export async function renderEntryList(bookName, search = '') {
    const container = document.getElementById('scp-lb-entries');
    if (!container) return;
    const data = await fetchWorldInfoBook(bookName);
    if (!data) { container.innerHTML = '<div class="scp-lb-empty-state">Failed to load lorebook</div>'; return; }

    const entries = wiEntriesToArray(data);
    const s = getSettings();
    const overrides = s.lorebookEntryOverrides || {};
    const isBookSelected = (s.lorebookSelectedBooks || []).includes(bookName);
    const activeEntryUids = new Set(
        lastActiveEntries.filter(e => e.bookName === bookName).map(e => e.uid)
    );
    const lowerSearch = search.toLowerCase();
    const filtered = search ? entries.filter(e => {
        return (e.comment || '').toLowerCase().includes(lowerSearch)
            || (e.content || '').toLowerCase().includes(lowerSearch)
            || (e.key || []).join(' ').toLowerCase().includes(lowerSearch);
    }) : entries;

    const label = document.getElementById('scp-lb-entries-label');
    if (label) label.textContent = `${getDisplayName(bookName)} — ${filtered.length}${filtered.length !== entries.length ? ` of ${entries.length}` : ''} entr${filtered.length !== 1 ? 'ies' : 'y'}`;

    const frag = document.createDocumentFragment();
    for (const entry of filtered) {
        const overKey = getEntryOverrideKey(bookName, entry);
        const override = overrides[overKey];
        const isDisabled = !!entry.disable;
        const isInCtx = activeEntryUids.has(entry.uid);
        const row = document.createElement('div');
        row.className = `scp-lb-entry-row${isDisabled ? ' lb-disabled' : ''}${isInCtx ? ' lb-in-ctx' : ''}`;
        row.dataset.uid = entry.uid;

        let indClass = '', btnText = '~';
        if (override === true) { indClass = 'forced-on'; btnText = '✓'; }
        else if (override === false) { indClass = 'forced-off'; btnText = '✕'; }
        else if (entry.constant && !entry.disable) { indClass = 'forced-on'; btnText = '✓'; }
        else if (isInCtx) { indClass = 'scp-lb-ind-in-ctx'; }

        row.innerHTML = `
            <div class="scp-lb-entry-indicator ${indClass}"></div>
            <div class="scp-lb-entry-info">
                <span class="scp-lb-entry-name">${escHtml(entry.comment || `#${entry.uid}`)}${isInCtx ? ' <span class="scp-lb-in-ctx-badge">in context</span>' : ''}</span>
                <span class="scp-lb-entry-keys">${entry.key?.slice(0, 5).map(k => escHtml(k)).join(' · ') || '—'}</span>
            </div>
            <div class="scp-lb-entry-actions">
                <button class="scp-lb-entry-toggle-btn ${indClass}">${btnText}</button>
                <button class="scp-lb-entry-view-btn">${I.edit}</button>
            </div>`;
        row.querySelector('.scp-lb-entry-toggle-btn').addEventListener('click', e => { e.stopPropagation(); cycleEntryOverride(bookName, entry, row); });
        row.querySelector('.scp-lb-entry-view-btn').addEventListener('click', e => { e.stopPropagation(); showEntryDetail(entry, bookName); });
        row.addEventListener('click', () => showEntryDetail(entry, bookName));
        frag.appendChild(row);
    }
    container.innerHTML = '';
    container.appendChild(frag);
}

export function cycleEntryOverride(bookName, entry, rowEl) {
    const s = getSettings();
    if (!s.lorebookEntryOverrides) s.lorebookEntryOverrides = {};
    const key = getEntryOverrideKey(bookName, entry);
    const current = s.lorebookEntryOverrides[key];
    const isConstantEntry = !!entry.constant && !entry.disable;
    let next;
    if (current === undefined) next = isConstantEntry ? false : true;
    else if (current === true) next = false;
    else { delete s.lorebookEntryOverrides[key]; next = undefined; }
    if (next !== undefined) s.lorebookEntryOverrides[key] = next;

    saveSettings();

    const ind = rowEl.querySelector('.scp-lb-entry-indicator');
    const btn = rowEl.querySelector('.scp-lb-entry-toggle-btn');
    if (next === true) {
        ind.className = 'scp-lb-entry-indicator forced-on';
        btn.textContent = '✓'; btn.className = 'scp-lb-entry-toggle-btn forced-on';
        rowEl.classList.remove('lb-in-ctx');
    } else if (next === false) {
        ind.className = 'scp-lb-entry-indicator forced-off';
        btn.textContent = '✕'; btn.className = 'scp-lb-entry-toggle-btn forced-off';
        rowEl.classList.remove('lb-in-ctx');
    } else {
        const isInCtx = lastActiveEntries.some(e => e.bookName === bookName && e.uid === entry.uid);
        ind.className = `scp-lb-entry-indicator${isConstantEntry ? ' forced-on' : (isInCtx ? ' scp-lb-ind-in-ctx' : '')}`;
        btn.textContent = isConstantEntry ? '✓' : '~'; 
        btn.className = `scp-lb-entry-toggle-btn${isConstantEntry ? ' forced-on' : ''}`;
        rowEl.classList.toggle('lb-in-ctx', isInCtx);
    }
    updateMsgCount(getCurrentSession());
}

export function showEntryDetail(entry, bookName) {
    state.lbEntryDetailEntry = entry;
    state.lbEntryDetailBook = bookName;
    document.getElementById('scp-lb-entry-detail').style.display = 'flex';
    document.getElementById('scp-lb-entries').style.display = 'none';

    document.getElementById('scp-lb-detail-title').textContent = entry.comment || `Entry #${entry.uid}`;
    document.getElementById('scp-lb-detail-name').value = entry.comment || '';
    document.getElementById('scp-lb-detail-triggers').value = (entry.key || []).join(', ');
    document.getElementById('scp-lb-detail-content').value = entry.content || '';

    const lbStatus = document.getElementById('scp-lb-detail-lb-status');
    if (lbStatus) {
        const updateStatus = () => {
            lbStatus.textContent = entry.disable ? 'Disabled' : 'Enabled';
            lbStatus.className = `scp-lb-detail-status ${entry.disable ? 'status-disabled' : 'status-enabled'}`;
        };
        updateStatus();
        lbStatus.onclick = async () => {
            entry.disable = !entry.disable;
            updateStatus();
            const data = await fetchWorldInfoBook(bookName);
            if (data?.entries[entry.uid] !== undefined) {
                data.entries[entry.uid].disable = entry.disable;
                await saveWorldInfoBook(bookName, data);
                toastr.success('Status updated', EXT_DISPLAY);
                renderEntryList(bookName, state.lbSearchQuery);
            }
        };
    }

    const s = getSettings();
    const override = (s.lorebookEntryOverrides || {})[getEntryOverrideKey(bookName, entry)];
    ['scp-lb-inj-default', 'scp-lb-inj-force-on', 'scp-lb-inj-force-off'].forEach(id => document.getElementById(id)?.classList.remove('active'));
    if (override === true) document.getElementById('scp-lb-inj-force-on')?.classList.add('active');
    else if (override === false) document.getElementById('scp-lb-inj-force-off')?.classList.add('active');
    else document.getElementById('scp-lb-inj-default')?.classList.add('active');
}

export async function saveEntryDetail() {
    if (!state.lbEntryDetailEntry || !state.lbEntryDetailBook) return;
    if (state.lbEntryDetailBook === EMBEDDED_BOOK_KEY) { toastr.warning('Cannot save embedded character book entries.', EXT_DISPLAY); return; }
    const data = await fetchWorldInfoBook(state.lbEntryDetailBook);
    if (!data) return;
    const entry = data.entries[state.lbEntryDetailEntry.uid];
    entry.comment = document.getElementById('scp-lb-detail-name')?.value || '';
    entry.key = (document.getElementById('scp-lb-detail-triggers')?.value || '').split(',').map(t => t.trim()).filter(Boolean);
    entry.content = document.getElementById('scp-lb-detail-content')?.value || '';
    Object.assign(state.lbEntryDetailEntry, entry);
    await saveWorldInfoBook(state.lbEntryDetailBook, data);

    toastr.success('Entry saved', EXT_DISPLAY);
    document.getElementById('scp-lb-detail-title').textContent = entry.comment || `Entry #${entry.uid}`;
    renderEntryList(state.lbEntryDetailBook, state.lbSearchQuery);
    updateMsgCount(getCurrentSession());
}

export async function deleteEntryDetail() {
    if (!state.lbEntryDetailEntry || !state.lbEntryDetailBook) return;
    const ok = await showCustomDialog({ type: 'confirm', title: 'Delete Entry', message: `Delete "${state.lbEntryDetailEntry.comment || 'this entry'}"?` });
    if (!ok) return;
    const data = await fetchWorldInfoBook(state.lbEntryDetailBook);
    if (!data) return;
    delete data.entries[state.lbEntryDetailEntry.uid];
    await saveWorldInfoBook(state.lbEntryDetailBook, data);

    toastr.success('Entry deleted', EXT_DISPLAY);
    document.getElementById('scp-lb-entry-detail').style.display = 'none';
    document.getElementById('scp-lb-entries').style.display = '';
    renderEntryList(state.lbEntryDetailBook, state.lbSearchQuery);
    updateMsgCount(getCurrentSession());
}

export async function addNewEntry() {
    if (!state.lbActiveBook) { toastr.warning('Select a lorebook first', EXT_DISPLAY); return; }
    if (state.lbActiveBook === EMBEDDED_BOOK_KEY) { toastr.warning('Cannot add entries to embedded character books.', EXT_DISPLAY); return; }
    const name = await showCustomDialog({ type: 'prompt', title: 'New Entry', message: 'Entry name:', placeholder: 'New Entry' });
    if (name === null) return;
    const data = await fetchWorldInfoBook(state.lbActiveBook);
    if (!data) return;
    const uids = Object.keys(data.entries).map(Number);
    const newUid = uids.length ? Math.max(...uids) + 1 : 1;
    const newEntry = {
        uid: newUid, key: [], keysecondary: [], content: '',
        comment: name.trim() || 'New Entry', disable: false, group: '',
        selective: false, constant: false, position: 0, depth: 4, displayIndex: newUid
    };

    data.entries[newUid] = newEntry;
    await saveWorldInfoBook(state.lbActiveBook, data);
    toastr.success('Entry created', EXT_DISPLAY);
    await renderEntryList(state.lbActiveBook, state.lbSearchQuery);
    showEntryDetail(newEntry, state.lbActiveBook);
    updateMsgCount(getCurrentSession());
}

export function updateLBFooterInfo() {
    const el = document.getElementById('scp-lb-footer-info');
    if (!el) return;
    
    const activeNames = getActiveLorebookNames() || [];
    const s = getSettings();
    
    const count = (s.lorebookSelectedBooks || []).filter(b => activeNames.includes(b)).length;
    const excCount = (s.lorebookExcludedBooks || []).filter(b => activeNames.includes(b)).length;
    
    const kwOn = s.lorebookAutoKeyword;
    const parts = [];
    if (count) parts.push(`${count} book${count !== 1 ? 's' : ''} selected`);
    if (excCount) parts.push(`${excCount} excluded`);
    if (kwOn) parts.push('Auto-keywords ON');
    el.textContent = parts.join(' · ');
}

export function setupLorebookManagerListeners() {
    document.getElementById('scp-lb-close')?.addEventListener('click', closeLorebookManager);

    document.querySelectorAll('#scp-lb-scope-tabs .scp-mgr-scope-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            _lbScope = btn.dataset.scope || 'active';
            refreshLorebookList();
        });
    });

    document.getElementById('scp-lb-book-search')?.addEventListener('input', e => {
        _lbBookSearch = e.target.value || '';
        refreshLorebookList();
    });

    document.getElementById('scp-lb-new-book')?.addEventListener('click', async () => {
        const name = await showCustomDialog({
            type: 'prompt',
            title: 'Create New Lorebook',
            message: 'Enter a name for the new World Info lorebook:',
            placeholder: 'e.g. Guild Codex',
        });
        if (!name || !name.trim()) return;
        try {
            const res = await createWorldInfoBook(name.trim(), { entries: {}, extensions: {} });
            delete wiCache[res.name];
            attachToWorkspace({ type: 'lorebook', id: res.name, label: res.name, mode: 'index' });
            renderContextPills();
            _lbScope = 'all';
            await refreshLorebookList();
            await viewLorebookEntries(res.name);
            toastr.success(`Lorebook "${res.name}" created and attached to session.`, EXT_DISPLAY);
        } catch (err) {
            toastr.error(`Failed to create lorebook: ${err?.message || err}`, EXT_DISPLAY);
        }
    });

    document.getElementById('scp-lb-refresh')?.addEventListener('click', async () => {
        Object.keys(wiCache).forEach(k => delete wiCache[k]);
        await refreshLorebookList();
        if (state.lbActiveBook) await renderEntryList(state.lbActiveBook, state.lbSearchQuery);
    });

    let _lbSearchTid = null;
    document.getElementById('scp-lb-search')?.addEventListener('input', e => {
        state.lbSearchQuery = e.target.value;
        clearTimeout(_lbSearchTid);
        _lbSearchTid = setTimeout(() => { if (state.lbActiveBook) renderEntryList(state.lbActiveBook, state.lbSearchQuery); }, 200);
    });

    document.getElementById('scp-lb-enable-all')?.addEventListener('click', () => {
        if (!state.lbActiveBook || !wiCache[state.lbActiveBook]) return;
        const s = getSettings();
        Object.values(wiCache[state.lbActiveBook].entries).forEach(e => { s.lorebookEntryOverrides[getEntryOverrideKey(state.lbActiveBook, e)] = true; });
        saveSettings(); renderEntryList(state.lbActiveBook, state.lbSearchQuery);
        import('../ui/ui-chat.js').then(m => m.updateMsgCount(getCurrentSession()));
    });
    
    document.getElementById('scp-lb-disable-all')?.addEventListener('click', () => {
        if (!state.lbActiveBook || !wiCache[state.lbActiveBook]) return;
        const s = getSettings();
        Object.values(wiCache[state.lbActiveBook].entries).forEach(e => { s.lorebookEntryOverrides[getEntryOverrideKey(state.lbActiveBook, e)] = false; });
        saveSettings(); renderEntryList(state.lbActiveBook, state.lbSearchQuery);
        import('../ui/ui-chat.js').then(m => m.updateMsgCount(getCurrentSession()));
    });
    
    document.getElementById('scp-lb-reset-overrides')?.addEventListener('click', async () => {
        if (!state.lbActiveBook) return;
        const ok = await showCustomDialog({ type: 'confirm', title: 'Reset Overrides', message: `Reset all copilot injection overrides for "${state.lbActiveBook}"?` });
        if (!ok) return;
        const s = getSettings();
        if (wiCache[state.lbActiveBook]) Object.values(wiCache[state.lbActiveBook].entries).forEach(e => { delete s.lorebookEntryOverrides[getEntryOverrideKey(state.lbActiveBook, e)]; });
        saveSettings(); renderEntryList(state.lbActiveBook, state.lbSearchQuery);
        import('../ui/ui-chat.js').then(m => m.updateMsgCount(getCurrentSession()));
    });

    document.getElementById('scp-lb-add-entry')?.addEventListener('click', addNewEntry);
    
    document.getElementById('scp-lb-back')?.addEventListener('click', async () => {
        document.getElementById('scp-lb-entry-detail').style.display = 'none';
        document.getElementById('scp-lb-entries').style.display = '';
        await buildLorebookContextBlock(getSettings());
        if (state.lbActiveBook) await renderEntryList(state.lbActiveBook, state.lbSearchQuery);
    });
    
    document.getElementById('scp-lb-detail-save')?.addEventListener('click', saveEntryDetail);
    document.getElementById('scp-lb-detail-delete')?.addEventListener('click', deleteEntryDetail);
    
    document.getElementById('scp-lb-detail-copy')?.addEventListener('click', () => {
        const c = document.getElementById('scp-lb-detail-content')?.value; if (c) copyText(c);
    });
    
    ['scp-lb-inj-default', 'scp-lb-inj-force-on', 'scp-lb-inj-force-off'].forEach(id => {
        document.getElementById(id)?.addEventListener('click', () => {
            if (!state.lbEntryDetailEntry || !state.lbEntryDetailBook) return;
            const val = document.getElementById(id)?.dataset.val;
            const s = getSettings();
            if (!s.lorebookEntryOverrides) s.lorebookEntryOverrides = {};
            const key = getEntryOverrideKey(state.lbEntryDetailBook, state.lbEntryDetailEntry);
            if (val === 'default') delete s.lorebookEntryOverrides[key];
            else s.lorebookEntryOverrides[key] = val === 'true';
            
            saveSettings();
            ['scp-lb-inj-default', 'scp-lb-inj-force-on', 'scp-lb-inj-force-off'].forEach(bid => document.getElementById(bid)?.classList.remove('active'));
            document.getElementById(id)?.classList.add('active');
            showEntryDetail(state.lbEntryDetailEntry, state.lbEntryDetailBook);
            import('../ui/ui-chat.js').then(m => m.updateMsgCount(getCurrentSession()));
        });
    });

    const ctx = SillyTavern.getContext();
    const es = ctx.eventSource || window.eventSource;
    const et = ctx.event_types || window.event_types || {};
    es?.on?.(et.WORLDINFO_UPDATED || 'worldinfo_updated', (name) => {
        const overlay = document.getElementById('scp-lb-overlay');
        if (!overlay || overlay.style.display === 'none') return;
        refreshLorebookList();
        if (state.lbActiveBook && name === state.lbActiveBook) {
            renderEntryList(state.lbActiveBook, state.lbSearchQuery);
        }
    });
}