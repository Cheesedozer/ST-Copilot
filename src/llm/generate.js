// The three ways to get a reply: a new message, continuing a message, and regenerating one.

import { EXT_DISPLAY } from '../constants.js';
import { state } from '../state.js';
import { getEffectiveSettings, saveSessionsToMetadata, addMessage } from '../session.js';
import { _dbgAdd } from '../utils/util-debug.js';
import { createRenderThrottle } from '../utils/util-dom.js';
import { explainEmptyReply } from '../utils/util-stream-diag.js';
import { formatReasoningLabel } from '../utils/util-reasoning.js';
import { recordStat, SM } from '../features/feature-stats.js';
import { processMemoryUpdates, stripMemoryBlock } from '../features/feature-memory.js';
import { getEnabledTools } from '../features/feature-tools-engine.js';
import { setSessionPreset } from '../features/feature-preset-engine.js';
import { setGeneratingState, showGenerationError, _renderMsgBodyContent, _refreshSwipeBars, _refreshContinueBtns, appendMsgEl, updateSwipeBar, keepSwipeToolCalls } from '../ui/ui-chat.js';
import { ensureReasoningBlock, renderLiveReply, startStreamCursor, streamingToolCalls } from '../ui/live-reply.js';
import { updateMsgCount } from '../ui/token-meter.js';
import { playCompletionSound } from '../ui/ui-widgets.js';
import { assembleMessages, estimateTokens } from './prompt-builder.js';
import { callGenerate } from './client.js';
import { _joinContinuation, buildContinuationRequest, runToolRounds } from './tool-loop.js';
import { _compactToolCallsForStorage, cacheFullToolCalls, getFullToolCalls } from './tool-results.js';

const isBlank = text => !String(text || '').trim();
const maxTokensOf = settings => parseInt(settings.maxTokens) || 8200;
const joinReasoning = (before, added) => before ? `${before}\n\n${added}` : added;

// ─── Shared steps ────────────────────────────────────────────────────────────

/** Throttles redraws and owns the cursor that marks where text is arriving. */
function _createStream(draw) {
    const liveRender = createRenderThrottle();
    let cursorEl = null;
    return {
        liveRender,
        /** Schedules a redraw with the latest chunk. */
        push(...chunk) {
            if (!cursorEl && typeof document !== 'undefined' && typeof document.createElement === 'function') cursorEl = startStreamCursor();
            liveRender.schedule(() => draw(cursorEl, ...chunk));
        },
        finish() {
            liveRender.flush();
            cursorEl?.remove();
            cursorEl = null;
        },
    };
}

/** An empty reply is usually a provider block or an error the host swallowed while streaming. */
function _emptyReplyWarner(fallback) {
    return res => {
        if (!res || !isBlank(res.text) || !isBlank(res.reasoning)) return;
        const why = explainEmptyReply(res.diag);
        toastr.warning(why ? `⚠ The AI returned no text. ${why}` : fallback, EXT_DISPLAY, { timeOut: why ? 30000 : 10000 });
    };
}

/** Runs any tool calls in the first result and reports how the last model turn ended. */
async function _finishWithTools(first, options) {
    const outcome = {
        result: first,
        hitMaxTokens: !!first?.isMaxTokens,
        cutoffInThinking: isBlank(first?.text) && !isBlank(first?.reasoning),
    };
    if (first === null || !getEnabledTools().length) return outcome;
    const loop = await runToolRounds({ ...options, firstResult: first });
    return {
        result: loop.result,
        hitMaxTokens: loop.rounds > 0 ? loop.hitMaxTokens : outcome.hitMaxTokens,
        cutoffInThinking: loop.cutoffInThinking,
    };
}

async function _countPromptTokens(session, settings, pendingPrompt = null) {
    const messages = await assembleMessages(session, settings, pendingPrompt);
    return estimateTokens(messages.map(m => m.content).join('\n'));
}

async function _recordTokens(tokensIn, reply) {
    if (tokensIn > 0) recordStat(SM.tokIn, tokensIn);
    const tokensOut = await estimateTokens(reply);
    if (tokensOut > 0) recordStat(SM.tokOut, tokensOut);
    return tokensOut;
}

