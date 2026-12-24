import test from 'node:test';
import assert from 'node:assert/strict';
import { applyUnifiedChangeset, undoUnifiedChangeset } from '../src/core/changeset.js';
import { clearBackups } from '../src/core/backup.js';
import { parseLBChangesFromText, wiCache } from '../src/features/feature-lorebook-engine.js';
import { parseCharChangesFromText } from '../src/features/feature-character-engine.js';

function setupCanonHost() {
    clearBackups();
    for (const k of Object.keys(wiCache)) delete wiCache[k];

    const books = {
        WorldLore: {
            entries: {
                0: { uid: 0, comment: 'Capital City', key: ['valen'], content: 'Old capital lore.', disable: false, constant: false },
            },
            extensions: {},
        },
    };
    const deletedBooks = [];

    const alice = {
        name: 'Alice',
        avatar: 'alice.png',
        description: 'Alice is an arcane scholar.',
        personality: 'Curious',
        scenario: 'Academy',
        first_mes: 'Hello.',
        mes_example: '',
        tags: ['Mage'],
        world: 'OldBook',
        data: {
            name: 'Alice',
            description: 'Alice is an arcane scholar.',
            personality: 'Curious',
            scenario: 'Academy',
            first_mes: 'Hello.',
            mes_example: '',
            tags: ['Mage'],
            alternate_greetings: [],
            extensions: { world: 'OldBook' },
        },
    };
    const bob = {
        name: 'Bob',
        avatar: 'bob.png',
        description: 'Bob guards the northern gate.',
        personality: 'Stoic',
        scenario: 'Fortress',
        first_mes: 'Halt.',
        mes_example: '',
        tags: ['Guard'],
        world: '',
        data: {
            name: 'Bob',
            description: 'Bob guards the northern gate.',
            personality: 'Stoic',
            scenario: 'Fortress',
            first_mes: 'Halt.',
            mes_example: '',
            tags: ['Guard'],
            alternate_greetings: [],
            extensions: { world: '' },
        },
    };

    const worldInfoState = {
        charLore: [{ name: 'bob', extraBooks: ['ExistingExtra'] }],
    };

    const powerUser = {
        personas: { 'alex.png': 'Alex' },
        persona_descriptions: {
            'alex.png': { description: 'Alex is a travelling cartographer.', position: 0, depth: 2, role: 0, lorebook: '', title: '', connections: [] },
        },
        persona_description: 'Alex is a travelling cartographer.',
        default_persona: 'alex.png',
    };

    const worldNames = ['WorldLore', 'OldBook', 'ExistingExtra'];

    globalThis.fetch = async (url, opts = {}) => {
        const body = opts.body ? JSON.parse(opts.body) : {};
        if (url === '/api/characters/merge-attributes') {
            return { ok: true, status: 200, json: async () => ({ ok: true }), text: async () => 'ok' };
        }
        if (url === '/api/worldinfo/delete') {
            deletedBooks.push(body.name);
            delete books[body.name];
            worldNames.splice(worldNames.indexOf(body.name), 1);
            return { ok: true, status: 200, json: async () => ({ ok: true }), text: async () => 'ok' };
        }
        if (url === '/api/worldinfo/edit') {
            books[body.name] = JSON.parse(JSON.stringify(body.data));
            return { ok: true, status: 200, json: async () => ({ ok: true }), text: async () => 'ok' };
        }
        if (url === '/api/files/upload') {
            return { ok: true, status: 200, json: async () => ({ ok: true }), text: async () => 'ok' };
        }
        if (url.startsWith('/user/files/')) {
            return { ok: false, status: 404, text: async () => '' };
        }
        return { ok: true, status: 200, json: async () => ({}), text: async () => '{}' };
    };

    globalThis.__stContext = {
        characters: [alice, bob],
        characterId: 0, // Only Alice is active; Bob is a non-active canon character!
        name1: 'Alex',
        name2: 'Alice',
        userAvatar: 'alex.png',
        chat: [],
        chatId: 'chat_canon_1',
        chatMetadata: {},
        getWorldInfoNames: () => worldNames,
        worldInfoSettings: Object.assign(worldInfoState, { globalSelect: ['WorldLore'] }),
        powerUserSettings: powerUser,
        extensionSettings: { st_copilot: {} },
        getRequestHeaders: () => ({}),
        saveSettingsDebounced: () => {},
        loadWorldInfo: async (name) => books[name] ? JSON.parse(JSON.stringify(books[name])) : null,
        saveWorldInfo: async (name, data) => {
            books[name] = JSON.parse(JSON.stringify(data));
        },
        createNewWorldInfo: async (name) => {
            books[name] = { entries: {}, extensions: {} };
            if (!worldNames.includes(name)) worldNames.push(name);
            return true;
        },
        reloadWorldInfoEditor: () => {},
    };

    return { books, deletedBooks, alice, bob, worldInfoState, powerUser, worldNames };
}

