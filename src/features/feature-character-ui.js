import { EXT_DISPLAY, I } from '../constants.js';
import { getSettings, saveSettings, getCurrentSession, addMessage, saveSessionsToMetadata } from '../session.js';
import { escHtml } from '../utils/util-dom.js';
import { bringWindowToFront } from '../ui/ui-window.js';
import { applySearchReplaceToField } from '../utils/util-text.js';
import {
    getCharFieldValue, stripCharCreationBlock, stripCharChangesBlock,
    createCharacterAPI, groupChangesByCharacter, applyCardOpsEngine, undoCardEdit,
} from './feature-character-engine.js';
import { openTextDiffModal } from '../utils/util-diff.js';
import { createGroupedProposalCard } from '../ui/proposal-card.js';

import { addHistoryToSwipe, _renderMsgBodyContent } from '../ui/ui-chat.js';
import { appendLBHistoryEl } from './feature-lorebook-ui.js';

export function buildAltGreetingsPicker(container, isOverride = false) {
    if (!container) return;
    container.innerHTML = '';
    
    const s = getSettings();
    if (!s.charEditFields) s.charEditFields = {};
    if (Array.isArray(s.altGreetingIndices)) s.altGreetingIndices = {};
    if (!s.altGreetingIndices) s.altGreetingIndices = {};
    
    const ctx = SillyTavern.getContext();
    const char = ctx.characters?.[ctx.characterId];
    const charId = char?.avatar || 'unknown';
    const greetings = char?.data?.alternate_greetings || [];

    let isEnabled = false;
    if (isOverride) {
        const sess = getCurrentSession();
        if (sess && sess.overrides && sess.overrides.charField_alternate_greetings !== undefined) {
            isEnabled = sess.overrides.charField_alternate_greetings;
        } else {
            isEnabled = !!s.charEditFields.alternate_greetings;
        }
    } else {
        isEnabled = !!s.charEditFields.alternate_greetings;
    }

    if (!isEnabled) { container.style.display = 'none'; return; }

    if (!greetings.length) {
        container.innerHTML = '<div style="font-size:11px;color:var(--scp-text-muted);font-style:italic;padding:4px">No alternate greetings found for current character.</div>';
        container.style.display = '';
        return;
    }

    let targetArray = [];
    if (isOverride) {
        const sess = getCurrentSession();
        if (sess?.overrides?.altGreetingIndices && sess.overrides.altGreetingIndices[charId]) {
            targetArray = sess.overrides.altGreetingIndices[charId];
        } else {
            targetArray = s.altGreetingIndices[charId] || [];
        }
    } else {
        targetArray = s.altGreetingIndices[charId] || [];
    }

    const label = document.createElement('div');
    label.style.cssText = 'font-size:10px;text-transform:uppercase;letter-spacing:.05em;color:var(--scp-text-muted,#72728a);margin-bottom:5px';
    label.textContent = 'Which greetings to include:';
    container.appendChild(label);

    const wrap = document.createElement('div');
    wrap.style.cssText = 'display:flex;flex-direction:column;gap:3px;max-height:120px;overflow-y:auto;padding:4px;background:rgba(0,0,0,.15);border-radius:6px;border:1px solid rgba(255,255,255,.06)';

    const allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.style.cssText = 'font-size:10px;cursor:pointer;background:none;border:1px solid rgba(255,255,255,.1);border-radius:4px;color:var(--scp-text-muted,#888);padding:2px 8px;align-self:flex-start;margin-bottom:3px;font-family:inherit';
    allBtn.textContent = targetArray.length === greetings.length ? 'Deselect All' : 'Select All';
    
    allBtn.addEventListener('click', () => {
        const isAll = targetArray.length === greetings.length;
        const newArray = isAll ? [] : greetings.map((_, i) => i);
        if (isOverride) {
            const sess = getCurrentSession();
            if (!sess.overrides) sess.overrides = {};
            if (!sess.overrides.altGreetingIndices) sess.overrides.altGreetingIndices = {};
            sess.overrides.altGreetingIndices[charId] = newArray;
        } else {
            getSettings().altGreetingIndices[charId] = newArray;
        }
        saveSettings(); buildAltGreetingsPicker(container, isOverride);
    });
    wrap.appendChild(allBtn);

    greetings.forEach((greeting, idx) => {
        const isSelected = targetArray.includes(idx);
        const row = document.createElement('label');
        row.style.cssText = 'display:flex;align-items:flex-start;gap:6px;cursor:pointer;padding:3px 4px;border-radius:4px;transition:background .12s';
        
        const cb = document.createElement('input');
        cb.type = 'checkbox'; cb.checked = isSelected; cb.style.cssText = 'flex-shrink:0;margin-top:2px;accent-color:var(--scp-accent,#7c6dfa)';
        cb.addEventListener('change', () => {
            let currentArr = [...targetArray];
            if (cb.checked) { if (!currentArr.includes(idx)) currentArr.push(idx); }
            else currentArr = currentArr.filter(i => i !== idx);
            currentArr.sort((a, b) => a - b);
            
            if (isOverride) {
                const sess = getCurrentSession();
                if (!sess.overrides) sess.overrides = {};
                if (!sess.overrides.altGreetingIndices) sess.overrides.altGreetingIndices = {};
                sess.overrides.altGreetingIndices[charId] = currentArr;
            } else {
                getSettings().altGreetingIndices[charId] = currentArr;
            }
            
            saveSettings();
            allBtn.textContent = currentArr.length === greetings.length ? 'Deselect All' : 'Select All';
            targetArray = currentArr;
        });

        const text = document.createElement('span');
        text.style.cssText = 'font-size:11px;color:var(--scp-text,#e2e2e6);line-height:1.4;overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical';
        text.textContent = `#${idx + 1}: ${(greeting || '').slice(0, 80)}${greeting?.length > 80 ? '…' : ''}`;

        row.appendChild(cb); row.appendChild(text); wrap.appendChild(row);
    });
    container.appendChild(wrap); container.style.display = '';
}

