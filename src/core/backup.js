// Pre-write backup ring buffer with lazy server persistence for 1-click Undo.
// Stores the last MAX_PER_RESOURCE snapshots per resource key:
//   - "card:<avatar>"
//   - "lorebook:<bookName>"
//   - "persona:<avatarId>"
// Never writes to disk until createBackup() is actually called.

import {
    uploadUserFile,
    readUserFile,
    deleteWorldInfoBook,
    restoreCharacterLorebookBindings,
} from './st-bridge.js';

const BACKUP_FILE_NAME = 'copilot_backups.json';
const MAX_PER_RESOURCE = 10;
const MAX_CHANGESETS = 25;

let _store = {}; // { [resourceKey]: Array<{ id, ts, label, snapshot }> }
let _changesets = []; // Array<{ id, ts, label, steps: Array<object>, undone?: boolean }>
let _loadedFromDisk = false;
let _persistTimer = null;

const _undoStepHandlers = new Map();

// Built-in structural handlers via st-bridge
_undoStepHandlers.set('lorebook_created', async (step) => {
    if (!step?.bookName) return false;
    return await deleteWorldInfoBook(step.bookName);
});

_undoStepHandlers.set('lorebook_binding', async (step) => {
    if (!step?.avatar) return false;
    return await restoreCharacterLorebookBindings(step.avatar, {
        prevPrimary: step.prevPrimary,
        prevExtraBooks: step.prevExtraBooks,
    });
});

export function registerUndoStepHandler(kind, handlerFn) {
    if (kind && typeof handlerFn === 'function') {
        _undoStepHandlers.set(kind, handlerFn);
    }
}

function _clone(val) {
    return JSON.parse(JSON.stringify(val));
}

export async function loadPersistedBackups() {
    if (_loadedFromDisk) return _store;
    _loadedFromDisk = true;
    try {
        const text = await readUserFile(BACKUP_FILE_NAME);
        if (!text || !text.trim() || text.trim().startsWith('<')) return _store;
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === 'object') {
            if (parsed.resources && typeof parsed.resources === 'object') {
                for (const [k, list] of Object.entries(parsed.resources)) {
                    if (!Array.isArray(list)) continue;
                    const existing = _store[k] || [];
                    const seen = new Set(existing.map(b => b.id));
                    const merged = [...existing, ...list.filter(b => b && b.id && !seen.has(b.id))]
                        .sort((a, b) => (b.ts || 0) - (a.ts || 0))
                        .slice(0, MAX_PER_RESOURCE);
                    _store[k] = merged;
                }
            }
            if (Array.isArray(parsed.changesets)) {
                const seenCs = new Set(_changesets.map(c => c.id));
                _changesets = [
                    ..._changesets,
                    ...parsed.changesets.filter(c => c && c.id && !seenCs.has(c.id)),
                ]
                    .sort((a, b) => (b.ts || 0) - (a.ts || 0))
                    .slice(0, MAX_CHANGESETS);
            }
        }
    } catch (_) {
        // Non-fatal: in-memory backups still work even if disk read fails.
    }
    return _store;
}

function _schedulePersist() {
    if (_persistTimer) clearTimeout(_persistTimer);
    _persistTimer = setTimeout(async () => {
        _persistTimer = null;
        try {
            await uploadUserFile(BACKUP_FILE_NAME, {
                _version: 2,
                updatedAt: Date.now(),
                resources: _store,
                changesets: _changesets,
            });
        } catch (_) {}
    }, 600);
}

/**
 * Capture a pre-write snapshot and return its backupId.
 * @param {string} resourceKey e.g. `card:Alice.png`, `lorebook:MyWorld`, `persona:user.png`
 * @param {string} label Human-readable description of the edit about to happen
 * @param {any} snapshot JSON-serializable state to restore on Undo
 * @returns {string} backupId
 */
