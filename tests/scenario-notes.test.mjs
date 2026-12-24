import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const P = await import('../src/features/persona-engine.js');
const CS = await import('../src/core/changeset.js');

const SERAPHINA = { name: 'Seraphina', avatar: 'Seraphina.png', data: { name: 'Seraphina' } };
const MARCUS = { name: 'Marcus', avatar: 'Marcus.png', data: { name: 'Marcus' } };

let emittedEvents = [];

beforeEach(() => {
    emittedEvents = [];
    globalThis.__stContext = {
        groupTurnRouting: {},
        characters: [SERAPHINA, MARCUS],
        characterId: 0,
        name1: 'Alex',
        userAvatar: 'alex.png',
        chatMetadata: {},
        extensionSettings: {},
        powerUserSettings: {
            personas: { 'alex.png': 'Alex' },
            persona_description: 'Traveler from the northern marches.\n\n(5 Years Later)\nScarred veteran of the Obsidian Siege.',
            persona_descriptions: {
                'alex.png': {
                    description: 'Traveler from the northern marches.',
                    position: 0,
                    depth: 2,
                    role: 0,
                    lorebook: '',
                    title: 'Main',
                    connections: [],
                    customHostField: 'preserve-me',
                    appendices: [
                        { id: 'five-years-1', name: '5 Years Later', description: 'Scarred veteran of the Obsidian Siege.' },
                        { id: 'modern-au-2', name: 'Modern AU', description: 'Barista at a rain-soaked Tokyo cafe.' },
                    ],
                    activeAppendices: {
                        'Seraphina.png': ['five-years-1'],
                    },
                },
            },
        },
        eventSource: {
            emit: async (evt, payload) => { emittedEvents.push({ evt, payload }); },
        },
        event_types: { PERSONA_UPDATED: 'persona_updated' },
        saveSettingsDebounced: () => {},
        saveMetadata: async () => {},
        getRequestHeaders: () => ({}),
    };
});

test('editing base persona on SillyBunny preserves existing Scenario Notes, activeAppendices, and unknown host keys', async () => {
    const res = await P.editPersona('alex.png', [
        { op: 'set_description', description: 'Seasoned traveler from the northern marches.' },
    ]);
    assert.equal(res.applied.length, 1);
    assert.equal(res.failed.length, 0);

    const stored = globalThis.__stContext.powerUserSettings.persona_descriptions['alex.png'];
    assert.equal(stored.description, 'Seasoned traveler from the northern marches.');
    assert.equal(stored.customHostField, 'preserve-me');
    assert.equal(stored.appendices.length, 2);
    assert.deepEqual(stored.activeAppendices['Seraphina.png'], ['five-years-1']);

    // Live composed mirror should join updated base description + active Scenario Note
    assert.equal(
        globalThis.__stContext.powerUserSettings.persona_description,
        'Seasoned traveler from the northern marches.\n\n(5 Years Later)\nScarred veteran of the Obsidian Siege.'
    );
    assert.ok(emittedEvents.some(e => e.evt === 'persona_updated' && e.payload === 'alex.png'));
});

test('getPersona and listPersonas expose Scenario Notes and per-scope activation state', () => {
    const list = P.listPersonas();
    assert.equal(list.supportsScenarioNotes, true);
    assert.equal(list.currentScopeKey, 'Seraphina.png');
    assert.equal(list.personas[0].scenarioNotesCount, 2);
    assert.equal(list.personas[0].activeScenarioNotesCount, 1);

    const detail = P.getPersona('alex.png');
    assert.equal(detail.appendices.length, 2);
    assert.deepEqual(detail.activeAppendixIds, ['five-years-1']);
    assert.equal(detail.appendices.find(a => a.id === 'five-years-1').isActive, true);
    assert.equal(detail.appendices.find(a => a.id === 'modern-au-2').isActive, false);
});

test('Scenario Note CRUD + activation ops work for current and named canon characters and revert cleanly on Undo', async () => {
    // 1. Add a new Scenario Note (activated by default for Seraphina.png)
    const addRes = await P.editPersona('alex.png', [
        { op: 'add_scenario_note', name: 'Royal Envoy', description: 'Carries the silver seal of Eldoria.' },
    ]);
    assert.equal(addRes.applied.length, 1);
    let info = P.getPersonaScenarioNotes('alex.png');
    assert.equal(info.notes.length, 3);
    const envoy = info.notes.find(n => n.name === 'Royal Envoy');
    assert.ok(envoy && envoy.isActive === true);
    assert.match(globalThis.__stContext.powerUserSettings.persona_description, /\(Royal Envoy\)\nCarries the silver seal of Eldoria\./);

    // 2. Patch that Scenario Note and activate Modern AU for Marcus
    const editRes = await P.editPersona('alex.png', [
        { op: 'patch_scenario_note', note: 'Royal Envoy', patches: [{ anchor: 'silver seal', replace: 'gilded seal' }] },
        { op: 'set_scenario_note_active', note: 'Modern AU', active: true, target_character: 'Marcus' },
    ]);
    assert.equal(editRes.applied.length, 2);
    assert.equal(editRes.failed.length, 0);

    info = P.getPersonaScenarioNotes('alex.png');
    assert.equal(info.notes.find(n => n.name === 'Royal Envoy').description, 'Carries the gilded seal of Eldoria.');
    const marcusView = P.getPersonaScenarioNotes('alex.png', { targetCharacter: 'Marcus' });
    assert.equal(marcusView.activeNotes.some(n => n.name === 'Modern AU'), true);

    // 3. Delete Royal Envoy via Unified Changeset, then Undo All -> fully restored
    const csRes = await CS.applyUnifiedChangeset({
        personaChanges: [{ action: 'edit', persona: 'alex.png', ops: [{ op: 'delete_scenario_note', note: 'Royal Envoy' }] }],
    });
    assert.equal(csRes.totalApplied, 1);
    assert.equal(P.getPersonaScenarioNotes('alex.png').notes.some(n => n.name === 'Royal Envoy'), false);

    const undone = await CS.undoUnifiedChangeset(csRes.changesetId);
    assert.equal(undone.ok, true);
    const restored = P.getPersonaScenarioNotes('alex.png').notes.find(n => n.name === 'Royal Envoy');
    assert.ok(restored && restored.description === 'Carries the gilded seal of Eldoria.' && restored.isActive === true);
});

test('buildPersonaAIInstructions advertises Scenario Note ops on SillyBunny and omits them on vanilla SillyTavern', () => {
    const sbInstr = P.buildPersonaAIInstructions({ personaEditAIEnabled: true });
    assert.match(sbInstr, /add_scenario_note/);
    assert.match(sbInstr, /Scenario Notes \(SillyBunny\)/);

    // Switch host to vanilla SillyTavern with no appendices on any persona
    delete globalThis.__stContext.groupTurnRouting;
    delete globalThis.__stContext.powerUserSettings.persona_descriptions['alex.png'].appendices;
    delete globalThis.__stContext.powerUserSettings.persona_descriptions['alex.png'].activeAppendices;

    const stInstr = P.buildPersonaAIInstructions({ personaEditAIEnabled: true });
    assert.doesNotMatch(stInstr, /add_scenario_note/);
    assert.doesNotMatch(stInstr, /Scenario Notes \(SillyBunny\)/);
});