/** Saves the tool calls of this turn with the message. */
function _attachToolCalls(msg) {
    if (!state.activeToolCalls.length) return false;
    cacheFullToolCalls(msg.id, state.activeToolCalls);
    msg.toolCalls = _compactToolCallsForStorage(state.activeToolCalls, getEffectiveSettings());
    return true;
}

/** The part of a message that each swipe keeps its own copy of. */
const _swipeOf = msg => ({
    content: msg.content || '',
    reasoning: msg.reasoning || null,
    reasoningMs: msg.reasoningMs ?? null,
    reasoningRounds: msg.reasoningRounds || undefined,
    signature: msg.signature || undefined,
    cutoffReason: msg.cutoffReason || null,
    toolCalls: msg.toolCalls || null,
});

function _reportFailure(err, what) {
    if (state.abortController?.signal?.aborted || err?.message === 'userStopped') return false;
    _dbgAdd('GEN_ERROR', { msg: err?.message || String(err), stack: err?.stack });
    console.error(`[${EXT_DISPLAY}] ${what} failed:`, err);
    showGenerationError(err);
    return true;
}

function _endGeneration() {
    state.generating = false;
    setGeneratingState(false);
    _refreshContinueBtns();
}

// ─── New reply ───────────────────────────────────────────────────────────────

function _addUserMessage(session, userText, attachments) {
    // An attached Chat Completion preset becomes the session's working copy (stored once
    // on the session, not on the message). A newer attachment replaces the older one.
    const atts = (attachments || []).map(a => {
        if (!a.presetPayload) return a;
        setSessionPreset(session, a.presetPayload);
        const { presetPayload: _payload, file: _file, ...rest } = a;
        return rest;
    });
    appendMsgEl(addMessage(session, 'user', userText, { attachments: atts }));
    recordStat(SM.msg);
}

/** Follows a new reply as it streams in. Its message is added when the first chunk arrives. */
function _followNewReply(session, settings) {
    const live = { msg: null, els: {}, active: false, text: '', reasoning: null, reasoningMs: null };
    // Times thinking the provider sends as <think> tags, without timing it itself.
    let tagStart = null;
    let tagMs = null;
    const tagElapsed = () => tagMs ?? (tagStart !== null ? performance.now() - tagStart : null);

    const addPlaceholder = () => {
        live.msg = { id: `msg_${Date.now()}`, role: 'assistant', content: '', reasoning: null, reasoningMs: null, timestamp: Date.now() };
        session.messages.push(live.msg);
        appendMsgEl(live.msg, true);
        const msgEl = document.querySelector(`.scp-msg[data-id="${live.msg.id}"]`);
        if (!msgEl) return;
        const contentEl = msgEl.querySelector('.scp-msg-content');
        live.els = { msgEl, contentEl, ...ensureReasoningBlock(msgEl, contentEl) };
    };

    const stream = _createStream((cursorEl, text, reasoning, reasoningMs, reasoningDone) => {
        renderLiveReply(live.els, {
            text, reasoning, settings, cursorEl,
            reasoningLabel: shown => {
                const onlyTags = !!shown.reasoning && !reasoning;
                if (onlyTags) {
                    tagStart ??= performance.now();
                    if (shown.content && tagMs === null) tagMs = performance.now() - tagStart;
                }
                const done = reasoningDone || (onlyTags && tagMs !== null);
                return formatReasoningLabel(typeof reasoningMs === 'number' ? reasoningMs : tagElapsed(), 1, !done);
            },
            toolCalls: found => found || state.activeToolCalls.length ? streamingToolCalls(`${reasoning || ''}\n${text}`) : null,
        });
    });

    return Object.assign(live, {
        liveRender: stream.liveRender,
        finish: stream.finish,
        tagElapsed,
        onChunk(text, reasoning, reasoningMs, reasoningDone) {
            Object.assign(live, { active: true, text, reasoning });
            if (typeof reasoningMs === 'number') live.reasoningMs = reasoningMs;
            if (!live.msg) addPlaceholder();
            stream.push(text, reasoning, reasoningMs, reasoningDone);
        },
        /** A tool round starts a new model turn; text before it is already saved. */
        startRound() { Object.assign(live, { active: false, text: '' }); },
    });
}

