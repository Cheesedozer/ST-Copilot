import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const S = await import('../src/session.js');
const PB = await import('../src/llm/prompt-builder.js');

const SERAPHINA = {
    name: 'Seraphina',
    avatar: 'Seraphina.png',
    description: '{{char}} watches {{user}} from the battlements.',
    personality: 'Stoic toward {{user}}.',
    scenario: '{{user}} arrives at the castle gates.',
    data: {
        name: 'Seraphina',
        description: '{{char}} watches {{user}} from the battlements.',
        personality: 'Stoic toward {{user}}.',
        scenario: '{{user}} arrives at the castle gates.',
    },
};

beforeEach(async () => {
    S.resetSessionStoreForTests();
    globalThis.__stContext = {
        groupTurnRouting: {},
        characters: [SERAPHINA],
        characterId: 0,
        name1: 'Alex',
        userAvatar: 'alex.png',
        chat: [],
        chatMetadata: {},
        extensionSettings: globalThis.__ext || (globalThis.__ext = {}),
        powerUserSettings: {
            personas: { 'alex.png': 'Alex' },
            persona_description: 'Northern courier.\n\n(5 Years Later)\nVeteran of the siege.',
            persona_descriptions: {
                'alex.png': {
                    description: 'Northern courier.',
                    position: 0,
                    depth: 2,
                    role: 0,
                    lorebook: '',
                    title: '',
                    connections: [],
                    appendices: [
                        { id: 'five-years', name: '5 Years Later', description: 'Veteran of the siege.' },
                        { id: 'cyber-au', name: 'Cyberpunk AU', description: 'Netrunner in Neo-Kyoto.' },
                    ],
                    activeAppendices: {
                        'Seraphina.png': ['five-years'],
                    },
                },
            },
        },
        getCurrentChatId: () => 'sera_macro_test.jsonl',
        saveMetadata: async () => {},
        saveSettingsDebounced: () => {},
        getRequestHeaders: () => ({}),
    };
    await S.initChatBucket();
});

test('Include User Persona OFF completely omits <user_persona>, keeps card macros raw, and keeps <macro_context> generic when no chat messages exist', async () => {
    const sess = S.createSession('Card Editing Session');
    const settings = { ...S.getEffectiveSettings(), includeUserPersonality: false, contextDepth: 0 };

    const sys = await PB.buildSystemContent(settings, null, sess);
    assert.doesNotMatch(sys, /<user_persona/);
    assert.doesNotMatch(sys, /Northern courier/);
    assert.match(sys, /\{\{char\}\} watches \{\{user\}\} from the battlements\./);
    assert.match(sys, /<macro_context>/);
    assert.match(sys, /treat `\{\{user\}\}` as a generic placeholder/);
    assert.doesNotMatch(sys, /appears as "Alex"/);
});

test('Include User Persona OFF with active RP chat bridges {{user}} speaker label in <macro_context> without leaking persona description', async () => {
    globalThis.__stContext.chat = [
        { is_user: false, name: 'Seraphina', mes: 'Welcome back, Alex.' },
        { is_user: true, name: 'Alex', mes: 'Good to see you.' },
    ];
    const sess = S.createSession('RP Continuity Session');
    const settings = { ...S.getEffectiveSettings(), includeUserPersonality: false, contextDepth: 10 };

    const sys = await PB.buildSystemContent(settings, null, sess);
    assert.doesNotMatch(sys, /<user_persona/);
    assert.doesNotMatch(sys, /Northern courier/);
    assert.match(sys, /<macro_context>/);
    assert.match(sys, /In `<roleplay_context>` chat messages, `\{\{user\}\}` appears as "Alex"/);
});

test('Include User Persona ON emits structured <user_persona> separating base description, active Scenario Notes, and inactive index', async () => {
    const sess = S.createSession('Scenario Notes Session');
    const settings = { ...S.getEffectiveSettings(), includeUserPersonality: true };

    const sys = await PB.buildSystemContent(settings, null, sess);
    assert.match(sys, /<user_persona name="Alex">/);
    assert.match(sys, /<base_description>\nNorthern courier\.\n<\/base_description>/);
    assert.match(sys, /<active_scenario_notes scope="Seraphina\.png">/);
    assert.match(sys, /<scenario_note id="five-years" name="5 Years Later">\nVeteran of the siege\.\n {2}<\/scenario_note>/);
    assert.match(sys, /<inactive_scenario_notes>/);
    assert.match(sys, /"Cyberpunk AU" \(id="cyber-au"/);
    assert.doesNotMatch(sys, /Netrunner in Neo-Kyoto/);

    const bdOn = await PB.getPayloadTokenBreakdown(sess, settings);
    const bdOff = await PB.getPayloadTokenBreakdown(sess, { ...settings, includeUserPersonality: false });
    assert.ok(bdOn.categories.system > bdOff.categories.system, 'Token breakdown accounts for structured <user_persona>');
});
