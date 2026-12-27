import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.document = globalThis.document || { getElementById: () => null };
const { assembleMessages, buildToolResultHistory, _compactToolCallsForStorage, parseCharLimit, cacheFullToolCalls, callGenerate, getFullToolCalls } = await import('../src/api.js');
const { navigateSwipe } = await import('../src/ui/ui-chat.js?real');

const call = (id, result, name = 'search_chat') => ({ id, name, input: {}, status: 'done', result });
const reply = (id, toolCalls, extra = {}) => ({ id, role: 'assistant', content: `answer ${id}`, toolCalls, ...extra });

test('a follow-up question is sent with the results of the earlier tool calls, right after that reply', async () => {
    globalThis.__stContext = { characters: [], name1: 'User', extensionSettings: { st_copilot: {} } };
    const session = { id: 's', messages: [
        { id: 'u1', role: 'user', content: 'Who is the king?' },
        reply('a1', [call('t1', { king: 'Aldric' }), call('t2', 'The human chose option B', 'ask_user')]),
        { id: 'u2', role: 'user', content: 'What else did it say?' },
    ] };
    const sent = (await assembleMessages(session, { contextDepth: 0 }, null)).slice(1);
    assert.deepEqual(sent.map(m => m.role), ['user', 'assistant', 'user', 'user']);
    assert.match(sent[2].content, /<earlier_tool_results>[\s\S]*Aldric[\s\S]*option B/);
    assert.equal(sent[3].content, 'What else did it say?');
});

test('results are limited, newest reply first, and removed ones are marked', () => {
    const messages = Array.from({ length: 6 }, (_, i) => reply(`m${i}`, [call(`c${i}`, String(i).repeat(9000))]));
    const history = buildToolResultHistory(messages);
    const newest = history.get(messages[5]);
    assert.ok(newest.includes('5'.repeat(8000)) && !newest.includes('5'.repeat(8001)));
    assert.match(newest, /removed to save space/);
    assert.ok(!history.get(messages[0]).includes('00'));
    assert.match(history.get(messages[0]), /<tool_result name="search_chat" status="done">\n\(removed to save space/);
    assert.ok([...history.values()].join('').length < 36000);
});

test('the limits can be changed, and 0 sends and saves everything', () => {
    const messages = Array.from({ length: 6 }, (_, i) => reply(`n${i}`, [call(`d${i}`, String(i).repeat(50000))]));
    const all = [...buildToolResultHistory(messages, { toolResultChars: 0, toolHistoryChars: 0 }).values()].join('');
    for (let i = 0; i < 6; i++) assert.ok(all.includes(String(i).repeat(50000)));
    assert.doesNotMatch(all, /removed to save space/);

    const small = buildToolResultHistory(messages, { toolResultChars: 10, toolHistoryChars: 0 }).get(messages[0]);
    assert.match(small, /\n0{10}\n… \(removed/);

    const saved = settings => _compactToolCallsForStorage(messages[0].toolCalls, settings)[0].result;
    assert.equal(saved({ toolResultChars: 0 }).length, 50000);
    assert.match(saved({}), /42,000 more characters not saved/);

    assert.deepEqual(['0', '500', '', '-5'].map(v => parseCharLimit(v, 8000)), [0, 500, 8000, 8000]);
});

test('an unfinished call says so', () => {
    const msg = reply('stopped', [{ id: 'x', name: 'search_chat', input: {}, status: 'running' }]);
    assert.match(buildToolResultHistory([msg]).get(msg), /did not finish/);
});

test('each swipe keeps its own tool results', () => {
    const msg = reply('sw', [call('new', 'short new')], {
        swipes: [{ content: 'old', toolCalls: [call('old', 'old result')] }, { content: 'new' }], swipeIndex: 1,
    });
    cacheFullToolCalls('sw', [call('new', 'full new')]);
    const session = { id: 's', messages: [msg] };
    navigateSwipe(session, 'sw', -1);
    assert.deepEqual(getFullToolCalls(msg).map(c => c.result), ['old result']);
    navigateSwipe(session, 'sw', 1);
    assert.deepEqual(getFullToolCalls(msg).map(c => c.result), ['full new']);
});

test('signatures only go to, and are only kept from, models that take them back', async () => {
    const origFetch = window.fetch;
    let sent;
    window.fetch = async (_url, opts) => { sent = JSON.parse(opts.body); return new Response('{}'); };
    try {
        for (const [source, model, takes] of [
            ['claude', 'claude-opus-4-6', false],
            ['openrouter', 'anthropic/claude-opus-4.6', false],
            ['openrouter', 'google/gemini-3-pro', true],
            ['makersuite', 'gemini-3-pro', true],
        ]) {
            globalThis.__stContext = {
                mainApi: 'openai', characters: [], name1: 'User', extensionSettings: { st_copilot: {} },
                chatCompletionSettings: { chat_completion_source: source },
                getChatCompletionModel: () => model,
                ChatCompletionService: { processRequest: async payload => {
                    await window.fetch('/api/backends/chat-completions/generate', { method: 'POST', body: JSON.stringify(payload) });
                    return { text: 'ok', signature: 'new_sig' };
                } },
            };
            const session = { id: 's', messages: [reply('a', undefined, { signature: 'old_sig' }), { role: 'user', content: 'hi' }] };
            const result = await callGenerate(session, { connectionSource: 'default', forceStreaming: 'off', contextDepth: 0 }, null);
            assert.equal(sent.messages.some(m => 'signature' in m), takes, `${source} ${model}`);
            assert.equal(result.signature, takes ? 'new_sig' : null, `${source} ${model}`);
        }
    } finally {
        window.fetch = origFetch;
    }
});
