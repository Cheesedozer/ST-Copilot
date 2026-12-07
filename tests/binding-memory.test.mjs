import { test } from 'node:test';
import assert from 'node:assert/strict';

const S = await import('../src/session.js');
const M = await import('../src/features/feature-memory.js');

test('getBindingKey uses stable char.avatar for solo chats and group:<id> for group chats', () => {
    const ext = {};
    globalThis.__stContext = {
        characters: [
            { name: 'Alice', avatar: 'Alice.png' },
            { name: 'Bob', avatar: 'Bob.png' },
        ],
        characterId: 1,
        groupId: null,
        getCurrentChatId: () => 'Bob_chat_1.jsonl',
        extensionSettings: ext,
        saveSettingsDebounced: () => {},
    };
    const solo = S.getBindingKey();
    assert.deepEqual(solo, { charId: 'Bob.png', chatId: 'Bob_chat_1.jsonl' });

    // Deleting Alice shifts Bob from index 1 to index 0 — binding key MUST stay Bob.png.
    globalThis.__stContext.characters = [{ name: 'Bob', avatar: 'Bob.png' }];
    globalThis.__stContext.characterId = 0;
    const soloAfterDelete = S.getBindingKey();
    assert.deepEqual(soloAfterDelete, { charId: 'Bob.png', chatId: 'Bob_chat_1.jsonl' });

    // Group chat uses group:<id>
    globalThis.__stContext.groupId = 'grp_42';
    globalThis.__stContext.getCurrentChatId = () => 'grp_chat_99.jsonl';
    const grp = S.getBindingKey();
    assert.deepEqual(grp, { charId: 'group:grp_42', chatId: 'grp_chat_99.jsonl' });
});

test('_migrateNumericBindingKeys remaps numeric IDs to char.avatar across memories, bindings, stats, and stars', () => {
    const ext = {
        st_copilot: {
            memories: {
                m1: { id: 'm1', key: 'k', value: 'v', scope: 'character', charId: '0', chatId: 'c1' },
                m2: { id: 'm2', key: 'k2', value: 'v2', scope: 'character', charId: '1', chatId: 'c2' },
            },
            profileBindings: {
                char_0: 'ProfileA',
                chat_1_c2: 'ProfileB',
            },
            stats: {
                c: { '0': { msg: 5 } },
                ch: { '1\x1fc2': { msg: 2 } },
            },
            starredMessages: {
                '0 c1': ['msg_1'],
            },
        },
    };
    let saved = 0;
    globalThis.__stContext = {
        characters: [
            { name: 'Alice', avatar: 'Alice.png' },
            { name: 'Bob', avatar: 'Bob.png' },
        ],
        characterId: 0,
        extensionSettings: ext,
        saveSettingsDebounced: () => { saved++; },
    };

    const s = S.getSettings();
    assert.equal(s.bindingKeysMigratedV2, true);
    assert.equal(s.memories.m1.charId, 'Alice.png');
    assert.equal(s.memories.m2.charId, 'Bob.png');
    assert.equal(s.profileBindings['char_Alice.png'], 'ProfileA');
    assert.equal(s.profileBindings['chat_Bob.png_c2'], 'ProfileB');
    assert.deepEqual(s.stats.c['Alice.png'], { msg: 5 });
    assert.deepEqual(s.stats.ch['Bob.png\x1fc2'], { msg: 2 });
    assert.deepEqual(s.starredMessages['Alice.png c1'], ['msg_1']);
    assert.equal(saved > 0, true);

    // Visible memories stay isolated to Alice even if Bob is deleted or reordered.
    const visible = M.getVisibleMemories();
    assert.deepEqual(visible.map(m => m.id), ['m1']);
});

test('altGreetingIndices is initialized as an object and legacy arrays are coerced', () => {
    globalThis.__stContext = {
        characters: [],
        extensionSettings: { st_copilot: { altGreetingIndices: [] } },
        saveSettingsDebounced: () => {},
    };
    const s = S.getSettings();
    assert.equal(Array.isArray(s.altGreetingIndices), false);
    assert.equal(typeof s.altGreetingIndices, 'object');
});