/** After Stop: keeps what had already arrived, or removes the message if nothing had. */
function _keepPartialReply(session, live) {
    const msg = live.msg && session.messages.find(m => m.id === live.msg.id);
    if (!msg) return;
    if (live.active && (live.text || live.reasoning)) {
        msg.content = live.text || '';
        msg.reasoning = live.reasoning || null;
        msg.reasoningMs = live.reasoningMs;
        msg.cutoffReason = live.text ? 'aborted' : 'thinking';
        _attachToolCalls(msg);
        msg.swipes = [_swipeOf(msg)];
        msg.swipeIndex = 0;
        saveSessionsToMetadata();
        if (live.els.msgEl) _renderMsgBodyContent(live.els.msgEl, msg);
        state.activeToolCalls = [];
    } else if (!msg.content && !msg.reasoning) {
        session.messages.splice(session.messages.indexOf(msg), 1);
        live.els.msgEl?.remove();
        updateMsgCount(session);
    }
}

function _saveNewReply(session, live, reply) {
    let msg = live.msg && session.messages.find(m => m.id === live.msg.id);
    const isNew = !live.msg;
    if (isNew) msg = addMessage(session, 'assistant', reply.content, {});
    if (msg) {
        Object.assign(msg, reply);
        if (!_attachToolCalls(msg)) msg.toolCalls = undefined;
        msg.swipes = [_swipeOf(msg)];
        msg.swipeIndex = 0;
    }
    saveSessionsToMetadata();
    if (isNew) appendMsgEl(msg);
    else if (msg && live.els.msgEl) _renderMsgBodyContent(live.els.msgEl, msg);
    _refreshSwipeBars(session);
    state.activeToolCalls = [];
}

export async function runGenerate(session, userText, addUserMsg = true, processedAtts = null) {
    if (state.generating) return;
    state.generating = true;
    state.activeToolCalls = [];
    const settings = getEffectiveSettings();
    setGeneratingState(true);
    const live = _followNewReply(session, settings);

    try {
        if (addUserMsg && (userText || processedAtts?.length)) _addUserMessage(session, userText, processedAtts);

        const tokensIn = await _countPromptTokens(session, settings);
        _dbgAdd('GEN_START', {
            src: settings.connectionSource,
            profile: settings.connectionProfileId || null,
            maxTokens: settings.maxTokens,
            streaming: settings.forceStreaming,
            reasoningEffort: settings.reasoningEffort || 'follow_st',
            ctxDepth: settings.contextDepth,
            tokensIn,
        });

        const first = await callGenerate(session, settings, null, live.onChunk);
        live.finish();
        if (first) first.reasoningMs ??= live.tagElapsed();
        const warnIfEmpty = _emptyReplyWarner('⚠ Generation failed: AI returned an empty response.');
        warnIfEmpty(first);

        const { result, hitMaxTokens, cutoffInThinking } = await _finishWithTools(first, {
            session, settings, excludeMsgId: live.msg?.id ?? null, ...live.els,
            liveRender: live.liveRender, warnIfEmpty, onRoundStart: live.startRound,
        });
        if (result === null) { _keepPartialReply(session, live); return; }

        processMemoryUpdates(result.text, live.msg?.id ?? null);
        const content = stripMemoryBlock(result.text);
        // A reply (or final tool round) that thought but wrote nothing almost always ran out of
        // Max Tokens while thinking. Record cutoffReason so the UI offers 1-click Continue.
        const onlyThought = cutoffInThinking || (isBlank(content) && !isBlank(result.reasoning));
        const cutoffReason = onlyThought ? 'thinking' : (hitMaxTokens ? 'max_tokens' : null);
        const reasoningMs = typeof result.reasoningMs === 'number' ? result.reasoningMs : live.reasoningMs;
        _saveNewReply(session, live, {
            content,
            reasoning: result.reasoning || null,
            reasoningMs,
            reasoningRounds: result.reasoningRounds || undefined,
            signature: result.signature || undefined,
            cutoffReason,
        });

        if (hitMaxTokens || onlyThought) {
            const limit = maxTokensOf(settings);
            toastr.warning(onlyThought
                ? `The model stopped while thinking (Max Tokens: ${limit}). Use "Continue from here" on the message to pick up without re-running tools.`
                : `The reply was cut off at the Max Tokens limit (${limit}). Use "Continue from here" to finish it.`, EXT_DISPLAY, { timeOut: 14000 });
            _dbgAdd('GEN_MAX_TOKENS', { limit, chars: content.length, hasReasoning: !!result.reasoning, cutoffReason, finishReasonSeen: hitMaxTokens });
        }

        const tokensOut = await _recordTokens(tokensIn, content);
        playCompletionSound();
        _dbgAdd('GEN_DONE', { chars: content.length, hasReasoning: !!result.reasoning, reasoningMs, tokensOut, cutoffReason });
    } catch (err) {
        live.finish();
        if (_reportFailure(err, 'Generation')) {
            const inputEl = document.getElementById('scp-input');
            if (inputEl && isBlank(inputEl.value) && userText) inputEl.value = userText;
        }
    } finally {
        _endGeneration();
    }
}

