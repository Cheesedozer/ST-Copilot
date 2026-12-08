import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    parseCharChangesFromText,
    parseCharCreationFromText,
    stripCharChangesBlock,
    parseAnchorPatches,
    groupChangesByCharacter,
    validateCharacterCard,
    applyCardOpsEngine,
    undoCardEdit,
    createCharacterAPI,
} from '../src/features/feature-character-engine.js';
import { reconstructCharChangesBlock } from '../src/features/feature-character-ui.js';
import { executeTool } from '../src/features/feature-tools-engine.js';
import { refreshCharacter } from '../src/core/st-bridge.js';

const fence = (name, body) => 'Here you go.\n```' + name + '\n' + body + '\n```';

test('parses the documented character-changes format', () => {
    const text = fence('character-changes', [
        '<replace char="Rose" field="description">',
        '<<<<<<< ANCHOR',
        'Rose is || her garden.',
        '=======',
        'Rose is a botanist.',
        '>>>>>>> REPLACE',
        '</replace>',
        '<overwrite char="Rose" field="scenario">New scenario</overwrite>',
    ].join('\n'));
    const changes = parseCharChangesFromText(text);
    assert.equal(changes.length, 2);
    const rep = changes.find(c => c.action === 'replace');
    assert.equal(rep.char, 'Rose');
    assert.deepEqual(rep.patches, [{ search: 'Rose is || her garden.', replace: 'Rose is a botanist.' }]);
    assert.equal(changes.find(c => c.action === 'overwrite').value, 'New scenario');
});

test('accepts the character-edits block name used by older prompts', () => {
    const changes = parseCharChangesFromText(fence('character-edits', '<overwrite char="A" field="personality">x</overwrite>'));
    assert.equal(changes?.length, 1);
    assert.equal(stripCharChangesBlock(fence('character-edits', '<overwrite field="personality">x</overwrite>')), 'Here you go.');
});

test('accepts character-creation as well as character-create', () => {
    const body = '{"name_suggestion":"Mira","description":"d"}';
    assert.equal(parseCharCreationFromText(fence('character-creation', body)).name_suggestion, 'Mira');
    assert.equal(parseCharCreationFromText(fence('character-create', body)).name_suggestion, 'Mira');
});

test('anchor on the same line as the marker still parses', () => {
    const patches = parseAnchorPatches('<<<<<<< ANCHOR first words || last words\n=======\nnew text\n>>>>>>> REPLACE');
    assert.deepEqual(patches, [{ search: 'first words || last words', replace: 'new text' }]);
});

test('empty replacement deletes the passage', () => {
    const patches = parseAnchorPatches('<<<<<<< SEARCH\nfoo || bar\n=======\n\n>>>>>>> REPLACE');
    assert.deepEqual(patches, [{ search: 'foo || bar', replace: '' }]);
});

test('a malformed patch is skipped, never turned into a full overwrite', () => {
    const text = fence('character-changes', '<replace char="A" field="description">\n<<<<<<< ANCHOR\nfoo || bar\n</replace>');
    assert.equal(parseCharChangesFromText(text), null);
});

test('single-quoted attributes and field aliases are understood', () => {
    const changes = parseCharChangesFromText(fence('character-changes', "<overwrite char='A' field='first_message'>Hi</overwrite>"));
    assert.equal(changes[0].field, 'first_mes');
    assert.equal(changes[0].char, 'A');
});

test('<append> on a text field appends text instead of being dropped', () => {
    const changes = parseCharChangesFromText(fence('character-changes', '<append char="A" field="description">More.</append>'));
    assert.equal(changes[0].action, 'append_text');
    const greet = parseCharChangesFromText(fence('character-changes', '<append char="A" field="alternate_greetings">Hello</append>'));
    assert.equal(greet[0].action, 'append');
});

test('character names inside field text are left untouched', () => {
    const changes = parseCharChangesFromText(fence('character-changes', '<overwrite char="Rose" field="description">She rose early. Rose smiled.</overwrite>'));
    assert.equal(changes[0].value, 'She rose early. Rose smiled.');
    assert.equal(changes[0].char, 'Rose');
});

