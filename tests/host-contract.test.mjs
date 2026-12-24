import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const B = await import('../src/core/st-bridge.js');
const P = await import('../src/features/persona-engine.js');
const { CHANGELOG } = await import('../src/constants.js');
// "?real" skips the UI stubs in loader.mjs.
const { buildChangelogHTML } = await import('../src/ui/ui-widgets.js?real');

const json = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));

function personaHost(personasModule) {
    const pu = {
        default_persona: 'default.png',
        personas: { 'default.png': 'Default', 'alex.png': 'Alex' },
        persona_descriptions: { 'default.png': { description: '' }, 'alex.png': { description: 'Calm.', position: 0, depth: 2, role: 0, lorebook: '' } },
    };
    let saves = 0;
    globalThis.__stContext = {
        characters: [], name1: 'Alex', chatMetadata: {}, powerUserSettings: pu,
        extensionSettings: { st_copilot: {} }, getRequestHeaders: () => ({}), saveSettingsDebounced: () => { saves++; },
    };
    B._setHostModulesForTests({ personas: personasModule });
    return { pu, saves: () => saves };
}

test('the active persona comes from the host module, not from the default persona', () => {
    personaHost({ user_avatar: 'alex.png' });
    assert.equal(B.getActivePersonaId(), 'alex.png');
});

test('editing and undoing a persona never calls the host initPersona(), which would create one', async () => {
    let calls = 0;
    const { pu } = personaHost({ user_avatar: 'alex.png', setPersonaDescription() {}, initPersona() { calls++; } });
    const res = await P.editPersona('alex.png', [{ op: 'set_description', description: 'Bold.' }]);
    assert.equal(res.applied.length, 1);
    assert.equal(await P.undoPersonaEdit('alex.png', res.backupId), true);
    assert.equal(calls, 0);
    assert.deepEqual(Object.keys(pu.personas), ['default.png', 'alex.png']);
});

test('the "undefined" persona left by older versions is removed once', () => {
    const { pu, saves } = personaHost({ user_avatar: 'alex.png' });
    pu.personas.undefined = undefined;
    pu.persona_descriptions.undefined = { description: '' };
    assert.equal(P.removeJunkPersona(), true);
    assert.deepEqual(Object.keys(pu.persona_descriptions), ['default.png', 'alex.png']);
    assert.equal(saves(), 1);
    assert.equal(P.removeJunkPersona(), false);
});

test('SillyBunny is recognised by its persona functions; SillyTavern is not mistaken for it', () => {
    personaHost({ normalizePersonaAppendixSelections() {} });
    assert.equal(B.supportsPersonaScenarioNotes(), true);
    personaHost({ user_avatar: 'alex.png' });
    assert.equal(B.supportsPersonaScenarioNotes(), false);
});

test('every changelog entry renders, and the newest matches the released version', () => {
    const html = buildChangelogHTML();
    for (const entry of CHANGELOG) {
        assert.ok(entry.notes?.length, `${entry.version} has no notes`);
        assert.ok(html.includes(entry.notes[0]));
    }
    assert.equal(CHANGELOG[0].version, json('../manifest.json').version);
    assert.equal(CHANGELOG[0].version, json('../package.json').version);
});
