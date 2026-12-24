// Runs the tool calls in a reply, and builds the request that continues a cut-off reply.

import { state } from '../state.js';
import { _dbgAdd } from '../utils/util-debug.js';
import { formatReasoningLabel } from '../utils/util-reasoning.js';
import { stripMemoryBlock } from '../features/feature-memory.js';
import { parseToolCallsLenient, mentionsToolCall, executeTool, getEnabledTools, stripToolCallsFromText } from '../features/feature-tools-engine.js';
import { protectVerbatim } from '../features/feature-preset-engine.js';
import { executeAskUser } from '../features/feature-tools-ui.js';

import { callGenerate } from './client.js';
import { renderLiveReply } from '../ui/live-reply.js';

// Tool results are only shown in the UI after the turn (they are not resent to the model), so
// long ones are trimmed before being saved with the message.
const STORED_TOOL_RESULT_CHARS = 4000;
export function _compactToolCallsForStorage(toolCalls) {
    return toolCalls.map(tc => {
        const copy = JSON.parse(JSON.stringify(tc));
        const s = typeof copy.result === 'string' ? copy.result : (copy.result === undefined ? '' : JSON.stringify(copy.result));
        if (s.length > STORED_TOOL_RESULT_CHARS) copy.result = `${s.slice(0, STORED_TOOL_RESULT_CHARS)}\n… (${(s.length - STORED_TOOL_RESULT_CHARS).toLocaleString()} more characters not saved)`;
        return copy;
    });
}

// Keep full (untruncated) tool call results in memory for recent messages so clicking Continue
// after a mid-thinking cutoff hands the model the exact tool outputs without re-running tools.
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
export function getFullToolCalls(msg) {
    if (!msg) return [];
    if (msg.id && _liveToolResultsByMsgId.has(msg.id)) {
        return _liveToolResultsByMsgId.get(msg.id);
    }
    return Array.isArray(msg.toolCalls) ? msg.toolCalls : [];
}

// Calls to run for one round: from the reply text, or, if the text has none, from the thinking
// (e.g. a reasoning template that captured an unclosed <think> holding the call).
function _toolCallsForRound(text, reasoning) {
    const fromText = parseToolCallsLenient(text || '');
    if (fromText.length) return { calls: fromText, fromReasoning: false };
    const fromReasoning = parseToolCallsLenient(reasoning || '');
    if (fromReasoning.length) _dbgAdd('TOOL_CALL_FROM_REASONING', { names: fromReasoning.map(c => c.name) });
    return { calls: fromReasoning, fromReasoning: fromReasoning.length > 0 };
}

