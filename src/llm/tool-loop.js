// Multi-step tool-call orchestration, normal generation, and continuation loops.

import { EXT_DISPLAY } from '../constants.js';
import { state } from '../state.js';
import { getEffectiveSettings, saveSessionsToMetadata, addMessage } from '../session.js';
import { _dbgAdd } from '../utils/util-debug.js';
import { createRenderThrottle } from '../utils/util-dom.js';
import { explainEmptyReply } from '../utils/util-stream-diag.js';
import { getDisplayContent, formatReasoningLabel } from '../utils/util-reasoning.js';
import { recordStat, SM } from '../features/feature-stats.js';
import { processMemoryUpdates, stripMemoryBlock } from '../features/feature-memory.js';
import { parseToolCallsFromText, parseToolCallsLenient, mentionsToolCall, executeTool, getEnabledTools, stripToolCallsFromText } from '../features/feature-tools-engine.js';
import { setSessionPreset, protectVerbatim } from '../features/feature-preset-engine.js';
import { setGeneratingState, showGenerationError, _renderMsgBodyContent, _refreshSwipeBars, _refreshContinueBtns, appendMsgEl } from '../ui/ui-chat.js';
import { extractToolCallPlaceholders, renderMarkdown, postProcessHTMLBlocks } from '../ui/markdown.js';
import { updateMsgCount } from '../ui/token-meter.js';
import { smartScrollToBottom } from '../ui/scroll.js';
import { postProcessToolCalls, executeAskUser } from '../features/feature-tools-ui.js';
import { playCompletionSound } from '../ui/ui-widgets.js';

import { assembleMessages, estimateTokens } from './prompt-builder.js';
import { callGenerate } from './client.js';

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

        let procReasoning = combinedReasoning;
        let procText = stripMemoryBlock(combinedText);
        let tcIndex = 0;

        if (procReasoning) {
            const resR = extractToolCallPlaceholders(procReasoning, tcIndex);
            procReasoning = resR.text;
            tcIndex = resR.nextIndex;
        }
        const resC = extractToolCallPlaceholders(procText, tcIndex);
        procText = resC.text;

        const dispObj = getDisplayContent(procText, settings, { streaming: true });
        const mergedReasoning = dispObj.reasoning
            ? (procReasoning ? `${procReasoning}\n\n${dispObj.reasoning}` : dispObj.reasoning)
            : procReasoning;

        if (mergedReasoning && reasoningBlockEl && reasoningContentEl) {
            reasoningBlockEl.style.display = '';
            reasoningContentEl.innerHTML = renderMarkdown(mergedReasoning);
            postProcessHTMLBlocks(reasoningContentEl);
            if (reasoningSummaryEl) {
                const baseMs = typeof existingReasoningMs === 'number' ? existingReasoningMs : 0;
                const liveMs = (typeof tempReasoningMs === 'number'
                    ? baseMs + totalReasoningMs + tempReasoningMs
                    : (hasAnyReasoningMs || baseMs > 0 ? baseMs + totalReasoningMs : null));
                const stepCount = activeStep || Math.max(1, existingStepsCount + reasoningRounds.length);
                const inProgress = !!tempReasoning && !tempReasoningDone;
                reasoningSummaryEl.textContent = formatReasoningLabel(liveMs, stepCount, inProgress);
            }
        }
        contentEl.innerHTML = renderMarkdown(dispObj.content);
        postProcessHTMLBlocks(contentEl);

        if (state.activeToolCalls.length || tcIndex > 0) {
            postProcessToolCalls(msgEl, state.activeToolCalls);
        }
        smartScrollToBottom();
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

