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
import { parseToolCallsFromText, parseToolCallsLenient, mentionsToolCall, executeTool, getEnabledTools } from '../features/feature-tools-engine.js';
import { setSessionPreset, protectVerbatim } from '../features/feature-preset-engine.js';
import { updateMsgCount, smartScrollToBottom, setGeneratingState, showGenerationError, _renderMsgBodyContent, _refreshSwipeBars, appendMsgEl, extractToolCallPlaceholders, renderMarkdown, postProcessHTMLBlocks } from '../ui/ui-chat.js';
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
// rounds. Shared by normal sends and regenerated swipes. Returns the combined result.
export async function runToolRounds({
    session, settings, firstResult, excludeMsgId, msgEl, contentEl,
    reasoningBlockEl = null, reasoningSummaryEl = null, reasoningContentEl = null,
    liveRender, warnIfEmpty = () => {}, onRoundStart = () => {},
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
        reasoningRounds.push({ round: 1, text: roundReasoning, ms: ms1 });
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
        let combinedText = tempText ? accumulatedText + '\n\n' + tempText : accumulatedText;
        let combinedReasoning = accumulatedReasoning || '';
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
                const liveMs = (typeof tempReasoningMs === 'number' ? totalReasoningMs + tempReasoningMs : (hasAnyReasoningMs ? totalReasoningMs : null));
                const stepCount = activeStep || Math.max(1, reasoningRounds.length);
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
        try {
            nextResult = await callGenerate(tempSession, settings, null, (t, r, rMs, rDone) => {
                liveRender.schedule(() => {
                    _updateLiveUI(t, r, rMs, rDone, stepNum);
                    if (contentEl && cursor2) contentEl.appendChild(cursor2);
                });
            });
        } finally {
            liveRender.flush();
            session.messages = session.messages.filter(m => !m._tcTemp);
            cursor2?.remove();
        }

        if (nextResult === null) break;
        hitMaxTokens = !!nextResult.isMaxTokens;
        warnIfEmpty(nextResult);

        roundText = nextResult.text || '';
        roundReasoning = nextResult.reasoning || null;
        roundSignature = nextResult.signature || null;

        accumulatedText += '\n\n' + roundText;
        if (roundReasoning) {
            accumulatedReasoning = accumulatedReasoning ? accumulatedReasoning + '\n\n' + roundReasoning : roundReasoning;
            const stepMs = typeof nextResult.reasoningMs === 'number' ? nextResult.reasoningMs : null;
            reasoningRounds.push({ round: stepNum, text: roundReasoning, ms: stepMs });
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

    return { result, hitMaxTokens, rounds };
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
                const { presetPayload, file, ...rest } = a;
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
            if (loop.rounds > 0) hitMaxTokens = loop.hitMaxTokens;
        }

        if (result === null) {
            if (streamMsgId && isStreaming && streamAccumText) {
                const msg = session.messages.find(m => m.id === streamMsgId);
                if (msg) {
                    msg.content = streamAccumText;
                    msg.reasoning = streamAccumReasoning || null;
                    msg.reasoningMs = lastReasoningMs ?? null;
                    saveSessionsToMetadata();
                }
                if (streamContentEl) { streamContentEl.innerHTML = renderMarkdown(streamAccumText); postProcessHTMLBlocks(streamContentEl); }
            } else if (streamMsgId) {
                const idx = session.messages.findIndex(m => m.id === streamMsgId);
                if (idx >= 0 && !session.messages[idx].content) {
                    session.messages.splice(idx, 1);
                    streamMsgEl?.remove();
                    updateMsgCount(session);
                }
            }
            return;
        }

        const { text: rawFullText, reasoning: fullReasoning, reasoningMs: finalReasoningMs, reasoningRounds } = result;
        processMemoryUpdates(rawFullText, streamMsgId);
        const fullText = stripMemoryBlock(rawFullText);
        const storedReasoningMs = typeof finalReasoningMs === 'number' ? finalReasoningMs : (lastReasoningMs ?? null);

        if (streamMsgId) {
            const msg = session.messages.find(m => m.id === streamMsgId);
            if (msg) {
                msg.content = fullText;
                msg.reasoning = fullReasoning || null;
                msg.reasoningMs = storedReasoningMs;
                msg.reasoningRounds = reasoningRounds || undefined;
                msg.toolCalls = state.activeToolCalls.length ? _compactToolCallsForStorage(state.activeToolCalls) : undefined;
            }
            saveSessionsToMetadata();

            if (msg && streamMsgEl) {
                _renderMsgBodyContent(streamMsgEl, msg);
            }

            if (msg) {
                msg.swipes = [{
                    content: fullText,
                    reasoning: fullReasoning || null,
                    reasoningMs: storedReasoningMs,
                    reasoningRounds: reasoningRounds || undefined,
                }];
                msg.swipeIndex = 0;
                saveSessionsToMetadata();
            }
        } else {
            const newMsg = addMessage(session, 'assistant', fullText, {
                reasoning: fullReasoning || null,
                reasoningMs: storedReasoningMs,
                reasoningRounds: reasoningRounds || undefined,
                toolCalls: state.activeToolCalls.length ? _compactToolCallsForStorage(state.activeToolCalls) : undefined,
            });
            newMsg.swipes = [{
                content: fullText,
                reasoning: fullReasoning || null,
                reasoningMs: storedReasoningMs,
                reasoningRounds: reasoningRounds || undefined,
            }];
            newMsg.swipeIndex = 0;
            saveSessionsToMetadata();
            appendMsgEl(newMsg);
        }

        _refreshSwipeBars(session);
        state.activeToolCalls = [];

        // A reply that thought but wrote nothing almost always ran out of Max Tokens while
        // thinking. When streaming, SillyTavern does not pass the finish reason on, so this
        // outcome is the reliable signal.
        const thoughtButNoAnswer = !fullText.trim() && !!fullReasoning?.trim();
        if (hitMaxTokens || thoughtButNoAnswer) {
            const limit = parseInt(settings.maxTokens) || 8200;
            const why = thoughtButNoAnswer
                ? `The model stopped after thinking, before writing an answer. This usually means its thinking used up the Max Tokens limit (${limit}).`
                : `The reply was cut off at the Max Tokens limit (${limit}).`;
            toastr.warning(`${why} Raise Max Tokens in Copilot settings, or lower the model's reasoning effort.`, EXT_DISPLAY, { timeOut: 20000 });
            _dbgAdd('GEN_MAX_TOKENS', { limit, chars: fullText.length, hasReasoning: !!fullReasoning, finishReasonSeen: hitMaxTokens });
        }

        if (tokensIn > 0) recordStat(SM.tokIn, tokensIn);
        const tokensOut = await estimateTokens(fullText);
        if (tokensOut > 0) recordStat(SM.tokOut, tokensOut);

        playCompletionSound();
        _dbgAdd('GEN_DONE', { chars: fullText?.length || 0, hasReasoning: !!fullReasoning, reasoningMs: storedReasoningMs, tokensOut });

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
    }
}

