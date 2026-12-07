import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.document = globalThis.document || { getElementById: () => null };
const { _getLiveConnection, _liveChatCompletionFields } = await import('../src/api.js');

test('reads the live chat-completion model after switching from Claude to Gemini', () => {
    const oai = { chat_completion_source: 'claude', claude_model: 'claude-opus-5-5', google_model: 'gemini-argon-4' };
    const ctx = { mainApi: 'openai', chatCompletionSettings: oai };
    assert.equal(_getLiveConnection(ctx).model, 'claude-opus-5-5');

    oai.chat_completion_source = 'makersuite';
    const live = _getLiveConnection(ctx);
    assert.equal(live.source, 'makersuite');
    assert.equal(live.model, 'gemini-argon-4');
    assert.deepEqual(_liveChatCompletionFields(live), { chat_completion_source: 'makersuite', model: 'gemini-argon-4' });
});

test('prefers SillyTavern\'s own model resolver when available', () => {
    const ctx = {
        mainApi: 'openai',
        chatCompletionSettings: { chat_completion_source: 'openrouter', openrouter_model: 'stale' },
        getChatCompletionModel: () => 'resolved-model',
    };
    assert.equal(_getLiveConnection(ctx).model, 'resolved-model');
});

test('passes custom endpoint and reverse proxy from live settings', () => {
    const live = _getLiveConnection({ mainApi: 'openai', chatCompletionSettings: {
        chat_completion_source: 'custom', custom_model: 'm', custom_url: 'http://x/v1',
    } });
    assert.deepEqual(_liveChatCompletionFields(live), { chat_completion_source: 'custom', model: 'm', custom_url: 'http://x/v1' });
});

test('no chat-completion overrides for text completion APIs', () => {
    const live = _getLiveConnection({ mainApi: 'textgenerationwebui', textCompletionSettings: { type: 'koboldcpp' } });
    assert.deepEqual(_liveChatCompletionFields(live), {});
});

test('follow_st preserves ST reasoning_effort auto/min/max; explicit override sets reasoning_effort', async () => {
    const { callGenerate } = await import('../src/api.js');
    const capturedBodies = [];
    const origFetch = globalThis.fetch;
    globalThis.window = globalThis.window || globalThis;
    globalThis.window.fetch = async (url, opts) => {
        capturedBodies.push(JSON.parse(opts.body));
        return {
            ok: true,
            status: 200,
            clone: () => ({ text: async () => '' }),
            json: async () => ({ choices: [{ message: { content: 'ok' } }] }),
        };
    };

    try {
        for (const [effortSetting, incomingEffort, expectedEffort, expectedInclude] of [
            ['follow_st', 'auto', 'auto', true],
            ['follow_st', 'max', 'max', true],
            ['follow_st', 'min', 'min', true],
            ['high', 'auto', 'high', true],
            ['off', 'high', undefined, false],
        ]) {
            capturedBodies.length = 0;
            globalThis.__stContext = {
                mainApi: 'openai',
                chatCompletionSettings: { chat_completion_source: 'claude', claude_model: 'claude-opus-4-6' },
                ChatCompletionService: {
                    processRequest: async (payload) => {
                        await window.fetch('/api/backends/chat-completions/generate', {
                            method: 'POST',
                            body: JSON.stringify({
                                chat_completion_source: 'claude',
                                model: 'claude-opus-4-6',
                                reasoning_effort: incomingEffort,
                                include_reasoning: true,
                                ...payload,
                            }),
                        });
                        return { text: 'ok' };
                    },
                },
                characters: [],
                name1: 'User',
                extensionSettings: { st_copilot: {} },
                getRequestHeaders: () => ({}),
            };
            await callGenerate(
                { id: 's1', messages: [{ role: 'user', content: 'test' }] },
                { connectionSource: 'default', forceStreaming: 'off', maxTokens: 1000, reasoningEffort: effortSetting },
                null,
            );
            assert.equal(capturedBodies.length, 1);
            assert.equal(capturedBodies[0].reasoning_effort, expectedEffort, `failed for setting=${effortSetting} incoming=${incomingEffort}`);
            assert.equal(capturedBodies[0].include_reasoning, expectedInclude, `include_reasoning failed for setting=${effortSetting}`);
        }
    } finally {
        globalThis.window.fetch = origFetch;
    }
});