// ─── Continue a reply ────────────────────────────────────────────────────────

/** What a message held before it was continued. New text and thinking are added after it. */
function _continuationBase(msg) {
    const reasoning = msg.reasoning || null;
    let rounds = [];
    if (msg.reasoningRounds?.length) rounds = [...msg.reasoningRounds];
    else if (reasoning) rounds = [{ round: 1, text: reasoning, ms: msg.reasoningMs ?? null }];
    return { content: msg.content || '', reasoning, reasoningMs: typeof msg.reasoningMs === 'number' ? msg.reasoningMs : 0, rounds };
}

function _followContinuation(msg, base, settings) {
    const live = { els: {}, active: false, text: '', reasoning: null, reasoningMs: null };
    const msgEl = typeof document !== 'undefined' ? document.querySelector(`.scp-msg[data-id="${msg.id}"]`) : null;
    if (msgEl) {
        msgEl.querySelectorAll('.scp-cutoff-banner').forEach(b => b.remove());
        const contentEl = msgEl.querySelector('.scp-msg-content');
        live.els = { msgEl, contentEl, ...ensureReasoningBlock(msgEl, contentEl) };
    }
    const stream = _createStream((cursorEl, text, reasoning, reasoningMs, reasoningDone) => {
        if (!msgEl) return;
        const combined = _joinContinuation(base.content, text);
        renderLiveReply(live.els, {
            text: combined, reasoning: reasoning ? joinReasoning(base.reasoning, reasoning) : base.reasoning, settings, cursorEl,
            reasoningLabel: () => {
                const ms = typeof reasoningMs === 'number' ? base.reasoningMs + reasoningMs : (base.reasoningMs || null);
                const steps = Math.max(1, base.rounds.length + (reasoning ? 1 : 0));
                return formatReasoningLabel(ms, steps, !!reasoning && !reasoningDone);
            },
            toolCalls: found => found || state.activeToolCalls.length ? streamingToolCalls(`${reasoning || ''}\n${combined}`) : null,
        });
    });
    return Object.assign(live, {
        liveRender: stream.liveRender,
        finish: stream.finish,
        onChunk(text, reasoning, reasoningMs, reasoningDone) {
            Object.assign(live, { active: true, text: text || '', reasoning: reasoning || null });
            if (typeof reasoningMs === 'number') live.reasoningMs = reasoningMs;
            stream.push(text, reasoning, reasoningMs, reasoningDone);
        },
        startRound() { Object.assign(live, { active: false, text: '' }); },
    });
}

/** Adds a continuation to its message and to the swipe being shown. */
function _saveContinuation(msg, base, msgEl, { text, reasoning, reasoningMs, reasoningRounds, signature, cutoffReason }) {
    msg.content = _joinContinuation(base.content, text);
    msg.cutoffReason = cutoffReason;
    if (signature) msg.signature = signature;
    if (reasoning) {
        const ms = typeof reasoningMs === 'number' ? reasoningMs : null;
        const added = reasoningRounds?.length ? reasoningRounds : [{ text: reasoning, ms }];
        msg.reasoningRounds = [...base.rounds, ...added.map((r, i) => ({ ...r, round: base.rounds.length + i + 1 }))];
        msg.reasoning = joinReasoning(base.reasoning, reasoning);
        if (ms !== null) msg.reasoningMs = base.reasoningMs + ms;
    }
    _attachToolCalls(msg);
    state.activeToolCalls = [];
    if (msg.swipes && msg.swipeIndex !== undefined) msg.swipes[msg.swipeIndex] = _swipeOf(msg);
    saveSessionsToMetadata();
    if (msgEl) _renderMsgBodyContent(msgEl, msg);
}