test('rebuilt pending block keeps the char attribute and round-trips', () => {
    const pending = [
        { field: 'description', action: 'replace', char: 'Bob', patches: [{ search: 'a || b', replace: 'c' }] },
        { field: 'scenario', action: 'overwrite', char: 'Ann', value: 'S' },
    ];
    const reparsed = parseCharChangesFromText(reconstructCharChangesBlock(pending));
    assert.deepEqual(reparsed.map(c => [c.char, c.field, c.action]).sort(), [['Ann', 'scenario', 'overwrite'], ['Bob', 'description', 'replace']]);
});

test('group chat: unknown names are skipped instead of hitting the first member', () => {
    const ann = { name: 'Ann', avatar: 'ann.png', data: {} };
    const bob = { name: 'Bob', avatar: 'bob.png', data: {} };
    globalThis.__stContext = { groupId: 'g1', groups: [{ id: 'g1', members: ['ann.png', 'bob.png'] }], characters: [ann, bob], name1: 'User' };
    try {
        const groups = groupChangesByCharacter([
            { field: 'description', action: 'overwrite', char: 'Bob', value: 'x' },
            { field: 'description', action: 'overwrite', char: 'Zed', value: 'y' },
        ]);
        assert.equal(groups.length, 1);
        assert.equal(groups[0].char.avatar, 'bob.png');
    } finally {
        delete globalThis.__stContext;
    }
});

test('structured JSON character-changes parser handles all greeting, tag, field, and rename ops', () => {
    const text = fence('character-changes', JSON.stringify({
        character: 'Lyra',
        ops: [
            { op: 'set_field', field: 'scenario', value: 'Castle siege' },
            { op: 'patch_field', field: 'description', patches: [{ anchor: 'old || line', replace: 'new line' }] },
            { op: 'add_greeting', text: 'Alt greeting 3' },
            { op: 'replace_greeting', index: 1, text: 'Updated greeting 1' },
            { op: 'patch_greeting', index: 2, patches: [{ anchor: 'hello || world', replace: 'greetings earth' }] },
            { op: 'remove_greeting', index: 3 },
            { op: 'reorder_greetings', order: [2, 1] },
            { op: 'add_tags', tags: ['Fantasy', 'Knight'] },
            { op: 'remove_tags', tags: ['Draft'] },
            { op: 'rename_character', name: 'Lady Lyra' },
        ],
    }));
    const ops = parseCharChangesFromText(text);
    assert.equal(ops.length, 10);
    assert.ok(ops.every(o => o.char === 'Lyra'));
    assert.equal(ops[2].action, 'add_greeting');
    assert.equal(ops[3].action, 'replace_greeting');
    assert.equal(ops[4].action, 'patch_greeting');
    assert.equal(ops[5].action, 'remove_greeting');
    assert.equal(ops[6].action, 'reorder_greetings');
    assert.deepEqual(ops[6].order, [2, 1]);
    assert.equal(ops[7].action, 'add_tags');
    assert.equal(ops[9].action, 'rename_character');
});

test('validateCharacterCard rejects non-array alternate_greetings and V1/V2 mismatches', () => {
    const badGreetings = { name: 'A', data: { alternate_greetings: 'not-an-array' } };
    const r1 = validateCharacterCard(badGreetings);
    assert.equal(r1.ok, false);
    assert.ok(r1.errors.some(e => e.includes('alternate_greetings')));

    const mismatch = { name: 'A', description: 'v1', data: { description: 'v2' } };
    const r2 = validateCharacterCard(mismatch);
    assert.equal(r2.ok, false);
    assert.ok(r2.errors.some(e => e.includes('mismatch')));

    const good = { name: 'A', description: 'same', data: { description: 'same', alternate_greetings: ['hi'], tags: ['t1'] } };
    assert.equal(validateCharacterCard(good).ok, true);
});

