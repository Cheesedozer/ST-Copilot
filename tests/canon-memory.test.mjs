import test from 'node:test';
import assert from 'node:assert/strict';
import {
    addMemory,
    getVisibleMemories,
    processMemoryUpdates,
    buildMemoryContextBlock,
    clearAllMemories,
} from '../src/features/feature-memory.js';
import { initChatBucket, createSession } from '../src/session.js';
import { attachToWorkspace } from '../src/core/workspace.js';

function setupCanonMemoryHost({ activeIdx = 0 } = {}) {
    const files = {};
    globalThis.fetch = async (url, opts = {}) => {
        if (url === '/api/files/upload') {
            const body = JSON.parse(opts.body);
            files[body.name] = Buffer.from(body.data, 'base64').toString('utf8');
            return { ok: true, status: 200, text: async () => 'ok' };
        }
        if (url.startsWith('/user/files/')) {
            const name = url.replace('/user/files/', '');
            if (files[name] !== undefined) return { ok: true, status: 200, text: async () => files[name] };
            return { ok: false, status: 404, text: async () => '' };
        }
        return { ok: true, status: 200, json: async () => ({}), text: async () => '{}' };
    };

    const alice = { name: 'Alice', avatar: 'alice.png', data: { extensions: { world: 'GuildLore' } } };
    const bob = { name: 'Bob', avatar: 'bob.png', data: { extensions: { world: 'GuildLore' } } };
    const carol = { name: 'Carol', avatar: 'carol.png', data: { extensions: { world: 'OtherWorld' } } };

    globalThis.__stContext = {
        characters: [alice, bob, carol],
        characterId: activeIdx,
        name1: 'User',
        name2: [alice, bob, carol][activeIdx]?.name || 'Alice',
        chat: [],
        chatId: 'chat_1',
        chatMetadata: {},
        getWorldInfoNames: () => ['GuildLore', 'OtherWorld'],
        worldInfoSettings: { globalSelect: [] },
        powerUserSettings: {},
        extensionSettings: {
            st_copilot: {
                memoryEnabled: true,
                memoryInject: true,
                memoryNotify: false,
                memories: {},
            },
        },
        getRequestHeaders: () => ({}),
        saveSettingsDebounced: () => {},
    };
}

test('canon memory follows shared lorebook and linked characters across different chats, but stays hidden from unrelated canons', async () => {
    setupCanonMemoryHost({ activeIdx: 0 }); // Active: Alice (bound to GuildLore)
    clearAllMemories();
    await initChatBucket();
    createSession('Guild Session');
    attachToWorkspace({ type: 'character', id: 'bob.png', label: 'Bob', mode: 'index' });

    const id = addMemory('Calendar', 'The Guild Era starts in Year 102.', 'canon');
    assert.ok(id);

    // Visible while chatting with Alice
    let visible = getVisibleMemories();
    assert.equal(visible.length, 1);
    assert.equal(visible[0].scope, 'canon');
    assert.ok(visible[0].linkedEntities.characters.includes('alice.png'));
    assert.ok(visible[0].linkedEntities.characters.includes('bob.png'));
    assert.ok(visible[0].linkedEntities.lorebooks.includes('GuildLore'));

    // Switch to Bob's chat (no workspace items manually attached, but Bob is linked & shares GuildLore)
    globalThis.__stContext.characterId = 1;
    globalThis.__stContext.chatId = 'chat_bob_1';
    await initChatBucket();
    visible = getVisibleMemories();
    assert.equal(visible.length, 1, 'Canon memory must be visible when switching to Bob');

    // Switch to Carol (unrelated character + OtherWorld lorebook)
    globalThis.__stContext.characterId = 2;
    globalThis.__stContext.chatId = 'chat_carol_1';
    await initChatBucket();
    visible = getVisibleMemories();
    assert.equal(visible.length, 0, 'Canon memory must NOT leak into unrelated Carol/OtherWorld context');

    // Attaching GuildLore into Carol's workspace pulls the canon memory in automatically!
    attachToWorkspace({ type: 'lorebook', id: 'GuildLore', label: 'GuildLore', mode: 'index' });
    visible = getVisibleMemories();
    assert.equal(visible.length, 1, 'Canon memory becomes visible as soon as GuildLore enters the workspace');
});

test('processMemoryUpdates parses AI canon-scoped memory-update blocks with explicit linkedEntities', async () => {
    setupCanonMemoryHost({ activeIdx: 0 });
    clearAllMemories();
    await initChatBucket();

    const aiReply = [
        'Understood! I will remember that world rule.',
        '```memory-update',
        JSON.stringify([
            {
                action: 'add',
                scope: 'canon',
                key: 'Magic System',
                value: 'Arcane runes require silver ink.',
                linkedEntities: { characters: ['Alice', 'Bob'], lorebooks: ['GuildLore'] },
            },
        ]),
        '```',
    ].join('\n');

    processMemoryUpdates(aiReply, 'msg_1');
    const block = buildMemoryContextBlock();
    assert.ok(block.includes('[CANON][Magic System]: Arcane runes require silver ink.'));

    // Verify Alice & Bob resolved to avatar filenames
    const visible = getVisibleMemories();
    assert.deepEqual(visible[0].linkedEntities.characters.sort(), ['alice.png', 'bob.png']);
});
