import test from 'node:test';
import assert from 'node:assert/strict';
import { executeTool } from '../src/features/feature-tools-engine.js';
import {
    applyLBChangesEngine,
    undoLorebookEdit,
    buildLBAIInstructions,
    wiCache,
    isEntryOutlet,
    normalizeLBPosition,
    parseLBChangesFromText,
} from '../src/features/feature-lorebook-engine.js';

function makeBigLorebook(count = 500) {
    const entries = {};
    for (let i = 0; i < count; i++) {
        const isConst = i % 50 === 0;
        const isOut = i % 100 === 7;
        const isDisabled = i % 25 === 3;
        entries[i] = {
            uid: i,
            comment: isOut ? `Outlet #${i}` : `Lore Entry ${String(i).padStart(3, '0')}`,
            key: isOut ? [] : [`kw_${i}`, i % 10 === 0 ? 'dragon' : 'tavern'],
            keysecondary: i % 20 === 0 ? ['ancient'] : [],
            content: `Detailed lore paragraph for entry ${i}. `.repeat(8),
            constant: isConst && !isOut,
            disable: isDisabled,
            order: 100 + (i % 50),
            position: isOut ? 7 : 0,
            depth: 4,
            probability: 100,
            useProbability: true,
            selective: true,
            selectiveLogic: 0,
            sticky: 0,
            cooldown: 0,
            delay: 0,
            group: isOut ? `out_${i}` : '',
            outletName: isOut ? `out_${i}` : '',
            extensions: isOut ? { outlet_name: `out_${i}` } : {},
        };
    }
    return { entries, extensions: {} };
}

function setupLorebookHost(books) {
    for (const k of Object.keys(wiCache)) delete wiCache[k];
    let saveCalls = [];
    let saveDelayMs = 0;

    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({}) });

    globalThis.__stContext = {
        characters: [{ name: 'Aria', avatar: 'aria.png', data: { extensions: { world: 'BigWorld' } } }],
        characterId: 0,
        name1: 'User',
        name2: 'Aria',
        chat: [],
        chatMetadata: {},
        extensionSettings: { st_copilot: { lorebookAIManageEnabled: true, lorebookExcludedBooks: [] } },
        worldInfoSettings: { globalSelect: Object.keys(books) },
        powerUserSettings: {},
        getRequestHeaders: () => ({}),
        saveSettingsDebounced: () => {},
        loadWorldInfo: async (name) => books[name] ? JSON.parse(JSON.stringify(books[name])) : null,
        saveWorldInfo: async (name, data) => {
            if (saveDelayMs > 0) await new Promise(r => setTimeout(r, saveDelayMs));
            books[name] = JSON.parse(JSON.stringify(data));
            saveCalls.push({ name, entryCount: Object.keys(data.entries || {}).length });
        },
        reloadWorldInfoEditor: () => {},
    };

    return {
        get saveCalls() { return saveCalls; },
        setSaveDelay(ms) { saveDelayMs = ms; },
    };
}

test('list_lorebooks returns counts without dumping entry text', async () => {
    const books = { BigWorld: makeBigLorebook(500) };
    setupLorebookHost(books);

    const res = await executeTool('list_lorebooks', {});
    assert.equal(res.total, 1);
    const b = res.books[0];
    assert.equal(b.name, 'BigWorld');
    assert.equal(b.entryCount, 500);
    assert.equal(b.outletCount, 5); // 7, 107, 207, 307, 407
    assert.equal(b.disabledCount, 20); // every 25th starting at 3
    assert.equal(b.enabledCount, 480);
    assert.equal(b.entries, undefined);

    // Backward-compatible alias works identically
    const alias = await executeTool('get_lorebooks', { include_entries: true });
    assert.equal(alias.books[0].entryCount, 500);
});

test('list_lorebook_entries paginates, filters, sorts, and keeps payloads compact on 500 entries', async () => {
    const books = { BigWorld: makeBigLorebook(500) };
    setupLorebookHost(books);

    const page1 = await executeTool('list_lorebook_entries', {
        book_name: 'BigWorld',
        offset: 0,
        limit: 50,
        sort: 'uid',
        preview_chars: 80,
    });
    assert.equal(page1.total, 500);
    assert.equal(page1.entries.length, 50);
    assert.equal(page1.hasMore, true);
    assert.equal(page1.entries[0].uid, 0);
    assert.equal(page1.entries[49].uid, 49);
    assert.ok(page1.entries[0].preview.length <= 82);

    // Filter outlets uses position 7 (not legacy wrong position 5)
    const outlets = await executeTool('list_lorebook_entries', {
        book_name: 'BigWorld',
        filter: 'outlet',
    });
    assert.equal(outlets.filteredTotal, 5);
    assert.ok(outlets.entries.every(e => e.outlet === true && e.position === 7));
});

test('search_lorebook_entries paginates matches and supports regex & filters', async () => {
    const books = { BigWorld: makeBigLorebook(500) };
    setupLorebookHost(books);

    const p1 = await executeTool('search_lorebook_entries', {
        queries: ['dragon'],
        search_in: 'keys',
        offset: 0,
        limit: 20,
    });
    assert.equal(p1.totalMatches, 50);
    assert.equal(p1.results.length, 20);
    assert.equal(p1.hasMore, true);

    const p3 = await executeTool('search_lorebook_entries', {
        queries: ['dragon'],
        search_in: 'keys',
        offset: 40,
        limit: 20,
    });
    assert.equal(p3.results.length, 10);
    assert.equal(p3.hasMore, false);
});

