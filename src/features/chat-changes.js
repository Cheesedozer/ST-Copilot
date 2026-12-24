// What a proposed chat edit means: which messages it targets, what it does to their text,
// and whether it can be applied. Used by the engine that applies edits and the card that shows them.

import { applyBulkReplacement, applySearchReplaceToField } from '../utils/util-text.js';

/** Index given to an "add" that does not say where to go. */
export const END_OF_CHAT = 99999;

const SEVERAL = ['bulk_replace', 'regex', 'hide', 'unhide'];
const hasList = change => Array.isArray(change.msg_indices) && change.msg_indices.length > 0;
const anchorOf = patch => patch.search || patch.anchor || '';

/** The message indexes a change names, or null if it names none. They may be out of bounds. */
export function targetIndices(change) {
    if (hasList(change)) return [...change.msg_indices];
    // Only edits meant for several messages accept a range.
    if (SEVERAL.includes(change.action) && Array.isArray(change.msg_range)) {
        const [first, last] = change.msg_range;
        return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => first + i);
    }
    return typeof change.msg_index === 'number' ? [change.msg_index] : null;
}

function _regexOf(change) {
    const literal = (change.regex || '').match(/^\/([\s\S]+)\/([a-z]*)$/i);
    return literal ? new RegExp(literal[1], literal[2]) : new RegExp(change.regex, 'g');
}

/**
 * The text of a message after a change.
 * `missing` is the first anchor that was not found, or null. Throws on an invalid regex.
 */
export function editMessageText(change, content) {
    const value = change.content || '';
    switch (change.action) {
        case 'overwrite': return { text: value, missing: null };
        case 'prepend': return { text: value + content, missing: null };
        case 'append': return { text: content + value, missing: null };
        case 'regex': return { text: content.replace(_regexOf(change), change.replace || ''), missing: null };
        case 'replace': case 'bulk_replace': {
            const isBulk = change.action === 'bulk_replace';
            const replace = isBulk ? applyBulkReplacement : applySearchReplaceToField;
            let text = content;
            let missing = null;
            for (const patch of (isBulk ? change.replacements : change.patches) || []) {
                if (isBulk && !anchorOf(patch)) continue;
                const { result, matched } = replace(text, anchorOf(patch), patch.replace || '');
                if (matched) text = result;
                else missing ??= anchorOf(patch);
            }
            return { text, missing };
        }
        default: return { text: content, missing: null };
    }
}

const invalid = reason => ({ valid: false, reason });

export function validateChatChange(change, chat) {
    if (change.action === 'rename_chat') return change.name?.trim() ? { valid: true } : invalid('Chat name cannot be empty');
    if (change.action === 'add') {
        if (!['user', 'assistant', 'system'].includes(change.role)) return invalid('Invalid role');
        const fits = change.msg_index === END_OF_CHAT || (change.msg_index >= 0 && change.msg_index <= chat.length + 1);
        return fits ? { valid: true } : invalid('Index out of bounds');
    }

    const targets = targetIndices(change);
    if (!targets) return invalid(SEVERAL.includes(change.action) ? 'Target index or range not specified' : `Message not found (Index: ${change.msg_index ?? change.msg_id})`);
    const outside = targets.filter(i => !chat[i]);
    if (!targets.length || outside.length) return invalid(`Message not found (Index: ${outside.join(', ') || change.msg_range?.join('-')})`);

    const textOf = i => chat[i].mes || '';
    if (change.action === 'replace') {
        for (const i of targets) {
            const { missing } = editMessageText(change, textOf(i));
            if (missing !== null) return invalid(`ANCHOR not found in #${i}: "${missing.slice(0, 40)}..."`);
        }
    } else if (change.action === 'bulk_replace') {
        const matches = change.replacements?.length && targets.some(i => editMessageText(change, textOf(i)).missing === null);
        if (!matches) return invalid('Anchors not found in the specified messages');
    } else if (change.action === 'regex') {
        try {
            if (!targets.some(i => _regexOf(change).test(textOf(i)))) return invalid('Regex matched nothing in the specified messages');
        } catch (_) { return invalid('Invalid regex syntax'); }
    }
    return { valid: true };
}

/** Before and after text of every message a change affects. A single target is always listed. */
export function previewChatChange(change, chat) {
    const targets = (targetIndices(change) || []).filter(i => chat[i]);
    return targets.map(index => {
        const before = chat[index].mes || '';
        let after = before;
        try { after = editMessageText(change, before).text; } catch (_) { /* invalid regex changes nothing */ }
        return { index, before, after };
    }).filter(p => p.before !== p.after || targets.length === 1);
}

/** Re-aims waiting changes after a message was deleted. Edits to the deleted message itself become invalid. */
export function shiftAfterDelete(change, deleted) {
    const shift = i => i === deleted ? -1 : (i > deleted ? i - 1 : i);
    if (change.action === 'add') {
        if (change.msg_index > deleted && change.msg_index !== END_OF_CHAT) change.msg_index--;
        return;
    }
    if (hasList(change)) {
        const kept = change.msg_indices.map(shift).filter(i => i >= 0);
        change.msg_indices = kept.length ? kept : [-1];
    }
    if (Array.isArray(change.msg_range)) {
        const [first, last] = change.msg_range;
        change.msg_range = [first > deleted ? first - 1 : first, last >= deleted ? last - 1 : last];
    }
    if (typeof change.msg_index === 'number') change.msg_index = shift(change.msg_index);
}

export function describeTarget(change, chat) {
    if (change.action === 'rename_chat') return 'Current chat';
    if (change.action === 'add') return `Insert ${change.msg_index === END_OF_CHAT ? 'at the end' : `at #${change.msg_index}`} (${change.role})`;
    if (hasList(change)) return `msgs [${change.msg_indices.join(', ')}]`;
    if (SEVERAL.includes(change.action)) return change.msg_range ? `msgs [${change.msg_range[0]}–${change.msg_range[1]}]` : `msg #${change.msg_index}`;
    const msg = chat[change.msg_index];
    return msg ? `#${change.msg_index} ${msg.is_user ? '(user)' : '(assistant)'}` : `Index ${change.msg_index ?? change.msg_id}`;
}

export function describeChange(change) {
    const pair = (p, max) => `"${anchorOf(p).slice(0, max)}" → "${(p.replace || '').slice(0, max)}"`;
    if (change.action === 'rename_chat') return `New Name: ${change.name || ''}`;
    if (change.action === 'hide') return 'Exclude message(s) from AI prompt context.';
    if (change.action === 'unhide') return 'Include message(s) back into AI context.';
    if (change.action === 'regex') return `Regex: ${change.regex}\nReplace: ${change.replace || ''}`;
    if (change.action === 'bulk_replace' && change.replacements?.length) return change.replacements.map(r => pair(r, 40)).join('\n');
    if (change.action === 'replace' && change.patches?.length) {
        const target = hasList(change) ? ` (msgs ${change.msg_indices.join(', ')})` : '';
        return change.patches.map((p, i) => `Patch ${i + 1}${target}: ${pair(p, 60)}`).join('\n');
    }
    return change.content || '';
}
