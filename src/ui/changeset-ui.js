// Unified Multi-Entity Changeset Proposal Card UI (v3.0).
// Combines multi-character edits, lorebook creations/edits/bindings, and persona edits
// emitted in a single AI turn into ONE grouped Proposal Card with atomic Undo All.

import { EXT_DISPLAY, I } from '../constants.js';
import { getCurrentSession, saveSessionsToMetadata } from '../session.js';
import { createGroupedProposalCard } from './proposal-card.js';
import { bringWindowToFront } from './ui-window.js';
import { applyUnifiedChangeset, undoUnifiedChangeset } from '../core/changeset.js';
import { attachToWorkspace } from '../core/workspace.js';
import { applySearchReplaceToField } from '../utils/util-text.js';
import { openTextDiffModal } from '../utils/util-diff.js';
import {
    groupChangesByCharacter,
    getCharFieldValue,
    stripCharChangesBlock,
} from '../features/feature-character-engine.js';
import {
    reconstructCharChangesBlock,
    logCharEditHistory,
} from '../features/feature-character-ui.js';
import {
    getDisplayName,
    resolveLBChangeTarget,
    stripLBChangesBlock,
} from '../features/feature-lorebook-engine.js';
import {
    openDiffModal as openLBDiffModal,
    reconstructLBChangesBlock,
    logLBHistoryChanges,
} from '../features/feature-lorebook-ui.js';
import {
    getPersona,
    resolvePersonaAvatarId,
    stripPersonaChangesBlock,
} from '../features/persona-engine.js';
import {
    reconstructPersonaChangesBlock,
    logPersonaEditHistory,
} from '../features/persona-ui.js';
import { recordStat, SM } from '../features/feature-stats.js';

const CHAR_ACTION_LABELS = {
    overwrite: 'Set',
    replace: 'Patch',
    prepend: 'Prepend',
    append_text: 'Append',
    append: '+ Greeting',
    add_greeting: '+ Greeting',
    replace_greeting: 'Set Greeting',
    patch_greeting: 'Patch Greeting',
    remove_greeting: '− Greeting',
    reorder_greetings: 'Reorder',
    add_tags: '+ Tags',
    remove_tags: '− Tags',
    set_tags: 'Set Tags',
    rename_character: 'Rename',
};

