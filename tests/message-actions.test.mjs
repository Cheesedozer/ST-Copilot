import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const MA = await import('../src/features/feature-message-actions.js');

beforeEach(() => {
    globalThis.__stContext = {
        name1: 'Alex',
        name2: 'Seraphina',
        chat: [
            { is_user: false, name: 'Seraphina', mes: 'The bells of Eldoria tolled at dusk.' },
            { is_user: true, name: 'Alex', mes: 'I step forward and offer the sealed parchment.' },
        ],
    };
});

test('normalizeChatMessageActionMode accepts bar, menu, off and defaults invalid values to bar', () => {
    assert.equal(MA.normalizeChatMessageActionMode('bar'), 'bar');
    assert.equal(MA.normalizeChatMessageActionMode('menu'), 'menu');
    assert.equal(MA.normalizeChatMessageActionMode('off'), 'off');
    assert.equal(MA.normalizeChatMessageActionMode('unknown'), 'bar');
    assert.equal(MA.normalizeChatMessageActionMode(null), 'bar');
});

test('togglePickedMessageIndex toggles message indices cleanly and preserves sorted order', () => {
    const r1 = MA.togglePickedMessageIndex([5, 1], 3);
    assert.deepEqual(r1.next, [1, 3, 5]);
    assert.equal(r1.pinned, true);

    const r2 = MA.togglePickedMessageIndex(r1.next, 3);
    assert.deepEqual(r2.next, [1, 5]);
    assert.equal(r2.pinned, false);
});

test('getChatMessageByIndex and buildMessageActionPrompt format ask, rewrite, and continuity prompts accurately', () => {
    const msg = MA.getChatMessageByIndex(0);
    assert.equal(msg.index, 0);
    assert.equal(msg.speaker, 'Seraphina');
    assert.equal(msg.isUser, false);

    const ask = MA.buildMessageActionPrompt('ask', msg);
    assert.equal(ask, 'Regarding chat message #0 (Seraphina): ');

    const rewrite = MA.buildMessageActionPrompt('rewrite', msg);
    assert.match(rewrite, /chat message #0 \(Seraphina\)/);
    assert.match(rewrite, /polish and rewrite chat message #0/i);

    const continuity = MA.buildMessageActionPrompt('continuity', msg);
    assert.match(continuity, /Check chat message #0 for continuity/);
    assert.match(continuity, /Persona Scenario Notes/);
});