export function refreshAltGreetingsPickers() {
    buildAltGreetingsPicker(document.getElementById('scp-ce-alt-greetings-picker'), false);
    buildAltGreetingsPicker(document.getElementById('scp-sp-ce-alt-greetings-picker'), false);
    buildAltGreetingsPicker(document.getElementById('scp-sp-ov-ce-alt-greetings-picker'), true);
}

export async function applyCharChangesDetailed(changes, char, afterMsgId = null) {
    if (!char) {
        toastr.error('[CharEdit] No active character.', EXT_DISPLAY);
        return { applied: [], failed: changes.map(op => ({ op, error: 'No active character' })), backupId: null };
    }
    const res = await applyCardOpsEngine(char, changes);
    if (res.applied.length > 0) {
        logCharEditHistory(res.applied, 'Applied', afterMsgId, char.name);
        toastr.success(`[CharEdit] ${res.applied.length} change(s) applied to ${char.name}.`, EXT_DISPLAY);
    }
    if (res.failed.length > 0) {
        for (const f of res.failed.slice(0, 3)) {
            toastr.warning(`[CharEdit] ${f.error}`, EXT_DISPLAY, { timeOut: 8000 });
        }
        toastr.warning(`[CharEdit] ${res.failed.length} change(s) failed and were kept as pending.`, EXT_DISPLAY, { timeOut: 8000 });
    }
    return res;
}

// Returns the changes that failed, so callers can keep them pending.
export async function applyCharChanges(changes, char, afterMsgId = null) {
    const res = await applyCharChangesDetailed(changes, char, afterMsgId);
    return res.failed.map(f => f.op);
}

