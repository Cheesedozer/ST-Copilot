#!/usr/bin/env node
/**
 * ST-Copilot Orphaned Session Cleanup Utility
 *
 * Safely audits and optionally quarantines or purges orphaned empty
 * `copilot_sess_*.json` files created by older versions of ST-Copilot.
 *
 * Works with both Node.js (SillyTavern) and Bun (SillyBunny).
 *
 * Usage:
 *   node scripts/cleanup-orphaned-sessions.mjs --data-dir /path/to/SillyTavern/data/default-user
 *   node scripts/cleanup-orphaned-sessions.mjs --data-dir ... --quarantine
 *   node scripts/cleanup-orphaned-sessions.mjs --data-dir ... --purge-empty-orphans
 *
 * Safety guarantees:
 *   - Default mode is dry-run (no files are moved or deleted).
 *   - Non-empty orphaned files and unreadable/corrupted files are NEVER auto-deleted.
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const SESSION_FILE_RE = /^copilot_sess_.*\.json$/i;

/**
 * Read only the first line of a file without loading large chat logs into memory.
 * @param {string} filePath
 * @returns {string}
 */
export function readFirstLine(filePath) {
    const fd = fs.openSync(filePath, 'r');
    try {
        const chunkSize = 16384;
        const buf = Buffer.alloc(chunkSize);
        let out = '';
        let pos = 0;
        const maxBytes = 2 * 1024 * 1024; // 2 MB safety cap for header line
        while (pos < maxBytes) {
            const bytesRead = fs.readSync(fd, buf, 0, chunkSize, pos);
            if (bytesRead <= 0) break;
            const slice = buf.toString('utf8', 0, bytesRead);
            const nl = slice.indexOf('\n');
            if (nl !== -1) {
                out += slice.slice(0, nl);
                break;
            }
            out += slice;
            pos += bytesRead;
        }
        return out.trim();
    } finally {
        fs.closeSync(fd);
    }
}

/**
 * Recursively collect all `.jsonl` files under a directory.
 * @param {string} dir
 * @param {string[]} acc
 */
function collectJsonlFiles(dir, acc) {
    if (!fs.existsSync(dir)) return;
    let entries;
    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
        return;
    }
    for (const ent of entries) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
            collectJsonlFiles(full, acc);
        } else if (ent.isFile() && ent.name.toLowerCase().endsWith('.jsonl')) {
            acc.push(full);
        }
    }
}

/**
 * Determine whether a parsed session bucket contains real user data.
 * Mirrors `_isBucketMeaningful` in `src/session.js`.
 * @param {any} parsed
 * @returns {boolean}
 */
export function isPayloadMeaningful(parsed) {
    if (!parsed || typeof parsed !== 'object') return false;
    const bucket = parsed.bucket && typeof parsed.bucket === 'object' ? parsed.bucket : parsed;
    if (!Array.isArray(bucket.sessions) || bucket.sessions.length === 0) return false;
    return bucket.sessions.some(sess => {
        if (!sess || typeof sess !== 'object') return false;
        if (Array.isArray(sess.messages) && sess.messages.length > 0) return true;
        if (sess._explicit === true) return true;
        if (sess.overrides && typeof sess.overrides === 'object' && Object.keys(sess.overrides).length > 0) return true;
        if (Array.isArray(sess.pickedChatIndices) && sess.pickedChatIndices.length > 0) return true;
        if (sess.promptPresetId) return true;
        if (typeof sess.customSystemPrompt === 'string' && sess.customSystemPrompt.trim()) return true;
        return false;
    });
}

function tryParseSessionText(raw) {
    const trimmed = raw.trim();
    if (!trimmed) return { ok: true, emptyText: true, data: null };
    try {
        return { ok: true, data: JSON.parse(trimmed) };
    } catch (_) {}
    try {
        const decoded = Buffer.from(trimmed, 'base64').toString('utf8');
        return { ok: true, data: JSON.parse(decoded) };
    } catch (_) {}
    return { ok: false, data: null };
}

/**
 * Scan a SillyTavern / SillyBunny user data directory and classify all
 * `copilot_sess_*.json` files.
 *
 * @param {string} dataDir Path to user data directory (e.g. `data/default-user`)
 * @returns {{
 *   dataDir: string,
 *   filesDir: string,
 *   scannedChats: number,
 *   referencedFiles: Set<string>,
 *   categories: {
 *     KEEP: Array<object>,
 *     EMPTY_REFERENCED: Array<object>,
 *     EMPTY_ORPHAN: Array<object>,
 *     NON_EMPTY_ORPHAN: Array<object>,
 *   },
 *   totals: Record<string, { count: number, bytes: number }>
 * }}
 */
