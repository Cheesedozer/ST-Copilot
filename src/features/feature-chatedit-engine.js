import { EXT_DISPLAY, CHAT_EDIT_FORMAT_BLOCK, DEFAULT_CHAT_EDIT_DIRECTIVE } from '../constants.js';
import { getCurrentSession } from '../session.js';
import { _repairJSON } from '../utils/util-text.js';
import { editMessageText, END_OF_CHAT, targetIndices } from './chat-changes.js';

// Indices of the last `depth` messages; never negative when the chat is shorter than depth.
function _lastIndices(total, depth) {
    if (depth <= 0) return [];
    const start = Math.max(0, total - depth);
    return Array.from({ length: total - start }, (_, i) => start + i);
}

export function buildChatEditAIInstructions(settings) {
    if (!settings.chatEditAIEnabled) return '';
    const ctx = SillyTavern.getContext();
    const stMsgs = ctx.chat || [];
    const chatDisplayName = ctx.chatMetadata?.name || 'unknown';
    const depth = Math.max(0, parseInt(settings.contextDepth) || 0);
    let slice;
    try {
        const sess = getCurrentSession();
        const picked = sess.pickedChatIndices;
        if (picked && picked.length > 0) {
            slice = picked.filter(i => i >= 0 && i < stMsgs.length);
        } else {
            slice = _lastIndices(stMsgs.length, depth);
        }
    } catch(_) {
        slice = _lastIndices(stMsgs.length, depth);
    }
    const activeChatIds = slice.map(i => `#${i}`).join(', ') || 'none';
    const base = (settings.chatEditPrompt || DEFAULT_CHAT_EDIT_DIRECTIVE.trim())
        .replace('{{chat_edit_format}}', CHAT_EDIT_FORMAT_BLOCK)
        .replace('{{active_chat_ids}}', activeChatIds);
    const chatNameNote = `\nCurrent chat name: "${chatDisplayName}"`;
    return `<chat_messages_editing>\n${base}${chatNameNote}\n</chat_messages_editing>`;
}

export function parseChatChangesFromText(text) {
    let raw = null;
    const strict = text.match(/```chat-changes\s*([\s\S]*?)```/);
    if (strict) { raw = strict[1].trim(); }
    else {
        const open = text.match(/```chat-changes\s*([\s\S]*?)(?=```|$)/);
        if (open) raw = open[1].trim();
    }
    if (!raw) return null;
    try {
        const data = JSON.parse(raw);
        if (Array.isArray(data.changes)) return _sanitizeChatChanges(data.changes);
    } catch (_) {}
    try {
        const data = JSON.parse(_repairJSON(raw));
        if (Array.isArray(data.changes)) return _sanitizeChatChanges(data.changes);
    } catch (_) {}
    return null;
}

export function _sanitizeChatChanges(changes) {
    if (!Array.isArray(changes)) return null;
    const valid = [];
    for (const c of changes) {
        if (!c || typeof c !== 'object') continue;
        if (!['replace', 'overwrite', 'prepend', 'append', 'bulk_replace', 'regex', 'delete', 'add', 'hide', 'unhide', 'rename_chat'].includes(c.action)) continue;

        if (c.action === 'rename_chat') {
            if (!c.name?.trim()) continue;
            valid.push(c);
            continue;
        }

        if (c.msg_indices !== undefined) {
            if (typeof c.msg_indices === 'string') {
                c.msg_indices = c.msg_indices.split(',').map(s => parseInt(s.trim())).filter(n => !isNaN(n));
            }
            if (!Array.isArray(c.msg_indices) || !c.msg_indices.length) delete c.msg_indices;
            else c.msg_indices = [...new Set(c.msg_indices)].sort((a, b) => a - b);
        }

        if (c.action === 'add') {
            if (!c.role) c.role = 'assistant';
            if (c.msg_index === undefined) c.msg_index = END_OF_CHAT;
        } else if (c.action === 'bulk_replace' || c.action === 'hide' || c.action === 'unhide') {
            if (c.action === 'bulk_replace' && (!Array.isArray(c.replacements) || (!Array.isArray(c.msg_range) && !Array.isArray(c.msg_indices)))) continue;
            if (c.action === 'bulk_replace') {
                c.replacements = c.replacements.map(r => {
                    if (typeof r === 'object') {
                        r.search = r.search || r.anchor;
                        if (r.search !== undefined) return r;
                    }
                    return null;
                }).filter(Boolean);
            }
        } else {
            if (c.msg_index === undefined && c.msg_id === undefined && c.msg_range === undefined && !c.msg_indices) continue;
        }
        if (c.action === 'replace' && Array.isArray(c.patches)) {
            c.patches = c.patches.map(p => {
                if (typeof p === 'object') {
                    p.search = p.search || p.anchor;
                    if (p.search !== undefined) return p;
                }
                return null;
            }).filter(Boolean);
        }
        valid.push(c);
    }
    return valid.length ? valid : null;
}

