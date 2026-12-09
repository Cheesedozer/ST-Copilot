import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const files = new Map();
const worldBooks = {
    Eldoria: {
        entries: {
            0: { uid: 0, comment: 'Royal Guard', key: ['Royal Guard', 'Knights'], content: 'The elite defenders of the Eldorian crown.', constant: false, disable: false },
            1: { uid: 1, comment: 'World Law', key: [], content: 'Magic draws from bloodstone veins.', constant: true, disable: false },
        },
    },
    UnboundSecrets: {
        entries: {
            10: { uid: 10, comment: 'Shadow Cult', key: ['Umbra'], content: 'A hidden order operating beneath Castle Varn.', constant: false, disable: false },
        },
    },
};

globalThis.btoa = s => Buffer.from(s, 'binary').toString('base64');
globalThis.atob = s => Buffer.from(s, 'base64').toString('binary');
globalThis.fetch = async (url, opts = {}) => {
    if (url === '/api/files/upload') {
        const { name, data } = JSON.parse(opts.body);
        files.set(name, Buffer.from(data, 'base64').toString('utf8'));
        return { ok: true, status: 200 };
    }
    if (url === '/api/files/delete') {
        return { ok: true, status: 200 };
    }
    if (String(url).startsWith('/user/files/')) {
        const k = String(url).replace('/user/files/', '');
        if (!files.has(k)) return { ok: false, status: 404, text: async () => '' };
        return { ok: true, status: 200, text: async () => files.get(k) };
    }
    if (url === '/api/worldinfo/get') {
        const { name } = JSON.parse(opts.body);
        if (!worldBooks[name]) return { ok: false, status: 404 };
        return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(worldBooks[name])) };
    }
    if (url === '/api/worldinfo/list') {
        return { ok: true, status: 200, json: async () => Object.keys(worldBooks) };
    }
    throw new Error('Unexpected fetch: ' + url);
};

const S = await import('../src/session.js');
const WS = await import('../src/core/workspace.js');
const T = await import('../src/features/feature-tools-engine.js');
const PB = await import('../src/llm/prompt-builder.js');

const SERAPHINA = {
    name: 'Seraphina',
    avatar: 'Seraphina.png',
    description: 'A long primary character description. '.repeat(35),
    personality: 'Stoic and observant.',
    scenario: 'Guarding the high tower.',
    data: {
        name: 'Seraphina',
        description: 'A long primary character description. '.repeat(35),
        personality: 'Stoic and observant.',
        scenario: 'Guarding the high tower.',
        tags: ['Knight', 'Eldoria'],
        extensions: { world: 'Eldoria' },
    },
};

const MARCUS = {
    name: 'Marcus',
    avatar: 'Marcus.png',
    description: 'A massive 2,000-character backstory for Marcus the exiled mage. '.repeat(40),
    personality: 'Cynical scholar.',
    scenario: 'Exiled from the Spire.',
    data: {
        name: 'Marcus',
        description: 'A massive 2,000-character backstory for Marcus the exiled mage. '.repeat(40),
        personality: 'Cynical scholar.',
        scenario: 'Exiled from the Spire.',
        tags: ['Mage', 'Eldoria'],
        alternate_greetings: ['Marcus looks up from his tome.'],
    },
};

beforeEach(async () => {
    S.resetSessionStoreForTests();
    files.clear();
    globalThis.__stContext = {
        characters: [SERAPHINA, MARCUS],
        characterId: 0,
        name1: 'User',
        world_names: ['Eldoria', 'UnboundSecrets'],
        extensionSettings: globalThis.__ext || (globalThis.__ext = {}),
        chatMetadata: {},
        getCurrentChatId: () => 'sera_chat.jsonl',
        saveMetadata: async () => {},
        saveSettingsDebounced: () => {},
        getRequestHeaders: () => ({}),
    };
    await S.initChatBucket();
});