test('applyCardOpsEngine commits atomically in 1 merge-attributes call, preserves character_book & unknown extensions, and undoCardEdit restores', async () => {
    const fetchCalls = [];
    const char = {
        name: 'Lyra',
        avatar: 'lyra.png',
        description: 'Original desc.',
        personality: 'Brave',
        scenario: 'Tavern',
        first_mes: 'Hello.',
        mes_example: '',
        creatorcomment: 'v1 note',
        tags: ['Draft', 'RPG'],
        data: {
            name: 'Lyra',
            description: 'Original desc.',
            personality: 'Brave',
            scenario: 'Tavern',
            first_mes: 'Hello.',
            mes_example: '',
            creator_notes: 'v1 note',
            tags: ['Draft', 'RPG'],
            alternate_greetings: ['First alt greeting.', 'Second alt greeting.'],
            character_book: { name: 'EmbeddedBook', entries: [{ id: 1, content: 'Keep me!' }] },
            extensions: { custom_plugin: { keep: true } },
        },
    };
    globalThis.__stContext = {
        characters: [char],
        characterId: 0,
        name1: 'User',
        getRequestHeaders: () => ({}),
        getOneCharacter: async () => {},
        importTags: async () => {},
    };
    globalThis.fetch = async (url, opts) => {
        fetchCalls.push({ url, body: opts?.body ? JSON.parse(opts.body) : null });
        return { ok: true, status: 200, text: async () => '' };
    };

    try {
        const res = await applyCardOpsEngine(char, [
            { field: 'description', action: 'overwrite', value: 'Updated desc.' },
            { field: 'creator_notes', action: 'overwrite', value: 'Updated note' },
            { field: 'alternate_greetings', action: 'add_greeting', value: 'Third alt greeting.' },
            { field: 'alternate_greetings', action: 'replace_greeting', index: 1, value: 'Rewritten first alt.' },
            { field: 'alternate_greetings', action: 'reorder_greetings', order: [3, 1, 2] },
            { field: 'tags', action: 'add_tags', tags: ['Hero'] },
            { field: 'tags', action: 'remove_tags', tags: ['Draft'] },
        ]);

        assert.equal(res.failed.length, 0);
        assert.equal(res.applied.length, 7);
        const mergeCalls = fetchCalls.filter(c => c.url === '/api/characters/merge-attributes');
        assert.equal(mergeCalls.length, 1, 'All card edits must commit in ONE atomic merge-attributes call');

        // Verify V1 & V2 synced, alternate_greetings is a clean array, and embedded data survived
        assert.equal(char.description, 'Updated desc.');
        assert.equal(char.data.description, 'Updated desc.');
        assert.equal(char.creatorcomment, 'Updated note');
        assert.equal(char.data.creator_notes, 'Updated note');
        assert.deepEqual(char.data.alternate_greetings, ['Third alt greeting.', 'Rewritten first alt.', 'Second alt greeting.']);
        assert.deepEqual(char.data.tags, ['RPG', 'Hero']);
        assert.deepEqual(char.data.character_book, { name: 'EmbeddedBook', entries: [{ id: 1, content: 'Keep me!' }] });
        assert.deepEqual(char.data.extensions.custom_plugin, { keep: true });

        // Undo restores exact pre-edit state
        assert.ok(res.backupId);
        const undone = await undoCardEdit(char, res.backupId);
        assert.equal(undone, true);
        assert.equal(char.description, 'Original desc.');
        assert.deepEqual(char.data.alternate_greetings, ['First alt greeting.', 'Second alt greeting.']);
        assert.deepEqual(char.data.tags, ['Draft', 'RPG']);
    } finally {
        delete globalThis.__stContext;
    }
});