export function stripChatChangesBlock(text) {
    return text.replace(/```chat-changes[\s\S]*?```/g, '').replace(/```chat-changes[\s\S]*/g, '').trim();
}

export function reconstructChatChangesBlock(pendingChanges) {
    if (!pendingChanges.length) return '';
    return '```chat-changes\n{"changes": ' + JSON.stringify(pendingChanges, null, 2) + '}\n```';
}

/** SillyBunny refuses to save a chat that lost messages unless told that this was intended. */
async function _saveChat(ctx, options = {}) {
    try { await ctx.saveChat?.(options); } catch (e) { console.warn('[ChatEdit] Save error:', e); }
}

function _refreshSTChatDOM(ctx) {
    try {
        if (ctx.event_types?.CHAT_CHANGED) ctx.eventSource?.emit(ctx.event_types.CHAT_CHANGED);
        ctx.printMessages?.();
    } catch (_) {}
}

const _warn = text => toastr.warning(`[ChatEdit] ${text}`, EXT_DISPLAY, { timeOut: 8000 });

async function _renameChat(ctx, change) {
    const name = change.name.trim();
    await ctx.executeSlashCommandsWithOptions?.(`/renamechat ${name}`);
    const { chatMetadata } = SillyTavern.getContext();
    if (chatMetadata) chatMetadata.name = name;
    return change;
}

async function _addMessage(ctx, change) {
    const isSystem = change.role === 'system';
    const isUser = change.role === 'user';
    const at = change.msg_index >= 0 ? Math.min(change.msg_index, ctx.chat.length) : ctx.chat.length;
    ctx.chat.splice(at, 0, {
        name: isSystem ? 'System' : (isUser ? (ctx.name1 || 'User') : (ctx.name2 || 'Character')),
        is_user: isUser,
        is_system: isSystem,
        send_date: Date.now(),
        mes: change.content || '',
        extra: {},
    });
    await _saveChat(ctx);
    return change;
}

async function _setHidden(ctx, change, messages) {
    for (const msg of messages) {
        const index = ctx.chat.indexOf(msg);
        await ctx.executeSlashCommandsWithOptions?.(`/${change.action} ${index}-${index}`);
    }
    return { ...change, affectedCount: messages.length };
}

async function _editMessages(ctx, change, messages) {
    let affected = 0;
    let failed = false;
    for (const msg of messages) {
        const index = ctx.chat.indexOf(msg);
        const { text, missing } = editMessageText(change, msg.mes || '');
        if (change.action === 'replace' && missing !== null) {
            _warn(`ANCHOR not found in #${index}: "${missing.slice(0, 60)}"`);
            failed = true;
            continue;
        }
        if (text === (msg.mes || '')) continue;
        msg.mes = text;
        affected++;
        await _saveChat(ctx);
        if (ctx.event_types?.MESSAGE_UPDATED) ctx.eventSource?.emit(ctx.event_types.MESSAGE_UPDATED, index);
    }
    if (failed) return null;
    return ['bulk_replace', 'regex'].includes(change.action) ? { ...change, affectedCount: affected } : change;
}

/**
 * Applies the changes to the main chat.
 * Indexes refer to the chat as it was before any of them, so messages are looked up first and
 * deletes run last.
 * @returns {Promise<{ applied: object[], deleted: number[] }>} the changes that took effect, and
 *   the indexes of deleted messages, highest first
 */
export async function applyChatChanges(changes) {
    const ctx = SillyTavern.getContext();
    if (!ctx.chat) { toastr.error('[ChatEdit] No active chat.', EXT_DISPLAY); return { applied: [], deleted: [] }; }
    const before = [...ctx.chat];
    const applied = [];
    const toDelete = new Set();

    for (const change of changes) {
        try {
            if (change.action === 'rename_chat') { applied.push(await _renameChat(ctx, change)); continue; }
            if (change.action === 'add') { applied.push(await _addMessage(ctx, change)); continue; }

            const targets = targetIndices(change) || [];
            const found = targets.filter(i => before[i]);
            if (found.length < targets.length || !targets.length) {
                _warn(`Message not found: ${targets.filter(i => !before[i]).join(', ') || (change.msg_index ?? change.msg_id ?? 'no index given')}`);
            }
            if (!found.length) continue;

            const messages = found.map(i => before[i]);
            if (change.action === 'delete') {
                found.forEach(i => toDelete.add(i));
                applied.push(change);
                continue;
            }
            const isVisibility = change.action === 'hide' || change.action === 'unhide';
            const done = await (isVisibility ? _setHidden : _editMessages)(ctx, change, messages);
            if (done) applied.push(done);
        } catch (e) {
            console.error('[ST-Copilot] Chat edit failed:', e);
            toastr.error(`[ChatEdit] Failed on change: ${e.message}`, EXT_DISPLAY, { timeOut: 10000 });
        }
    }

    const deleted = [...toDelete].sort((a, b) => b - a);
    for (const i of deleted) ctx.chat.splice(ctx.chat.indexOf(before[i]), 1);
    if (deleted.length) await _saveChat(ctx, { allowShrink: true });

    if (applied.length) {
        setTimeout(() => _refreshSTChatDOM(ctx), 100);
        toastr.success(`[ChatEdit] ${applied.length} change(s) applied.`, EXT_DISPLAY);
    }
    return { applied, deleted };
}