export function scanCopilotSessions(dataDir) {
    const resolvedDataDir = path.resolve(dataDir);
    const filesDir = path.join(resolvedDataDir, 'files');
    const chatDirs = [
        path.join(resolvedDataDir, 'chats'),
        path.join(resolvedDataDir, 'group chats'),
    ];

    const chatFiles = [];
    for (const d of chatDirs) collectJsonlFiles(d, chatFiles);

    const referencedFiles = new Set();
    for (const cf of chatFiles) {
        try {
            const firstLine = readFirstLine(cf);
            if (!firstLine) continue;
            const header = JSON.parse(firstLine);
            const meta = header?.chat_metadata?.st_copilot || header?.st_copilot;
            if (meta && typeof meta === 'object') {
                if (typeof meta.file_id === 'string' && meta.file_id) {
                    referencedFiles.add(path.basename(meta.file_id));
                }
                if (typeof meta.recoveredFrom === 'string' && meta.recoveredFrom) {
                    referencedFiles.add(path.basename(meta.recoveredFrom));
                }
            }
        } catch (_) {
            // Skip unreadable chat headers; we never delete non-empty orphans anyway.
        }
    }

    const categories = {
        KEEP: [],
        EMPTY_REFERENCED: [],
        EMPTY_ORPHAN: [],
        NON_EMPTY_ORPHAN: [],
    };

    if (fs.existsSync(filesDir)) {
        const entries = fs.readdirSync(filesDir, { withFileTypes: true });
        for (const ent of entries) {
            if (!ent.isFile() || !SESSION_FILE_RE.test(ent.name)) continue;
            const fullPath = path.join(filesDir, ent.name);
            const stat = fs.statSync(fullPath);
            const isReferenced = referencedFiles.has(ent.name);

            let meaningful = true; // default conservative if unreadable
            let parseError = false;
            try {
                const text = fs.readFileSync(fullPath, 'utf8');
                const parsed = tryParseSessionText(text);
                if (!parsed.ok) {
                    parseError = true;
                    meaningful = true; // never treat unreadable files as empty
                } else if (parsed.emptyText) {
                    meaningful = false;
                } else {
                    meaningful = isPayloadMeaningful(parsed.data);
                }
            } catch (_) {
                parseError = true;
                meaningful = true;
            }

            const record = {
                name: ent.name,
                path: fullPath,
                bytes: stat.size,
                mtime: stat.mtime.toISOString(),
                referenced: isReferenced,
                meaningful,
                parseError,
            };

            if (isReferenced && meaningful) categories.KEEP.push(record);
            else if (isReferenced && !meaningful) categories.EMPTY_REFERENCED.push(record);
            else if (!isReferenced && !meaningful) categories.EMPTY_ORPHAN.push(record);
            else categories.NON_EMPTY_ORPHAN.push(record);
        }
    }

    const totals = {};
    for (const [k, list] of Object.entries(categories)) {
        totals[k] = {
            count: list.length,
            bytes: list.reduce((sum, r) => sum + r.bytes, 0),
        };
    }

    return {
        dataDir: resolvedDataDir,
        filesDir,
        scannedChats: chatFiles.length,
        referencedFiles,
        categories,
        totals,
    };
}

/**
 * Execute quarantine or purge on a scan report.
 * Only ever acts on `EMPTY_ORPHAN` files.
 *
 * @param {ReturnType<typeof scanCopilotSessions>} report
 * @param {{ mode: 'dry-run' | 'quarantine' | 'purge-empty-orphans' }} opts
 */
