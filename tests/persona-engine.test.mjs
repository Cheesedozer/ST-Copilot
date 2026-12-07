import test from 'node:test';
import assert from 'node:assert/strict';
import {
    listPersonas,
    getPersona,
    createPersona,
    editPersona,
    undoPersonaEdit,
    parsePersonaChangesFromText,
    stripPersonaChangesBlock,
    buildPersonaAIInstructions,
} from '../src/features/persona-engine.js';
import { executeTool } from '../src/features/feature-tools-engine.js';

function setupPersonaHost() {
    const fetchCalls = [];
    let savedSettingsCount = 0;
    let savedMetadataCount = 0;

    const pu = {
        personas: {
            'alex.png': 'Alex',
            'mage.png': 'Archmage Orin',
        },
        persona_descriptions: {
            'alex.png': {
                description: 'Alex is a calm detective.',
                position: 0,
                depth: 2,
                role: 0,
                lorebook: '',
                title: 'Detective',
                connections: [],
            },
            'mage.png': {
                description: 'Orin wields frost magic.',
                position: 4,
                depth: 3,
                role: 0,
                lorebook: 'Arcana',
                title: 'Mage',
                connections: [{ type: 'character', id: 'aria.png' }],
            },
        },
        persona_description: 'Alex is a calm detective.',
        persona_description_position: 0,
        persona_description_depth: 2,
        persona_description_role: 0,
        persona_description_lorebook: '',
        default_persona: 'alex.png',
    };

    globalThis.window = {
        addEventListener() {},
        user_avatar: 'alex.png',
        power_user: pu,
    };
    globalThis.__stContext = {
        name1: 'Alex',
        user_avatar: 'alex.png',
        characters: [{ name: 'Aria', avatar: 'aria.png', data: {} }],
        characterId: 0,
        chatMetadata: {},
        powerUserSettings: pu,
        extensionSettings: { st_copilot: { personaEditAIEnabled: true } },
        getRequestHeaders: () => ({ 'X-CSRF': 'tok' }),
        saveSettingsDebounced: () => { savedSettingsCount++; },
        saveMetadata: async () => { savedMetadataCount++; },
    };
    globalThis.fetch = async (url, opts) => {
        fetchCalls.push({ url, method: opts?.method || 'GET', body: opts?.body });
        if (url === '/api/avatars/upload') {
            return { ok: true, status: 200, json: async () => ({ path: 'new_hero.png' }) };
        }
        return { ok: true, status: 200, json: async () => ({}) };
    };

    return {
        pu,
        fetchCalls,
        get savedSettingsCount() { return savedSettingsCount; },
        get savedMetadataCount() { return savedMetadataCount; },
    };
}

test('listPersonas and getPersona tools return accurate metadata, active flags, and locks', async () => {
    setupPersonaHost();

    const list = await executeTool('list_personas', {});
    assert.equal(list.activeAvatar, 'alex.png');
    assert.equal(list.total, 2);
    const alex = list.personas.find(p => p.avatarId === 'alex.png');
    assert.equal(alex.isActive, true);
    assert.equal(alex.positionLabel, 'in_prompt');

    const mage = await executeTool('get_persona', { persona: 'Archmage Orin' });
    assert.equal(mage.avatarId, 'mage.png');
    assert.equal(mage.position, 4);
    assert.equal(mage.positionLabel, 'at_depth');
    assert.equal(mage.depth, 3);
    assert.equal(mage.lorebook, 'Arcana');

    const activeDefault = getPersona();
    assert.equal(activeDefault.avatarId, 'alex.png');
    assert.equal(activeDefault.description, 'Alex is a calm detective.');
});

test('createPersona uploads PNG via /api/avatars/upload, registers power_user metadata, never deletes avatars, and does not auto-switch by default', async () => {
    const host = setupPersonaHost();

    const created = await createPersona({
        name: 'Rogue Sera',
        description: 'Quick-witted lockpick.',
        position: 'at_depth',
        depth: 4,
        role: 'system',
        lorebook: 'ThievesGuild',
        title: 'Rogue',
    });

    assert.equal(created.avatarId, 'new_hero.png');
    assert.equal(created.switched, false);
    assert.equal(host.pu.personas['new_hero.png'], 'Rogue Sera');
    assert.equal(host.pu.persona_descriptions['new_hero.png'].description, 'Quick-witted lockpick.');
    assert.equal(host.pu.persona_descriptions['new_hero.png'].position, 4);
    assert.equal(host.pu.persona_descriptions['new_hero.png'].depth, 4);
    assert.equal(host.pu.persona_descriptions['new_hero.png'].lorebook, 'ThievesGuild');

    // Active persona must remain untouched unless switchTo === true
    assert.equal(globalThis.window.user_avatar, 'alex.png');
    assert.equal(host.pu.persona_description, 'Alex is a calm detective.');

    // Verify /api/avatars/upload called and /api/avatars/delete NEVER called
    assert.ok(host.fetchCalls.some(c => c.url === '/api/avatars/upload'));
    assert.ok(!host.fetchCalls.some(c => c.url.includes('/api/avatars/delete')));
});

