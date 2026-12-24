import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

// In-memory stand-in for SillyTavern's user file storage, with per-read delays so tests
// can control the order in which overlapping loads finish.
const files = new Map();
let readDelays = [];
let uploadCount = 0;
let saveMetaCount = 0;
globalThis.btoa = s => Buffer.from(s, 'binary').toString('base64');
globalThis.atob = s => Buffer.from(s, 'base64').toString('binary');
globalThis.fetch = async (url, opts = {}) => {
    if (url === '/api/files/upload') {
        uploadCount++;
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
        const delay = readDelays.shift() ?? 0;
        if (delay) await new Promise(r => setTimeout(r, delay));
        if (!files.has(m[1])) return { ok: false, status: 404, text: async () => '' };
        const body = files.get(m[1]);
        return { ok: true, status: 200, text: async () => body };
    }
    throw new Error('unexpected fetch ' + url);
};

const S = await import('../src/session.js');

const chats = {};
function chat(id) {
    if (!chats[id]) chats[id] = { id, metadata: {} };
    return chats[id];
}
function openChat(id, { charIdx = null, characters = [] } = {}) {
    const c = id ? chat(id) : null;
    globalThis.__stContext = {
        characters,
        characterId: charIdx,
        name1: 'User',
        extensionSettings: globalThis.__ext || (globalThis.__ext = {}),
        chatMetadata: c ? c.metadata : {},
        getCurrentChatId: () => c?.id || null,
        saveMetadata: async () => { saveMetaCount++; },
        saveSettingsDebounced: () => {},
        getRequestHeaders: () => ({}),
    };
}
const flush = () => new Promise(r => setTimeout(r, 1050));

beforeEach(() => { readDelays = []; });

test('visiting 10 chats without messaging Copilot creates zero server files and zero metadata saves', async () => {
    S.resetSessionStoreForTests();
    files.clear();
    const u0 = uploadCount;
    const m0 = saveMetaCount;
    for (let i = 1; i <= 10; i++) {
        openChat(`idle_${i}.jsonl`);
        await S.initChatBucket();
        assert.equal(S.getActiveSession(false), null);
        assert.equal(chat(`idle_${i}.jsonl`).metadata.st_copilot, undefined);
    }
    assert.equal(uploadCount, u0, 'no /api/files/upload calls should occur when browsing chats');
    assert.equal(saveMetaCount, m0, 'no saveMetadata calls should occur when browsing chats');
});

test('first real message lazily allocates central v5 index + per-session file without touching chatMetadata', async () => {
    S.resetSessionStoreForTests();
    files.clear();
    openChat('lazy_first.jsonl', { charIdx: 0, characters: [{ name: 'Alice', avatar: 'Alice.png' }] });
    await S.initChatBucket();
    const u0 = uploadCount;
    const m0 = saveMetaCount;

    // Implicit getCurrentSession() without writing anything does not upload.
    const sess = S.getCurrentSession();
    await flush();
    assert.equal(uploadCount, u0);
    assert.equal(files.has(S.INDEX_FILE_ID), false);

    // Sending a message lazily allocates the v5 session file + index file.
    S.addMessage(sess, 'user', 'hello lazy');
    await flush();
    assert.equal(files.has(S.INDEX_FILE_ID), true);
    assert.ok(sess.fileId && files.has(sess.fileId));
    assert.equal(saveMetaCount, m0, 'v5 centralized store does not dirty chatMetadata on normal writes');

    const idx = JSON.parse(files.get(S.INDEX_FILE_ID));
    assert.equal(idx._version, 5);
    assert.equal(idx.sessions.length, 1);
    assert.deepEqual(idx.sessions[0].links.characters, ['Alice.png']);
    assert.deepEqual(idx.sessions[0].links.chats, ['lazy_first.jsonl']);
});

test('deleting last session and forceReset delete server session files and clean index', async () => {
    S.resetSessionStoreForTests();
    files.clear();
    openChat('delete_me.jsonl');
    await S.initChatBucket();
    const sess = S.createSession('Only Session');
    S.addMessage(sess, 'user', 'bye');
    await flush();
    const fileId = sess.fileId;
    assert.ok(fileId && files.has(fileId));
    assert.equal(files.has(S.INDEX_FILE_ID), true);

    const next = S.deleteCurrentSession();
    assert.equal(next, null);
    await new Promise(r => setTimeout(r, 80));
    assert.equal(files.has(fileId), false);
    assert.equal(files.has(S.INDEX_FILE_ID), false, 'empty index file is cleaned up when last session is deleted');

    // Create again and test forceReset.
    const sess2 = S.createSession('Reset Session');
    S.addMessage(sess2, 'user', 'reset me');
    await flush();
    const fileId2 = sess2.fileId;
    assert.ok(fileId2 && files.has(fileId2));

    await S.initChatBucket({ forceReset: true });
    assert.equal(files.has(fileId2), false, 'forceReset should delete session file');
});

