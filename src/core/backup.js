// Pre-write backup ring buffer with lazy server persistence for 1-click Undo.
// Stores the last MAX_PER_RESOURCE snapshots per resource key:
//   - "card:<avatar>"
//   - "lorebook:<bookName>"
//   - "persona:<avatarId>"
// Never writes to disk until createBackup() is actually called.

import { uploadUserFile, readUserFile } from './st-bridge.js';

const BACKUP_FILE_NAME = 'copilot_backups.json';
const MAX_PER_RESOURCE = 10;

let _store = {}; // { [resourceKey]: Array<{ id, ts, label, snapshot }> }
let _loadedFromDisk = false;
let _persistTimer = null;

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
        if (parsed && typeof parsed === 'object' && parsed.resources && typeof parsed.resources === 'object') {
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
            await uploadUserFile(BACKUP_FILE_NAME, { _version: 1, updatedAt: Date.now(), resources: _store });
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

export function clearBackups(resourceKey = null) {
    if (resourceKey) delete _store[resourceKey];
    else { _store = {}; _loadedFromDisk = false; }
    if (_persistTimer) { clearTimeout(_persistTimer); _persistTimer = null; }
}