const CHAR_FIELD_LABELS = {
    name: 'Name',
    tags: 'Tags',
    description: 'Description',
    personality: 'Personality',
    scenario: 'Scenario',
    first_mes: 'First Message',
    mes_example: 'Example Dialogue',
    authors_note: "Author's Note",
    user_persona: 'User Persona',
    alternate_greetings: 'Alternate Greetings',
    system_prompt: 'Main Prompt Override',
    post_history_instructions: 'Post-History Instructions',
    creator_notes: 'Creator Notes',
    creator: 'Creator',
    character_version: 'Version',
    depth_prompt: 'Depth Prompt',
};

function _getCharFieldLabel(f) {
    if (CHAR_FIELD_LABELS[f]) return CHAR_FIELD_LABELS[f];
    if (f && f.startsWith('evolutia_char:')) return `Aspect (Char): ${f.split('evolutia_char:')[1]}`;
    if (f && f.startsWith('evolutia_user:')) return `Aspect (User): ${f.split('evolutia_user:')[1]}`;
    return f || '?';
}

export function logCharEditHistory(changes, statusStr, afterMsgId = null, charName = null) {
    if (!changes?.length) return;
    try {
        const session = getCurrentSession();
        const icon = statusStr === 'Applied' ? '✓' : (statusStr === 'Rejected' ? '✕' : '·');
        const actionText = statusStr === 'Applied' ? 'ACCEPTED' : (statusStr === 'Rejected' ? 'REJECTED' : 'DISMISSED (ignored)');

        const newLines = changes.map(c => {
            const patches = c.patches ? ` (${c.patches.length} patch${c.patches.length !== 1 ? 'es' : ''})` : '';
            return `${icon} **${actionText}**: \`${escHtml(_getCharFieldLabel(c.field))}\` — ${escHtml(c.action || '?')}${c.index ? ` #${c.index}` : ''}${patches}`;
        });

        if (afterMsgId && addHistoryToSwipe(afterMsgId, newLines, charName)) return;

        const histText = `**System Notification** — Character card edits${charName ? ` for **${escHtml(charName)}**` : ''}:\n${newLines.join('\n')}`;
        const msg = addMessage(session, 'system', histText, { isCharEditHistory: true, isLBHistory: true, appliedLines: [...newLines], _charName: charName || null });
        appendLBHistoryEl(msg);
    } catch (_) {}
}

export function logCharCreationHistory(creationData, statusStr, afterMsgId = null) {
    try {
        const session = getCurrentSession();
        const icon = statusStr === 'Applied' ? '✓' : (statusStr === 'Rejected' ? '✕' : '·');
        const actionText = statusStr === 'Applied' ? 'ACCEPTED' : (statusStr === 'Rejected' ? 'REJECTED' : 'DISMISSED (ignored)');
        const newLines = [`${icon} **${actionText}**: Character Creation Proposal for "${escHtml(creationData.name || creationData.name_suggestion || 'New Character')}"`];

        if (afterMsgId && addHistoryToSwipe(afterMsgId, newLines)) return;

        const histText = `**System Notification** — Character card edits:\n${newLines.join('\n')}`;
        const msg = addMessage(session, 'system', histText, { isCharEditHistory: true, isLBHistory: true, appliedLines: [...newLines] });
        appendLBHistoryEl(msg);
    } catch (_) {}
}

