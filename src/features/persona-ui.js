// Persona Proposal Card UI built on the shared createGroupedProposalCard component.

import { EXT_DISPLAY } from '../constants.js';
import { getCurrentSession, addMessage, saveSessionsToMetadata } from '../session.js';
import { escHtml } from '../utils/util-dom.js';
import { bringWindowToFront } from '../ui/ui-window.js';
import { applySearchReplaceToField } from '../utils/util-text.js';
import { openTextDiffModal } from '../utils/util-diff.js';
import { createGroupedProposalCard } from '../ui/proposal-card.js';
import {
    getPersona,
    createPersona,
    editPersona,
    undoPersonaEdit,
    stripPersonaChangesBlock,
    resolvePersonaAvatarId,
} from './persona-engine.js';
import { getActivePersonaId } from '../core/st-bridge.js';
import { addHistoryToSwipe } from '../ui/message-history.js';
import { appendLBHistoryEl } from '../ui/message-history.js';

export function reconstructPersonaChangesBlock(pending) {
    if (!pending || !pending.length) return '';
    return '```persona-changes\n' + JSON.stringify({ changes: pending }, null, 2) + '\n```';
}

export function logPersonaEditHistory(changes, statusStr, afterMsgId = null) {
    if (!changes?.length) return;
    try {
        const session = getCurrentSession();
        const icon = statusStr === 'Applied' ? '✓' : (statusStr === 'Rejected' ? '✕' : '·');
        const actionText = statusStr === 'Applied' ? 'ACCEPTED' : (statusStr === 'Rejected' ? 'REJECTED' : 'DISMISSED (ignored)');

        const newLines = changes.map(c => {
            if (c.action === 'create') {
                return `${icon} **${actionText}**: CREATE persona "${escHtml(c.name || 'New Persona')}"`;
            }
            const opsDesc = (c.ops || []).map(o => o.op || o.action).join(', ');
            return `${icon} **${actionText}**: EDIT persona "${escHtml(c.persona || 'Active Persona')}" (${escHtml(opsDesc)})`;
        });

        if (afterMsgId && addHistoryToSwipe(afterMsgId, newLines)) return;

        const histText = `**System Notification** — Persona changes:\n${newLines.join('\n')}`;
        const msg = addMessage(session, 'system', histText, {
            isPersonaEditHistory: true,
            isLBHistory: true,
            appliedLines: [...newLines],
        });
        appendLBHistoryEl(msg);
    } catch (_) {}
}

function _describePersonaOp(op) {
    const kind = String(op.op || op.action || '').toLowerCase();
    if (kind === 'set_name') return `Rename → "${op.name ?? op.value ?? ''}"`;
    if (kind === 'set_description' || kind === 'overwrite') return String(op.description ?? op.value ?? '').slice(0, 140);
    if (kind === 'patch_description' || kind === 'replace') return `Patch description (${(op.patches || []).length || 1} patch)`;
    if (kind === 'set_position') return `Position → ${op.position ?? op.value}`;
    if (kind === 'set_depth') return `Depth → ${op.depth ?? op.value}`;
    if (kind === 'set_role') return `Role → ${op.role ?? op.value}`;
    if (kind === 'set_lorebook') return `Lorebook → ${op.lorebook ?? op.value ?? '(none)'}`;
    if (kind === 'set_title') return `Title → ${op.title ?? op.value ?? ''}`;
    if (kind === 'lock_to_chat') return 'Lock persona to current chat';
    if (kind === 'unlock_from_chat') return 'Unlock persona from current chat';
    if (kind === 'lock_to_character') return 'Lock persona to current character';
    if (kind === 'unlock_from_character') return 'Unlock persona from current character';
    if (kind === 'add_scenario_note') {
        const name = op.name ?? op.label ?? 'Scenario Note';
        const body = String(op.description ?? op.value ?? op.text ?? '');
        const actStr = op.activate === false ? 'inactive' : (op.target_character ? `active for ${op.target_character}` : 'active for current character');
        return `[${name}] (${actStr}): ${body.slice(0, 120)}${body.length > 120 ? '…' : ''}`;
    }
    if (kind === 'edit_scenario_note') {
        const target = op.note || op.note_name || op.name || op.id || 'Scenario Note';
        const renamePart = op.new_name ? ` → "${op.new_name}"` : '';
        const body = op.description !== undefined ? String(op.description) : (op.value !== undefined ? String(op.value) : '');
        return `[${target}${renamePart}]${body ? ': ' + body.slice(0, 110) + (body.length > 110 ? '…' : '') : ''}`;
    }
    if (kind === 'patch_scenario_note') {
        const target = op.note || op.note_name || op.name || op.id || 'Scenario Note';
        return `Patch note "${target}" (${(op.patches || []).length || 1} patch)`;
    }
    if (kind === 'delete_scenario_note') {
        return `Delete Scenario Note "${op.note || op.note_name || op.name || op.id || ''}"`;
    }
    if (kind === 'set_scenario_note_active' || kind === 'activate_scenario_note' || kind === 'deactivate_scenario_note') {
        const target = op.note || op.note_name || op.name || op.id || '';
        const isAct = kind === 'activate_scenario_note' ? true : (kind === 'deactivate_scenario_note' ? false : Boolean(op.active ?? op.value ?? true));
        const scope = op.target_character || op.character ? ` for ${op.target_character || op.character}` : ' for current character';
        return `${isAct ? 'Activate' : 'Deactivate'} Scenario Note "${target}"${scope}`;
    }
    return kind;
}