test('two-tier workspace keeps secondary canon characters & unbound lorebooks in compact <workspace_index> until promoted to full', async () => {
    const sess = S.createSession('Canon Session');
    // Attach Marcus and UnboundSecrets in default 'index' mode
    WS.attachWorkspaceItem(sess, { type: 'character', id: 'Marcus.png', mode: 'index' });
    WS.attachWorkspaceItem(sess, { type: 'lorebook', id: 'UnboundSecrets', mode: 'index' });

    assert.equal(sess.links.characters.includes('Marcus.png'), true);
    assert.equal(sess.links.lorebooks.includes('UnboundSecrets'), true);

    const settings = S.getEffectiveSettings();
    const sysIndex = await PB.buildSystemContent(settings, null, sess);

    // Primary character Seraphina is injected in full; Marcus's long prose is NOT dumped, only summarized in <workspace_index>!
    assert.match(sysIndex, /<character name="Seraphina">/);
    assert.doesNotMatch(sysIndex, /<character name="Marcus">/);
    assert.match(sysIndex, /<workspace_index>/);
    assert.match(sysIndex, /\[Character: "Marcus"\].*get_card_fields/);
    assert.match(sysIndex, /\[Lorebook: "UnboundSecrets"\].*1 entries/);

    const bdIndex = await PB.getPayloadTokenBreakdown(sess, settings);
    const marcusEntityIdx = bdIndex.entities.find(e => e.id === 'Marcus.png');
    assert.ok(marcusEntityIdx && marcusEntityIdx.tokens < 80, 'Index-mode character costs <80 tokens');

    // Promote Marcus to 'full' -> full <character name="Marcus"> block is injected and token budget reflects increase
    WS.setWorkspaceItemMode(sess, 'character', 'Marcus.png', 'full');
    const sysFull = await PB.buildSystemContent(settings, null, sess);
    assert.match(sysFull, /<character name="Marcus">/);

    const bdFull = await PB.getPayloadTokenBreakdown(sess, settings);
    const marcusEntityFull = bdFull.entities.find(e => e.id === 'Marcus.png');
    assert.ok(marcusEntityFull.tokens > 500, 'Full-mode character reflects full token weight');
    assert.ok(bdFull.total > bdIndex.total + 400);
});

test('global discovery tools inspect non-active characters and unbound lorebooks on demand', async () => {
    const allChars = await T.executeTool('list_all_characters', { tag: 'Mage' });
    assert.equal(allChars.total, 1);
    assert.equal(allChars.characters[0].name, 'Marcus');

    const marcusFields = await T.executeTool('get_card_fields', {
        character: 'Marcus',
        fields: ['personality', 'alternate_greetings', 'lorebooks'],
    });
    assert.equal(marcusFields.name, 'Marcus');
    assert.equal(marcusFields.personality, 'Cynical scholar.');
    assert.equal(marcusFields.alternate_greetings.length, 1);

    const allBooks = await T.executeTool('list_all_lorebooks', {});
    assert.equal(allBooks.total, 2);
    const eldoriaInfo = allBooks.books.find(b => b.name === 'Eldoria');
    assert.ok(eldoriaInfo.boundCharacters.some(s => s.includes('Seraphina')));

    // Read entries from UnboundSecrets even though it is NOT active in the chat
    const unboundList = await T.executeTool('list_lorebook_entries', { book_name: 'UnboundSecrets' });
    assert.equal(unboundList.total, 1);
    assert.equal(unboundList.entries[0].name, 'Shadow Cult');

    const unboundSearch = await T.executeTool('search_lorebook_entries', {
        book_name: 'UnboundSecrets',
        queries: ['Castle Varn'],
    });
    assert.equal(unboundSearch.totalMatches, 1);
    assert.equal(unboundSearch.results[0].uid, 10);
});

test('@mention candidate resolver returns characters, lorebooks, and specific lorebook entries', async () => {
    const topCandidates = await WS.getAtMentionCandidates('');
    assert.ok(topCandidates.some(c => c.type === 'character' && c.label === 'Marcus'));
    assert.ok(topCandidates.some(c => c.type === 'lorebook' && c.label === 'UnboundSecrets'));

    const entryCandidates = await WS.getAtMentionCandidates('Eldoria/Royal');
    assert.ok(entryCandidates.some(c => c.type === 'lorebook_entry' && c.label.includes('Royal Guard')));
});

test('getPayloadTokenBreakdown tracks draft tokens separately and honors muted workspace lorebooks', async () => {
    const sess = S.createSession('Budget Session');
    WS.attachWorkspaceItem(sess, { type: 'lorebook', id: 'UnboundSecrets', mode: 'index' });

    const bdWithDraft = await PB.getPayloadTokenBreakdown(sess, 'Compare Seraphina with the Shadow Cult lorebook.');
    assert.ok(bdWithDraft.categories.draft > 0, 'draft tokens counted separately');
    assert.ok(bdWithDraft.entities.some(e => e.id === 'UnboundSecrets' && e.mode === 'index'));
    assert.ok(bdWithDraft.entities.some(e => e.id === 'Eldoria'));

    const beforeMuteLb = bdWithDraft.categories.lorebooks;
    WS.setWorkspaceItemMode(sess, 'lorebook', 'Eldoria', 'muted');
    WS.setWorkspaceItemMode(sess, 'lorebook', 'UnboundSecrets', 'muted');

    const bdMuted = await PB.getPayloadTokenBreakdown(sess, null, '');
    assert.equal(bdMuted.categories.draft, 0);
    assert.equal(bdMuted.categories.lorebooks, 0, 'muting all workspace lorebooks drops lorebook tokens to 0');
    assert.ok(bdMuted.categories.lorebooks < beforeMuteLb);
});