const LB_ACTION_LABELS = {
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

function _charPreview(c) {
    if (c.action === 'remove_greeting') return `Remove alternate greeting #${c.index}`;
    if (c.action === 'reorder_greetings') return `Reorder greetings to [${(c.order || []).join(', ')}]`;
    if (c.action === 'add_tags') return `+ ${(c.tags || []).join(', ')}`;
    if (c.action === 'remove_tags') return `− ${(c.tags || []).join(', ')}`;
    if (c.action === 'set_tags') return (c.tags || []).join(', ');
    if (c.action === 'replace' || c.action === 'patch_greeting') {
        return (c.patches || []).map((p, i) => `Patch ${i + 1}: "${(p.search || '').slice(0, 60)}" → "${(p.replace || '').slice(0, 60)}"`).join('\n');
    }
    const val = String(c.value ?? '');
    return val.length > 160 ? val.slice(0, 160) + '…' : val;
}

function _charDiff(c, char) {
    if (c.field === 'alternate_greetings') {
        const arr = Array.isArray(char.data?.alternate_greetings) ? char.data.alternate_greetings : [];
        if (c.action === 'append' || c.action === 'add_greeting') return { original: '', next: String(c.value ?? '') };
        const idx = (c.index || 1) - 1;
        const orig = arr[idx] || '';
        if (c.action === 'remove_greeting') return { original: orig, next: '' };
        if (c.action === 'overwrite' || c.action === 'replace_greeting') return { original: orig, next: String(c.value ?? '') };
        if (c.action === 'prepend') return { original: orig, next: String(c.value ?? '') + (orig ? '\n\n' + orig : '') };
        if (c.action === 'append_text') return { original: orig, next: (orig ? orig + '\n\n' : '') + String(c.value ?? '') };
        let cur = orig;
        for (const p of (c.patches || [])) cur = applySearchReplaceToField(cur, p.search || p.anchor || '', p.replace ?? '').result;
        return { original: orig, next: cur };
    }
    const orig = String(getCharFieldValue(char, c.field) || '');
    if (c.action === 'overwrite' || c.action === 'rename_character') return { original: orig, next: String(c.value ?? '') };
    if (c.action === 'prepend') return { original: orig, next: String(c.value ?? '') + (orig ? '\n\n' + orig : '') };
    if (c.action === 'append_text') return { original: orig, next: (orig ? orig + '\n\n' : '') + String(c.value ?? '') };
    if (c.action === 'set_tags') return { original: orig, next: (c.tags || []).join(', ') };
    if (c.action === 'add_tags') return { original: orig, next: [...new Set([...orig.split(',').map(s => s.trim()).filter(Boolean), ...(c.tags || [])])].join(', ') };
    if (c.action === 'remove_tags') {
        const rm = new Set((c.tags || []).map(t => t.toLowerCase()));
        return { original: orig, next: orig.split(',').map(s => s.trim()).filter(s => s && !rm.has(s.toLowerCase())).join(', ') };
    }
    let cur = orig;
    for (const p of (c.patches || [])) cur = applySearchReplaceToField(cur, p.search || p.anchor || '', p.replace ?? '').result;
    return { original: orig, next: cur };
}

function _lbPreview(c) {
    if (c.action === 'create_book') return `Create new standalone lorebook "${c.worldName}"`;
    if (c.action === 'bind_character') return `Bind "${c.worldName}" to ${c.character} (${c.slot || 'primary'} slot)`;
    if (c.action === 'unbind_character') return `Unbind "${c.worldName}" from ${c.character} (${c.slot || 'primary'} slot)`;
    if (c.action === 'bulk_update') return `Apply to ${(c.uids || []).length} entries`;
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

/**
 * Determine whether a message's proposals should be merged into a single Unified Multi-Entity Changeset Card.
 * True when proposals span >= 2 domains (character + lorebook/persona) OR edit >= 2 distinct characters.
 */
export function shouldUseUnifiedChangesetCard({ charChanges, lbChanges, personaChanges } = {}) {
    const domains = [
        charChanges?.length ? 'char' : null,
        lbChanges?.length ? 'lb' : null,
        personaChanges?.length ? 'persona' : null,
    ].filter(Boolean);
    if (domains.length >= 2) return true;
    if (charChanges?.length) {
        const groups = groupChangesByCharacter(charChanges);
        if (groups.length >= 2) return true;
    }
    return false;
}

export function renderUnifiedChangesetCard({ charChanges = [], lbChanges = [], personaChanges = [] }, msgEl) {
    const msgId = msgEl?.dataset?.id || '';
    document.querySelectorAll(`.scp-changeset-proposal-card[data-for="${msgId}"]`).forEach(c => c.remove());

    const items = [];
    const createdBookNames = new Set(
        (lbChanges || []).filter(c => c.action === 'create_book').map(c => c.worldName)
    );

    // 1. Lorebook creation, entries, and bindings
    (lbChanges || []).forEach((raw, idx) => {
        const copy = JSON.parse(JSON.stringify(raw));
        let group = `📚 Lorebook: ${getDisplayName(copy.worldName || 'Unknown')}`;
        let title = copy.name || copy.originalName || `Entry #${copy.uid ?? '?'}`;
        let subtitle = copy.worldName ? `in ${getDisplayName(copy.worldName)}` : '';
        if (copy.action === 'create_book') {
            group = `📚 New Lorebook: ${copy.worldName}`;
            title = `Create "${copy.worldName}"`;
            subtitle = 'New World Info file';
        } else if (copy.action === 'bind_character' || copy.action === 'unbind_character') {
            group = '🔗 Lorebook Bindings';
            title = `${copy.action === 'bind_character' ? 'Bind' : 'Unbind'} "${copy.worldName}" ↔ ${copy.character}`;
            subtitle = `${copy.slot || 'primary'} slot`;
        } else if (createdBookNames.has(copy.worldName)) {
            group = `📚 New Lorebook: ${copy.worldName}`;
        } else if (copy.action === 'bulk_update') {
            title = `Bulk update (${(copy.uids || []).length} entries)`;
        }
        items.push({
            id: `cs_lb_${idx}`,
            group,
            action: copy.action || 'edit',
            actionLabel: LB_ACTION_LABELS[copy.action] || (copy.action || 'edit').toUpperCase(),
            title,
            subtitle,
            preview: _lbPreview(copy),
            selected: true,
            hasDiff: ['edit', 'update', 'patch', 'prepend', 'append'].includes(copy.action),
            data: { domain: 'lorebook', change: copy },
        });
    });

    // 2. Character card edits (grouped per target character — active or non-active)
    if (charChanges?.length) {
        const charGroups = groupChangesByCharacter(charChanges);
        charGroups.forEach(({ char, changes }) => {
            changes.forEach((raw, idx) => {
                const copy = JSON.parse(JSON.stringify(raw));
                copy.char = char.name;
                items.push({
                    id: `cs_char_${char.avatar}_${idx}`,
                    group: `🎭 Character: ${char.name}`,
                    action: copy.action || 'edit',
                    actionLabel: CHAR_ACTION_LABELS[copy.action] || (copy.action || 'edit'),
                    title: `${copy.field}${copy.index ? ` #${copy.index}` : ''}`,
                    subtitle: copy.patches?.length ? `${copy.patches.length} patch(es)` : char.avatar,
                    preview: _charPreview(copy),
                    selected: true,
                    hasDiff: copy.action !== 'reorder_greetings',
                    data: { domain: 'character', char, change: copy },
                });
            });
        });
    }

    // 3. Persona creations & edits
    (personaChanges || []).forEach((raw, idx) => {
        const copy = JSON.parse(JSON.stringify(raw));
        if (copy.action === 'create') {
            items.push({
                id: `cs_persona_create_${idx}`,
                group: '👤 Personas',
                action: 'create',
                actionLabel: '+ Persona',
                title: `New Persona: ${copy.name}`,
                subtitle: `pos: ${copy.position ?? 'in_prompt'}`,
                preview: String(copy.description || '').slice(0, 150),
                selected: true,
                hasDiff: false,
                data: { domain: 'persona', kind: 'create', change: copy },
            });
        } else {
            const info = getPersona(copy.persona);
            const targetLabel = !info.error ? info.name : (copy.persona || 'Active Persona');
            (copy.ops || []).forEach((op, oi) => {
                const kind = String(op.op || op.action || 'edit').toLowerCase();
                const isNoteOp = ['add_scenario_note', 'edit_scenario_note', 'patch_scenario_note', 'delete_scenario_note', 'set_scenario_note_active', 'activate_scenario_note', 'deactivate_scenario_note'].includes(kind);
                const noteLabel = op.note || op.note_name || op.name || op.id || '';
                const actionLabel = kind === 'add_scenario_note' ? '+ Note'
                    : kind === 'edit_scenario_note' ? '✎ Note'
                    : kind === 'patch_scenario_note' ? '✂ Note'
                    : kind === 'delete_scenario_note' ? '✕ Note'
                    : (kind === 'set_scenario_note_active' || kind === 'activate_scenario_note' || kind === 'deactivate_scenario_note') ? '⚡ Toggle'
                    : kind.replace(/_/g, ' ');
                items.push({
                    id: `cs_persona_edit_${idx}_${oi}`,
                    group: `👤 Persona: ${targetLabel}`,
                    action: kind === 'add_scenario_note' ? 'create' : (kind === 'delete_scenario_note' ? 'delete' : 'edit'),
                    actionLabel,
                    title: isNoteOp && noteLabel ? `${kind.replace(/_/g, ' ')}: ${noteLabel}` : kind.replace(/_/g, ' '),
                    subtitle: resolvePersonaAvatarId(copy.persona) || 'active persona',
                    preview: String(op.description ?? op.value ?? op.name ?? op.note ?? '').slice(0, 140),
                    selected: true,
                    hasDiff: [
                        'set_description', 'overwrite', 'patch_description', 'replace', 'prepend_description', 'append_description',
                        'add_scenario_note', 'edit_scenario_note', 'patch_scenario_note', 'delete_scenario_note',
                    ].includes(kind),
                    data: { domain: 'persona', kind: 'edit', persona: copy.persona, op },
                });
            });
        }
    });

    if (!items.length) return null;

    const pendingIds = new Set(items.map(it => it.id));

    const syncPendingToMessage = () => {
        const session = getCurrentSession();
        const msg = session.messages.find(m => m.id === msgId);
        if (!msg) return;

        const remChar = [];
        const remLb = [];
        const remPersonaCreates = [];
        const remPersonaEdits = new Map();

        for (const it of items) {
            if (!pendingIds.has(it.id)) continue;
            if (it.data.domain === 'character') remChar.push(it.data.change);
            else if (it.data.domain === 'lorebook') remLb.push(it.data.change);
            else if (it.data.domain === 'persona') {
                if (it.data.kind === 'create') remPersonaCreates.push(it.data.change);
                else {
                    const key = it.data.persona || '__active__';
                    if (!remPersonaEdits.has(key)) remPersonaEdits.set(key, { action: 'edit', persona: it.data.persona, ops: [] });
                    remPersonaEdits.get(key).ops.push(it.data.op);
                }
            }
        }
        const remPersona = [...remPersonaCreates, ...remPersonaEdits.values()];

        let stripped = stripCharChangesBlock(stripLBChangesBlock(stripPersonaChangesBlock(msg.content)));
        const blocks = [];
        if (remLb.length) blocks.push(reconstructLBChangesBlock(remLb));
        if (remChar.length) blocks.push(reconstructCharChangesBlock(remChar));
        if (remPersona.length) blocks.push(reconstructPersonaChangesBlock(remPersona));
        msg.content = blocks.length ? `${stripped}\n\n${blocks.join('\n\n')}` : stripped;
        if (msg.swipes) msg.swipes[msg.swipeIndex || 0].content = msg.content;
        saveSessionsToMetadata();
    };

    const distinctGroups = new Set(items.map(i => i.group));

    const card = createGroupedProposalCard({
        cardClass: 'scp-changeset-proposal-card',
        msgId,
        iconHtml: I.layers,
        title: `Canon Changeset (${distinctGroups.size} target${distinctGroups.size === 1 ? '' : 's'})`,
        items,
        undoLabel: 'Undo All',
        onDiff: async (item) => {
            if (item.data.domain === 'character') {
                const { original, next } = _charDiff(item.data.change, item.data.char);
                openTextDiffModal(`Diff: ${item.title} (${item.data.char.name})`, original, next);
            } else if (item.data.domain === 'lorebook') {
                const { origEntry } = await resolveLBChangeTarget(item.data.change);
                if (!origEntry) {
                    toastr.warning('Could not find original lorebook entry to compare.', EXT_DISPLAY);
                    return;
                }
                openLBDiffModal(item.data.change, origEntry);
            } else if (item.data.domain === 'persona' && item.data.kind === 'edit') {
                const info = getPersona(item.data.persona);
                const op = item.data.op;
                const kind = String(op.op || op.action || '').toLowerCase();
                if (kind === 'add_scenario_note') {
                    openTextDiffModal(`New Scenario Note: "${op.name || 'Scenario Note'}"`, '', String(op.description ?? op.value ?? op.text ?? ''));
                    return;
                }
                if (kind === 'edit_scenario_note' || kind === 'patch_scenario_note' || kind === 'delete_scenario_note') {
                    const list = Array.isArray(info?.appendices) ? info.appendices : [];
                    const lookup = String(op.id || op.note || op.note_name || op.name || '').trim().toLowerCase();
                    const existing = list.find(n => String(n.id || '').toLowerCase() === lookup || String(n.name || '').toLowerCase() === lookup) || null;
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
                    for (const p of patches) next = applySearchReplaceToField(next, p.search || p.anchor || '', p.replace ?? '').result;
                }
                openTextDiffModal(`Diff: Persona "${info.name || 'Active'}"`, orig, next);
            }
        },
        onApply: async (selectedItems) => {
            const selLb = [];
            const selChar = [];
            const selPersona = [];
            const selPersonaEditMap = new Map();

            for (const it of selectedItems) {
                if (it.data.domain === 'lorebook') selLb.push(it.data.change);
                else if (it.data.domain === 'character') selChar.push(it.data.change);
                else if (it.data.domain === 'persona') {
                    if (it.data.kind === 'create') selPersona.push(it.data.change);
                    else {
                        const key = it.data.persona || '__active__';
                        if (!selPersonaEditMap.has(key)) selPersonaEditMap.set(key, { action: 'edit', persona: it.data.persona, ops: [] });
                        selPersonaEditMap.get(key).ops.push(it.data.op);
                    }
                }
            }
            selPersona.push(...selPersonaEditMap.values());

            const res = await applyUnifiedChangeset({
                charChanges: selChar,
                lbChanges: selLb,
                personaChanges: selPersona,
                label: 'Canon changeset',
            });

            // Auto-attach newly created lorebooks & edited non-active characters to session workspace
            for (const bn of (res.createdBooks || [])) {
                try { attachToWorkspace({ type: 'lorebook', id: bn, label: bn, mode: 'index' }); } catch (_) {}
            }
            for (const ch of (res.editedCharacters || [])) {
                try { attachToWorkspace({ type: 'character', id: ch.avatar, label: ch.name || ch.avatar, mode: 'index' }); } catch (_) {}
            }

            const appliedOut = [];
            const failedOut = [];

            const appliedCharOps = new Set(res.applied.character.map(x => x.op));
            const appliedPersonaOps = new Set(res.applied.persona.map(x => x.op || x.change));
            const appliedLbChanges = new Set(res.applied.lorebook.map(x => x.change));

            for (const it of selectedItems) {
                if (it.data.domain === 'character') {
                    if (appliedCharOps.has(it.data.change)) {
                        appliedOut.push({ item: it, summary: it.title });
                        pendingIds.delete(it.id);
                    } else {
                        const f = res.failed.character.find(x => x.op === it.data.change);
                        failedOut.push({ item: it, error: f?.error || 'Failed to apply' });
                    }
                } else if (it.data.domain === 'lorebook') {
                    const ok = appliedLbChanges.has(it.data.change)
                        || res.applied.lorebook.some(a => a.change.action === it.data.change.action && a.change.worldName === it.data.change.worldName && a.change.name === it.data.change.name);
                    if (ok) {
                        appliedOut.push({ item: it, summary: it.title });
                        pendingIds.delete(it.id);
                    } else {
                        const f = res.failed.lorebook.find(x => x.change === it.data.change || x.bookName === it.data.change.worldName);
                        failedOut.push({ item: it, error: f?.error || 'Failed to apply' });
                    }
                } else if (it.data.domain === 'persona') {
                    const keyObj = it.data.kind === 'create' ? it.data.change : it.data.op;
                    if (appliedPersonaOps.has(keyObj)) {
                        appliedOut.push({ item: it, summary: it.title });
                        pendingIds.delete(it.id);
                    } else {
                        const f = res.failed.persona.find(x => x.op === keyObj || x.change === keyObj);
                        failedOut.push({ item: it, error: f?.error || 'Failed to apply' });
                    }
                }
            }

            if (res.applied.lorebook.length) {
                recordStat(SM.lb, res.applied.lorebook.length);
                logLBHistoryChanges(res.applied.lorebook.map(a => a.change), 'Accepted', msgId);
            }
            if (res.applied.character.length) {
                const byChar = new Map();
                for (const { char, op } of res.applied.character) {
                    if (!byChar.has(char.avatar)) byChar.set(char.avatar, { char, ops: [] });
                    byChar.get(char.avatar).ops.push(op);
                }
                for (const { char, ops } of byChar.values()) {
                    logCharEditHistory(ops, 'Applied', msgId, char.name);
                }
            }
            if (res.applied.persona.length) {
                logPersonaEditHistory(res.applied.persona.map(p => p.change), 'Applied', msgId);
            }

            syncPendingToMessage();
            if (appliedOut.length) {
                toastr.success(`Applied ${appliedOut.length} canon change${appliedOut.length === 1 ? '' : 's'} across ${distinctGroups.size} target(s).`, EXT_DISPLAY);
            }

            return {
                applied: appliedOut,
                failed: failedOut,
                backupId: res.changesetId,
            };
        },
        onUndo: async (changesetId) => {
            const res = await undoUnifiedChangeset(changesetId);
            if (res.ok) {
                toastr.info('Reverted entire canon changeset atomically.', EXT_DISPLAY);
            } else {
                toastr.warning(`Partial undo: ${res.failedSteps.length} step(s) failed.`, EXT_DISPLAY);
            }
            return res.ok;
        },
        onDismiss: () => {
            pendingIds.clear();
            syncPendingToMessage();
        },
    });

    card.style.margin = '8px 0 0 0';
    const body = msgEl.querySelector('.scp-msg-body');
    if (body) body.insertBefore(card, body.querySelector('.scp-swipe-bar'));
    else msgEl.after(card);
    bringWindowToFront();
    return card;
}
