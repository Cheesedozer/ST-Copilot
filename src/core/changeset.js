// Unified Multi-Entity Canon Changeset Executor (v3.0).
// Coordinates character card edits (across multiple active & non-active cards),
// lorebook creations, lorebook entry edits, character-lorebook bindings, and persona edits
// in a deterministic order and records a single transactional Changeset ID for 1-click Undo.

import { groupChangesByCharacter, applyCardOpsEngine } from '../features/feature-character-engine.js';
import { applyLBChangesEngine } from '../features/feature-lorebook-engine.js';
import { createPersona, editPersona } from '../features/persona-engine.js';
import { createChangeset, undoChangeset } from './backup.js';

/**
 * Execute a multi-entity canon changeset across lorebooks, character cards, and personas.
 * Order of execution:
 *   1. Lorebook creation & entry mutations (so new books exist before binding/references)
 *   2. Character card edits (grouped per target card — active or non-active)
 *   3. Character-lorebook bindings (`bind_character` / `unbind_character`)
 *   4. Persona creations & edits
 *
 * All rollback steps are collected into one transactional `changesetId`.
 */
export async function applyUnifiedChangeset({
    charChanges = [],
    lbChanges = [],
    personaChanges = [],
    label = 'Canon changeset',
    switchAfterPersonaCreate = false,
} = {}) {
    const undoSteps = [];
    const applied = {
        lorebook: [],
        character: [],
        persona: [],
    };
    const failed = {
        lorebook: [],
        character: [],
        persona: [],
    };
    const createdBooks = [];
    const editedCharacters = [];
    const bindingChanges = [];

    const safeLb = Array.isArray(lbChanges) ? lbChanges : [];
    const lbNonBind = safeLb.filter(c => c && c.action !== 'bind_character' && c.action !== 'unbind_character');
    const lbBinds = safeLb.filter(c => c && (c.action === 'bind_character' || c.action === 'unbind_character'));

    // 1. Lorebook creates & entry edits
    if (lbNonBind.length > 0) {
        const lbRes = await applyLBChangesEngine(lbNonBind, { createMissingBook: true });
        applied.lorebook.push(...lbRes.applied);
        failed.lorebook.push(...lbRes.failed);
        if (lbRes.createdBooks?.length) createdBooks.push(...lbRes.createdBooks);
        if (lbRes.undoSteps?.length) undoSteps.push(...lbRes.undoSteps);
    }

    // 2. Character card edits (active or non-active installed cards)
    if (Array.isArray(charChanges) && charChanges.length > 0) {
        const groups = groupChangesByCharacter(charChanges);
        const matchedOps = new Set();
        for (const g of groups) {
            for (const c of g.changes) matchedOps.add(c);
        }
        for (const rawOp of charChanges) {
            if (!matchedOps.has(rawOp)) {
                failed.character.push({
                    op: rawOp,
                    char: null,
                    error: `Target character "${rawOp.char || '(active)'}" could not be resolved`,
                });
            }
        }
        for (const { char, changes } of groups) {
            const res = await applyCardOpsEngine(char, changes);
            for (const op of res.applied) {
                applied.character.push({ char, op });
            }
            for (const f of res.failed) {
                failed.character.push({ char, op: f.op, error: f.error });
            }
            if (res.applied.length > 0) {
                editedCharacters.push(char);
                if (res.backupId) {
                    undoSteps.push({
                        kind: 'card',
                        avatar: char.avatar,
                        backupId: res.backupId,
                    });
                }
            }
        }
    }

    // 3. Lorebook character bindings (after card edits so primary extensions.world merge never collides)
    if (lbBinds.length > 0) {
        const bindRes = await applyLBChangesEngine(lbBinds, { createMissingBook: false });
        applied.lorebook.push(...bindRes.applied);
        failed.lorebook.push(...bindRes.failed);
        if (bindRes.bindingChanges?.length) bindingChanges.push(...bindRes.bindingChanges);
        if (bindRes.undoSteps?.length) undoSteps.push(...bindRes.undoSteps);
    }

    // 4. Persona creations & edits
    if (Array.isArray(personaChanges) && personaChanges.length > 0) {
        const editBuckets = new Map();
        for (const p of personaChanges) {
            if (!p) continue;
            if (p.action === 'create') {
                try {
                    const created = await createPersona({ ...p, switchTo: switchAfterPersonaCreate });
                    applied.persona.push({ change: p, created });
                } catch (err) {
                    failed.persona.push({ change: p, error: err?.message || String(err) });
                }
            } else if (Array.isArray(p.ops) && p.ops.length > 0) {
                const key = p.persona || '__active__';
                if (!editBuckets.has(key)) editBuckets.set(key, { persona: p.persona, ops: [] });
                editBuckets.get(key).ops.push(...p.ops);
            }
        }
        for (const { persona, ops } of editBuckets.values()) {
            const res = await editPersona(persona, ops);
            for (const op of res.applied) {
                applied.persona.push({ change: { action: 'edit', persona, ops: [op] }, op, avatarId: res.avatarId });
            }
            for (const f of res.failed) {
                failed.persona.push({ change: { action: 'edit', persona, ops: [f.op] }, op: f.op, error: f.error });
            }
            if (res.backupId && res.avatarId) {
                undoSteps.push({
                    kind: 'persona',
                    avatarId: res.avatarId,
                    backupId: res.backupId,
                });
            }
        }
    }

    const totalApplied = applied.lorebook.length + applied.character.length + applied.persona.length;
    const totalFailed = failed.lorebook.length + failed.character.length + failed.persona.length;
    const changesetId = undoSteps.length > 0
        ? createChangeset(`${label} (${totalApplied} change${totalApplied === 1 ? '' : 's'})`, undoSteps)
        : null;

    return {
        changesetId,
        totalApplied,
        totalFailed,
        applied,
        failed,
        createdBooks,
        editedCharacters,
        bindingChanges,
        undoSteps,
    };
}

export async function undoUnifiedChangeset(changesetId) {
    return await undoChangeset(changesetId);
}
