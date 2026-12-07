import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.document = globalThis.document || { getElementById: () => null, querySelectorAll: () => [], querySelector: () => null };

const { deepExtract, resolveReasoningParams, callGenerate, runToolRounds } = await import('../src/api.js');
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
