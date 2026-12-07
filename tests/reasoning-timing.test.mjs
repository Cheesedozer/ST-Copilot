import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.document = globalThis.document || { getElementById: () => null, querySelectorAll: () => [], querySelector: () => null };

const { deepExtract, resolveReasoningParams, callGenerate, runToolRounds, buildContinuationRequest, cacheFullToolCalls, runContinue, _joinContinuation } = await import('../src/api.js');
const { getDisplayContent, formatReasoningLabel } = await import('../src/utils/util-reasoning.js');

test('deepExtract handles Anthropic SSE content_block_delta (thinking_delta, text_delta, signature_delta)', () => {
    const r1 = deepExtract({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'Let me check...' } });
    assert.equal(r1.r, 'Let me check...');
    assert.equal(r1.t, '');

    const r2 = deepExtract({ type: 'content_block_delta', delta: { type: 'signature_delta', signature: 'sig_abc' } });
    assert.equal(r2.sig, 'sig_abc');
    assert.equal(r2.isSigDelta, true);

    const r3 = deepExtract({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Final answer' } });
    assert.equal(r3.t, 'Final answer');
});

test('deepExtract extracts OpenRouter reasoning_details and Gemini/Claude thought signatures', () => {
    const orChunk = {
        choices: [{
            message: {
                content: 'Hello',
                reasoning_details: [
                    { type: 'reasoning.summary', summary: 'Summarized thought', signature: 'or_sig_1' },
                ],
            },
        }],
    };
    const extOr = deepExtract(orChunk);
    assert.equal(extOr.t, 'Hello');
    assert.equal(extOr.r, 'Summarized thought');
    assert.equal(extOr.sig, 'or_sig_1');

    const geminiChunk = {
        candidates: [{
            content: {
                parts: [
                    { thought: true, text: 'Gemini thinking...', thoughtSignature: 'gem_sig_42' },
                    { text: 'Gemini reply' },
                ],
            },
        }],
    };
    const extGem = deepExtract(geminiChunk);
    assert.equal(extGem.r, 'Gemini thinking...');
    assert.equal(extGem.t, 'Gemini reply');
    assert.equal(extGem.sig, 'gem_sig_42');

    const stChunk = { text: 'Hi', state: { reasoning: 'Thinking', signature: 'st_sig_9' } };
    const extSt = deepExtract(stChunk);
    assert.equal(extSt.sig, 'st_sig_9');
});

test('getDisplayContent extracts multiple <think>/<thinking> blocks and unclosed streaming tags', () => {
    const multi = '<think>First thought</think>Hello <thinking>Second thought</thinking> world!';
    const res = getDisplayContent(multi, {});
    assert.equal(res.reasoning, 'First thought\n\nSecond thought');
    assert.equal(res.content, 'Hello  world!');

    const unclosed = '<think>Still thinking about lorebook...';
    const resStream = getDisplayContent(unclosed, {}, { streaming: true });
    assert.equal(resStream.reasoning, 'Still thinking about lorebook...');
    assert.equal(resStream.content, '');

    // Non-streaming leaves unclosed tag alone so partial edits aren't lost silently.
    const resFinal = getDisplayContent(unclosed, {}, { streaming: false });
    assert.equal(resFinal.reasoning, null);
    assert.equal(resFinal.content, unclosed);
});

test('formatReasoningLabel formats single-step, multi-step, in-progress, and untimed labels', () => {
    assert.equal(formatReasoningLabel(2400, 1, false), 'Thought for 2.4s');
    assert.equal(formatReasoningLabel(5100, 3, false), 'Thought for 5.1s (3 steps)');
    assert.equal(formatReasoningLabel(null, 1, false), 'Thoughts');
    assert.equal(formatReasoningLabel(null, 2, false), 'Thoughts (2 steps)');
    assert.equal(formatReasoningLabel(1200, 2, true), 'Thinking (step 2) for 1.2s…');
});

test('resolveReasoningParams maps follow_st, off, min..max accurately without clamping', () => {
    assert.deepEqual(resolveReasoningParams({ reasoningEffort: 'follow_st' }).mode, 'follow_st');
    assert.deepEqual(resolveReasoningParams({ reasoningEffort: 'follow_st' }).fields, {});

    const off = resolveReasoningParams({ reasoningEffort: 'off' });
    assert.equal(off.mode, 'off');
    assert.deepEqual(off.fields, { include_reasoning: false });

    for (const effort of ['min', 'low', 'medium', 'high', 'max']) {
        const res = resolveReasoningParams({ reasoningEffort: effort });
        assert.equal(res.mode, 'override');
        assert.equal(res.effort, effort);
        assert.deepEqual(res.fields, { reasoning_effort: effort, include_reasoning: true });
    }
});

test('streaming timer freezes on first visible text and trailing empty chunk does not wipe text', async () => {
    const chunks = [];
    async function* fakeStream() {
        yield { text: '', state: { reasoning: 'Step A', signature: 'sig_1' } };
        await new Promise(r => setTimeout(r, 35));
        yield { text: '', state: { reasoning: 'Step A + B', signature: 'sig_1' } };
        await new Promise(r => setTimeout(r, 15));
        yield { text: 'Visible answer', state: { reasoning: 'Step A + B', signature: 'sig_1' } };
        await new Promise(r => setTimeout(r, 60));
        // Trailing visible chunk — reasoningMs MUST remain frozen near ~50ms, NOT grow to ~110ms!
        yield { text: 'Visible answer complete', state: { reasoning: 'Step A + B', signature: 'sig_1' } };
        // Trailing metadata-only chunk with empty text — MUST NOT wipe accumulated text!
        yield { text: '', state: { reasoning: 'Step A + B', signature: 'sig_1' } };
    }

    globalThis.__stContext = {
        mainApi: 'openai',
        chatCompletionSettings: { chat_completion_source: 'claude', claude_model: 'claude-opus-4-6' },
        ChatCompletionService: { processRequest: async () => fakeStream() },
        characters: [],
        name1: 'User',
        extensionSettings: { st_copilot: {} },
        getRequestHeaders: () => ({}),
    };

    const res = await callGenerate(
        { id: 's1', messages: [{ role: 'user', content: 'hi' }] },
        { connectionSource: 'default', forceStreaming: 'on', maxTokens: 4000, reasoningEffort: 'follow_st' },
        null,
        (t, r, rMs, rDone) => chunks.push({ t, r, rMs, rDone }),
    );

    assert.equal(res.text, 'Visible answer complete');
    assert.equal(res.reasoning, 'Step A + B');
    assert.equal(res.signature, 'sig_1');
    assert.ok(typeof res.reasoningMs === 'number' && res.reasoningMs >= 30 && res.reasoningMs < 95,
        `expected frozen reasoningMs between 30-95ms, got ${res.reasoningMs}`);
    // Verify the frozen ms did NOT jump on the subsequent text chunk 60ms later:
    const doneChunks = chunks.filter(c => c.rDone);
    assert.ok(doneChunks.length >= 2);
    assert.equal(doneChunks[0].rMs, doneChunks[doneChunks.length - 1].rMs);
});

test('runToolRounds excludes tool time, tracks multi-step reasoningRounds, and forwards signature to next round', async () => {
    const sentMessages = [];
    let callCount = 0;

    async function* round2Stream() {
        yield { text: '', state: { reasoning: 'Round 2 thought', signature: 'sig_r2' } };
        await new Promise(r => setTimeout(r, 25));
        yield { text: 'Final answer after tool', state: { reasoning: 'Round 2 thought', signature: 'sig_r2' } };
    }

    globalThis.__stContext = {
        mainApi: 'openai',
        chatCompletionSettings: { chat_completion_source: 'makersuite', google_model: 'gemini-3-pro' },
        ChatCompletionService: {
            processRequest: async (req) => {
                callCount++;
                sentMessages.push(req.messages);
                return round2Stream();
            },
        },
        characters: [{ name: 'Alice', avatar: 'Alice.png', description: 'Hero' }],
        characterId: 0,
        chat: [{ is_user: true, mes: 'hello world' }],
        name1: 'User',
        extensionSettings: { st_copilot: { toolsEnabled: true, toolsEnabled_search_chat: true } },
        getRequestHeaders: () => ({}),
    };

    const session = { id: 's1', messages: [{ id: 'u1', role: 'user', content: 'search chat' }] };
    const firstResult = {
        text: 'Let me check.\n```tool_call\n{"name":"search_chat","input":{"query":"hello"}}\n```',
        reasoning: 'Round 1 thought',
        reasoningMs: 40,
        signature: 'sig_r1',
        isMaxTokens: false,
    };

    const { result, rounds } = await runToolRounds({
        session,
        settings: { connectionSource: 'default', forceStreaming: 'on', toolsMaxRounds: 3, maxTokens: 4000 },
        firstResult,
        excludeMsgId: null,
        msgEl: null,
        contentEl: null,
        liveRender: { schedule: fn => fn(), flush: () => {} },
    });

    assert.equal(rounds, 1);
    assert.equal(callCount, 1);
    assert.equal(result.reasoningRounds?.length, 2);
    assert.equal(result.reasoningRounds[0].text, 'Round 1 thought');
    assert.equal(result.reasoningRounds[0].ms, 40);
    assert.equal(result.reasoningRounds[1].text, 'Round 2 thought');
    assert.ok(result.reasoningMs > 40);
    assert.equal(result.signature, 'sig_r2');

    // Verify thought signature from round 1 was carried onto the assistant message sent to round 2!
    const round2Msgs = sentMessages[0];
    const assistWithSig = round2Msgs.find(m => m.role === 'assistant' && m.signature === 'sig_r1');
    assert.ok(assistWithSig, 'Round 1 thought signature must be forwarded on the assistant message in round 2');
});

test('buildContinuationRequest handles thinking cutoff without empty assistant turn and preserves completed tool results + thinking', () => {
    const targetNoTools = {
        id: 'a1',
        role: 'assistant',
        content: '',
        reasoning: 'I was analyzing the plot arc and decided on three options...',
        cutoffReason: 'thinking',
    };
    const sess1 = {
        id: 's1',
        messages: [
            { id: 'u1', role: 'user', content: 'Give me plot twists.' },
            targetNoTools,
        ],
    };
    const req1 = buildContinuationRequest(sess1, targetNoTools);
    assert.equal(req1.wasThinkingCutoff, true);
    assert.equal(req1.pendingPrompt, null);
    assert.equal(req1.tempSession.messages.length, 1, 'Must merge onto prior user turn with zero empty assistant turns');
    assert.ok(req1.tempSession.messages[0].content.includes('<interrupted_thinking>'));
    assert.ok(req1.tempSession.messages[0].content.includes('decided on three options'));

    // With completed tool calls (full results cached in memory)
    const targetWithTools = {
        id: 'a2',
        role: 'assistant',
        content: '```tool_call\n{"name":"search_chat","input":{"queries":["castle"]}}\n```',
        reasoning: 'Round 1 thought\n\nRound 2 thought cut off before writing final answer...',
        signature: 'sig_claude_1',
        cutoffReason: 'thinking',
        toolCalls: [{ id: 'tc1', name: 'search_chat', input: { queries: ['castle'] }, status: 'done', result: 'compact' }],
    };
    cacheFullToolCalls('a2', [{ id: 'tc1', name: 'search_chat', input: { queries: ['castle'] }, status: 'done', result: { found: 1, fullDetail: 'UNTRUNCATED_RESULT' } }]);

    const sess2 = {
        id: 's2',
        messages: [
            { id: 'u2', role: 'user', content: 'Find the castle scene.' },
            targetWithTools,
        ],
    };
    const req2 = buildContinuationRequest(sess2, targetWithTools);
    assert.equal(req2.wasThinkingCutoff, true);
    assert.equal(req2.pendingPrompt, null);
    assert.equal(req2.tempSession.messages.length, 3);
    assert.equal(req2.tempSession.messages[1].role, 'assistant');
    assert.equal(req2.tempSession.messages[1].signature, 'sig_claude_1');
    assert.equal(req2.tempSession.messages[2].role, 'user');
    assert.ok(req2.tempSession.messages[2].content.includes('UNTRUNCATED_RESULT'), 'Full cached tool result must be re-injected');
    assert.ok(req2.tempSession.messages[2].content.includes('<interrupted_thinking>'));
});

test('runContinue resumes after Claude thinking cutoff with tool calls, executes new tool calls, merges reasoning, and honors effortOverride', async () => {
    let callIdx = 0;
    const sentPayloads = [];

    globalThis.__stContext = {
        mainApi: 'openai',
        chat: [{ is_user: false, name: 'Aria', mes: 'The secret door opened at midnight.' }],
        characters: [{ name: 'Aria', avatar: 'aria.png', data: {} }],
        characterId: 0,
        name1: 'User',
        name2: 'Aria',
        chatCompletionSettings: { chat_completion_source: 'claude', claude_model: 'claude-opus-4-6' },
        extensionSettings: {
            st_copilot: {
                connectionSource: 'default',
                forceStreaming: 'on',
                toolsEnabled: true,
                toolsEnabled_get_chat_stats: true,
                toolsMaxRounds: 3,
                reasoningEffort: 'high',
                maxTokens: 8200,
                contextDepth: 0,
            },
        },
        saveSettingsDebounced: () => {},
        getRequestHeaders: () => ({}),
        ChatCompletionService: {
            processRequest: async (payload) => {
                sentPayloads.push(JSON.parse(JSON.stringify(payload)));
                callIdx++;
                if (callIdx === 1) {
                    return (async function* () {
                        yield { text: '', state: { reasoning: 'Continuing from my saved notes, let me check chat stats too.' } };
                        yield {
                            text: '```tool_call\n{"name":"get_chat_stats","input":{}}\n```',
                            state: {
                                reasoning: 'Continuing from my saved notes, let me check chat stats too.',
                                signature: 'sig_cont_1',
                            },
                        };
                    })();
                }
                return (async function* () {
                    yield { text: '', state: { reasoning: 'Got the stats, now writing the answer.' } };
                    yield {
                        text: 'Here is the complete answer using both the earlier search and chat stats.',
                        state: {
                            reasoning: 'Got the stats, now writing the answer.',
                            signature: 'sig_cont_2',
                        },
                    };
                })();
            },
        },
    };

    const targetMsg = {
        id: 'ast_cutoff',
        role: 'assistant',
        content: '```tool_call\n{"name":"search_chat","input":{"queries":["midnight"]}}\n```',
        reasoning: 'Initial thinking that got cut off after search_chat...',
        reasoningMs: 1200,
        reasoningRounds: [{ round: 1, text: 'Initial thinking that got cut off after search_chat...', ms: 1200 }],
        signature: 'sig_orig',
        cutoffReason: 'thinking',
        toolCalls: [{ id: 'tc_prev', name: 'search_chat', input: { queries: ['midnight'] }, status: 'done', result: { found: 1 } }],
        swipes: [{ content: '', reasoning: 'Initial thinking...', cutoffReason: 'thinking' }],
        swipeIndex: 0,
    };
    cacheFullToolCalls('ast_cutoff', targetMsg.toolCalls);

    const session = {
        id: 'sess_cont',
        messages: [
            { id: 'u_cont', role: 'user', content: 'Check midnight events and stats.' },
            targetMsg,
        ],
    };

    await runContinue(session, 'ast_cutoff', { effortOverride: 'low' });

    assert.equal(callIdx, 2, 'Continuation must run its own tool round and produce final answer');
    assert.equal(sentPayloads[0].reasoning_effort, 'low', 'effortOverride must be applied to continuation request');
    assert.equal(globalThis.__stContext.extensionSettings.st_copilot.reasoningEffort, 'high', 'Saved effort setting must NOT be mutated');
    assert.ok(targetMsg.content.includes('Here is the complete answer'));
    assert.equal(targetMsg.cutoffReason, null, 'cutoffReason must clear once finished');
    assert.equal(targetMsg.toolCalls.length, 2, 'Previous + new tool calls must both be preserved');
    assert.equal(targetMsg.toolCalls[0].name, 'search_chat');
    assert.equal(targetMsg.toolCalls[1].name, 'get_chat_stats');
    assert.equal(targetMsg.reasoningRounds.length, 3, 'All 3 reasoning rounds (1 original + 2 continuation) must be tracked');
    assert.equal(targetMsg.signature, 'sig_cont_2');
});

test('_joinContinuation handles empty existing text and fenced tool_call endings cleanly', () => {
    assert.equal(_joinContinuation('', 'Hello'), 'Hello');
    assert.equal(_joinContinuation('```tool_call\n{"name":"a"}\n```', 'Done.'), '```tool_call\n{"name":"a"}\n```\n\nDone.');
    assert.equal(_joinContinuation('First sentence.', 'Second.'), 'First sentence. Second.');
});
