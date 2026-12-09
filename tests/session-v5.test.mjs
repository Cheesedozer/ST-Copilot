import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const files = new Map();
globalThis.btoa = s => Buffer.from(s, 'binary').toString('base64');
globalThis.atob = s => Buffer.from(s, 'base64').toString('binary');
globalThis.fetch = async (url, opts = {}) => {
    if (url === '/api/files/upload') {
        const { name, data } = JSON.parse(opts.body);
        files.set(name, Buffer.from(data, 'base64').toString('utf8'));
        return { ok: true, status: 200 };
    }
    if (url === '/api/files/delete') {
        const { path } = JSON.parse(opts.body);
        const name = String(path).replace(/^\/?user\/files\//, '');
        files.delete(name);
        return { ok: true, status: 200 };
    }
    const m = String(url).match(/^\/user\/files\/(.+)$/);
    if (m) {
        if (!files.has(m[1])) return { ok: false, status: 404, text: async () => '' };
        const body = files.get(m[1]);
        return { ok: true, status: 200, text: async () => body };
    }
    throw new Error('unexpected fetch ' + url);
};

const S = await import('../src/session.js');

const CHARACTERS = [
    { name: 'Seraphina', avatar: 'Seraphina.png' },
    { name: 'Marcus', avatar: 'Marcus.png' },
    { name: 'Elena', avatar: 'Elena.png' },
];

function setHostContext({ chatId = null, charIdx = null, chatMetadata = {} } = {}) {
    globalThis.__stContext = {
        characters: CHARACTERS,
        characterId: charIdx,
        name1: 'User',
        extensionSettings: globalThis.__ext || (globalThis.__ext = {}),
        chatMetadata,
        getCurrentChatId: () => chatId,
        saveMetadata: async () => {},
        saveSettingsDebounced: () => {},
        getRequestHeaders: () => ({}),
    };
}

beforeEach(() => {
    S.resetSessionStoreForTests();
    files.clear();
});

test('Welcome / Home screen (no open chat) can create, save, and reload unbound worldbuilding sessions', async () => {
    setHostContext({ chatId: null, charIdx: null });
    await S.initChatBucket();

    const sess = S.createSession('Eldoria Worldbuilding');
    S.addMessage(sess, 'user', 'Design a 3-faction magic system.');
    S.linkEntityToSession(sess, 'lorebook', 'Eldoria');
    await S.flushAllPendingSaves();

    assert.equal(files.has(S.INDEX_FILE_ID), true);
    assert.ok(sess.fileId && files.has(sess.fileId));

    // Reload cold on the Welcome screen.
    S.resetSessionStoreForTests();
    setHostContext({ chatId: null, charIdx: null });
    await S.initChatBucket();

    const active = S.getActiveSession(false);
    assert.ok(active);
    assert.equal(active.name, 'Eldoria Worldbuilding');
    assert.equal(active.messages[0].content, 'Design a 3-faction magic system.');
    assert.deepEqual(active.links.lorebooks, ['Eldoria']);
});

test('multi-entity tagging surfaces one canon session under multiple linked characters and lorebooks', async () => {
    setHostContext({ chatId: 'sera_1.jsonl', charIdx: 0 });
    await S.initChatBucket();

    const canonSess = S.createSession('Seraphina + Marcus Canon');
    S.addMessage(canonSess, 'user', 'Align Seraphina and Marcus backstories with Eldoria.');
    S.linkEntityToSession(canonSess, 'character', 'Marcus.png');
    S.linkEntityToSession(canonSess, 'lorebook', 'Eldoria');
    await S.flushAllPendingSaves();

    // Switch to Elena (unrelated character) and create her own session.
    setHostContext({ chatId: 'elena_1.jsonl', charIdx: 2 });
    await S.initChatBucket();
    const elenaSess = S.createSession('Elena Solo');
    S.addMessage(elenaSess, 'user', 'Elena solo notes');
    await S.flushAllPendingSaves();

    // Switch to Marcus: filtering by Marcus's character shows the shared canon session!
    setHostContext({ chatId: 'marcus_new.jsonl', charIdx: 1 });
    await S.initChatBucket();

    const forMarcus = S.listCentralSessions({ filter: 'current' });
    assert.equal(forMarcus.some(r => r.id === canonSess.id), true, 'shared canon session appears under Marcus');
    assert.equal(forMarcus.some(r => r.id === elenaSess.id), false, 'unrelated Elena session hidden from Marcus current view');

    const forLorebook = S.listCentralSessions({ filter: 'lorebook', lorebook: 'Eldoria' });
    assert.deepEqual(forLorebook.map(r => r.id), [canonSess.id]);

    const allSessions = S.listCentralSessions({ filter: 'all' });
    assert.equal(allSessions.length, 2);

    // Activate the shared canon session directly while inside Marcus's chat!
    const loaded = await S.loadAndActivateSession(canonSess.id);
    assert.ok(loaded);
    assert.equal(S.getCurrentSession().id, canonSess.id);
    assert.equal(S.getCurrentSession().messages[0].content, 'Align Seraphina and Marcus backstories with Eldoria.');
});

test('Pinning a session keeps it active across character switches and returning to Welcome screen', async () => {
    setHostContext({ chatId: 'sera_1.jsonl', charIdx: 0 });
    await S.initChatBucket();

    const sess = S.createSession('Pinned Canon Workspace');
    S.addMessage(sess, 'user', 'Working across multiple cards');
    S.setSessionPinned(sess.id, true);
    assert.equal(S.isActiveSessionPinned(), true);

    // Switch to Marcus's chat -> Copilot keeps the pinned session active!
    setHostContext({ chatId: 'marcus_1.jsonl', charIdx: 1 });
    await S.initChatBucket();
    assert.equal(S.getCurrentSession().id, sess.id);

    // Switch to Welcome screen -> Copilot still keeps the pinned session active!
    setHostContext({ chatId: null, charIdx: null });
    await S.initChatBucket();
    assert.equal(S.getCurrentSession().id, sess.id);

    // Unpin and switch to Elena -> now switches away normally.
    S.setSessionPinned(sess.id, false);
    setHostContext({ chatId: 'elena_1.jsonl', charIdx: 2 });
    await S.initChatBucket();
    assert.equal(S.getActiveSession(false), null);
});

test('non-destructive v4 -> v5 migration imports legacy chat bucket sessions and preserves v4 file', async () => {
    const legacyFileId = 'copilot_sess_legacy_v4.json';
    files.set(legacyFileId, JSON.stringify({
        _version: 4,
        chat_id_reference: 'sera_legacy.jsonl',
        bucket: {
            activeSessionId: 'sess_old_1',
            sessions: [
                {
                    id: 'sess_old_1',
                    name: 'Legacy V4 Brainstorm',
                    created: 1700000000000,
                    messages: [{ id: 'm1', role: 'user', content: 'from v4!' }],
                },
            ],
        },
    }));

    const chatMetadata = {
        st_copilot: { format: 'v4', file_id: legacyFileId, chat_id: 'sera_legacy.jsonl' },
    };
    setHostContext({ chatId: 'sera_legacy.jsonl', charIdx: 0, chatMetadata });
    await S.initChatBucket();

    const active = S.getActiveSession(false);
    assert.ok(active);
    assert.equal(active.name, 'Legacy V4 Brainstorm');
    assert.equal(active.messages[0].content, 'from v4!');
    assert.deepEqual(active.links.characters, ['Seraphina.png']);
    assert.deepEqual(active.links.chats, ['sera_legacy.jsonl']);
    assert.equal(chatMetadata.st_copilot.migratedToV5, true);
    assert.equal(files.has(legacyFileId), true, 'legacy v4 file is kept intact on disk for safety');
    assert.equal(files.has(S.INDEX_FILE_ID), true, 'central v5 index is persisted');
});
