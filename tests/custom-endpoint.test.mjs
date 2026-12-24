import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

const { callGenerate } = await import('../src/api.js');
const { state } = await import('../src/state.js');

const realFetch = globalThis.fetch;
const session = { id: 's', messages: [{ id: 'u', role: 'user', content: 'Hi' }] };
const settings = { connectionSource: 'custom', customUrl: 'http://model.test/v1/', customModel: 'm', customKey: 'k', maxTokens: 50 };
let sent;

beforeEach(() => {
    globalThis.__stContext = { characters: [], chat: [], extensionSettings: {}, chatMetadata: {}, name1: 'User' };
});
afterEach(() => { globalThis.fetch = realFetch; });

function answerWith(makeResponse) {
    globalThis.fetch = async (url, init) => {
        sent = { url, init, body: JSON.parse(init.body) };
        return makeResponse(init.signal);
    };
}
const streamOf = chunks => new Response(new ReadableStream({
    start(c) { for (const x of chunks) c.enqueue(new TextEncoder().encode(x)); c.close(); },
}));

test('custom endpoint: joins streamed deltas, even when an event is split across reads', async () => {
    const event = o => `data: ${JSON.stringify(o)}\n\n`;
    const all = ': keep-alive\n\n' + event({ choices: [{ delta: { reasoning_content: 'Hmm' } }] })
        + event({ choices: [{ delta: { content: 'Hel' } }] }) + 'data: {broken\n\n'
        + event({ choices: [{ delta: { content: 'lo' }, finish_reason: 'length' }] }) + 'data: [DONE]\n\n';
    answerWith(() => streamOf(all.match(/[\s\S]{1,11}/g)));
    const seen = [];
    const result = await callGenerate(session, { ...settings, forceStreaming: 'on' }, null, (text, reasoning, _ms, done) => seen.push([text, reasoning, done]));

    assert.deepEqual(seen, [['', 'Hmm', false], ['Hel', 'Hmm', true], ['Hello', 'Hmm', true]]);
    assert.equal(result.text, 'Hello');
    assert.equal(result.isMaxTokens, true);
    assert.equal(typeof result.reasoningMs, 'number');
    assert.equal(sent.url, 'http://model.test/v1/chat/completions');
    assert.equal(sent.init.headers.Authorization, 'Bearer k');
    assert.equal(sent.body.stream, true);
});

test('custom endpoint: reads a whole reply and reports server errors', async () => {
    answerWith(() => Response.json({ choices: [{ message: { content: ' Done ' }, finish_reason: 'stop' }] }));
    const result = await callGenerate(session, { ...settings, forceStreaming: 'off' }, null);
    assert.deepEqual([result.text, result.isMaxTokens], ['Done', false]);

    answerWith(() => new Response('no such model', { status: 404 }));
    await assert.rejects(callGenerate(session, { ...settings, forceStreaming: 'off' }, null), /Custom API Error 404: no such model/);
    assert.equal(state.abortController, null);
});

test('custom endpoint: stopping gives null instead of an error', async () => {
    answerWith(signal => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError')))));
    const pending = callGenerate(session, { ...settings, forceStreaming: 'on' }, null);
    while (!state.abortController) await new Promise(r => setTimeout(r));
    await new Promise(r => setTimeout(r, 5));
    state.abortController.abort();
    assert.equal(await pending, null);
});