test('get_lorebook_entries fetches up to 100 entries with full ST settings and reports missing UIDs', async () => {
    const books = { BigWorld: makeBigLorebook(500) };
    setupLorebookHost(books);

    const uids = Array.from({ length: 120 }, (_, i) => i);
    const res = await executeTool('get_lorebook_entries', { book_name: 'BigWorld', uids });
    assert.equal(res.entries.length, 100);
    assert.equal(res.truncated, true);
    assert.ok(res.entries[0].content.includes('Detailed lore paragraph for entry 0'));
    assert.equal(res.entries[7].outlet, true);
    assert.equal(res.entries[7].outletName, 'out_7');

    const miss = await executeTool('get_lorebook_entries', { book_name: 'BigWorld', uids: [10, 9999] });
    assert.equal(miss.entries.length, 1);
    assert.deepEqual(miss.notFound, [9999]);
});

test('applyLBChangesEngine applies 30-entry bulk_update in 1 save, creates backup, and undoLorebookEdit restores', async () => {
    const books = { BigWorld: makeBigLorebook(50) };
    const host = setupLorebookHost(books);

    const targetUids = Array.from({ length: 30 }, (_, i) => i);
    const res = await applyLBChangesEngine([
        {
            action: 'bulk_update',
            worldName: 'BigWorld',
            uids: targetUids,
            set: { order: 42, depth: 2, position: 'at_depth', probability: 85, disable: false },
        },
    ]);

    assert.equal(res.applied.length, 1);
    assert.equal(res.failed.length, 0);
    assert.equal(host.saveCalls.length, 1, '30-entry bulk_update must write the book exactly once');
    for (const u of targetUids) {
        assert.equal(books.BigWorld.entries[u].order, 42);
        assert.equal(books.BigWorld.entries[u].depth, 2);
        assert.equal(books.BigWorld.entries[u].position, 4);
        assert.equal(books.BigWorld.entries[u].probability, 85);
        assert.equal(books.BigWorld.entries[u].disable, false);
    }

    const backupId = res.backupsByBook.BigWorld;
    assert.ok(backupId, 'backupId must be returned');
    const undone = await undoLorebookEdit('BigWorld', backupId);
    assert.equal(undone, true);
    assert.equal(books.BigWorld.entries[0].order, 100);
    assert.equal(books.BigWorld.entries[0].position, 0);
    assert.equal(books.BigWorld.entries[3].disable, true);
});

test('applyLBChangesEngine never silently converts add to edit on duplicate title', async () => {
    const books = { BigWorld: makeBigLorebook(5) };
    setupLorebookHost(books);

    const origContent0 = books.BigWorld.entries[0].content;
    const res = await applyLBChangesEngine([
        {
            action: 'add',
            worldName: 'BigWorld',
            name: 'Lore Entry 000', // same title as uid 0
            triggers: ['fresh_key'],
            content: 'Brand new separate entry.',
        },
    ]);
    assert.equal(res.applied.length, 1);
    assert.equal(Object.keys(books.BigWorld.entries).length, 6);
    assert.equal(books.BigWorld.entries[0].content, origContent0, 'existing entry 0 must NOT be overwritten');
    assert.equal(books.BigWorld.entries[5].content, 'Brand new separate entry.');
});

test('concurrent applyLBChangesEngine writes to the same book are serialized without lost updates', async () => {
    const books = { BigWorld: makeBigLorebook(5) };
    const host = setupLorebookHost(books);
    host.setSaveDelay(25);

    await Promise.all([
        applyLBChangesEngine([{ action: 'update', worldName: 'BigWorld', uid: 1, content: 'Update One' }]),
        applyLBChangesEngine([{ action: 'update', worldName: 'BigWorld', uid: 2, content: 'Update Two' }]),
    ]);

    assert.equal(books.BigWorld.entries[1].content, 'Update One');
    assert.equal(books.BigWorld.entries[2].content, 'Update Two');
});

test('buildLBAIInstructions lists all active non-excluded books even when 0 entries triggered', () => {
    const books = { BigWorld: makeBigLorebook(3), ExcludedBook: makeBigLorebook(1) };
    setupLorebookHost(books);

    const instr = buildLBAIInstructions({
        lorebookAIManageEnabled: true,
        lorebookExcludedBooks: ['ExcludedBook'],
    });
    assert.ok(instr.includes('"BigWorld"'));
    assert.ok(!instr.includes('"ExcludedBook"'));
    assert.equal(normalizeLBPosition('outlet'), 7);
    assert.equal(isEntryOutlet({ position: 7 }), true);
    assert.equal(isEntryOutlet({ position: 5 }), false);
});

test('parseLBChangesFromText accepts update and bulk_update actions', () => {
    const parsed = parseLBChangesFromText('```lorebook-changes\n{"changes":[{"action":"bulk_update","worldName":"BigWorld","uids":[1,2],"set":{"order":10}}]}\n```');
    assert.ok(Array.isArray(parsed));
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].action, 'bulk_update');
});