function _changeToStructuredOp(c) {
    const base = c.char ? { char: c.char } : {};
    if (c.field === 'alternate_greetings') {
        if (c.action === 'append' || c.action === 'add_greeting') return { ...base, op: 'add_greeting', text: c.value ?? '' };
        if (c.action === 'overwrite' || c.action === 'replace_greeting') return { ...base, op: 'replace_greeting', index: c.index || 1, text: c.value ?? '' };
        if (c.action === 'replace' || c.action === 'patch_greeting') return { ...base, op: 'patch_greeting', index: c.index || 1, patches: (c.patches || []).map(p => ({ anchor: p.search || p.anchor, replace: p.replace ?? '' })) };
        if (c.action === 'remove_greeting') return { ...base, op: 'remove_greeting', index: c.index };
        if (c.action === 'reorder_greetings') return { ...base, op: 'reorder_greetings', order: c.order };
    }
    if (c.field === 'tags' && ['add_tags', 'remove_tags', 'set_tags'].includes(c.action)) {
        return { ...base, op: c.action, tags: c.tags || [] };
    }
    if (c.action === 'rename_character') return { ...base, op: 'rename_character', name: c.value ?? '' };
    if (c.action === 'replace') return { ...base, op: 'patch_field', field: c.field, ...(c.index ? { index: c.index } : {}), patches: (c.patches || []).map(p => ({ anchor: p.search || p.anchor, replace: p.replace ?? '' })) };
    if (c.action === 'prepend') return { ...base, op: 'prepend_field', field: c.field, ...(c.index ? { index: c.index } : {}), value: c.value ?? '' };
    if (c.action === 'append_text') return { ...base, op: 'append_field', field: c.field, ...(c.index ? { index: c.index } : {}), value: c.value ?? '' };
    return { ...base, op: 'set_field', field: c.field, ...(c.index ? { index: c.index } : {}), value: c.value ?? '' };
}

export function reconstructCharChangesBlock(pendingChanges) {
    if (!pendingChanges.length) return '';
    const ops = pendingChanges.map(_changeToStructuredOp);
    return '```character-changes\n' + JSON.stringify({ ops }, null, 2) + '\n```';
}

