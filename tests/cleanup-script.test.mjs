import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scanCopilotSessions, executeCleanup } from '../scripts/cleanup-orphaned-sessions.mjs';

function makeFixture() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scp-cleanup-test-'));
    fs.mkdirSync(path.join(dir, 'chats', 'Alice'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'group chats'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'files'), { recursive: true });

    // Chat referencing KEEP and EMPTY_REFERENCED
    fs.writeFileSync(
        path.join(dir, 'chats', 'Alice', 'chat1.jsonl'),
        JSON.stringify({ chat_metadata: { st_copilot: { format: 'v4', file_id: 'copilot_sess_keep.json' } } }) + '\n{"mes":"hi"}\n'
    );
    fs.writeFileSync(
        path.join(dir, 'group chats', 'grp1.jsonl'),
        JSON.stringify({ chat_metadata: { st_copilot: { format: 'v4', file_id: 'copilot_sess_empty_ref.json' } } }) + '\n'
    );

    const writeSess = (name, bucket) => {
        fs.writeFileSync(path.join(dir, 'files', name), JSON.stringify({ _version: 4, bucket }));
    };

    writeSess('copilot_sess_keep.json', { activeSessionId: 's1', sessions: [{ id: 's1', messages: [{ role: 'user', content: 'real' }] }] });
    writeSess('copilot_sess_empty_ref.json', { activeSessionId: null, sessions: [] });
    writeSess('copilot_sess_empty_orphan.json', { activeSessionId: null, sessions: [] });
    writeSess('copilot_sess_nonempty_orphan.json', { activeSessionId: 's2', sessions: [{ id: 's2', messages: [{ role: 'user', content: 'old chat data' }] }] });
    fs.writeFileSync(path.join(dir, 'files', 'copilot_sess_corrupt_orphan.json'), '{not valid json');
    fs.writeFileSync(path.join(dir, 'files', 'unrelated_user_file.json'), '{}');

    return dir;
}

test('scanCopilotSessions classifies KEEP, EMPTY_REFERENCED, EMPTY_ORPHAN, NON_EMPTY_ORPHAN accurately', () => {
    const dir = makeFixture();
    try {
        const report = scanCopilotSessions(dir);
        assert.equal(report.scannedChats, 2);
        assert.deepEqual(report.categories.KEEP.map(r => r.name), ['copilot_sess_keep.json']);
        assert.deepEqual(report.categories.EMPTY_REFERENCED.map(r => r.name), ['copilot_sess_empty_ref.json']);
        assert.deepEqual(report.categories.EMPTY_ORPHAN.map(r => r.name), ['copilot_sess_empty_orphan.json']);
        assert.deepEqual(
            report.categories.NON_EMPTY_ORPHAN.map(r => r.name).sort(),
            ['copilot_sess_corrupt_orphan.json', 'copilot_sess_nonempty_orphan.json']
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('dry-run touches nothing; quarantine moves only EMPTY_ORPHAN; purge deletes only EMPTY_ORPHAN', () => {
    const dir1 = makeFixture();
    try {
        const rep = scanCopilotSessions(dir1);
        const dry = executeCleanup(rep, { mode: 'dry-run' });
        assert.equal(dry.affected, 0);
        assert.ok(fs.existsSync(path.join(dir1, 'files', 'copilot_sess_empty_orphan.json')));

        const q = executeCleanup(rep, { mode: 'quarantine' });
        assert.equal(q.affected, 1);
        assert.equal(fs.existsSync(path.join(dir1, 'files', 'copilot_sess_empty_orphan.json')), false);
        assert.ok(fs.existsSync(path.join(q.quarantineDir, 'copilot_sess_empty_orphan.json')));
        assert.ok(fs.existsSync(path.join(q.quarantineDir, 'manifest.json')));
        // Non-empty orphan and corrupt orphan MUST remain untouched!
        assert.ok(fs.existsSync(path.join(dir1, 'files', 'copilot_sess_nonempty_orphan.json')));
        assert.ok(fs.existsSync(path.join(dir1, 'files', 'copilot_sess_corrupt_orphan.json')));
        assert.ok(fs.existsSync(path.join(dir1, 'files', 'copilot_sess_keep.json')));
        assert.ok(fs.existsSync(path.join(dir1, 'files', 'unrelated_user_file.json')));
    } finally {
        fs.rmSync(dir1, { recursive: true, force: true });
    }

    const dir2 = makeFixture();
    try {
        const rep = scanCopilotSessions(dir2);
        const p = executeCleanup(rep, { mode: 'purge-empty-orphans' });
        assert.equal(p.affected, 1);
        assert.equal(fs.existsSync(path.join(dir2, 'files', 'copilot_sess_empty_orphan.json')), false);
        assert.ok(fs.existsSync(path.join(dir2, 'files', 'copilot_sess_nonempty_orphan.json')));
        assert.ok(fs.existsSync(path.join(dir2, 'files', 'copilot_sess_corrupt_orphan.json')));
        assert.ok(fs.existsSync(path.join(dir2, 'files', 'copilot_sess_empty_ref.json')));
        assert.ok(fs.existsSync(path.join(dir2, 'files', 'copilot_sess_keep.json')));
    } finally {
        fs.rmSync(dir2, { recursive: true, force: true });
    }
});