export async function runContinue(session, targetMsgId, { effortOverride = null } = {}) {
    _dbgAdd('CONTINUE_TRIGGERED', { targetMsgId, effortOverride });

    if (state.generating) return;
    const msg = session.messages.find(m => m.id === targetMsgId);
    if (!msg || msg.role !== 'assistant') return;

    state.generating = true;
    state.activeToolCalls = JSON.parse(JSON.stringify(getFullToolCalls(msg)));
    const existingToolCalls = state.activeToolCalls.length;
    const settings = { ...getEffectiveSettings(), ...(effortOverride ? { reasoningEffort: effortOverride, reasoningBudgetTokens: 0 } : {}) };
    setGeneratingState(true);

    const base = _continuationBase(msg);
    const live = _followContinuation(msg, base, settings);

    try {
        const { tempSession, pendingPrompt, wasThinkingCutoff } = buildContinuationRequest(session, msg);
        const tokensIn = await _countPromptTokens(tempSession, settings, pendingPrompt);
        _dbgAdd('CONTINUE_START', {
            src: settings.connectionSource,
            maxTokens: settings.maxTokens,
            streaming: settings.forceStreaming,
            reasoningEffort: settings.reasoningEffort || 'follow_st',
            wasThinkingCutoff,
            existingToolCalls,
            ctxDepth: settings.contextDepth,
            tokensIn,
        });

        const first = await callGenerate(tempSession, settings, pendingPrompt, live.onChunk);
        live.finish();
        const warnIfEmpty = _emptyReplyWarner('⚠ Continuation returned an empty response.');
        warnIfEmpty(first);

        const { result, hitMaxTokens, cutoffInThinking } = await _finishWithTools(first, {
            session: tempSession, settings, excludeMsgId: null, ...live.els,
            liveRender: live.liveRender, warnIfEmpty, onRoundStart: live.startRound,
            existingPrefixText: base.content,
            existingReasoning: base.reasoning,
            existingReasoningMs: base.reasoningMs,
            existingStepsCount: base.rounds.length,
        });
        if (result === null) {
            // Stopped: keep what had already arrived.
            if (live.active && (live.text || live.reasoning)) {
                _saveContinuation(msg, base, live.els.msgEl, { ...live, cutoffReason: live.text ? 'aborted' : 'thinking' });
            }
            state.activeToolCalls = [];
            return;
        }

        processMemoryUpdates(result.text, targetMsgId);
        const text = stripMemoryBlock(result.text);
        const cutoffReason = cutoffInThinking ? 'thinking' : (hitMaxTokens ? 'max_tokens' : null);
        if (cutoffReason) {
            const limit = maxTokensOf(settings);
            toastr.warning(cutoffReason === 'thinking'
                ? `Continuation stopped while thinking again (Max Tokens: ${limit}). Try "Continue (Low Effort)" or raise Max Tokens.`
                : `Continuation stopped at Max Tokens (${limit}). You can click Continue again.`, EXT_DISPLAY, { timeOut: 14000 });
        }
        _saveContinuation(msg, base, live.els.msgEl, { ...result, text, cutoffReason });

        const tokensOut = await _recordTokens(tokensIn, text);
        updateMsgCount(session);
        playCompletionSound();
        _dbgAdd('CONTINUE_DONE', { chars: text.length, tokensOut, cutoffReason });
    } catch (err) {
        live.finish();
        _reportFailure(err, 'Continuation');
    } finally {
        _endGeneration();
    }
}

// ─── Regenerate as a new swipe ───────────────────────────────────────────────