export async function runGenerate(session, userText, addUserMsg = true, processedAtts = null) {
    if (state.generating) return;
    state.generating = true;
    state.activeToolCalls = [];
    const settings = getEffectiveSettings();
    setGeneratingState(true);

    let streamMsgId = null;
    let streamMsgEl = null;
    let streamContentEl = null;
    let streamReasoningBlockEl = null;
    let streamReasoningSummaryEl = null;
    let streamReasoningContentEl = null;
    let cursorEl = null;
    let isStreaming = false;
    let streamAccumText = '';
    let streamAccumReasoning = null;

    const liveRender = createRenderThrottle();
    let lastReasoningMs = null;
    let tagThinkStartMs = null;
    let tagThinkFinalMs = null;
    const cleanupCursor = () => {
        liveRender.flush();
        if (cursorEl && cursorEl.parentNode) cursorEl.remove();
        cursorEl = null;
    };

    const onChunk = (text, reasoning, reasoningMs, reasoningDone) => {
        isStreaming = true;
        if (typeof reasoningMs === 'number') lastReasoningMs = reasoningMs;
        streamAccumText = text;
        streamAccumReasoning = reasoning;

        if (!streamMsgId) {
            const placeholder = { id: `msg_${Date.now()}`, role: 'assistant', content: '', reasoning: null, reasoningMs: null, timestamp: Date.now() };
            session.messages.push(placeholder);
            streamMsgId = placeholder.id;

            appendMsgEl(placeholder, true);

            streamMsgEl = document.querySelector(`.scp-msg[data-id="${streamMsgId}"]`);
            if (streamMsgEl) {
                const body = streamMsgEl.querySelector('.scp-msg-body');
                streamContentEl = streamMsgEl.querySelector('.scp-msg-content');

                streamReasoningBlockEl = document.createElement('details');
                streamReasoningBlockEl.className = 'scp-reasoning-block';
                streamReasoningBlockEl.style.display = 'none';
                streamReasoningSummaryEl = document.createElement('summary');
                streamReasoningSummaryEl.className = 'scp-reasoning-summary';
                streamReasoningSummaryEl.textContent = 'Thinking…';
                streamReasoningContentEl = document.createElement('div');
                streamReasoningContentEl.className = 'scp-reasoning-content';
                streamReasoningBlockEl.appendChild(streamReasoningSummaryEl);
                streamReasoningBlockEl.appendChild(streamReasoningContentEl);
                if (body) body.insertBefore(streamReasoningBlockEl, streamContentEl);

                cursorEl = document.createElement('span');
                cursorEl.className = 'scp-stream-cursor';

                const bar = document.getElementById('scp-thinking-bar');
                if (bar) bar.style.display = 'flex';
            }
        }

        liveRender.schedule(() => renderStreamChunk(text, reasoning, reasoningMs, reasoningDone));
    };

    const renderStreamChunk = (text, reasoning, reasoningMs, reasoningDone) => {
        if (streamContentEl) {
            let procReasoning = reasoning || '';
            let procText = stripMemoryBlock(text);

            let tcIndex = 0;
            if (procReasoning) {
                const resR = extractToolCallPlaceholders(procReasoning, tcIndex);
                procReasoning = resR.text;
                tcIndex = resR.nextIndex;
            }
            const resC = extractToolCallPlaceholders(procText, tcIndex);
            procText = resC.text;

            // Extract inline <think>/<thinking> tags (including unclosed streaming tags)
            // so tag-based thinking streams into the reasoning box instead of the reply.
            const dispObj = getDisplayContent(procText, settings, { streaming: true });
            const mergedReasoning = dispObj.reasoning
                ? (procReasoning ? `${procReasoning}\n\n${dispObj.reasoning}` : dispObj.reasoning)
                : procReasoning;

            if (dispObj.reasoning && !reasoning) {
                if (tagThinkStartMs === null) tagThinkStartMs = performance.now();
                if (dispObj.content.trim().length > 0 && tagThinkFinalMs === null) {
                    tagThinkFinalMs = performance.now() - tagThinkStartMs;
                }
            }

            if (mergedReasoning && streamReasoningBlockEl) {
                streamReasoningBlockEl.style.display = '';
                streamReasoningContentEl.innerHTML = renderMarkdown(mergedReasoning);
                postProcessHTMLBlocks(streamReasoningContentEl);
                const effectiveMs = typeof reasoningMs === 'number'
                    ? reasoningMs
                    : (tagThinkFinalMs ?? (tagThinkStartMs !== null ? performance.now() - tagThinkStartMs : null));
                const isDone = reasoningDone || (!!dispObj.reasoning && !reasoning && tagThinkFinalMs !== null);
                streamReasoningSummaryEl.textContent = formatReasoningLabel(effectiveMs, 1, !isDone);
            }

            streamContentEl.innerHTML = renderMarkdown(dispObj.content);
            if (dispObj.content && cursorEl) streamContentEl.appendChild(cursorEl);
            postProcessHTMLBlocks(streamContentEl);

            if (state.activeToolCalls.length || tcIndex > 0) {
                const liveTCs = parseToolCallsFromText((reasoning || '') + '\n' + text);
                const displayed = liveTCs.map((tc, i) => state.activeToolCalls[i] || {
                    id: `live_${i}`, name: tc.name, input: tc.input, status: 'running', result: undefined
                });
                postProcessToolCalls(streamMsgEl, displayed);
            }
        }
        smartScrollToBottom();
    };

    try {
        if (addUserMsg && (userText || (processedAtts && processedAtts.length))) {
            // An attached Chat Completion preset becomes the session's working copy (stored once
            // on the session, not on the message). A newer attachment replaces the older one.
            const atts = (processedAtts || []).map(a => {
                if (!a.presetPayload) return a;
                setSessionPreset(session, a.presetPayload);
                const { presetPayload: _payload, file: _file, ...rest } = a;
                return rest;
            });
            const msgObj = addMessage(session, 'user', userText, {
                attachments: atts
            });
            appendMsgEl(msgObj);
            recordStat(SM.msg);
        }

        const fullMessages = await assembleMessages(session, settings, null);
        const fullPromptText = fullMessages.map(m => m.content).join('\n');
        const tokensIn = await estimateTokens(fullPromptText);

        _dbgAdd('GEN_START', {
            src: settings.connectionSource,
            profile: settings.connectionProfileId || null,
            maxTokens: settings.maxTokens,
            streaming: settings.forceStreaming,
            reasoningEffort: settings.reasoningEffort || 'follow_st',
            ctxDepth: settings.contextDepth,
            tokensIn
        });

        let result = await callGenerate(session, settings, null, onChunk);

        cleanupCursor();
        let hitMaxTokens = !!result?.isMaxTokens;

        // Settle tag-based thinking timer if provider emitted inline <think> without structured reasoning.
        if (result && result.reasoningMs == null && tagThinkStartMs !== null) {
            result.reasoningMs = tagThinkFinalMs ?? (performance.now() - tagThinkStartMs);
        }

        // An empty reply is usually a provider block or an error SillyTavern swallowed while
        // streaming; say which when the response tells us.
        const warnIfEmpty = res => {
            if (!res || res.text.trim() || res.reasoning?.trim()) return;
            const why = explainEmptyReply(res.diag);
            toastr.warning(why ? `⚠ The AI returned no text. ${why}` : '⚠ Generation failed: AI returned an empty response.', EXT_DISPLAY, { timeOut: why ? 30000 : 10000 });
        };
        warnIfEmpty(result);

        let cutoffInThinking = !String(result?.text || '').trim() && !!String(result?.reasoning || '').trim();
        if (result !== null && getEnabledTools().length > 0) {
            const loop = await runToolRounds({
                session, settings, firstResult: result, excludeMsgId: streamMsgId,
                msgEl: streamMsgEl, contentEl: streamContentEl,
                reasoningBlockEl: streamReasoningBlockEl,
                reasoningSummaryEl: streamReasoningSummaryEl,
                reasoningContentEl: streamReasoningContentEl,
                liveRender, warnIfEmpty,
                onRoundStart: () => { isStreaming = false; streamAccumText = ''; },
            });
            result = loop.result;
            cutoffInThinking = loop.cutoffInThinking;
            if (loop.rounds > 0) hitMaxTokens = loop.hitMaxTokens;
        }

        if (result === null) {
            if (streamMsgId && isStreaming && (streamAccumText || streamAccumReasoning)) {
                const msg = session.messages.find(m => m.id === streamMsgId);
                if (msg) {
                    msg.content = streamAccumText || '';
                    msg.reasoning = streamAccumReasoning || null;
                    msg.reasoningMs = lastReasoningMs ?? null;
                    msg.cutoffReason = streamAccumText ? 'aborted' : 'thinking';
                    if (state.activeToolCalls.length) {
                        cacheFullToolCalls(msg.id, state.activeToolCalls);
                        msg.toolCalls = _compactToolCallsForStorage(state.activeToolCalls);
                    }
                    msg.swipes = [{
                        content: msg.content,
                        reasoning: msg.reasoning,
                        reasoningMs: msg.reasoningMs,
                        cutoffReason: msg.cutoffReason,
                    }];
                    msg.swipeIndex = 0;
                    saveSessionsToMetadata();
                    if (streamMsgEl) _renderMsgBodyContent(streamMsgEl, msg);
                }
                state.activeToolCalls = [];
            } else if (streamMsgId) {
                const idx = session.messages.findIndex(m => m.id === streamMsgId);
                if (idx >= 0 && !session.messages[idx].content && !session.messages[idx].reasoning) {
                    session.messages.splice(idx, 1);
                    streamMsgEl?.remove();
                    updateMsgCount(session);
                }
            }
            return;
        }

        const { text: rawFullText, reasoning: fullReasoning, reasoningMs: finalReasoningMs, reasoningRounds, signature: finalSig } = result;
        processMemoryUpdates(rawFullText, streamMsgId);
        const fullText = stripMemoryBlock(rawFullText);
        const storedReasoningMs = typeof finalReasoningMs === 'number' ? finalReasoningMs : (lastReasoningMs ?? null);

        // A reply (or final tool round) that thought but wrote nothing almost always ran out of
        // Max Tokens while thinking. Record cutoffReason so the UI offers 1-click Continue.
        const thoughtButNoAnswer = cutoffInThinking || (!fullText.trim() && !!fullReasoning?.trim());
        const cutoffReason = thoughtButNoAnswer ? 'thinking' : (hitMaxTokens ? 'max_tokens' : null);

        let savedMsg = null;
        if (streamMsgId) {
            const msg = session.messages.find(m => m.id === streamMsgId);
            if (msg) {
                msg.content = fullText;
                msg.reasoning = fullReasoning || null;
                msg.reasoningMs = storedReasoningMs;
                msg.reasoningRounds = reasoningRounds || undefined;
                msg.signature = finalSig || undefined;
                msg.cutoffReason = cutoffReason;
                if (state.activeToolCalls.length) {
                    cacheFullToolCalls(msg.id, state.activeToolCalls);
                    msg.toolCalls = _compactToolCallsForStorage(state.activeToolCalls);
                } else {
                    msg.toolCalls = undefined;
                }
                msg.swipes = [{
                    content: fullText,
                    reasoning: fullReasoning || null,
                    reasoningMs: storedReasoningMs,
                    reasoningRounds: reasoningRounds || undefined,
                    signature: finalSig || undefined,
                    cutoffReason,
                }];
                msg.swipeIndex = 0;
                savedMsg = msg;
            }
            saveSessionsToMetadata();
            if (savedMsg && streamMsgEl) _renderMsgBodyContent(streamMsgEl, savedMsg);
        } else {
            const newMsg = addMessage(session, 'assistant', fullText, {
                reasoning: fullReasoning || null,
                reasoningMs: storedReasoningMs,
                reasoningRounds: reasoningRounds || undefined,
                signature: finalSig || undefined,
                cutoffReason,
                toolCalls: state.activeToolCalls.length ? _compactToolCallsForStorage(state.activeToolCalls) : undefined,
            });
            if (state.activeToolCalls.length) cacheFullToolCalls(newMsg.id, state.activeToolCalls);
            newMsg.swipes = [{
                content: fullText,
                reasoning: fullReasoning || null,
                reasoningMs: storedReasoningMs,
                reasoningRounds: reasoningRounds || undefined,
                signature: finalSig || undefined,
                cutoffReason,
            }];
            newMsg.swipeIndex = 0;
            savedMsg = newMsg;
            saveSessionsToMetadata();
            appendMsgEl(newMsg);
        }

        _refreshSwipeBars(session);
        state.activeToolCalls = [];

        if (hitMaxTokens || thoughtButNoAnswer) {
            const limit = parseInt(settings.maxTokens) || 8200;
            const why = thoughtButNoAnswer
                ? `The model stopped while thinking (Max Tokens: ${limit}). Use "Continue from here" on the message to pick up without re-running tools.`
                : `The reply was cut off at the Max Tokens limit (${limit}). Use "Continue from here" to finish it.`;
            toastr.warning(why, EXT_DISPLAY, { timeOut: 14000 });
            _dbgAdd('GEN_MAX_TOKENS', { limit, chars: fullText.length, hasReasoning: !!fullReasoning, cutoffReason, finishReasonSeen: hitMaxTokens });
        }

        if (tokensIn > 0) recordStat(SM.tokIn, tokensIn);
        const tokensOut = await estimateTokens(fullText);
        if (tokensOut > 0) recordStat(SM.tokOut, tokensOut);

        playCompletionSound();
        _dbgAdd('GEN_DONE', { chars: fullText?.length || 0, hasReasoning: !!fullReasoning, reasoningMs: storedReasoningMs, tokensOut, cutoffReason });

    } catch (err) {
        cleanupCursor();
        if (state.abortController?.signal?.aborted || err?.message === 'userStopped') {
            state.generating = false;
            setGeneratingState(false);
            return;
        }

        const inputEl = document.getElementById('scp-input');
        if (inputEl && inputEl.value.trim() === '' && userText) {
            inputEl.value = userText;
        }

        _dbgAdd('GEN_ERROR', { msg: err?.message || String(err), stack: err?.stack });
        console.error(`[${EXT_DISPLAY}] Generation failed:`, err);

        showGenerationError(err);
    } finally {
        state.generating = false;
        setGeneratingState(false);
        _refreshContinueBtns();
    }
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

export async function runContinue(session, targetMsgId, { effortOverride = null } = {}) {
    _dbgAdd('CONTINUE_TRIGGERED', { targetMsgId, effortOverride });

    if (state.generating) return;
    const targetMsg = session.messages.find(m => m.id === targetMsgId);
    if (!targetMsg || targetMsg.role !== 'assistant') return;

    state.generating = true;
    const existingToolCalls = getFullToolCalls(targetMsg);
    state.activeToolCalls = existingToolCalls.length ? JSON.parse(JSON.stringify(existingToolCalls)) : [];

    const baseSettings = getEffectiveSettings();
    const settings = effortOverride
        ? { ...baseSettings, reasoningEffort: effortOverride, reasoningBudgetTokens: 0 }
        : baseSettings;
    setGeneratingState(true);

    let streamContentEl = null;
    let reasoningBlockEl = null;
    let reasoningSummaryEl = null;
    let reasoningContentEl = null;
    let cursorEl = null;
    let isStreaming = false;
    let streamAccumContinuation = '';
    let streamAccumReasoning = null;
    let lastContReasoningMs = null;

    const originalContent = targetMsg.content || '';
    const existingReasoning = targetMsg.reasoning || null;
    const existingReasoningMs = typeof targetMsg.reasoningMs === 'number' ? targetMsg.reasoningMs : 0;
    const existingRounds = Array.isArray(targetMsg.reasoningRounds) && targetMsg.reasoningRounds.length > 0
        ? [...targetMsg.reasoningRounds]
        : (existingReasoning ? [{ round: 1, text: existingReasoning, ms: targetMsg.reasoningMs ?? null }] : []);
    const existingStepsCount = existingRounds.length;

    const targetEl = typeof document !== 'undefined' ? document.querySelector(`.scp-msg[data-id="${targetMsgId}"]`) : null;
    if (targetEl) {
        targetEl.querySelectorAll('.scp-cutoff-banner').forEach(b => b.remove());
        streamContentEl = targetEl.querySelector('.scp-msg-content');
        reasoningBlockEl = targetEl.querySelector('.scp-reasoning-block');
        if (!reasoningBlockEl && typeof document.createElement === 'function') {
            const body = targetEl.querySelector('.scp-msg-body');
            reasoningBlockEl = document.createElement('details');
            reasoningBlockEl.className = 'scp-reasoning-block';
            reasoningBlockEl.style.display = existingReasoning ? '' : 'none';
            reasoningBlockEl.innerHTML = `<summary class="scp-reasoning-summary"></summary><div class="scp-reasoning-content"></div>`;
            if (body) body.insertBefore(reasoningBlockEl, streamContentEl);
        }
        reasoningSummaryEl = reasoningBlockEl?.querySelector('.scp-reasoning-summary') || null;
        reasoningContentEl = reasoningBlockEl?.querySelector('.scp-reasoning-content') || null;
    }

    const liveRender = createRenderThrottle();
    const cleanupCursor = () => {
        liveRender.flush();
        if (cursorEl && cursorEl.parentNode) cursorEl.remove();
        cursorEl = null;
    };

    const onChunk = (text, reasoning, reasoningMs, reasoningDone) => {
        isStreaming = true;
        streamAccumContinuation = text || '';
        streamAccumReasoning = reasoning || null;
        if (typeof reasoningMs === 'number') lastContReasoningMs = reasoningMs;
        if (!cursorEl && typeof document !== 'undefined' && typeof document.createElement === 'function') {
            cursorEl = document.createElement('span');
            cursorEl.className = 'scp-stream-cursor';
            const bar = document.getElementById('scp-thinking-bar');
            if (bar) bar.style.display = 'flex';
        }
        liveRender.schedule(() => renderContinueChunk(text, reasoning, reasoningMs, reasoningDone));
    };

    const renderContinueChunk = (text, reasoning, reasoningMs, reasoningDone) => {
        if (!targetEl || (!streamContentEl && !reasoningBlockEl)) return;
        const combined = _joinContinuation(originalContent, text);
        let combinedReasoning = existingReasoning
            ? (reasoning ? `${existingReasoning}\n\n${reasoning}` : existingReasoning)
            : (reasoning || '');

        let tcIndex = 0;
        if (combinedReasoning) {
            const resR = extractToolCallPlaceholders(combinedReasoning, tcIndex);
            combinedReasoning = resR.text;
            tcIndex = resR.nextIndex;
        }
        const resC = extractToolCallPlaceholders(combined, tcIndex);
        const procText = resC.text;

        const dispObj = getDisplayContent(procText, settings, { streaming: true });
        const mergedReasoning = dispObj.reasoning
            ? (combinedReasoning ? `${combinedReasoning}\n\n${dispObj.reasoning}` : dispObj.reasoning)
            : combinedReasoning;

        if (mergedReasoning && reasoningBlockEl && reasoningContentEl) {
            reasoningBlockEl.style.display = '';
            reasoningContentEl.innerHTML = renderMarkdown(mergedReasoning);
            postProcessHTMLBlocks(reasoningContentEl);
            if (reasoningSummaryEl) {
                const liveMs = typeof reasoningMs === 'number'
                    ? existingReasoningMs + reasoningMs
                    : (existingReasoningMs > 0 ? existingReasoningMs : null);
                const stepCount = existingStepsCount + (reasoning ? 1 : 0);
                reasoningSummaryEl.textContent = formatReasoningLabel(liveMs, Math.max(1, stepCount), !!reasoning && !reasoningDone);
            }
        }

        if (streamContentEl) {
            streamContentEl.innerHTML = renderMarkdown(dispObj.content);
            if (dispObj.content && cursorEl) streamContentEl.appendChild(cursorEl);
            postProcessHTMLBlocks(streamContentEl);

            if (state.activeToolCalls.length || resC.nextIndex > 0) {
                const liveTCs = parseToolCallsFromText((reasoning || '') + '\n' + combined);
                const displayed = liveTCs.map((tc, i) => state.activeToolCalls[i] || {
                    id: `live_${i}`, name: tc.name, input: tc.input, status: 'running', result: undefined
                });
                postProcessToolCalls(targetEl, displayed);
            }
        }
        smartScrollToBottom();
    };

    const _applyFinalContinuation = (fullCombined) => {
        if (targetEl) {
            const { content: disp } = getDisplayContent(fullCombined, settings);
            if (streamContentEl) { streamContentEl.innerHTML = renderMarkdown(disp); postProcessHTMLBlocks(streamContentEl); }
            _renderMsgBodyContent(targetEl, targetMsg);
        }
    };

    try {
        const { tempSession, pendingPrompt, wasThinkingCutoff } = buildContinuationRequest(session, targetMsg);
        const fullMessages = await assembleMessages(tempSession, settings, pendingPrompt);
        const fullPromptText = fullMessages.map(m => m.content).join('\n');
        const tokensIn = await estimateTokens(fullPromptText);

        _dbgAdd('CONTINUE_START', {
            src: settings.connectionSource,
            maxTokens: settings.maxTokens,
            streaming: settings.forceStreaming,
            reasoningEffort: settings.reasoningEffort || 'follow_st',
            wasThinkingCutoff,
            existingToolCalls: existingToolCalls.length,
            ctxDepth: settings.contextDepth,
            tokensIn
        });

        let result = await callGenerate(tempSession, settings, pendingPrompt, onChunk);
        cleanupCursor();

        let hitMaxTokens = !!result?.isMaxTokens;
        let cutoffInThinking = !String(result?.text || '').trim() && !!String(result?.reasoning || '').trim();

        const warnIfEmpty = res => {
            if (!res || res.text.trim() || res.reasoning?.trim()) return;
            const why = explainEmptyReply(res.diag);
            toastr.warning(why ? `⚠ The AI returned no text. ${why}` : '⚠ Continuation returned an empty response.', EXT_DISPLAY, { timeOut: why ? 30000 : 10000 });
        };
        warnIfEmpty(result);

        // Execute any tool calls emitted during the continuation!
        if (result !== null && getEnabledTools().length > 0) {
            const loop = await runToolRounds({
                session: tempSession,
                settings,
                firstResult: result,
                excludeMsgId: null,
                msgEl: targetEl,
                contentEl: streamContentEl,
                reasoningBlockEl,
                reasoningSummaryEl,
                reasoningContentEl,
                liveRender,
                warnIfEmpty,
                existingPrefixText: originalContent,
                existingReasoning,
                existingReasoningMs,
                existingStepsCount,
                onRoundStart: () => { isStreaming = false; streamAccumContinuation = ''; },
            });
            result = loop.result;
            cutoffInThinking = loop.cutoffInThinking;
            if (loop.rounds > 0) hitMaxTokens = loop.hitMaxTokens;
        }

        if (result === null) {
            if (isStreaming && (streamAccumContinuation || streamAccumReasoning)) {
                const combined = _joinContinuation(originalContent, streamAccumContinuation);
                targetMsg.content = combined;
                if (streamAccumReasoning) {
                    const mergedRounds = [...existingRounds, { round: existingStepsCount + 1, text: streamAccumReasoning, ms: lastContReasoningMs }];
                    targetMsg.reasoningRounds = mergedRounds;
                    targetMsg.reasoning = existingReasoning ? `${existingReasoning}\n\n${streamAccumReasoning}` : streamAccumReasoning;
                    if (typeof lastContReasoningMs === 'number') {
                        targetMsg.reasoningMs = existingReasoningMs + lastContReasoningMs;
                    }
                }
                targetMsg.cutoffReason = streamAccumContinuation ? 'aborted' : 'thinking';
                if (state.activeToolCalls.length) {
                    cacheFullToolCalls(targetMsg.id, state.activeToolCalls);
                    targetMsg.toolCalls = _compactToolCallsForStorage(state.activeToolCalls);
                }
                if (targetMsg.swipes && targetMsg.swipeIndex !== undefined) {
                    targetMsg.swipes[targetMsg.swipeIndex] = {
                        content: combined,
                        reasoning: targetMsg.reasoning || null,
                        reasoningMs: targetMsg.reasoningMs ?? null,
                        reasoningRounds: targetMsg.reasoningRounds || undefined,
                        signature: targetMsg.signature || undefined,
                        cutoffReason: targetMsg.cutoffReason,
                    };
                }
                saveSessionsToMetadata();
                _applyFinalContinuation(combined);
            }
            state.activeToolCalls = [];
            return;
        }

        const {
            text: rawContinuation,
            reasoning: contReasoning,
            reasoningMs: contReasoningMs,
            reasoningRounds: contRounds,
            signature: contSig,
        } = result;
        processMemoryUpdates(rawContinuation, targetMsgId);
        const continuation = stripMemoryBlock(rawContinuation);
        const combined = _joinContinuation(originalContent, continuation);

        const contCutoffReason = cutoffInThinking
            ? 'thinking'
            : (hitMaxTokens ? 'max_tokens' : null);

        if (contCutoffReason) {
            const limit = parseInt(settings.maxTokens) || 8200;
            const why = contCutoffReason === 'thinking'
                ? `Continuation stopped while thinking again (Max Tokens: ${limit}). Try "Continue (Low Effort)" or raise Max Tokens.`
                : `Continuation stopped at Max Tokens (${limit}). You can click Continue again.`;
            toastr.warning(why, EXT_DISPLAY, { timeOut: 14000 });
        }

        targetMsg.content = combined;
        targetMsg.cutoffReason = contCutoffReason;
        if (contSig) targetMsg.signature = contSig;

        if (contReasoning) {
            const newRounds = Array.isArray(contRounds) && contRounds.length > 0
                ? contRounds
                : [{ round: existingStepsCount + 1, text: contReasoning, ms: typeof contReasoningMs === 'number' ? contReasoningMs : null }];
            const mergedRounds = [...existingRounds, ...newRounds.map((r, i) => ({ ...r, round: existingStepsCount + i + 1 }))];
            targetMsg.reasoningRounds = mergedRounds;
            targetMsg.reasoning = existingReasoning ? `${existingReasoning}\n\n${contReasoning}` : contReasoning;
            if (typeof contReasoningMs === 'number') {
                targetMsg.reasoningMs = existingReasoningMs + contReasoningMs;
            }
        }
        if (state.activeToolCalls.length) {
            cacheFullToolCalls(targetMsg.id, state.activeToolCalls);
            targetMsg.toolCalls = _compactToolCallsForStorage(state.activeToolCalls);
        }
        state.activeToolCalls = [];

        if (targetMsg.swipes && targetMsg.swipeIndex !== undefined) {
            targetMsg.swipes[targetMsg.swipeIndex] = {
                content: combined,
                reasoning: targetMsg.reasoning || null,
                reasoningMs: targetMsg.reasoningMs ?? null,
                reasoningRounds: targetMsg.reasoningRounds || undefined,
                signature: targetMsg.signature || undefined,
                cutoffReason: contCutoffReason,
            };
        }
        saveSessionsToMetadata();
        _applyFinalContinuation(combined);

        if (tokensIn > 0) recordStat(SM.tokIn, tokensIn);
        const tokensOut = await estimateTokens(continuation);
        if (tokensOut > 0) recordStat(SM.tokOut, tokensOut);

        updateMsgCount(session);
        playCompletionSound();
        _dbgAdd('CONTINUE_DONE', { chars: continuation?.length || 0, tokensOut, cutoffReason: contCutoffReason });

    } catch (err) {
        cleanupCursor();
        if (state.abortController?.signal?.aborted || err?.message === 'userStopped') {
            state.generating = false;
            setGeneratingState(false);
            return;
        }
        _dbgAdd('GEN_ERROR', { msg: err?.message || String(err), stack: err?.stack });
        console.error(`[${EXT_DISPLAY}] Continuation failed:`, err);

        showGenerationError(err);
    } finally {
        state.generating = false;
        setGeneratingState(false);
        _refreshContinueBtns();
    }
}