export function _joinContinuation(existing, continuation) {
    if (!continuation) return existing;
    const trimmed = existing.trimEnd();
    const needsSpace = /[\w.,!?;:'")\]}>]$/.test(trimmed);
    return trimmed + (needsSpace ? ' ' : '') + continuation;
}

export async function runContinue(session, targetMsgId) {
    _dbgAdd('CONTINUE_TRIGGERED', { targetMsgId });

    if (state.generating) return;
    const targetMsg = session.messages.find(m => m.id === targetMsgId);
    if (!targetMsg || targetMsg.role !== 'assistant') return;

    state.generating = true;
    state.activeToolCalls = [];
    const settings = getEffectiveSettings();
    setGeneratingState(true);

    const CONTINUE_PROMPT = 'Continue your response exactly from where you left off. Do not repeat any previously written text.';

    let streamContentEl = null;
    let cursorEl = null;
    let isStreaming = false;
    let streamAccumContinuation = '';
    const originalContent = targetMsg.content;

    const targetEl = document.querySelector(`.scp-msg[data-id="${targetMsgId}"]`);
    if (targetEl) streamContentEl = targetEl.querySelector('.scp-msg-content');

    const liveRender = createRenderThrottle();
    const cleanupCursor = () => {
        liveRender.flush();
        if (cursorEl && cursorEl.parentNode) cursorEl.remove();
        cursorEl = null;
    };

    const onChunk = (text) => {
        isStreaming = true;
        streamAccumContinuation = text;
        if (!cursorEl) {
            cursorEl = document.createElement('span');
            cursorEl.className = 'scp-stream-cursor';
            const bar = document.getElementById('scp-thinking-bar');
            if (bar) bar.style.display = 'flex';
        }
        liveRender.schedule(() => renderContinueChunk(text));
    };

    const renderContinueChunk = (text) => {
        const combined = _joinContinuation(originalContent, text);
        let tcIndex = 0;
        const resC = extractToolCallPlaceholders(combined, tcIndex);
        let procText = resC.text;

        const { content: disp } = getDisplayContent(procText, settings, { streaming: true });
        if (streamContentEl) {
            streamContentEl.innerHTML = renderMarkdown(disp);
            if (cursorEl) streamContentEl.appendChild(cursorEl);
            postProcessHTMLBlocks(streamContentEl);

            if (resC.nextIndex > 0) {
                const liveTCs = parseToolCallsFromText(combined);
                const displayed = liveTCs.map((tc, i) => targetMsg.toolCalls?.[i] || {
                    id: `live_${i}`, name: tc.name, input: tc.input, status: 'done', result: undefined
                });
                postProcessToolCalls(targetEl, displayed);
            }
        }
        smartScrollToBottom();
    };

    const _applyFinalContinuation = (fullCombined) => {
        const { content: disp } = getDisplayContent(fullCombined, settings);
        if (streamContentEl) { streamContentEl.innerHTML = renderMarkdown(disp); postProcessHTMLBlocks(streamContentEl); }
        _renderMsgBodyContent(targetEl, targetMsg);
    };

    try {
        const fullMessages = await assembleMessages(session, settings, CONTINUE_PROMPT);
        const fullPromptText = fullMessages.map(m => m.content).join('\n');

        const tokensIn = await estimateTokens(fullPromptText);

        _dbgAdd('CONTINUE_START', {
            src: settings.connectionSource,
            maxTokens: settings.maxTokens,
            streaming: settings.forceStreaming,
            ctxDepth: settings.contextDepth,
            tokensIn
        });

        const result = await callGenerate(session, settings, CONTINUE_PROMPT, onChunk);
        cleanupCursor();

        if (result === null) {
            if (isStreaming && streamAccumContinuation) {
                const combined = _joinContinuation(originalContent, streamAccumContinuation);
                targetMsg.content = combined;
                if (targetMsg.swipes && targetMsg.swipeIndex !== undefined) {
                    targetMsg.swipes[targetMsg.swipeIndex] = {
                        content: combined,
                        reasoning: targetMsg.reasoning || null,
                        reasoningMs: targetMsg.reasoningMs ?? null,
                        reasoningRounds: targetMsg.reasoningRounds || undefined,
                    };
                }
                saveSessionsToMetadata();
                _applyFinalContinuation(combined);
            }
            return;
        }

        const { text: rawContinuation, reasoning: contReasoning, reasoningMs: contReasoningMs, isMaxTokens } = result;
        processMemoryUpdates(rawContinuation, targetMsgId);
        const continuation = stripMemoryBlock(rawContinuation);
        const combined = _joinContinuation(originalContent, continuation);

        if (isMaxTokens) {
            toastr.warning('Generation stopped: reached Max Response Tokens limit.', EXT_DISPLAY, { timeOut: 10000 });
        }

        targetMsg.content = combined;
        if (contReasoning) {
            const existingRounds = Array.isArray(targetMsg.reasoningRounds) && targetMsg.reasoningRounds.length > 0
                ? [...targetMsg.reasoningRounds]
                : (targetMsg.reasoning ? [{ round: 1, text: targetMsg.reasoning, ms: targetMsg.reasoningMs ?? null }] : []);
            const nextStep = existingRounds.length + 1;
            existingRounds.push({ round: nextStep, text: contReasoning, ms: typeof contReasoningMs === 'number' ? contReasoningMs : null });
            targetMsg.reasoningRounds = existingRounds;
            targetMsg.reasoning = targetMsg.reasoning ? `${targetMsg.reasoning}\n\n${contReasoning}` : contReasoning;
            if (typeof contReasoningMs === 'number') {
                targetMsg.reasoningMs = (typeof targetMsg.reasoningMs === 'number' ? targetMsg.reasoningMs : 0) + contReasoningMs;
            }
        }

        if (targetMsg.swipes && targetMsg.swipeIndex !== undefined) {
            targetMsg.swipes[targetMsg.swipeIndex] = {
                content: combined,
                reasoning: targetMsg.reasoning || null,
                reasoningMs: targetMsg.reasoningMs ?? null,
                reasoningRounds: targetMsg.reasoningRounds || undefined,
            };
        }
        saveSessionsToMetadata();
        _applyFinalContinuation(combined);

        if (tokensIn > 0) recordStat(SM.tokIn, tokensIn);

        const tokensOut = await estimateTokens(continuation);
        if (tokensOut > 0) recordStat(SM.tokOut, tokensOut);

        updateMsgCount(session);
        playCompletionSound();
        _dbgAdd('CONTINUE_DONE', { chars: continuation?.length || 0, tokensOut });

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
    }
}