export function renderCharCreationCard(creationData, msgEl) {
    document.querySelector(`.scp-char-creation-card[data-for="${msgEl.dataset.id}"]`)?.remove();

    const editableData = {
        name: creationData.name || creationData.name_suggestion || '',
        description: creationData.description || '',
        personality: creationData.personality || '',
        scenario: creationData.scenario || '',
        first_mes: creationData.first_mes || '',
        mes_example: creationData.mes_example || '',
        tags: Array.isArray(creationData.tags) ? creationData.tags.join(', ') : (creationData.tags || ''),
        alternate_greetings: Array.isArray(creationData.alternate_greetings) ? [...creationData.alternate_greetings] : [],
        system_prompt: creationData.system_prompt || '',
        post_history_instructions: creationData.post_history_instructions || '',
        creator_notes: creationData.creator_notes || '',
        creator: creationData.creator || '',
        character_version: creationData.character_version || '',
    };

    const FIELDS = [
        { key: 'name',        label: 'Name',            multiline: false },
        { key: 'tags',        label: 'Tags',             multiline: false, hint: 'comma-separated' },
        { key: 'description', label: 'Description',      multiline: true, rows: 4 },
        { key: 'personality', label: 'Personality',      multiline: true, rows: 3 },
        { key: 'scenario',    label: 'Scenario',         multiline: true, rows: 3 },
        { key: 'first_mes',   label: 'First Message',    multiline: true, rows: 3 },
        { key: 'mes_example', label: 'Example Dialogue', multiline: true, rows: 3 },
        { key: 'system_prompt', label: 'System Prompt Override', multiline: true, rows: 2 },
        { key: 'post_history_instructions', label: 'Post-History Instructions', multiline: true, rows: 2 },
        { key: 'creator_notes', label: 'Creator Notes',  multiline: true, rows: 2, hint: 'not sent to the roleplay AI' },
        { key: 'creator',     label: 'Creator',          multiline: false },
        { key: 'character_version', label: 'Version',    multiline: false },
    ];

    const card = document.createElement('div');
    card.className = 'scp-lb-proposal-card scp-char-creation-card';
    card.dataset.for = msgEl.dataset.id;

    const stripAndRemove = () => {
        const session = getCurrentSession();
        const msg = session.messages.find(m => m.id === card.dataset.for);
        if (msg) {
            msg.content = stripCharCreationBlock(msg.content);
            if (msg.swipes) msg.swipes[msg.swipeIndex || 0].content = msg.content;
            saveSessionsToMetadata();
        }
        card.remove();
    };

    const header = document.createElement('div');
    header.className = 'scp-lb-proposal-header';
    const headerLeft = document.createElement('div');
    headerLeft.style.cssText = 'display:flex;align-items:center;gap:8px;flex:1;min-width:0';
    headerLeft.innerHTML = `<span class="scp-lb-proposal-icon" style="color:var(--scp-success);display:flex"><i class="fa-solid fa-user-plus"></i></span><span class="scp-lb-proposal-title">New Character Proposal</span>`;
    const dismissBtn = document.createElement('button');
    dismissBtn.className = 'scp-lb-proposal-dismiss'; dismissBtn.innerHTML = I.x; dismissBtn.title = 'Dismiss';
    dismissBtn.addEventListener('click', () => {
        logCharCreationHistory(editableData, 'Dismissed', card.dataset.for);
        stripAndRemove();
    });
    header.appendChild(headerLeft); header.appendChild(dismissBtn);
    card.appendChild(header);

    const hint = document.createElement('div');
    hint.style.cssText = 'font-size:11px;color:var(--scp-text-muted);padding:6px 2px 4px;font-style:italic';
    hint.textContent = 'Review and edit the proposed V2 character card. Name is required.';
    card.appendChild(hint);

    const fieldsWrap = document.createElement('div');
    fieldsWrap.style.cssText = 'display:flex;flex-direction:column;gap:8px;margin-top:4px';
    const inputs = {};
    for (const f of FIELDS) {
        // Hide optional empty advanced fields unless populated or core
        const isOptionalAdv = ['system_prompt', 'post_history_instructions', 'creator', 'character_version'].includes(f.key);
        if (isOptionalAdv && !editableData[f.key]) continue;

        const row = document.createElement('div');
        row.className = 'scp-lb-pe-row';
        const lbl = document.createElement('label');
        lbl.className = 'scp-lb-pe-label';
        lbl.textContent = f.label + (f.key === 'name' ? ' *' : '');
        let inp;
        if (f.multiline) {
            inp = document.createElement('textarea');
            inp.rows = f.rows || 3;
            inp.className = 'scp-lb-pe-textarea';
            inp.style.minHeight = `${(f.rows || 3) * 20}px`;
        } else {
            inp = document.createElement('input');
            inp.type = 'text';
            inp.className = 'scp-lb-pe-input';
        }
        inp.value = editableData[f.key];
        inp.addEventListener('input', () => { editableData[f.key] = inp.value; });
        inputs[f.key] = inp;
        row.appendChild(lbl); row.appendChild(inp);
        fieldsWrap.appendChild(row);
    }

    if (editableData.alternate_greetings.length) {
        const agRow = document.createElement('div');
        agRow.className = 'scp-lb-pe-row';
        const lbl = document.createElement('label');
        lbl.className = 'scp-lb-pe-label';
        lbl.textContent = `Alternate Greetings (${editableData.alternate_greetings.length})`;
        const agList = document.createElement('div');
        agList.style.cssText = 'display:flex;flex-direction:column;gap:6px;width:100%';
        editableData.alternate_greetings.forEach((g, idx) => {
            const ta = document.createElement('textarea');
            ta.rows = 2;
            ta.className = 'scp-lb-pe-textarea';
            ta.value = g;
            ta.placeholder = `Alternate greeting #${idx + 1}`;
            ta.addEventListener('input', () => { editableData.alternate_greetings[idx] = ta.value; });
            agList.appendChild(ta);
        });
        agRow.append(lbl, agList);
        fieldsWrap.appendChild(agRow);
    }

    card.appendChild(fieldsWrap);

    const footer = document.createElement('div');
    footer.className = 'scp-lb-proposal-footer';
    footer.style.marginTop = '10px';

    const createBtn = document.createElement('button');
    createBtn.className = 'scp-lb-proposal-apply';
    createBtn.innerHTML = '<i class="fa-solid fa-user-plus"></i> Create Character';

    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'scp-lb-proposal-reject';
    cancelBtn.textContent = 'Cancel';

    createBtn.addEventListener('click', async () => {
        if (!editableData.name?.trim()) {
            toastr.warning('Character name is required.', EXT_DISPLAY);
            inputs.name?.focus();
            return;
        }
        createBtn.disabled = true;
        createBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Creating…';
        try {
            await createCharacterAPI(editableData);
            // Strip block ONLY after character creation succeeds so failures never lose the draft.
            logCharCreationHistory(editableData, 'Applied', card.dataset.for);
            toastr.success(`Character "${escHtml(editableData.name)}" created!`, EXT_DISPLAY);
            stripAndRemove();
        } catch (e) {
            console.error('[ST-Copilot-Debug] Character creation UI error:', e);
            toastr.error(`Failed: ${e.message}`, EXT_DISPLAY, { timeOut: 10000 });
            createBtn.disabled = false;
            createBtn.innerHTML = '<i class="fa-solid fa-user-plus"></i> Create Character';
        }
    });
    cancelBtn.addEventListener('click', () => {
        logCharCreationHistory(editableData, 'Rejected', card.dataset.for);
        stripAndRemove();
    });

    footer.appendChild(createBtn); footer.appendChild(cancelBtn);
    card.appendChild(footer);
    card.style.margin = '8px 0 0 0';
    const bodyEl = msgEl.querySelector('.scp-msg-body');
    if (bodyEl) bodyEl.insertBefore(card, bodyEl.querySelector('.scp-swipe-bar'));
    else msgEl.after(card);
    bringWindowToFront();
}