// Runs tool calls from a reply and feeds the results back, up to the configured number of
// rounds. Shared by normal sends, continuations, and regenerated swipes. Returns the combined result.
export async function runToolRounds({
    session, settings, firstResult, excludeMsgId, msgEl, contentEl,
    reasoningBlockEl = null, reasoningSummaryEl = null, reasoningContentEl = null,
    liveRender, warnIfEmpty = () => {}, onRoundStart = () => {},
    existingPrefixText = '', existingReasoning = null, existingReasoningMs = 0, existingStepsCount = 0,
}) {
    const maxRounds = settings.toolsMaxRounds ?? 5;
    let roundText = firstResult.text || '';
    let roundReasoning = firstResult.reasoning || null;
    let roundSignature = firstResult.signature || null;
    let hitMaxTokens = !!firstResult.isMaxTokens;
    let rounds = 0;
    const extraHistory = [];

    let accumulatedText = roundText;
    let accumulatedReasoning = roundReasoning || null;
    const reasoningRounds = [];
    let totalReasoningMs = 0;
    let hasAnyReasoningMs = false;

    if (roundReasoning) {
        const ms1 = typeof firstResult.reasoningMs === 'number' ? firstResult.reasoningMs : null;
        reasoningRounds.push({ round: existingStepsCount + 1, text: roundReasoning, ms: ms1 });
        if (ms1 !== null) { totalReasoningMs += ms1; hasAnyReasoningMs = true; }
    } else if (typeof firstResult.reasoningMs === 'number') {
        totalReasoningMs += firstResult.reasoningMs;
        hasAnyReasoningMs = true;
    }

    let result = {
        ...firstResult,
        text: accumulatedText,
        reasoning: accumulatedReasoning,
        reasoningMs: hasAnyReasoningMs ? totalReasoningMs : null,
        reasoningRounds: reasoningRounds.length ? reasoningRounds : undefined,
        signature: roundSignature,
    };

    const _updateLiveUI = (tempText = '', tempReasoning = null, tempReasoningMs = null, tempReasoningDone = false, activeStep = null) => {
        if (!msgEl || !contentEl) return;
        const baseText = existingPrefixText ? _joinContinuation(existingPrefixText, accumulatedText) : accumulatedText;
        let combinedText = tempText ? (baseText ? baseText + '\n\n' + tempText : tempText) : baseText;
        let combinedReasoning = existingReasoning
            ? (accumulatedReasoning ? existingReasoning + '\n\n' + accumulatedReasoning : existingReasoning)
            : (accumulatedReasoning || '');
        if (tempReasoning) {
            combinedReasoning = combinedReasoning ? combinedReasoning + '\n\n' + tempReasoning : tempReasoning;
        }

        renderLiveReply({ msgEl, contentEl, reasoningBlockEl, reasoningSummaryEl, reasoningContentEl }, {
            text: combinedText, reasoning: combinedReasoning, settings,
            reasoningLabel: () => {
                const ms = typeof tempReasoningMs === 'number'
                    ? existingReasoningMs + totalReasoningMs + tempReasoningMs
                    : (hasAnyReasoningMs || existingReasoningMs > 0 ? existingReasoningMs + totalReasoningMs : null);
                const steps = activeStep || Math.max(1, existingStepsCount + reasoningRounds.length);
                return formatReasoningLabel(ms, steps, !!tempReasoning && !tempReasoningDone);
            },
            toolCalls: found => found || state.activeToolCalls.length ? state.activeToolCalls : null,
        });
    };

    for (let round = 0; round < maxRounds; round++) {
        const { calls: tcs, fromReasoning } = _toolCallsForRound(roundText, roundReasoning);
        if (!tcs.length) break;
        rounds++;

        const roundEntries = [];
        for (const tc of tcs) {
            const tcId = `tc_${Date.now()}_${Math.random().toString(36).slice(2,7)}`;
            const entry = { id: tcId, name: tc.name, input: tc.input, status: 'running', result: undefined };
            state.activeToolCalls.push(entry);
            roundEntries.push(entry);

            _updateLiveUI();

            try {
                if (!getEnabledTools().some(t => t.name === tc.name)) throw new Error(`Tool "${tc.name}" is not available.`);
                const res = await executeTool(tc.name, tc.input);
                if (res?.__ask_user) {
                    if (!msgEl) {
                        entry.result = { warning: 'ask_user requires streaming to be enabled.' };
                        entry.status = 'warning';
                    } else {
                        entry.result = await executeAskUser(res, msgEl);
                        entry.status = 'done';
                    }
                } else {
                    entry.result = res;
                    entry.status = 'done';
                }
            } catch (e) {
                _dbgAdd('TOOL_EXECUTION_FAILED', { toolName: tc.name, error: e.message });
                entry.result = { error: e.message };
                entry.status = 'error';
            }

            _updateLiveUI();
        }

        // If the calls were only in the thinking, show the model its own calls next to the results.
        const callEcho = fromReasoning ? '\n\n' + tcs.map(tc => '```tool_call\n' + JSON.stringify({ name: tc.name, input: tc.input }) + '\n```').join('\n') : '';
        const assistantTurn = { role: 'assistant', content: stripMemoryBlock(roundText) + callEcho };
        if (roundSignature) assistantTurn.signature = roundSignature;
        extraHistory.push(assistantTurn);

        const toolResultsText = roundEntries.map(e => {
            const body = typeof e.result === 'string' ? e.result : JSON.stringify(e.result, null, 2);
            return `<tool_result name="${e.name}" status="${e.status}">\n${e.name === 'read_preset' ? protectVerbatim(body) : body}\n</tool_result>`;
        }).join("\n");

        const lastRound = round === maxRounds - 1;
        const nextStep = lastRound
            ? 'This was the last tool round: further tool calls will NOT run. Do not call any more tools. Using what you have, write your complete final answer now.'
            : 'CONTINUE your response using these results. Write exactly where you left off.';
        extraHistory.push({ role: 'user', content: `<tool_results>\n${toolResultsText}\n</tool_results>\n\n${nextStep}` });

        const stepNum = round + 2;
        const thinkingText = document.getElementById('scp-thinking-text');
        if (thinkingText) thinkingText.textContent = `Round ${stepNum}/${maxRounds + 1}…`;
        const bar = document.getElementById('scp-thinking-bar');
        if (bar) bar.style.display = 'flex';

        for (const eh of extraHistory) {
            const tempMsg = { id: `tc_hist_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`, role: eh.role, content: eh.content, timestamp: Date.now(), _tcTemp: true };
            if (eh.signature) tempMsg.signature = eh.signature;
            session.messages.push(tempMsg);
        }

        onRoundStart();
        const cursor2 = (contentEl && typeof document !== 'undefined' && typeof document.createElement === 'function')
            ? Object.assign(document.createElement('span'), { className: 'scp-stream-cursor' })
            : null;

        const tempSession = {
            ...session,
            messages: session.messages.filter(m => m.id !== excludeMsgId)
        };

        let nextResult;
        let roundStreamText = '';
        let roundStreamReasoning = null;
        let roundStreamReasoningMs = null;
        try {
            nextResult = await callGenerate(tempSession, settings, null, (t, r, rMs, rDone) => {
                roundStreamText = t || '';
                roundStreamReasoning = r || null;
                if (typeof rMs === 'number') roundStreamReasoningMs = rMs;
                liveRender.schedule(() => {
                    _updateLiveUI(t, r, rMs, rDone, existingStepsCount + stepNum);
                    if (contentEl && cursor2) contentEl.appendChild(cursor2);
                });
            });
        } finally {
            liveRender.flush();
            session.messages = session.messages.filter(m => !m._tcTemp);
            cursor2?.remove();
        }

        if (nextResult === null) {
            // Preserve partial streamed text or thinking from an aborted/interrupted tool round
            if (roundStreamText || roundStreamReasoning) {
                roundText = roundStreamText;
                roundReasoning = roundStreamReasoning;
                if (roundStreamText) {
                    accumulatedText = accumulatedText ? accumulatedText + '\n\n' + roundStreamText : roundStreamText;
                }
                if (roundStreamReasoning) {
                    accumulatedReasoning = accumulatedReasoning ? accumulatedReasoning + '\n\n' + roundStreamReasoning : roundStreamReasoning;
                    reasoningRounds.push({ round: existingStepsCount + stepNum, text: roundStreamReasoning, ms: roundStreamReasoningMs });
                    if (typeof roundStreamReasoningMs === 'number') { totalReasoningMs += roundStreamReasoningMs; hasAnyReasoningMs = true; }
                }
                result = {
                    text: accumulatedText,
                    reasoning: accumulatedReasoning,
                    reasoningMs: hasAnyReasoningMs ? totalReasoningMs : null,
                    reasoningRounds: reasoningRounds.length ? reasoningRounds : undefined,
                    signature: roundSignature,
                };
            }
            break;
        }
        hitMaxTokens = !!nextResult.isMaxTokens;
        warnIfEmpty(nextResult);

        roundText = nextResult.text || '';
        roundReasoning = nextResult.reasoning || null;
        roundSignature = nextResult.signature || null;

        if (roundText) {
            accumulatedText = accumulatedText ? accumulatedText + '\n\n' + roundText : roundText;
        }
        if (roundReasoning) {
            accumulatedReasoning = accumulatedReasoning ? accumulatedReasoning + '\n\n' + roundReasoning : roundReasoning;
            const stepMs = typeof nextResult.reasoningMs === 'number' ? nextResult.reasoningMs : null;
            reasoningRounds.push({ round: existingStepsCount + stepNum, text: roundReasoning, ms: stepMs });
            if (stepMs !== null) { totalReasoningMs += stepMs; hasAnyReasoningMs = true; }
        } else if (typeof nextResult.reasoningMs === 'number') {
            totalReasoningMs += nextResult.reasoningMs;
            hasAnyReasoningMs = true;
        }

        result = {
            text: accumulatedText,
            reasoning: accumulatedReasoning,
            reasoningMs: hasAnyReasoningMs ? totalReasoningMs : null,
            reasoningRounds: reasoningRounds.length ? reasoningRounds : undefined,
            signature: roundSignature,
        };
    }

    // Report a final reply that looks like it tried to call a tool we could not read.
    if (!_toolCallsForRound(roundText, roundReasoning).calls.length && (mentionsToolCall(roundText) || /```tool|<tool_call>/i.test(roundReasoning || ''))) {
        _dbgAdd('TOOL_CALL_UNPARSED', { round: rounds, textTail: roundText.slice(-400), reasoningTail: (roundReasoning || '').slice(-400) });
    }

    // True when the final model round produced thinking but zero visible reply text
    // (whether on round 1 or on round N after executing tool calls).
    const cutoffInThinking = !String(roundText || '').trim() && !!String(roundReasoning || '').trim();

    return { result, hitMaxTokens, cutoffInThinking, rounds };
}

export function _joinContinuation(existing, continuation) {
    if (!continuation) return existing || '';
    if (!existing || !existing.trim()) return continuation;
    const trimmed = existing.trimEnd();
    if (trimmed.endsWith('```')) return trimmed + '\n\n' + continuation;
    const needsSpace = /[\w.,!?;:'")\]}>]$/.test(trimmed);
    return trimmed + (needsSpace ? ' ' : '') + continuation;
}

const INTERRUPTED_THINKING_MAX_CHARS = 6000;
const CONTINUE_TEXT_PROMPT = 'Continue your response exactly from where you left off. Do not repeat any previously written text.';

/**
 * Build a clean temporary session and continuation prompt for resuming an interrupted message.
 * - Handles mid-thinking cutoffs (never sends an empty assistant message that Anthropic/Claude rejects).
 * - Re-injects completed tool calls and their full results so Claude/Gemini does NOT redo tool calls.
 * - Passes the tail of the model's interrupted thinking inside <interrupted_thinking> so it picks up seamlessly.
 */
export function buildContinuationRequest(session, targetMsg) {
    const msgs = Array.isArray(session?.messages) ? session.messages : [];
    const targetIdx = msgs.findIndex(m => m.id === targetMsg.id);
    const priorMessages = targetIdx >= 0 ? msgs.slice(0, targetIdx) : [...msgs];

    const fullToolCalls = getFullToolCalls(targetMsg);
    const rawContent = String(targetMsg.content || '');
    const visibleAnswer = stripToolCallsFromText(rawContent).trim();
    const hasReasoning = !!String(targetMsg.reasoning || '').trim();
    const wasThinkingCutoff = targetMsg.cutoffReason === 'thinking' || (!visibleAnswer && hasReasoning);

    const buildThinkingSnippet = () => {
        const raw = String(targetMsg.reasoning || '').trim();
        if (!raw) return '';
        const trimmed = raw.length > INTERRUPTED_THINKING_MAX_CHARS
            ? `…(earlier thinking omitted)…\n${raw.slice(-INTERRUPTED_THINKING_MAX_CHARS)}`
            : raw;
        return `<interrupted_thinking>\n${trimmed}\n</interrupted_thinking>`;
    };

    const buildToolResultsXml = () => fullToolCalls.map(e => {
        const body = typeof e.result === 'string' ? e.result : JSON.stringify(e.result, null, 2);
        return `<tool_result name="${e.name}" status="${e.status || 'done'}">\n${e.name === 'read_preset' ? protectVerbatim(body) : body}\n</tool_result>`;
    }).join('\n');

    const buildToolCallsEcho = () => fullToolCalls.map(tc =>
        '```tool_call\n' + JSON.stringify({ name: tc.name, input: tc.input || {} }) + '\n```'
    ).join('\n');

    const thinkingResumeNote = fullToolCalls.length > 0
        ? 'Your previous response was cut off while thinking after completing the tool calls above. All completed tool results and your partial reasoning are included so you do not need to redo them. Continue directly from that point — call any remaining tools if needed, or write your complete final response now.'
        : 'Your previous response was cut off while thinking before you finished writing your answer. Your partial reasoning is included above so you do not need to redo it. Continue directly from that point — call tools if needed, or write your complete final response now.';

    const tempMsgs = [...priorMessages];

    if (fullToolCalls.length > 0) {
        // Reconstruct completed tool calls + results as proper assistant -> user turns
        const callTurn = {
            id: `cont_tc_ast_${Date.now()}`,
            role: 'assistant',
            content: buildToolCallsEcho(),
            timestamp: Date.now(),
        };
        if (targetMsg.signature) callTurn.signature = targetMsg.signature;
        tempMsgs.push(callTurn);

        const toolResultsBlock = `<tool_results>\n${buildToolResultsXml()}\n</tool_results>`;
        if (wasThinkingCutoff || !visibleAnswer) {
            const parts = [toolResultsBlock];
            const thinkBlock = buildThinkingSnippet();
            if (thinkBlock) parts.push(thinkBlock);
            parts.push(thinkingResumeNote);
            tempMsgs.push({
                id: `cont_tc_usr_${Date.now()}`,
                role: 'user',
                content: parts.join('\n\n'),
                timestamp: Date.now(),
            });
            return { tempSession: { ...session, messages: tempMsgs }, pendingPrompt: null, wasThinkingCutoff: true };
        }

        // Had visible partial text AFTER the tool calls
        tempMsgs.push({
            id: `cont_tc_usr_${Date.now()}`,
            role: 'user',
            content: `${toolResultsBlock}\n\nCONTINUE your response using these results.`,
            timestamp: Date.now(),
        });
        tempMsgs.push({
            id: targetMsg.id,
            role: 'assistant',
            content: visibleAnswer,
            timestamp: targetMsg.timestamp || Date.now(),
            ...(targetMsg.signature ? { signature: targetMsg.signature } : {}),
        });
        return { tempSession: { ...session, messages: tempMsgs }, pendingPrompt: CONTINUE_TEXT_PROMPT, wasThinkingCutoff: false };
    }

    // No tool calls on this message
    if (wasThinkingCutoff || !visibleAnswer) {
        const thinkBlock = buildThinkingSnippet();
        const resumeBlock = [thinkBlock, thinkingResumeNote].filter(Boolean).join('\n\n');
        // Merge cleanly onto the preceding user message if it's a plain text user turn
        // so strict user/assistant alternation (preferred by Claude/Anthropic) is preserved.
        const lastPrior = tempMsgs[tempMsgs.length - 1];
        if (lastPrior && lastPrior.role === 'user' && typeof lastPrior.content === 'string') {
            tempMsgs[tempMsgs.length - 1] = {
                ...lastPrior,
                content: `${lastPrior.content}\n\n${resumeBlock}`,
            };
            return { tempSession: { ...session, messages: tempMsgs }, pendingPrompt: null, wasThinkingCutoff: true };
        }
        return { tempSession: { ...session, messages: tempMsgs }, pendingPrompt: resumeBlock, wasThinkingCutoff: true };
    }

    // Standard mid-answer continuation (no tool calls, has partial visible text)
    tempMsgs.push(targetMsg);
    return { tempSession: { ...session, messages: tempMsgs }, pendingPrompt: CONTINUE_TEXT_PROMPT, wasThinkingCutoff: false };
}