/** Clears the message on screen and slides in an empty one for the new swipe. */
async function _animateToEmptySwipe(session, msg, wrapEl) {
    const body = wrapEl.querySelector('.scp-msg-body');
    if (body) {
        body.classList.remove('scp-swipe-anim-right', 'scp-swipe-anim-left');
        body.classList.add('scp-swipe-anim-out-left');
        await new Promise(r => setTimeout(r, 150));
    }

    msg.swipes.push({ content: '', reasoning: null, reasoningMs: null });
    msg.swipeIndex = msg.swipes.length - 1;
    Object.assign(msg, { content: '', reasoning: null, reasoningMs: null, reasoningRounds: undefined, signature: undefined, toolCalls: undefined });
    saveSessionsToMetadata();
    updateSwipeBar(wrapEl, session, msg.id);

    const contentEl = wrapEl.querySelector('.scp-msg-content');
    if (contentEl) contentEl.innerHTML = '';
    const els = { msgEl: wrapEl, contentEl, ...ensureReasoningBlock(wrapEl, contentEl) };
    if (els.reasoningBlockEl) els.reasoningBlockEl.style.display = 'none';
    wrapEl.querySelectorAll('.scp-lb-proposal-card, .scp-msg-hist-wrap').forEach(c => c.remove());

    if (body) {
        body.classList.remove('scp-swipe-anim-out-left');
        void body.offsetWidth; // restarts the animation
        body.classList.add('scp-swipe-anim-right');
    }
    return els;
}

export async function regenerateSwipe(session, msgId, wrapEl) {
    if (state.generating) return;
    const msg = session.messages.find(m => m.id === msgId);
    if (!msg) return;
    if (!msg.swipes) {
        msg.swipes = [_swipeOf(msg)];
        msg.swipeIndex = 0;
    }
    keepSwipeToolCalls(msg);

    state.generating = true;
    state.activeToolCalls = [];
    const settings = getEffectiveSettings();
    setGeneratingState(true);
    const els = await _animateToEmptySwipe(session, msg, wrapEl);

    const show = () => {
        saveSessionsToMetadata();
        _renderMsgBodyContent(wrapEl, msg);
        updateSwipeBar(wrapEl, session, msgId);
    };
    const backToPreviousSwipe = () => {
        msg.swipes.pop();
        msg.swipeIndex = msg.swipes.length - 1;
        Object.assign(msg, _swipeOf(msg.swipes[msg.swipeIndex] || {}));
        show();
    };

    const stream = _createStream((cursorEl, text, reasoning, reasoningMs, reasoningDone) => {
        renderLiveReply(els, {
            text, reasoning, settings, cursorEl,
            reasoningLabel: shown => formatReasoningLabel(reasoningMs, 1, !(reasoningDone || (!!shown.content && !reasoning))),
            toolCalls: found => found ? streamingToolCalls(`${reasoning || ''}\n${text}`, 'done') : null,
        });
    });

    try {
        const history = { ...session, messages: session.messages.filter(m => m.id !== msgId) };
        const tokensIn = await _countPromptTokens(history, settings);
        const first = await callGenerate(history, settings, null, stream.push);
        stream.finish();

        const { result, hitMaxTokens, cutoffInThinking } = await _finishWithTools(first, {
            session, settings, excludeMsgId: msgId, ...els, liveRender: stream.liveRender,
        });
        if (result === null) { backToPreviousSwipe(); return; }

        const onlyThought = cutoffInThinking || (isBlank(result.text) && !isBlank(result.reasoning));
        Object.assign(msg, {
            content: result.text,
            reasoning: result.reasoning || null,
            reasoningMs: result.reasoningMs ?? null,
            reasoningRounds: result.reasoningRounds || undefined,
            signature: result.signature || undefined,
            cutoffReason: onlyThought ? 'thinking' : (hitMaxTokens ? 'max_tokens' : null),
        });
        if (!_attachToolCalls(msg)) msg.toolCalls = undefined;
        msg.swipes[msg.swipeIndex] = _swipeOf(msg);
        state.activeToolCalls = [];
        show();

        await _recordTokens(tokensIn, result.text);
        recordStat(SM.regen);
        updateMsgCount(session);
        playCompletionSound();
    } catch (err) {
        stream.finish();
        backToPreviousSwipe();
        _reportFailure(err, 'Regeneration');
    } finally {
        _endGeneration();
    }
}