function _syncAllCharCardsToMessage(msgId) {
    const session = getCurrentSession();
    const msg = session.messages.find(m => m.id === msgId);
    if (!msg) return;
    const cards = [...document.querySelectorAll(`.scp-char-proposal-card[data-for="${msgId}"]`)];
    const pendingAll = [];
    for (const c of cards) {
        if (typeof c._getPendingChanges === 'function') {
            pendingAll.push(...c._getPendingChanges());
        }
    }
    const stripped = stripCharChangesBlock(msg.content);
    msg.content = pendingAll.length ? stripped + '\n\n' + reconstructCharChangesBlock(pendingAll) : stripped;
    if (msg.swipes) msg.swipes[msg.swipeIndex || 0].content = msg.content;
    saveSessionsToMetadata();
}

function _computeCharChangePreview(c, char) {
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

function _computeCharDiff(c, char) {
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

function _buildCharProposalCardForCharacter(changes, msgEl, char) {
    const msgId = msgEl.dataset.id;
    const actionBadges = {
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

    const items = changes.map((raw, idx) => {
        const c = JSON.parse(JSON.stringify(raw));
        c.char = char.name;
        const label = _getCharFieldLabel(c.field) + (c.index ? ` #${c.index}` : '');
        return {
            id: `char_${char.avatar}_${idx}`,
            action: c.action || 'edit',
            actionLabel: actionBadges[c.action] || (c.action || 'edit'),
            title: label,
            subtitle: c.patches?.length ? `${c.patches.length} patch(es)` : '',
            preview: _computeCharChangePreview(c, char),
            selected: true,
            hasDiff: c.action !== 'reorder_greetings',
            data: c,
        };
    });

    const pendingIds = new Set(items.map(it => it.id));

    const card = createGroupedProposalCard({
        cardClass: 'scp-char-proposal-card',
        msgId,
        iconHtml: '<i class="fa-solid fa-user-pen"></i>',
        title: `Proposed Card Edits: ${char.name}`,
        items,
        onDiff: (item) => {
            const { original, next } = _computeCharDiff(item.data, char);
            openTextDiffModal(`Diff: ${item.title} (${char.name})`, original, next);
        },
        renderEditPanel: (item, container) => {
            const c = item.data;
            const mkRow = (lblText, el) => {
                const row = document.createElement('div');
                row.className = 'scp-lb-pe-row';
                const lbl = document.createElement('label');
                lbl.className = 'scp-lb-pe-label';
                lbl.textContent = lblText;
                row.append(lbl, el);
                return row;
            };
            if (c.action === 'remove_greeting' || c.action === 'reorder_greetings') {
                container.textContent = _computeCharChangePreview(c, char);
                return;
            }
            if (['add_tags', 'remove_tags', 'set_tags'].includes(c.action)) {
                const inp = document.createElement('input');
                inp.type = 'text';
                inp.className = 'scp-lb-pe-input';
                inp.value = (c.tags || []).join(', ');
                inp.addEventListener('input', () => {
                    c.tags = inp.value.split(',').map(s => s.trim()).filter(Boolean);
                });
                container.appendChild(mkRow('Tags', inp));
                return;
            }
            if (c.action === 'replace' || c.action === 'patch_greeting') {
                (c.patches || []).forEach((p, pi) => {
                    const sTa = document.createElement('textarea');
                    sTa.className = 'scp-lb-pe-textarea'; sTa.rows = 2; sTa.value = p.search || '';
                    sTa.addEventListener('input', () => { p.search = sTa.value; });
                    const rTa = document.createElement('textarea');
                    rTa.className = 'scp-lb-pe-textarea'; rTa.rows = 3; rTa.value = p.replace || '';
                    rTa.addEventListener('input', () => { p.replace = rTa.value; });
                    container.appendChild(mkRow(`Anchor ${pi + 1}`, sTa));
                    container.appendChild(mkRow(`Replace ${pi + 1}`, rTa));
                });
                return;
            }
            const ta = document.createElement('textarea');
            ta.className = 'scp-lb-pe-textarea';
            ta.rows = 5;
            ta.value = String(c.value ?? '');
            ta.addEventListener('input', () => { c.value = ta.value; });
            container.appendChild(mkRow('Value', ta));
        },
        onApply: async (selectedItems) => {
            const ops = selectedItems.map(it => it.data);
            const res = await applyCharChangesDetailed(ops, char, msgId);
            const appliedSet = new Set(res.applied);
            const appliedOut = [];
            const failedOut = [];
            for (const it of selectedItems) {
                if (appliedSet.has(it.data)) {
                    appliedOut.push({ item: it, summary: it.title });
                    pendingIds.delete(it.id);
                } else {
                    const fRec = res.failed.find(f => f.op === it.data);
                    failedOut.push({ item: it, error: fRec?.error || 'Failed to apply' });
                }
            }
            _syncAllCharCardsToMessage(msgId);
            return {
                applied: appliedOut,
                failed: failedOut,
                backupId: res.backupId,
            };
        },
        onUndo: async (backupId) => {
            const ok = await undoCardEdit(char, backupId);
            if (ok) toastr.info(`[CharEdit] Restored "${escHtml(char.name)}" from pre-edit backup.`, EXT_DISPLAY);
            return ok;
        },
        onDismiss: () => {
            const dismissed = items.filter(it => pendingIds.has(it.id)).map(it => it.data);
            if (dismissed.length) logCharEditHistory(dismissed, 'Dismissed', msgId, char.name);
            pendingIds.clear();
            _syncAllCharCardsToMessage(msgId);
        },
    });

    card._getPendingChanges = () => items.filter(it => pendingIds.has(it.id)).map(it => ({ ...it.data, char: char.name }));
    card.style.margin = '8px 0 0 0';
    return card;
}

export function renderCharProposalCard(changes, msgEl) {
    if (!changes?.length) return;
    const msgId = msgEl.dataset.id;
    document.querySelectorAll(`.scp-char-proposal-card[data-for="${msgId}"]`).forEach(c => c.remove());

    const groups = groupChangesByCharacter(changes);
    if (!groups.length) return;

    const body = msgEl.querySelector('.scp-msg-body');
    const swipeBar = body?.querySelector('.scp-swipe-bar');

    groups.forEach(({ char, changes: charChanges }) => {
        const card = _buildCharProposalCardForCharacter(charChanges, msgEl, char);
        if (body) body.insertBefore(card, swipeBar);
        else msgEl.after(card);
    });
    bringWindowToFront();
}