test('createCharacterAPI writes full V2 fields via follow-up merge-attributes and get_card_fields reads them', async () => {
    const calls = [];
    const createdChar = {
        name: 'Kaelen',
        avatar: 'Kaelen.png',
        description: 'A scout.',
        data: {
            name: 'Kaelen',
            description: 'A scout.',
            alternate_greetings: ['Alt 1', 'Alt 2'],
            system_prompt: 'Stay concise.',
            creator_notes: 'Design note',
            creator: 'Author',
            character_version: '2.0',
            extensions: { depth_prompt: { prompt: 'Watch the door', depth: 4, role: 'system' } },
        },
    };
    globalThis.__stContext = {
        characters: [createdChar],
        characterId: 0,
        name1: 'User',
        getRequestHeaders: () => ({ 'X-CSRF': '1' }),
        getCharacters: async () => {},
        importTags: async () => {},
    };
    globalThis.fetch = async (url, opts) => {
        calls.push({ url, body: opts?.body });
        if (url === '/api/characters/create') return { ok: true, status: 200, text: async () => 'Kaelen.png' };
        return { ok: true, status: 200, text: async () => '' };
    };

    try {
        const avatar = await createCharacterAPI({
            name: 'Kaelen',
            description: 'A scout.',
            alternate_greetings: ['Alt 1', 'Alt 2'],
            system_prompt: 'Stay concise.',
            creator_notes: 'Design note',
            creator: 'Author',
            character_version: '2.0',
            tags: ['Scout', 'Fantasy'],
        });
        assert.equal(avatar, 'Kaelen.png');
        const mergeCall = calls.find(c => c.url === '/api/characters/merge-attributes');
        assert.ok(mergeCall, 'V2 merge-attributes follow-up must be called');
        const body = JSON.parse(mergeCall.body);
        assert.equal(body.avatar, 'Kaelen.png');
        assert.deepEqual(body.data.alternate_greetings, ['Alt 1', 'Alt 2']);
        assert.equal(body.data.system_prompt, 'Stay concise.');
        assert.equal(body.creatorcomment, 'Design note');

        const fields = await executeTool('get_card_fields', {
            character: 'Kaelen',
            fields: ['alternate_greetings', 'system_prompt', 'creator_notes', 'creator', 'character_version', 'depth_prompt'],
        });
        assert.equal(fields.alternate_greetings.length, 2);
        assert.equal(fields.alternate_greetings[0].index, 1);
        assert.equal(fields.system_prompt, 'Stay concise.');
        assert.equal(fields.creator_notes, 'Design note');
        assert.equal(fields.creator, 'Author');
        assert.equal(fields.character_version, '2.0');
        assert.equal(fields.depth_prompt.prompt, 'Watch the door');
    } finally {
        delete globalThis.__stContext;
    }
});

