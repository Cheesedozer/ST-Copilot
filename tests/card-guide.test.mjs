import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CARD_GUIDE_PROMPT, CARD_REVIEW_QUICK_PROMPT, CANON_AUDIT_QUICK_PROMPT, GRILL_ME_QUICK_PROMPT, KNOWN_DEFAULT_PROMPT_HASHES } from '../src/constants.js';
import { promptHash } from '../src/utils/util-text.js';
import { buildCardGuideInstructions, buildCharEditAIInstructions, parseCharChangesFromText, getCharFieldValue } from '../src/features/feature-character-engine.js';

const S = await import('../src/session.js');

function freshContext(saved) {
    globalThis.__stContext = {
        characters: [], name1: 'User',
        extensionSettings: { st_copilot: saved },
        saveSettingsDebounced() {},
    };
}

beforeEach(() => freshContext({}));

test('guide is sent only when both character editing and the guide are on', () => {
    const on = buildCardGuideInstructions({ charEditAIEnabled: true, cardGuideEnabled: true });
    assert.match(on, /^<card_craft_guide>\n/);
    assert.ok(on.includes('<engine>'));
    assert.equal(buildCardGuideInstructions({ charEditAIEnabled: true, cardGuideEnabled: false }), '');
    assert.equal(buildCardGuideInstructions({ charEditAIEnabled: false, cardGuideEnabled: true }), '');
});

test('an edited guide replaces the default; an empty one falls back to it', () => {
    const custom = buildCardGuideInstructions({ charEditAIEnabled: true, cardGuideEnabled: true, cardGuidePrompt: 'My rules.' });
    assert.equal(custom, '<card_craft_guide>\nMy rules.\n</card_craft_guide>');
    const blank = buildCardGuideInstructions({ charEditAIEnabled: true, cardGuideEnabled: true, cardGuidePrompt: '   ' });
    assert.ok(blank.includes(DEFAULT_CARD_GUIDE_PROMPT.trim()));
});

test('the shipped guide is a known default, so saved unedited copies keep updating', () => {
    assert.ok(KNOWN_DEFAULT_PROMPT_HASHES.includes(promptHash(DEFAULT_CARD_GUIDE_PROMPT)));
});

test('new installs get the guide on_demand by default and the built-in quick prompts', () => {
    const s = S.getSettings();
    assert.equal(s.cardGuideEnabled, true);
    assert.equal(s.cardGuideMode, 'on_demand');
    const pointer = buildCardGuideInstructions(s);
    assert.match(pointer, /get_card_craft_guide/);
    assert.ok(pointer.length < 300, 'on_demand pointer should be compact to save tokens');
    assert.equal(s.quickPrompts.filter(q => q.id === CARD_REVIEW_QUICK_PROMPT.id).length, 1);
    assert.equal(s.quickPrompts.filter(q => q.id === GRILL_ME_QUICK_PROMPT.id).length, 1);
    assert.equal(s.charEditFields.creator_notes, false);
});

test('existing installs get Card Review, Canon Audit, and Grill Me added once, and deleted ones stay deleted', () => {
    const saved = { quickPrompts: [{ id: 'mine', label: 'Mine', icon: '⚡', text: 'x' }], charEditFields: { description: true } };
    freshContext(saved);
    let s = S.getSettings();
    assert.deepEqual(s.quickPrompts.map(q => q.id), ['mine', CARD_REVIEW_QUICK_PROMPT.id, CANON_AUDIT_QUICK_PROMPT.id, GRILL_ME_QUICK_PROMPT.id]);
    assert.equal(s.charEditFields.creator_notes, false);
    assert.equal(s.charEditFields.description, true);

    s.quickPrompts = s.quickPrompts.filter(q =>
        q.id !== CARD_REVIEW_QUICK_PROMPT.id
        && q.id !== CANON_AUDIT_QUICK_PROMPT.id
        && q.id !== GRILL_ME_QUICK_PROMPT.id
    );
    s = S.getSettings();
    assert.deepEqual(s.quickPrompts.map(q => q.id), ['mine']);
});