test('editPersona syncs active persona live mirrors, chat/character locks, creates backup, and undoPersonaEdit restores everything', async () => {
    const host = setupPersonaHost();

    const res = await editPersona('Alex', [
        { op: 'set_name', name: 'Detective Alex' },
        { op: 'patch_description', patches: [{ anchor: 'calm || detective.', replace: 'grizzled noir detective.' }] },
        { op: 'set_position', position: 'at_depth' },
        { op: 'set_depth', depth: 5 },
        { op: 'set_role', role: 'user' },
        { op: 'set_lorebook', lorebook: 'CityLore' },
        { op: 'lock_to_chat' },
        { op: 'lock_to_character', character_avatar: 'aria.png' },
    ]);

    assert.equal(res.failed.length, 0);
    assert.equal(res.applied.length, 8);
    assert.ok(res.backupId);

    // Metadata updated
    assert.equal(host.pu.personas['alex.png'], 'Detective Alex');
    assert.equal(host.pu.persona_descriptions['alex.png'].description, 'Alex is a grizzled noir detective.');
    assert.equal(host.pu.persona_descriptions['alex.png'].position, 4);
    assert.equal(host.pu.persona_descriptions['alex.png'].depth, 5);
    assert.equal(host.pu.persona_descriptions['alex.png'].role, 1);
    assert.equal(host.pu.persona_descriptions['alex.png'].lorebook, 'CityLore');
    assert.equal(host.pu.persona_descriptions['alex.png'].connections.length, 1);

    // Live active mirrors synced!
    assert.equal(host.pu.persona_description, 'Alex is a grizzled noir detective.');
    assert.equal(host.pu.persona_description_position, 4);
    assert.equal(host.pu.persona_description_depth, 5);
    assert.equal(host.pu.persona_description_role, 1);
    assert.equal(host.pu.persona_description_lorebook, 'CityLore');
    assert.equal(globalThis.__stContext.name1, 'Detective Alex');
    assert.equal(globalThis.__stContext.chatMetadata.persona, 'alex.png');
    assert.ok(host.savedSettingsCount > 0);
    assert.ok(host.savedMetadataCount > 0);

    // Undo restores exact pre-edit state + mirrors + chat lock
    const undone = await undoPersonaEdit('alex.png', res.backupId);
    assert.equal(undone, true);
    assert.equal(host.pu.personas['alex.png'], 'Alex');
    assert.equal(host.pu.persona_descriptions['alex.png'].description, 'Alex is a calm detective.');
    assert.equal(host.pu.persona_description, 'Alex is a calm detective.');
    assert.equal(host.pu.persona_description_position, 0);
    assert.equal(globalThis.__stContext.chatMetadata.persona, undefined);
});

test('parsePersonaChangesFromText, stripPersonaChangesBlock, and buildPersonaAIInstructions work end-to-end', () => {
    setupPersonaHost();
    const reply = 'Here is your new persona.\n```persona-changes\n{"changes":[{"action":"create","name":"Vex","description":"Cybernetic courier."},{"action":"edit","persona":"Alex","ops":[{"op":"set_title","title":"Lead"}]}]}\n```';
    const parsed = parsePersonaChangesFromText(reply);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].action, 'create');
    assert.equal(parsed[0].switchTo, false);
    assert.equal(parsed[1].action, 'edit');
    assert.equal(stripPersonaChangesBlock(reply), 'Here is your new persona.');

    const prompt = buildPersonaAIInstructions({ personaEditAIEnabled: true });
    assert.ok(prompt.includes('<persona_management>'));
    assert.ok(prompt.includes('Active persona: "Alex"'));
    assert.equal(buildPersonaAIInstructions({ personaEditAIEnabled: false }), '');
});
