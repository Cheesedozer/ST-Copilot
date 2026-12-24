import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

globalThis.document = globalThis.document || { getElementById: () => null };
const { callGenerate } = await import('../src/api.js');
const { tapRequest } = await import('../src/llm/request-tap.js');

const URL = '/api/backends/chat-completions/generate';
let sent;
let hostFetch;
let gate;

beforeEach(() => {
    sent = [];
    gate = Promise.resolve();
    hostFetch = async (url, init) => {
        sent.push(JSON.parse(init.body));
        await gate;
        return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }));
    };
    globalThis.window.fetch = hostFetch;
    const request = async payload => (await window.fetch(URL, { method: 'POST', body: JSON.stringify(payload) })).json();
    globalThis.__stContext = {
        mainApi: 'openai',
        chatCompletionSettings: { chat_completion_source: 'openai', openai_model: 'copilot-model' },
        ChatCompletionService: { processRequest: request },
        ConnectionManagerRequestService: {
            getSupportedProfiles: () => [{ id: 'p1', name: 'Profile' }],
            sendRequest: (id, messages, maxTokens, options, override) => request({ messages, model: 'profile-model', reasoning_effort: 'low', ...override }),
        },
        characters: [],
        name1: 'User',
        extensionSettings: { st_copilot: {} },
        getRequestHeaders: () => ({}),
    };
});

const run = settings => callGenerate(
    { id: 's', messages: [{ role: 'user', content: 'copilot question' }] },
    { connectionSource: 'default', forceStreaming: 'off', maxTokens: 100, reasoningEffort: 'max', ...settings },
    null,
);
const until = async cond => { while (!cond()) await new Promise(r => setTimeout(r, 1)); };

test('a main-chat request during a Copilot request is sent exactly as the host built it', async () => {
    let open;
    gate = new Promise(r => { open = r; });
    const copilot = run({});
    await until(() => sent.length === 1);

    const main = { chat_completion_source: 'claude', model: 'main-model', reasoning_effort: 'low', custom_prompt_post_processing: '', messages: [{ role: 'user', content: 'hi', name: 'Alex' }] };
    const mainDone = window.fetch(URL, { method: 'POST', body: JSON.stringify(main) });
    open();
    await Promise.all([copilot, mainDone]);

    assert.deepEqual(sent[1], main);
    assert.equal(sent[0].model, 'copilot-model');
    assert.equal(sent[0].reasoning_effort, 'max');
});

test('the private marker never reaches the server, and fetch is restored afterwards', async () => {
    const result = await run({});
    assert.equal(result.text, 'ok');
    assert.equal(result.diag.finishReason, 'stop');
    assert.ok(!JSON.stringify(sent).includes('__scp_'));
    assert.equal(window.fetch, hostFetch);
});

test('connection profiles get the thinking effort through the host override', async () => {
    await run({ connectionSource: 'profile', connectionProfileId: 'p1' });
    assert.equal(sent[0].model, 'profile-model');
    assert.equal(sent[0].reasoning_effort, 'max');
    assert.ok(!JSON.stringify(sent).includes('__scp_'));
});

test('overlapping taps restore fetch no matter which one ends first', async () => {
    const a = tapRequest();
    const b = tapRequest();
    a.release();
    assert.notEqual(window.fetch, hostFetch);
    b.release();
    assert.equal(window.fetch, hostFetch);
});

test('a wrapper installed by another extension is left in place', async () => {
    const tap = tapRequest();
    const inner = window.fetch;
    const other = (...args) => inner(...args);
    window.fetch = other;
    tap.release();
    assert.equal(window.fetch, other);
    await window.fetch(URL, { body: '{"model":"x"}' });
    assert.deepEqual(sent, [{ model: 'x' }]);
});