test('the review and grill-me prompts hold back edits and avoid raw {{user}} macro leakage', () => {
    assert.match(CARD_REVIEW_QUICK_PROMPT.text, /Do not output a character-changes block yet/);
    assert.match(CARD_REVIEW_QUICK_PROMPT.text, /"Works as is" is a valid verdict/);
    // Quick prompts are macro-expanded when autoExpandMacros is on, so avoid literal {{user}}.
    assert.ok(!CARD_REVIEW_QUICK_PROMPT.text.includes('{{user}}'));

    assert.equal(GRILL_ME_QUICK_PROMPT.command, 'grill-me');
    assert.match(GRILL_ME_QUICK_PROMPT.text, /Ask ONLY ONE focused question per turn/);
    assert.match(GRILL_ME_QUICK_PROMPT.text, /do NOT output `character-create`/);
    assert.match(GRILL_ME_QUICK_PROMPT.text, /Concept Blueprint/);
    assert.ok(!GRILL_ME_QUICK_PROMPT.text.includes('{{user}}'));
    assert.ok(!GRILL_ME_QUICK_PROMPT.text.includes('{{char}}'));
});

test('creator_notes is listed as editable only when enabled', () => {
    const off = buildCharEditAIInstructions({ charEditAIEnabled: true, charEditFields: { description: true, creator_notes: false } });
    assert.ok(!/Editable fields: [^\n]*creator_notes/.test(off));
    const on = buildCharEditAIInstructions({ charEditAIEnabled: true, charEditFields: { description: true, creator_notes: true } });
    assert.match(on, /Editable fields: [^\n]*creator_notes/);
});

test('creator notes field aliases resolve, and V1 creatorcomment is read', () => {
    const text = 'ok\n```character-changes\n<overwrite char="A" field="Creator Note">Decisions</overwrite>\n```';
    assert.equal(parseCharChangesFromText(text)[0].field, 'creator_notes');
    assert.equal(getCharFieldValue({ creatorcomment: 'old notes', data: {} }, 'creator_notes'), 'old notes');
    assert.equal(getCharFieldValue({ data: { creator_notes: 'v2 notes' } }, 'creator_notes'), 'v2 notes');
});

test('shipped card, lorebook, and review prompts avoid token-scarcity and cut-by-default triggers', async () => {
    const { DEFAULT_LB_MANAGE_PROMPT, DEFAULT_CHAR_EDIT_DIRECTIVE } = await import('../src/constants.js');
    assert.ok(KNOWN_DEFAULT_PROMPT_HASHES.includes(promptHash(CARD_REVIEW_QUICK_PROMPT.text)));

    assert.doesNotMatch(DEFAULT_CARD_GUIDE_PROMPT, /costs attention as well as tokens/i);
    assert.doesNotMatch(DEFAULT_CARD_GUIDE_PROMPT, /If no, cut it/i);
    assert.doesNotMatch(DEFAULT_CARD_GUIDE_PROMPT, /2,000 tokens/i);
    assert.doesNotMatch(DEFAULT_CARD_GUIDE_PROMPT, /150[–-]400 words/i);
    assert.doesNotMatch(DEFAULT_CARD_GUIDE_PROMPT, /no backstory/i);
    assert.match(DEFAULT_CARD_GUIDE_PROMPT, /Depth vs\. real bloat/);

    assert.doesNotMatch(DEFAULT_LB_MANAGE_PROMPT, /every token is injected/i);
    assert.doesNotMatch(DEFAULT_LB_MANAGE_PROMPT, /Keep entries dense and factual/i);
    assert.match(DEFAULT_LB_MANAGE_PROMPT, /play-ready entries/i);

    assert.doesNotMatch(DEFAULT_CHAR_EDIT_DIRECTIVE, /the factual core/i);
    assert.match(DEFAULT_CHAR_EDIT_DIRECTIVE, /Preserve existing nuance/i);

    assert.doesNotMatch(CARD_REVIEW_QUICK_PROMPT.text, /token bloat/i);
    assert.match(CARD_REVIEW_QUICK_PROMPT.text, /do not recommend cutting rich texture/i);
});

