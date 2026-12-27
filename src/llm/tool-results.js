// Stored tool results, and how they are shown to the model in later turns.

import { protectVerbatim } from '../features/feature-preset-engine.js';

// Long results are trimmed before being saved with the message.
const STORED_TOOL_RESULT_CHARS = 4000;
// Limits for results of earlier replies that are sent again. The newest replies are served first.
const HISTORY_RESULT_CHARS = 8000;
const HISTORY_TOTAL_CHARS = 32000;

export function _compactToolCallsForStorage(toolCalls) {
    return toolCalls.map(tc => {
        const copy = JSON.parse(JSON.stringify(tc));
        const s = typeof copy.result === 'string' ? copy.result : (copy.result === undefined ? '' : JSON.stringify(copy.result));
        if (s.length > STORED_TOOL_RESULT_CHARS) copy.result = `${s.slice(0, STORED_TOOL_RESULT_CHARS)}\n… (${(s.length - STORED_TOOL_RESULT_CHARS).toLocaleString()} more characters not saved)`;
        return copy;
    });
}

// Full (untruncated) results are kept in memory for recent messages, so follow-up questions and
// Continue give the model the exact tool outputs without re-running tools.
const _liveToolResultsByMsgId = new Map();
const MAX_CACHED_TOOL_MSGS = 15;
export function cacheFullToolCalls(msgId, toolCalls) {
    if (!msgId || !Array.isArray(toolCalls) || !toolCalls.length) return;
    _liveToolResultsByMsgId.delete(msgId);
    _liveToolResultsByMsgId.set(msgId, JSON.parse(JSON.stringify(toolCalls)));
    while (_liveToolResultsByMsgId.size > MAX_CACHED_TOOL_MSGS) {
        const oldest = _liveToolResultsByMsgId.keys().next().value;
        _liveToolResultsByMsgId.delete(oldest);
    }
}

/** The tool calls of a message, with full results where they are still in memory. */
export function getFullToolCalls(msg) {
    if (!Array.isArray(msg?.toolCalls)) return [];
    // Matched by call: the cache can belong to another swipe of the same message.
    const cached = _liveToolResultsByMsgId.get(msg.id) || [];
    return msg.toolCalls.map(tc => cached.find(c => c.id === tc.id) || tc);
}

const _resultText = result => typeof result === 'string' ? result : (JSON.stringify(result, null, 2) ?? '(no result: the call did not finish)');

const _toolResultXml = (tc, body) =>
    `<tool_result name="${tc.name}" status="${tc.status || 'done'}">\n${tc.name === 'read_preset' ? protectVerbatim(body) : body}\n</tool_result>`;

export const formatToolResults = toolCalls => toolCalls.map(tc => _toolResultXml(tc, _resultText(tc.result))).join('\n');

/**
 * Results of tool calls made in earlier replies, as text to send after each of those replies.
 * Without them the model sees its own calls and conclusions, but not what the tools returned.
 * @param {object[]} messages Session messages that are being sent
 * @returns {Map<object, string>}
 */
export function buildToolResultHistory(messages) {
    const history = new Map();
    let left = HISTORY_TOTAL_CHARS;
    for (const msg of [...messages].reverse()) {
        if (msg.role !== 'assistant') continue;
        const calls = getFullToolCalls(msg);
        if (!calls.length) continue;
        const results = calls.map(tc => {
            const text = _resultText(tc.result);
            const room = Math.min(HISTORY_RESULT_CHARS, left);
            const shown = text.slice(0, room);
            left -= shown.length;
            if (shown.length === text.length) return _toolResultXml(tc, text);
            const note = '(removed to save space; look it up again if you need it)';
            return _toolResultXml(tc, shown ? `${shown}\n… ${note}` : note);
        });
        history.set(msg, `<earlier_tool_results>\nResults of the tool calls in your message above, in order. They show how things were at that time.\n${results.join('\n')}\n</earlier_tool_results>`);
    }
    return history;
}