export function createBackup(resourceKey, label, snapshot) {
    if (!resourceKey) return '';
    const id = `bk_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    if (!Array.isArray(_store[resourceKey])) _store[resourceKey] = [];
    _store[resourceKey].unshift({
        id,
        ts: Date.now(),
        label: String(label || 'Pre-edit snapshot'),
        snapshot: _clone(snapshot),
    });
    if (_store[resourceKey].length > MAX_PER_RESOURCE) {
        _store[resourceKey].length = MAX_PER_RESOURCE;
    }
    _schedulePersist();
    return id;
}

export function getBackup(resourceKey, backupId) {
    const list = _store[resourceKey];
    if (!Array.isArray(list)) return null;
    const found = backupId ? list.find(b => b.id === backupId) : list[0];
    return found ? _clone(found) : null;
}

export function listBackups(resourceKey) {
    const list = _store[resourceKey];
    if (!Array.isArray(list)) return [];
    return list.map(b => ({ id: b.id, ts: b.ts, label: b.label }));
}

/**
 * Record a multi-entity transactional changeset so a single click can undo
 * character edits across multiple cards, lorebook edits, newly created books,
 * character-lorebook bindings, and persona edits together.
 *
 * @param {string} label
 * @param {Array<object>} steps Ordered list of applied steps (undone in reverse order)
 * @returns {string} changesetId
 */
export function createChangeset(label, steps = []) {
    const validSteps = Array.isArray(steps) ? steps.filter(s => s && typeof s === 'object' && s.kind) : [];
    if (!validSteps.length) return '';
    const id = `cs_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    _changesets.unshift({
        id,
        ts: Date.now(),
        label: String(label || 'Multi-entity changeset'),
        steps: _clone(validSteps),
        undone: false,
    });
    if (_changesets.length > MAX_CHANGESETS) {
        _changesets.length = MAX_CHANGESETS;
    }
    _schedulePersist();
    return id;
}

export function getChangeset(changesetId) {
    if (!changesetId) return _changesets[0] ? _clone(_changesets[0]) : null;
    const found = _changesets.find(c => c.id === changesetId);
    return found ? _clone(found) : null;
}

export function listChangesets() {
    return _changesets.map(c => ({
        id: c.id,
        ts: c.ts,
        label: c.label,
        stepCount: Array.isArray(c.steps) ? c.steps.length : 0,
        undone: !!c.undone,
    }));
}

/**
 * Atomically undo every step in a changeset in reverse chronological order.
 * @param {string} changesetId
 * @returns {Promise<{ ok: boolean, undoneSteps: number, failedSteps: Array<object> }>}
 */
export async function undoChangeset(changesetId) {
    await loadPersistedBackups();
    const cs = _changesets.find(c => c.id === changesetId);
    if (!cs || !Array.isArray(cs.steps) || !cs.steps.length) {
        return { ok: false, undoneSteps: 0, failedSteps: [{ error: 'Changeset not found' }] };
    }

    const createdBooksInSet = new Set(
        cs.steps
            .filter(s => s.kind === 'lorebook_created' && s.bookName)
            .map(s => s.bookName)
    );

    let undoneSteps = 0;
    const failedSteps = [];

    for (let i = cs.steps.length - 1; i >= 0; i--) {
        const step = cs.steps[i];
        // Skip restoring an empty snapshot onto a book that was created in this same changeset
        // and is about to be deleted by its `lorebook_created` step.
        if (step.kind === 'lorebook_edit' && step.bookName && createdBooksInSet.has(step.bookName)) {
            undoneSteps++;
            continue;
        }
        const handler = _undoStepHandlers.get(step.kind);
        if (!handler) {
            failedSteps.push({ step, error: `No undo handler registered for "${step.kind}"` });
            continue;
        }
        try {
            const ok = await handler(step);
            if (ok) undoneSteps++;
            else failedSteps.push({ step, error: `Undo returned false for "${step.kind}"` });
        } catch (err) {
            failedSteps.push({ step, error: err?.message || String(err) });
        }
    }

    if (failedSteps.length === 0) {
        cs.undone = true;
        _schedulePersist();
    }

    return {
        ok: failedSteps.length === 0,
        undoneSteps,
        failedSteps,
    };
}

export function clearBackups(resourceKey = null) {
    if (resourceKey) {
        delete _store[resourceKey];
    } else {
        _store = {};
        _changesets = [];
        _loadedFromDisk = false;
    }
    if (_persistTimer) { clearTimeout(_persistTimer); _persistTimer = null; }
}