test('V3 cards with empty/stale top-level V1 fields edit and undo cleanly while protecting structured V3 fields', async () => {
    const fetchCalls = [];
    const v3Card = {
        spec: 'chara_card_v3',
        spec_version: '3.0',
        avatar: 'seraphina.png',
        name: '', // Pure V3 card where name/description only live cleanly in data.*
        description: '', // Stale/empty V1 top-level field
        personality: 'OLD STALE V1 TEXT',
        scenario: '',
        first_mes: '',
        mes_example: '',
        creatorcomment: '',
        data: {
            name: 'Seraphina',
            nickname: 'Sera',
            description: 'Authoritative V3 description.',
            personality: 'Authoritative V3 personality.',
            scenario: 'Old V3 scenario.',
            first_mes: 'Greetings.',
            mes_example: '',
            creator_notes: 'V3 notes.',
            tags: ['V3', 'Fantasy'],
            alternate_greetings: ['Alt V3 greeting 1.'],
            group_only_greetings: ['Group intro 1.'],
            assets: [{ type: 'icon', uri: 'ccdefault:', name: 'main', ext: 'png' }],
            creator_notes_multilingual: { en: 'V3 notes.', ja: 'V3メモ' },
            character_book: { name: 'V3 Lore', entries: [{ id: 1, content: 'Keep V3 lore' }] },
            extensions: { custom_v3: { ok: true } },
        },
    };

    globalThis.__stContext = {
        characters: [v3Card],
        characterId: 0,
        name1: 'User',
        getRequestHeaders: () => ({}),
        getOneCharacter: async () => {},
        importTags: async () => {},
    };
    globalThis.fetch = async (url, opts) => {
        fetchCalls.push({ url, body: opts?.body ? JSON.parse(opts.body) : null });
        return { ok: true, status: 200, text: async () => '' };
    };

    try {
        // Editing scenario + alternate_greetings must NOT fail validation due to stale V1 description/personality
        const res = await applyCardOpsEngine(v3Card, [
            { field: 'scenario', action: 'overwrite', value: 'Updated V3 scenario.' },
            { field: 'alternate_greetings', action: 'add_greeting', value: 'Alt V3 greeting 2.' },
        ]);

        assert.equal(res.failed.length, 0, `Expected 0 failures, got: ${JSON.stringify(res.failed)}`);
        assert.equal(res.applied.length, 2);
        assert.equal(v3Card.data.scenario, 'Updated V3 scenario.');
        assert.equal(v3Card.scenario, 'Updated V3 scenario.');
        assert.deepEqual(v3Card.data.alternate_greetings, ['Alt V3 greeting 1.', 'Alt V3 greeting 2.']);
        // Untouched V3 fields must remain intact
        assert.equal(v3Card.data.description, 'Authoritative V3 description.');
        assert.equal(v3Card.data.nickname, 'Sera');
        assert.deepEqual(v3Card.data.group_only_greetings, ['Group intro 1.']);
        assert.deepEqual(v3Card.data.assets, [{ type: 'icon', uri: 'ccdefault:', name: 'main', ext: 'png' }]);
        assert.deepEqual(v3Card.data.creator_notes_multilingual, { en: 'V3 notes.', ja: 'V3メモ' });

        // Guard: attempting to overwrite structured V3 fields as plain text must be rejected
        const badRes = await applyCardOpsEngine(v3Card, [
            { field: 'assets', action: 'overwrite', value: 'broken' },
            { field: 'group_only_greetings', action: 'overwrite', value: 'not an array' },
        ]);
        assert.equal(badRes.applied.length, 0);
        assert.equal(badRes.failed.length, 2);
        assert.deepEqual(v3Card.data.group_only_greetings, ['Group intro 1.']);

        // Undo restores authoritative V3 fields cleanly (not empty V1 strings)
        const undone = await undoCardEdit(v3Card, res.backupId);
        assert.equal(undone, true);
        assert.equal(v3Card.data.scenario, 'Old V3 scenario.');
        assert.equal(v3Card.description, 'Authoritative V3 description.');
        assert.equal(v3Card.data.description, 'Authoritative V3 description.');
        assert.deepEqual(v3Card.data.alternate_greetings, ['Alt V3 greeting 1.']);
    } finally {
        delete globalThis.__stContext;
    }
});

test('refreshCharacter refreshes open editor via selectCharacterById({ switchMenu: false }) only for active solo character', async () => {
    const selectCalls = [];
    const getOneCalls = [];
    const chars = [
        { name: 'Active', avatar: 'active.png' },
        { name: 'Other', avatar: 'other.png' },
    ];

    globalThis.__stContext = {
        characters: chars,
        characterId: 0,
        groupId: null,
        getOneCharacter: async (av) => { getOneCalls.push(av); },
        selectCharacterById: async (id, opts) => { selectCalls.push({ id, opts }); },
    };

    try {
        // 1. Active solo character -> refreshes both memory and open Character Editor form
        await refreshCharacter('active.png');
        assert.deepEqual(getOneCalls, ['active.png']);
        assert.deepEqual(selectCalls, [{ id: '0', opts: { switchMenu: false } }]);

        // 2. Non-active character -> does NOT switch away from active character
        await refreshCharacter('other.png');
        assert.equal(selectCalls.length, 1);

        // 3. Group chat -> never calls selectCharacterById (would clear group chat)
        globalThis.__stContext.groupId = 'grp_1';
        await refreshCharacter('active.png');
        assert.equal(selectCalls.length, 1);
    } finally {
        delete globalThis.__stContext;
    }
});