test('parseLBChangesFromText accepts create_book, bind_character, and unbind_character', () => {
    const raw = [
        '```lorebook-changes',
        JSON.stringify({
            changes: [
                { action: 'create_book', worldName: 'Guild Codex' },
                { action: 'add', worldName: 'Guild Codex', name: 'Guild Ranks', triggers: ['guild', 'rank'], content: 'Novice, Adept, Archon.' },
                { action: 'bind_character', worldName: 'Guild Codex', character: 'Alice', slot: 'primary' },
                { action: 'bind_character', worldName: 'Guild Codex', character: 'Bob', slot: 'extra' },
                { action: 'unbind_character', worldName: 'OldBook', character: 'Alice', slot: 'primary' },
            ],
        }),
        '```',
    ].join('\n');

    const parsed = parseLBChangesFromText(raw);
    assert.equal(parsed.length, 5);
    assert.equal(parsed[0].action, 'create_book');
    assert.equal(parsed[0].worldName, 'Guild Codex');
    assert.equal(parsed[2].action, 'bind_character');
    assert.equal(parsed[2].character, 'Alice');
    assert.equal(parsed[2].slot, 'primary');
    assert.equal(parsed[3].slot, 'extra');
    assert.equal(parsed[4].action, 'unbind_character');
});

test('applyUnifiedChangeset applies multi-character edits (active + non-active), creates & binds new lorebook, edits existing book & persona, and undoUnifiedChangeset reverts everything atomically', async () => {
    const { books, deletedBooks, alice, bob, worldInfoState, powerUser, worldNames } = setupCanonHost();

    const charText = [
        '```character-changes',
        JSON.stringify({
            ops: [
                { char: 'Alice', op: 'set_field', field: 'description', value: 'Alice is the Archon of the Guild.' },
                { char: 'Bob', op: 'set_field', field: 'personality', value: 'Loyal guild warden' },
            ],
        }),
        '```',
    ].join('\n');
    const charChanges = parseCharChangesFromText(charText);
    assert.equal(charChanges.length, 2);

    const lbChanges = [
        { action: 'create_book', worldName: 'Guild Codex' },
        { action: 'add', worldName: 'Guild Codex', name: 'Guild Charter', triggers: ['guild'], content: 'Founded in Year 102.' },
        { action: 'edit', worldName: 'WorldLore', uid: 0, content: 'Updated capital lore referencing the Guild.' },
        { action: 'bind_character', worldName: 'Guild Codex', character: 'Alice', slot: 'primary' },
        { action: 'bind_character', worldName: 'Guild Codex', character: 'Bob', slot: 'extra' },
    ];

    const personaChanges = [
        { action: 'edit', persona: 'Alex', ops: [{ op: 'set_description', description: 'Alex is the Guild cartographer.' }] },
    ];

    const res = await applyUnifiedChangeset({
        charChanges,
        lbChanges,
        personaChanges,
        label: 'Guild Canon Sync',
    });

    assert.equal(res.totalFailed, 0, `Unexpected failures: ${JSON.stringify(res.failed)}`);
    assert.ok(res.changesetId, 'changesetId must be created');

    // Verify all mutations applied across active + non-active entities
    assert.equal(alice.data.description, 'Alice is the Archon of the Guild.');
    assert.equal(bob.data.personality, 'Loyal guild warden');
    assert.ok(books['Guild Codex'], 'New lorebook should be created');
    assert.equal(Object.values(books['Guild Codex'].entries).length, 1);
    assert.equal(books.WorldLore.entries[0].content, 'Updated capital lore referencing the Guild.');
    assert.equal(alice.data.extensions.world, 'Guild Codex', 'Alice primary lorebook should be bound');
    assert.deepEqual(
        worldInfoState.charLore.find(e => e.name === 'bob')?.extraBooks,
        ['ExistingExtra', 'Guild Codex'],
        'Bob extra lorebooks should include Guild Codex'
    );
    assert.equal(powerUser.persona_descriptions['alex.png'].description, 'Alex is the Guild cartographer.');

    // Atomic 1-click Undo All
    const undoRes = await undoUnifiedChangeset(res.changesetId);
    assert.equal(undoRes.ok, true, `Undo failed: ${JSON.stringify(undoRes.failedSteps)}`);

    // Verify every single entity was restored cleanly
    assert.equal(alice.data.description, 'Alice is an arcane scholar.');
    assert.equal(alice.data.extensions.world, 'OldBook', 'Alice primary lorebook should be restored to OldBook');
    assert.equal(bob.data.personality, 'Stoic');
    assert.deepEqual(
        worldInfoState.charLore.find(e => e.name === 'bob')?.extraBooks,
        ['ExistingExtra'],
        'Bob extra lorebooks should be restored to original list'
    );
    assert.equal(books.WorldLore.entries[0].content, 'Old capital lore.');
    assert.equal(books['Guild Codex'], undefined, 'Newly created Guild Codex should be deleted on Undo');
    assert.ok(deletedBooks.includes('Guild Codex'), 'deleteWorldInfoBook should have been called');
    assert.ok(!worldNames.includes('Guild Codex'), 'world_names should no longer contain Guild Codex');
    assert.equal(powerUser.persona_descriptions['alex.png'].description, 'Alex is a travelling cartographer.');
});