test('existing installs auto-upgrade unmodified Card Review quick prompts while preserving custom edits', () => {
    const oldDefaultText = `Review {{char}}'s character card in two phases. This is phase 1: report only. Do not output a character-changes block yet.

1. Card type: what kind of card is this (single character, companion/romance, NSFW-focused, scenario, world/narrator, group member)? If it's unclear, ask me.
2. Description, voice and personality/behavior: is each clearly defined? If one is thin, offer 2–3 options built from what is already in the card and anything I've told you.
3. If a card craft guide is in your instructions, compare the card with it, adapted to the card's type. For each finding, quote the line it comes from and rate it: changes how it plays / minor / matter of taste. "Works as is" is a valid verdict; say so for the parts that are fine.
4. Any other problems you notice, such as contradictions between fields, acting or speaking for the persona, token bloat, or details that would work better as lorebook entries.
5. List the questions you need answered, at most five, most important first.

Then wait. We'll go back and forth until we agree on the character. When I say "rewrite", propose the changes: keep lines that already work word for word, and if creator_notes is an editable field, record the agreed decisions there.`;

    const saved = {
        cardReviewQPAdded: true,
        quickPrompts: [{ id: CARD_REVIEW_QUICK_PROMPT.id, label: 'Card Review', icon: '🩺', command: 'card-review', text: oldDefaultText }],
        quickPromptSets: {
            BackupSet: [{ id: CARD_REVIEW_QUICK_PROMPT.id, label: 'Card Review', icon: '🩺', text: oldDefaultText }],
            CustomSet: [{ id: CARD_REVIEW_QUICK_PROMPT.id, label: 'Card Review', icon: '🩺', text: 'My custom review prompt.' }],
        },
    };
    freshContext(saved);
    const s = S.getSettings();
    assert.equal(s.quickPrompts[0].text, CARD_REVIEW_QUICK_PROMPT.text);
    assert.equal(s.quickPromptSets.BackupSet[0].text, CARD_REVIEW_QUICK_PROMPT.text);
    assert.equal(s.quickPromptSets.CustomSet[0].text, 'My custom review prompt.');
});

test('personality belongs in the description, in the guide and the prompts around it', async () => {
    const { DEFAULT_CHAR_EDIT_DIRECTIVE, CHAR_CREATE_FORMAT_BLOCK } = await import('../src/constants.js');
    assert.match(DEFAULT_CARD_GUIDE_PROMPT, /- personality: leave it empty on new cards/);
    assert.match(DEFAULT_CHAR_EDIT_DIRECTIVE, /- personality: leave empty/);
    assert.doesNotMatch(CHAR_CREATE_FORMAT_BLOCK, /"personality"/);
    assert.match(CARD_REVIEW_QUICK_PROMPT.text, /move what it adds into the description and clear the field/);
});

test('the guide sets no word counts or trait quotas', () => {
    assert.match(DEFAULT_CARD_GUIDE_PROMPT, /There is no target length or number of traits/);
    assert.doesNotMatch(DEFAULT_CARD_GUIDE_PROMPT, /\d+\+?\s*(?:[–-]\s*\d+\s*)?(?:words|tokens|traits|sentences|paragraphs)\b/i);
});

test('clearing the personality field in a rewrite is parsed and saved as an empty value', async () => {
    const { applyCardOpsEngine } = await import('../src/features/feature-character-engine.js');
    const block = { character: 'Rose', ops: [
        { op: 'set_field', field: 'description', value: 'New description' },
        { op: 'set_field', field: 'personality', value: '' },
    ] };
    const changes = parseCharChangesFromText('Done.\n```character-changes\n' + JSON.stringify(block) + '\n```');
    assert.deepEqual(changes.map(c => [c.field, c.value]), [['description', 'New description'], ['personality', '']]);

    const char = { name: 'Rose', avatar: 'rose.png', description: 'Old', personality: 'Shy', data: { name: 'Rose', description: 'Old', personality: 'Shy' } };
    Object.assign(globalThis.__stContext, { characters: [char], getRequestHeaders: () => ({}) });
    const realFetch = globalThis.fetch;
    let sent;
    globalThis.fetch = async (url, opts) => {
        if (String(url).includes('merge-attributes')) sent = JSON.parse(opts.body);
        return { ok: true, status: 200, json: async () => ({}), text: async () => '' };
    };
    try { await applyCardOpsEngine(char, changes); } finally { globalThis.fetch = realFetch; }
    assert.equal(sent.data.personality, '');
    assert.equal(char.data.personality, '');
    assert.equal(char.personality, '');
});
