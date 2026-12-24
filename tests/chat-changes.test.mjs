import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const { applyChatChanges, parseChatChangesFromText } = await import('../src/features/feature-chatedit-engine.js');
const { describeTarget, previewChatChange, shiftAfterDelete, validateChatChange } = await import('../src/features/chat-changes.js');

let ctx, saves, commands;
beforeEach(() => {
    saves = [];
    commands = [];
    ctx = {
        chat: ['zero', 'one', 'two', 'three', 'four'].map((mes, i) => ({ mes, is_user: i % 2 === 1 })),
        chatMetadata: {}, name1: 'User', name2: 'Char',
        saveChat: async options => { saves.push(options); },
        deleteMessage: async i => { ctx.chat.splice(i, 1); },
        executeSlashCommandsWithOptions: async c => { commands.push(c); },
    };
    globalThis.__stContext = ctx;
});
const texts = () => ctx.chat.map(m => m.mes);

test('deleting one message deletes only that one, and says so when saving', async () => {
    const { applied, deleted } = await applyChatChanges([{ action: 'delete', msg_index: 1 }]);
    assert.deepEqual(texts(), ['zero', 'two', 'three', 'four']);
    assert.equal(applied.length, 1);
    assert.deepEqual(deleted, [1]);
    assert.deepEqual(saves, [{ allowShrink: true }]);
});

test('indexes in a batch refer to the chat before any change', async () => {
    await applyChatChanges([
        { action: 'delete', msg_index: 1 },
        { action: 'delete', msg_index: 2 },
        { action: 'overwrite', msg_index: 4, content: 'FOUR' },
        { action: 'hide', msg_range: [3, 4] },
    ]);
    assert.deepEqual(texts(), ['zero', 'three', 'FOUR']);
    assert.deepEqual(commands, ['/hide 3-3', '/hide 4-4']);
});

test('waiting changes follow their message after a delete', () => {
    const shifted = change => { shiftAfterDelete(change, 2); return change; };
    assert.equal(shifted({ action: 'overwrite', msg_index: 4 }).msg_index, 3);
    assert.equal(shifted({ action: 'overwrite', msg_index: 1 }).msg_index, 1);
    assert.deepEqual(shifted({ action: 'delete', msg_indices: [1, 2, 4] }).msg_indices, [1, 3]);
    assert.deepEqual(shifted({ action: 'hide', msg_range: [1, 3] }).msg_range, [1, 2]);
    assert.equal(validateChatChange(shifted({ action: 'overwrite', msg_index: 2 }), ctx.chat).valid, false);
});

test('edits text in every supported way', async () => {
    const { applied } = await applyChatChanges([
        { action: 'prepend', msg_index: 0, content: '>' },
        { action: 'append', msg_indices: [1, 2], content: '!' },
        { action: 'replace', msg_index: 3, patches: [{ anchor: 'three', replace: '3' }] },
        { action: 'regex', msg_range: [0, 4], regex: '/O/gi', replace: '0' },
    ]);
    assert.deepEqual(texts(), ['>zer0', '0ne!', 'tw0!', '3', 'f0ur']);
    assert.equal(applied.at(-1).affectedCount, 4);
});

test('a change that cannot be applied is reported and leaves the chat alone', async () => {
    const changes = [
        { action: 'replace', msg_index: 0, patches: [{ anchor: 'completely different words', replace: 'x' }] },
        { action: 'overwrite', msg_index: 9, content: 'x' },
        { action: 'hide' },
    ];
    for (const change of changes) assert.equal(validateChatChange(change, ctx.chat).valid, false);
    assert.deepEqual((await applyChatChanges(changes)).applied, []);
    assert.deepEqual(texts(), ['zero', 'one', 'two', 'three', 'four']);
    assert.deepEqual(commands, []);
});

test('a message added without an index goes to the end', async () => {
    const [change] = parseChatChangesFromText('```chat-changes\n{"changes":[{"action":"add","content":"five"}]}\n```');
    assert.equal(validateChatChange(change, ctx.chat).valid, true);
    assert.equal(describeTarget(change, ctx.chat), 'Insert at the end (assistant)');
    await applyChatChanges([change]);
    assert.equal(texts().at(-1), 'five');
});

test('the diff lists only messages that would change', () => {
    const change = { action: 'bulk_replace', msg_range: [0, 4], replacements: [{ search: 'two', replace: '2' }] };
    assert.deepEqual(previewChatChange(change, ctx.chat), [{ index: 2, before: 'two', after: '2' }]);
});