function _findNoteInInfo(info, op) {
    const list = Array.isArray(info?.appendices) ? info.appendices : [];
    const lookup = String(op.id || op.note || op.note_name || op.name || '').trim();
    if (!lookup) return null;
    const lower = lookup.toLowerCase();
    return list.find(n => n.id === lookup || n.name === lookup)
        || list.find(n => String(n.id || '').toLowerCase() === lower || String(n.name || '').toLowerCase() === lower)
        || null;
}

export function renderPersonaProposalCard(changes, msgEl) {
    if (!changes?.length) return;
    const msgId = msgEl.dataset.id;
    document.querySelectorAll(`.scp-persona-proposal-card[data-for="${msgId}"]`).forEach(c => c.remove());

    const activeId = getActivePersonaId();
    let modifiesActive = false;
    let hasCreate = false;
    let hasAddNote = false;

    const items = [];
    changes.forEach((raw, idx) => {
        const copy = JSON.parse(JSON.stringify(raw));
        if (copy.action === 'create') {
            hasCreate = true;
            items.push({
                id: `persona_create_${idx}`,
                action: 'create',
                actionLabel: '+ Create',
                title: `New Persona: ${copy.name}`,
                subtitle: `pos: ${copy.position ?? 'in_prompt'} · depth: ${copy.depth ?? 2} · role: ${copy.role ?? 'system'}`,
                preview: copy.description ? (copy.description.length > 160 ? copy.description.slice(0, 160) + '…' : copy.description) : '(empty description)',
                selected: true,
                hasDiff: false,
                data: { kind: 'create', change: copy },
            });
        } else {
            const resolvedId = resolvePersonaAvatarId(copy.persona);
            if (resolvedId && activeId && resolvedId === activeId) modifiesActive = true;
            const info = getPersona(copy.persona);
            const displayTarget = !info.error ? info.name : (copy.persona || 'Active Persona');

            (copy.ops || []).forEach((op, oi) => {
                const kind = String(op.op || op.action || 'edit').toLowerCase();
                if (kind === 'add_scenario_note') hasAddNote = true;
                const actionBadge = kind === 'add_scenario_note' ? '+ Note'
                    : kind === 'edit_scenario_note' ? '✎ Note'
                    : kind === 'patch_scenario_note' ? '✂ Note'
                    : kind === 'delete_scenario_note' ? '✕ Note'
                    : (kind === 'set_scenario_note_active' || kind === 'activate_scenario_note' || kind === 'deactivate_scenario_note') ? '⚡ Toggle'
                    : kind.replace(/_/g, ' ');
                const noteTitleSuffix = ['add_scenario_note', 'edit_scenario_note', 'patch_scenario_note', 'delete_scenario_note', 'set_scenario_note_active', 'activate_scenario_note', 'deactivate_scenario_note'].includes(kind)
                    ? ` "${op.note || op.note_name || op.name || op.id || ''}"`
                    : '';
                items.push({
                    id: `persona_edit_${idx}_${oi}`,
                    action: kind === 'add_scenario_note' ? 'create' : (kind === 'delete_scenario_note' ? 'delete' : 'edit'),
                    actionLabel: actionBadge,
                    title: `${displayTarget}: ${kind.replace(/_/g, ' ')}${noteTitleSuffix}`,
                    subtitle: resolvedId || copy.persona || 'active persona',
                    preview: _describePersonaOp(op),
                    selected: true,
                    hasDiff: [
                        'set_description', 'overwrite', 'patch_description', 'replace', 'prepend_description', 'append_description',
                        'add_scenario_note', 'edit_scenario_note', 'patch_scenario_note', 'delete_scenario_note',
                    ].includes(kind),
                    data: { kind: 'edit', persona: copy.persona, resolvedId, op },
                });
            });
        }
    });

    if (!items.length) return;

    const pendingIds = new Set(items.map(it => it.id));

    const syncPendingToMessage = () => {
        const session = getCurrentSession();
        const msg = session.messages.find(m => m.id === msgId);
        if (!msg) return;
        const remaining = [];
        const editsByPersona = new Map();
        for (const it of items) {
            if (!pendingIds.has(it.id)) continue;
            if (it.data.kind === 'create') {
                remaining.push(it.data.change);
            } else {
                const key = it.data.persona || '__active__';
                if (!editsByPersona.has(key)) editsByPersona.set(key, { action: 'edit', persona: it.data.persona, ops: [] });
                editsByPersona.get(key).ops.push(it.data.op);
            }
        }
        remaining.push(...editsByPersona.values());
        const stripped = stripPersonaChangesBlock(msg.content);
        msg.content = remaining.length ? stripped + '\n\n' + reconstructPersonaChangesBlock(remaining) : stripped;
        if (msg.swipes) msg.swipes[msg.swipeIndex || 0].content = msg.content;
        saveSessionsToMetadata();
    };

    // Opt-in checkbox for switching to newly created persona (unchecked by default)
    // and checked-by-default checkbox for activating newly added Scenario Notes for the current character.
    let switchAfterCreate = false;
    let activateNewNotes = true;
    let headerExtraEl = null;
    if (hasCreate || hasAddNote) {
        const wrap = document.createElement('div');
        wrap.style.cssText = 'display:flex;align-items:center;gap:10px;flex-wrap:wrap;';
        if (hasCreate) {
            const lbl = document.createElement('label');
            lbl.className = 'scp-sp-check';
            lbl.style.cssText = 'font-size:11px;gap:5px;white-space:nowrap;';
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.checked = false;
            cb.addEventListener('change', () => { switchAfterCreate = cb.checked; });
            lbl.append(cb, Object.assign(document.createElement('span'), { textContent: 'Switch to new persona' }));
            wrap.appendChild(lbl);
        }
        if (hasAddNote) {
            const lbl = document.createElement('label');
            lbl.className = 'scp-sp-check';
            lbl.style.cssText = 'font-size:11px;gap:5px;white-space:nowrap;';
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.checked = true;
            cb.addEventListener('change', () => { activateNewNotes = cb.checked; });
            lbl.append(cb, Object.assign(document.createElement('span'), { textContent: 'Activate new note(s) for current character' }));
            wrap.appendChild(lbl);
        }
        headerExtraEl = wrap;
    }

    const warningText = modifiesActive
        ? 'Note: This edits your currently active persona mid-chat. Live prompt mirrors will update immediately (1-click Undo is available).'
        : null;

    let lastBackupsByAvatar = {};

    const card = createGroupedProposalCard({
        cardClass: 'scp-persona-proposal-card',
        msgId,
        iconHtml: '<i class="fa-solid fa-id-card"></i>',
        title: 'Proposed Persona Changes',
        headerExtraEl,
        warningText,
        items,
        onDiff: (item) => {
            if (item.data.kind !== 'edit') return;
            const info = getPersona(item.data.persona);
            const op = item.data.op;
            const kind = String(op.op || op.action || '').toLowerCase();
            if (kind === 'add_scenario_note') {
                openTextDiffModal(`New Scenario Note: "${op.name || 'Scenario Note'}"`, '', String(op.description ?? op.value ?? op.text ?? ''));
                return;
            }
            if (kind === 'edit_scenario_note' || kind === 'patch_scenario_note' || kind === 'delete_scenario_note') {
                const existing = _findNoteInInfo(info, op);
                const origNote = existing?.description || '';
                let nextNote = origNote;
                if (kind === 'delete_scenario_note') nextNote = '';
                else if (kind === 'edit_scenario_note') nextNote = op.description !== undefined ? String(op.description) : (op.value !== undefined ? String(op.value) : origNote);
                else if (kind === 'patch_scenario_note') {
                    const patches = Array.isArray(op.patches) ? op.patches : (op.anchor || op.search ? [{ search: op.anchor || op.search, replace: op.replace ?? '' }] : []);
                    for (const p of patches) nextNote = applySearchReplaceToField(nextNote, p.search || p.anchor || '', p.replace ?? '').result;
                }
                openTextDiffModal(`Diff: Scenario Note "${existing?.name || op.note || op.name || ''}"`, origNote, nextNote);
                return;
            }
            const orig = info.error ? '' : (info.description || '');
            let next = orig;
            if (kind === 'set_description' || kind === 'overwrite') next = String(op.description ?? op.value ?? '');
            else if (kind === 'prepend_description') next = String(op.value ?? op.text ?? '') + (orig ? '\n\n' + orig : '');
            else if (kind === 'append_description') next = (orig ? orig + '\n\n' : '') + String(op.value ?? op.text ?? '');
            else if (kind === 'patch_description' || kind === 'replace') {
                const patches = Array.isArray(op.patches) ? op.patches : (op.anchor || op.search ? [{ search: op.anchor || op.search, replace: op.replace ?? '' }] : []);
                for (const p of patches) {
                    next = applySearchReplaceToField(next, p.search || p.anchor || '', p.replace ?? '').result;
                }
            }
            openTextDiffModal(`Diff: Persona "${info.name || 'Active'}"`, orig, next);
        },
        renderEditPanel: (item, container) => {
            const mkRow = (lblText, el) => {
                const row = document.createElement('div');
                row.className = 'scp-lb-pe-row';
                const lbl = document.createElement('label');
                lbl.className = 'scp-lb-pe-label';
                lbl.textContent = lblText;
                row.append(lbl, el);
                return row;
            };
            if (item.data.kind === 'create') {
                const c = item.data.change;
                const nameInp = document.createElement('input');
                nameInp.type = 'text'; nameInp.className = 'scp-lb-pe-input'; nameInp.value = c.name || '';
                nameInp.addEventListener('input', () => { c.name = nameInp.value; });
                const descTa = document.createElement('textarea');
                descTa.className = 'scp-lb-pe-textarea'; descTa.rows = 4; descTa.value = c.description || '';
                descTa.addEventListener('input', () => { c.description = descTa.value; });
                container.append(mkRow('Name', nameInp), mkRow('Description', descTa));
                return;
            }
            const op = item.data.op;
            const kind = String(op.op || op.action || '').toLowerCase();
            if (kind === 'set_description' || kind === 'overwrite') {
                const ta = document.createElement('textarea');
                ta.className = 'scp-lb-pe-textarea'; ta.rows = 4; ta.value = String(op.description ?? op.value ?? '');
                ta.addEventListener('input', () => { op.description = ta.value; op.value = ta.value; });
                container.appendChild(mkRow('Description', ta));
            } else if (kind === 'set_name') {
                const inp = document.createElement('input');
                inp.type = 'text'; inp.className = 'scp-lb-pe-input'; inp.value = String(op.name ?? op.value ?? '');
                inp.addEventListener('input', () => { op.name = inp.value; });
                container.appendChild(mkRow('Name', inp));
            } else if (kind === 'add_scenario_note' || kind === 'edit_scenario_note') {
                const nameInp = document.createElement('input');
                nameInp.type = 'text'; nameInp.className = 'scp-lb-pe-input';
                nameInp.value = kind === 'add_scenario_note'
                    ? String(op.name ?? op.label ?? '')
                    : String(op.new_name ?? op.name ?? op.note ?? '');
                nameInp.addEventListener('input', () => {
                    if (kind === 'add_scenario_note') op.name = nameInp.value;
                    else op.new_name = nameInp.value;
                });
                const descTa = document.createElement('textarea');
                descTa.className = 'scp-lb-pe-textarea'; descTa.rows = 4;
                descTa.value = String(op.description ?? op.value ?? op.text ?? '');
                descTa.addEventListener('input', () => { op.description = descTa.value; });
                container.append(mkRow('Note Label', nameInp), mkRow('Note Text', descTa));
            } else {
                container.textContent = _describePersonaOp(op);
            }
        },
        onApply: async (selectedItems) => {
            const appliedOut = [];
            const failedOut = [];
            const historyChanges = [];

            // Group edit ops by target persona so each persona gets ONE backup snapshot.
            const editBuckets = new Map();
            const createItems = [];
            for (const it of selectedItems) {
                if (it.data.kind === 'create') createItems.push(it);
                else {
                    const key = it.data.persona || '__active__';
                    if (!editBuckets.has(key)) editBuckets.set(key, { persona: it.data.persona, items: [] });
                    editBuckets.get(key).items.push(it);
                }
            }

            for (const it of createItems) {
                try {
                    const c = it.data.change;
                    await createPersona({ ...c, switchTo: switchAfterCreate });
                    appliedOut.push({ item: it, summary: `Created "${c.name}"` });
                    pendingIds.delete(it.id);
                    historyChanges.push(c);
                } catch (err) {
                    failedOut.push({ item: it, error: err.message });
                }
            }

            for (const { persona, items: bucketItems } of editBuckets.values()) {
                const ops = bucketItems.map(i => {
                    const op = i.data.op;
                    const kind = String(op?.op || op?.action || '').toLowerCase();
                    if (kind === 'add_scenario_note') {
                        return { ...op, activate: activateNewNotes && op.activate !== false };
                    }
                    return op;
                });
                const res = await editPersona(persona, ops);
                const appliedOps = new Set(res.applied);
                const appliedThisBucket = [];
                bucketItems.forEach((it, bi) => {
                    const sentOp = ops[bi];
                    if (appliedOps.has(sentOp)) {
                        appliedOut.push({ item: it, summary: it.title });
                        pendingIds.delete(it.id);
                        appliedThisBucket.push(sentOp);
                    } else {
                        const fRec = res.failed.find(f => f.op === sentOp);
                        failedOut.push({ item: it, error: fRec?.error || 'Failed to apply' });
                    }
                });
                if (appliedThisBucket.length) {
                    historyChanges.push({ action: 'edit', persona, ops: appliedThisBucket });
                }
                if (res.backupId && res.avatarId) {
                    lastBackupsByAvatar[res.avatarId] = res.backupId;
                }
            }

            if (historyChanges.length) {
                logPersonaEditHistory(historyChanges, 'Applied', msgId);
                toastr.success(`[Persona] Applied ${appliedOut.length} change${appliedOut.length === 1 ? '' : 's'}.`, EXT_DISPLAY);
            }
            syncPendingToMessage();

            const bkKeys = Object.keys(lastBackupsByAvatar);
            return {
                applied: appliedOut,
                failed: failedOut,
                backupId: bkKeys.length ? JSON.stringify(lastBackupsByAvatar) : null,
            };
        },
        onUndo: async (backupToken) => {
            let map = {};
            try { map = JSON.parse(backupToken); } catch (_) { return false; }
            let allOk = true;
            for (const [avatarId, bId] of Object.entries(map)) {
                const ok = await undoPersonaEdit(avatarId, bId);
                if (!ok) allOk = false;
            }
            if (allOk) toastr.info('[Persona] Reverted persona changes from backup.', EXT_DISPLAY);
            return allOk;
        },
        onDismiss: () => {
            const dismissed = [];
            for (const it of items) {
                if (!pendingIds.has(it.id)) continue;
                if (it.data.kind === 'create') dismissed.push(it.data.change);
                else dismissed.push({ action: 'edit', persona: it.data.persona, ops: [it.data.op] });
            }
            if (dismissed.length) logPersonaEditHistory(dismissed, 'Dismissed', msgId);
            pendingIds.clear();
            syncPendingToMessage();
        },
    });

    card.style.margin = '8px 0 0 0';
    const body = msgEl.querySelector('.scp-msg-body');
    if (body) body.insertBefore(card, body.querySelector('.scp-swipe-bar'));
    else msgEl.after(card);
    bringWindowToFront();
}