export function executeCleanup(report, { mode = 'dry-run' } = {}) {
    const targets = report.categories.EMPTY_ORPHAN;
    if (mode === 'dry-run' || targets.length === 0) {
        return { mode, affected: 0, quarantineDir: null, errors: [] };
    }

    const errors = [];
    let affected = 0;

    if (mode === 'quarantine') {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const quarantineDir = path.join(report.filesDir, '_copilot_quarantine', stamp);
        fs.mkdirSync(quarantineDir, { recursive: true });
        const moved = [];
        for (const item of targets) {
            try {
                const dest = path.join(quarantineDir, item.name);
                fs.renameSync(item.path, dest);
                moved.push({ name: item.name, bytes: item.bytes, originalPath: item.path });
                affected++;
            } catch (e) {
                errors.push({ name: item.name, error: e.message });
            }
        }
        fs.writeFileSync(
            path.join(quarantineDir, 'manifest.json'),
            JSON.stringify({ createdAt: new Date().toISOString(), dataDir: report.dataDir, moved, errors }, null, 2),
            'utf8'
        );
        return { mode, affected, quarantineDir, errors };
    }

    if (mode === 'purge-empty-orphans') {
        for (const item of targets) {
            try {
                fs.unlinkSync(item.path);
                affected++;
            } catch (e) {
                errors.push({ name: item.name, error: e.message });
            }
        }
        return { mode, affected, quarantineDir: null, errors };
    }

    throw new Error(`Unknown cleanup mode: ${mode}`);
}

function formatBytes(n) {
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function parseCliArgs(argv) {
    const opts = { dataDir: null, mode: 'dry-run', help: false };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--help' || a === '-h') opts.help = true;
        else if (a === '--data-dir' && argv[i + 1]) opts.dataDir = argv[++i];
        else if (a.startsWith('--data-dir=')) opts.dataDir = a.slice('--data-dir='.length);
        else if (a === '--quarantine') opts.mode = 'quarantine';
        else if (a === '--purge-empty-orphans') opts.mode = 'purge-empty-orphans';
        else if (a === '--dry-run') opts.mode = 'dry-run';
    }
    return opts;
}

function main() {
    const opts = parseCliArgs(process.argv.slice(2));
    if (opts.help || !opts.dataDir) {
        console.log(`ST-Copilot Orphaned Session Cleanup

Usage:
  node scripts/cleanup-orphaned-sessions.mjs --data-dir <path-to-user-data> [mode]

Modes:
  (default / --dry-run)   Report only; do not modify any files.
  --quarantine            Move EMPTY_ORPHAN files into files/_copilot_quarantine/<timestamp>/.
  --purge-empty-orphans   Permanently delete EMPTY_ORPHAN files only.

Example:
  node scripts/cleanup-orphaned-sessions.mjs --data-dir /path/to/SillyTavern/data/default-user
`);
        process.exit(opts.help ? 0 : 1);
    }

    if (!fs.existsSync(opts.dataDir)) {
        console.error(`Error: data directory does not exist: ${opts.dataDir}`);
        process.exit(1);
    }

    const report = scanCopilotSessions(opts.dataDir);
    console.log(`Data directory : ${report.dataDir}`);
    console.log(`Chats scanned  : ${report.scannedChats}`);
    console.log(`Referenced IDs : ${report.referencedFiles.size}`);
    console.log('');
    for (const key of ['KEEP', 'EMPTY_REFERENCED', 'EMPTY_ORPHAN', 'NON_EMPTY_ORPHAN']) {
        const t = report.totals[key];
        console.log(`  ${key.padEnd(18)} ${String(t.count).padStart(5)} files  (${formatBytes(t.bytes)})`);
    }

    if (report.categories.NON_EMPTY_ORPHAN.length > 0) {
        console.log('\nNon-empty orphans (never auto-deleted — inspect manually if needed):');
        for (const r of report.categories.NON_EMPTY_ORPHAN.slice(0, 20)) {
            console.log(`  - ${r.name} (${formatBytes(r.bytes)}, modified ${r.mtime})${r.parseError ? ' [unreadable]' : ''}`);
        }
        if (report.categories.NON_EMPTY_ORPHAN.length > 20) {
            console.log(`  ... and ${report.categories.NON_EMPTY_ORPHAN.length - 20} more`);
        }
    }

    if (opts.mode === 'dry-run') {
        if (report.categories.EMPTY_ORPHAN.length > 0) {
            console.log('\nDry run complete. Re-run with --quarantine (reversible) or --purge-empty-orphans to clean EMPTY_ORPHAN files.');
        } else {
            console.log('\nDry run complete. No empty orphaned session files found.');
        }
        return;
    }

    const result = executeCleanup(report, { mode: opts.mode });
    console.log(`\nAction (${result.mode}): ${result.affected} EMPTY_ORPHAN file(s) processed.`);
    if (result.quarantineDir) {
        console.log(`Quarantine folder: ${result.quarantineDir}`);
    }
    if (result.errors.length > 0) {
        console.error(`Errors (${result.errors.length}):`);
        for (const err of result.errors) console.error(`  - ${err.name}: ${err.error}`);
        process.exitCode = 1;
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    main();
}