test('sessions survive switching A -> B -> A and reload from centralized disk store', async () => {
    S.resetSessionStoreForTests();
    files.clear();
    openChat('A.jsonl');
    await S.initChatBucket();
    const sess = S.createSession('A session');
    S.addMessage(sess, 'user', 'hello from A');

    openChat('B.jsonl');
    await S.initChatBucket();
    assert.equal(S.getChatBucket().sessions.length, 0);

    // Simulate cold reload from disk too.
    S.resetSessionStoreForTests();
    openChat('A.jsonl');
    await S.initChatBucket();
    const back = S.getChatBucket();
    assert.equal(back.sessions.length, 1);
    assert.equal(back.sessions[0].messages[0].content, 'hello from A');
});

test('a slower, older load cannot overwrite the current chat', async () => {
    S.resetSessionStoreForTests();
    files.clear();
    openChat('C.jsonl');
    await S.initChatBucket();
    const sessC = S.createSession('C session');
    S.addMessage(sessC, 'user', 'in C');

    openChat('D.jsonl');
    await S.initChatBucket();
    const sessD = S.createSession('D session');
    S.addMessage(sessD, 'user', 'in D');
    await flush();

    // Force cold disk reads with artificial delay on C's session payload read.
    S.resetSessionStoreForTests();
    readDelays = [0, 200, 0];
    openChat('C.jsonl');
    const slow = S.initChatBucket();
    openChat('D.jsonl');
    const fast = S.initChatBucket();
    await Promise.all([slow, fast]);

    assert.equal(S.getChatBucket().sessions[0].messages[0].content, 'in D');
    S.addMessage(S.getCurrentSession(), 'user', 'second D message');
    await flush();
    const dFile = JSON.parse(files.get(sessD.fileId));
    assert.equal(dFile.session.messages.length, 2);
    const cFile = JSON.parse(files.get(sessC.fileId));
    assert.equal(cFile.session.messages.length, 1);
});

test('CHAT_CHANGED for the same chat keeps unsaved in-memory messages', async () => {
    S.resetSessionStoreForTests();
    files.clear();
    openChat('F.jsonl');
    await S.initChatBucket();
    const sess = S.createSession('F');
    S.addMessage(sess, 'user', 'not yet flushed');
    await S.initChatBucket();
    assert.equal(S.getCurrentSession().messages[0].content, 'not yet flushed');
});

test('saved prompts equal to an old default are reset to use the current default', async () => {
    const { promptHash } = await import('../src/utils/util-text.js');
    const C = await import('../src/constants.js');
    for (const k of ['DEFAULT_SYSTEM_PROMPT', 'DEFAULT_LB_MANAGE_PROMPT', 'DEFAULT_MEMORY_PROMPT', 'DEFAULT_TOOLS_PROMPT', 'DEFAULT_CHAR_EDIT_DIRECTIVE', 'DEFAULT_CHAT_EDIT_DIRECTIVE']) {
        assert.ok(C.KNOWN_DEFAULT_PROMPT_HASHES.includes(promptHash(C[k])), `${k} hash missing from KNOWN_DEFAULT_PROMPT_HASHES`);
    }
});

test('renaming a chat keeps its sessions, and leaves same-named chats of other characters alone', async () => {
    S.resetSessionStoreForTests();
    files.clear();
    const characters = [{ name: 'Alice', avatar: 'Alice.png' }, { name: 'Bob', avatar: 'Bob.png' }];
    for (const charIdx of [0, 1]) {
        openChat('shared name', { charIdx, characters });
        await S.initChatBucket();
        S.addMessage(S.createSession(`Session ${charIdx}`), 'user', `hello ${charIdx}`);
    }

    // The host reloads the chat under its new name first, then announces the rename.
    openChat('new name', { charIdx: 0, characters });
    await S.initChatBucket();
    assert.equal(S.getActiveSession(false), null);
    const event = { avatarId: 'Alice.png', oldFileName: 'shared name.jsonl', newFileName: 'new: name.jsonl' };
    assert.equal(await S.relinkRenamedChat(event), true);
    await S.initChatBucket();
    assert.equal(S.getActiveSession(false).messages[0].content, 'hello 0');

    const links = Object.fromEntries(S.getSessionIndex().sessions.map(s => [s.name, s.links.chats]));
    assert.deepEqual(links, { 'Session 0': ['new name'], 'Session 1': ['shared name'] });
    assert.equal(await S.relinkRenamedChat(event), false);
    await S.flushAllPendingSaves();
});
