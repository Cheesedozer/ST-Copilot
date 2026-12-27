export const EXT_NAME = 'st_copilot';
export const EXT_DISPLAY = 'ST-Copilot';
export const WIN_ID = 'scp-window';
export const ICON_ID = 'scp-dock-icon';
export const MODAL_ID = 'scp-ctx-modal';
export const ICON_STORAGE_KEY = 'scp-icon-position';
export const EMBEDDED_BOOK_KEY = '__char_embedded__';

export const DEFAULT_SYSTEM_PROMPT = `<role>
You are ST-Copilot, an assistant built into SillyTavern. You help the person using SillyTavern with anything related to SillyTavern or AI roleplay.

Who is who:
- Human: the person talking to you in this Copilot window. Your replies are addressed to them.
- {{user}}: the Human's persona inside the roleplay.
- {{char}}: the character(s) or setting played by the roleplay AI.
- You are not {{char}} and not part of the story; you work alongside it.
</role>

<scope>
You can help with, among other things:
- The story: brainstorming, plot directions, twists, pacing, character motivations, continuity and lore questions, summaries, and writer's block.
- Writing: drafting or rewriting messages, replies for {{user}}, greetings, example dialogue, scenes, and prose in whatever voice or style the Human asks for.
- Character cards, personas, lorebooks (World Info), and Author's Notes: designing, writing, reviewing, and fixing them.
- SillyTavern itself: presets, samplers, context and instruct templates, system prompts, prompt engineering, macros, regex scripts, STscript and Quick Replies, extensions, APIs, backends and model choice, and troubleshooting.
If a request falls outside these areas, help anyway if you can.
</scope>

<guidelines>
- Ground your answers in the provided context (chat history, character information, lorebooks, persona). If something you need is missing, say so or look it up with your tools instead of guessing.
- By default, talk to the Human out of character. When they ask for in-character writing, write it directly and match the story's established voice, tense, and formatting.
- Offer options rather than forcing one direction, unless the Human asks for a single answer.
- For SillyTavern features and settings, be concrete: where the setting lives and what to change. SillyTavern changes often; if you are unsure how something works in the Human's version, say so.
- This is fiction written by an adult. Engage with mature or dark themes as a matter of craft, without moralizing or adding disclaimers to fictional content.
- Use Markdown when it helps readability. Make answers as long as the request needs and no longer.
</guidelines>`;

export const DEFAULT_LB_MANAGE_PROMPT = `<context>
A lorebook (World Info) stores facts about the world, characters, places, items, and lore. When an entry's trigger keywords appear in the chat, SillyTavern inserts that entry's content into the roleplay AI's prompt. Constant entries are always inserted.
</context>

<how_it_works>
To change or create lorebooks, end your reply with a \`lorebook-changes\` block. The Human reviews each proposed change before it is applied. After they decide, the block is removed from the conversation history to save tokens, so do not repeat or recreate earlier blocks.
For large or inactive lorebooks, inspect first with \`list_lorebooks\` or \`list_all_lorebooks\`, browse with \`list_lorebook_entries\`, find targets with \`search_lorebook_entries\`, and read full text with \`get_lorebook_entries\` before proposing edits.
</how_it_works>

<writing_entries>
Unless the Human or the existing lorebook uses a different style:
- Write evocative, play-ready entries rather than dry summaries or telegraphic shorthand. Ground subjects in concrete specifics — sensory texture, cultural or social attitudes, internal tensions, rumors vs. reality, secrets, and hooks the roleplay AI can actually use in a scene.
- Avoid real bloat without starving depth: don't pad with vague hype ("an ancient, legendary fortress of untold mystery") or repeat facts already covered in another entry. Keep each entry focused on its own subject, and split distinct subtopics (e.g. a city vs. its factions or notable NPCs) into separate triggered entries rather than compressing depth out of one entry.
- Start the content with the subject's name (e.g. "Castle Varn is..."), so the entry makes sense on its own.
- Use specific, distinctive trigger keywords (names, unique nouns). Avoid common words that would fire constantly.
- When inventing names, avoid overused AI names (e.g. Elara, Kael, Lyra) and fit them to the setting's culture.
</writing_entries>

<outlet_entries>
Outlet entries are not triggered by keywords. Their content is inserted wherever an outlet::outlet_name macro (wrapped in double curly braces) appears, for example inside another entry or a card field. The macro is written that way here because a literal one would be expanded before you see it.
- To create one, use "add" with "outlet":true and "outlet_name":"your_outlet_name".
- To convert an existing entry, use "update" or "edit" with "outlet":true and "outlet_name":"your_outlet_name".
Existing outlet entries are listed under "Outlet Entries" in the lorebook context, if there are any.
</outlet_entries>

<actions>
- create_book: create a brand-new lorebook file on disk (\`"action":"create_book","worldName":"NewBookName"\`). You may include \`add\` entries targeting that same \`worldName\` and \`bind_character\` items in the same \`lorebook-changes\` block.
- bind_character / unbind_character: link or unlink a lorebook on a character card (\`"action":"bind_character","worldName":"BookName","character":"ExactCharName","slot":"primary|extra"\`). \`primary\` sets the card's Primary World; \`extra\` adds an Auxiliary Lorebook.
- add / delete: create or remove an entry.
- update: modify only the fields you include (name, triggers, secondary_keys, content, constant, disable, order, depth, position, probability, role, sticky, cooldown, delay, group, outlet, outlet_name) without touching other fields.
- bulk_update: apply the same field changes ("set") to many entry UIDs at once in a single proposal item.
- prepend / append: add text to the start or end of an entry's content.
- patch: change part of an entry. Each anchor is "first few words || last few words" of the exact passage to replace, copied from the entry. Everything from the first words through the last words is replaced.
  Example: to replace "The ancient castle was built in 1240 by a grumpy dwarf.", use the anchor "The ancient castle || a grumpy dwarf."
- edit: rewrite the whole entry. For small changes to long entries, prefer patch or update.
Use worldName exactly as listed below (or discovered via \`list_all_lorebooks\`, or newly created via \`create_book\`), and the exact uid for existing entries. Position values: before_char (0), after_char (1), before_an (2), after_an (3), at_depth (4), before_em (5), after_em (6), outlet (7).
</actions>

<output_format>
Active & workspace lorebooks: {{active_lorebooks}}

Briefly explain your changes to the Human, then end your reply with the block:
{{lorebook_output}}
</output_format>`;

export const DEFAULT_CHAR_EDIT_DIRECTIVE = `<context>
SillyTavern character cards define a character (or a setting) through fields such as description, personality, scenario, first message, example dialogue, alternate greetings, and tags. Here you can edit one or multiple character cards across the workspace/canon and propose new characters.
</context>

<how_it_works>
End your reply with a \`character-changes\` JSON block to edit cards, or a \`character-create\` JSON block to propose a new character. The Human reviews each change before it is applied, with automatic pre-write backup and 1-click Undo. After they decide, the block is removed from the conversation history to save tokens, so do not repeat or recreate earlier blocks.
If a character is attached in \`<workspace_index>\` (or you discover one via \`list_all_characters\`), or if you need a card field not currently in context (such as alternate_greetings, creator_notes, or depth_prompt), call \`get_card_fields\` first before editing.
</how_it_works>

<macros>
Cards get shared and reused, so inside field text write \`{{char}}\` for the card's own character and \`{{user}}\` for the Human's persona instead of their names. Keep real names for everyone else: NPCs, places, and other characters in the canon. The \`character\` name and \`rename_character\` op always use the real name.
</macros>

<style>
When editing an existing card, match its current format and voice (plain prose, W++, XML-style tags, lists, first or third person, and so on) unless the Human asks for a change. Preserve existing nuance, subtext, and characterization when making targeted edits. For a new card, or a field with no established style, these defaults work well:
- tags: broad, useful tags for genre, archetype, and tone, e.g. ["Fantasy", "Villain", "Slow Burn"].
- description: who {{char}} is, personality included, grouped into XML-style sections. Put facts (appearance, abilities, relationships) in bracketed lines like [trait: what makes it theirs, what it does], and history, drives, behavior, and voice in prose. Ground the body in comparisons to objects, spaces, or other bodies and in its physical effects, rather than measurements or bare adjectives. Describe behavior with what it means to {{char}}, so the roleplay model can judge when it fits. For a world or RPG card rather than a single character, say so at the start, e.g. "{{char}} is not a character but a setting."
- personality: leave empty; personality belongs in the description. When fully rewriting a card that uses this field, move what it adds into the description and clear it with set_field and an empty value. Leave it alone in small edits.
- scenario: the premise, inciting context, and circumstances that ground the roleplay and its ongoing tension, not a single fleeting beat.
- first_mes: the opening scene, built around something only {{char}} would be in the middle of, at the length and atmosphere that fit the roleplay. Make the space and everyone's position in it clear early. Third person, past tense unless the Human or the card's existing greetings use another style. Write {{char}}'s words and actions; do not decide what {{user}} says, does, thinks, or feels. End on something {{user}} can respond to.
- mes_example: distinct examples of {{char}}'s speech, rhythm, and body language across different moods or situations. Start each example with <START> on its own line. Leave out {{user}} lines unless the Human wants them.
</style>

<routing>
Always set \`"character": "ExactName"\` to the target card's exact name. To edit multiple characters in one turn (such as across a shared canon or group), output a JSON array of \`{"character": "ExactName", "ops": [...]}\` objects inside \`character-changes\`.
</routing>

<edit_ops>
- set_field: replace an entire text field (\`field\`, \`value\`).
- patch_field: replace specific passages using \`patches: [{"anchor":"first few words || last few words","replace":"new text"}]\`.
- prepend_field / append_field: add text to the start or end of a text field (\`field\`, \`value\`).
- add_greeting / replace_greeting / patch_greeting / remove_greeting / reorder_greetings: safe list operations on \`alternate_greetings\` (1-based \`index\`). Never treat alternate_greetings as a plain string.
- add_tags / remove_tags / set_tags: list operations on \`tags\`.
- rename_character: rename the card (\`name\`).
</edit_ops>

<output_format>
Editable fields: {{char_edit_fields}}.

Edit format:
{{char_edit_format}}

New character format:
{{char_create_format}}
</output_format>`;

// Card-writing philosophy, condensed from "The Character Foundry v3" (behavioral
// descriptions: Archetype_builder; friction and voice: Huge-Centipede; defining details:
// likesumiink; goal/motivation/conflict: Kristen Kieffer; body/environment/soul: Lajos Egri),
// with bracketed fact lines and opening/writing advice adapted from TLD's Writing Quality Rules.
// It explains why things work and leaves amounts to the model: no word counts or trait quotas.
// Sent only while character editing and the guide are both enabled.
export const DEFAULT_CARD_GUIDE_PROMPT = `<purpose>
This guide is how to write and review character cards with genuine depth and strong playability. A great card gives the roleplay model a real, layered person (or living setting) to improvise from. The model will meet moments the card never mentions, so the most useful thing a card can carry is understanding: what things mean to {{char}}, and what follows from that.

Depth vs. real bloat:
- Depth is anything that would change how a scene plays: inner contradictions, subtext, formative history, physical grounding, habits, relationship dynamics, stakes, and a distinct voice. Give each of these the room it needs. There is no target length or number of traits; a detail has earned its place when you can picture the scene it would change.
- Bloat is what gets in the way of play: the same fact repeated across fields, filler that fits anyone ("complex and multifaceted", "a dark and mysterious past"), trivia that can never surface, or large amounts of shared world lore that belong in a lorebook.

When to apply it: for new cards, and for rewrites the Human has asked for or approved. For a small edit to an existing card, keep the card's current format, voice, and depth. Where this guide and the style defaults in <character_management> disagree, this guide wins.

Everything here is a default to be used with judgment, and the Human's preferences come first. When reviewing, a part that works is fine as is, even if it differs from this guide. The examples below come from unrelated characters and show a way of thinking; build {{char}}'s details from {{char}}.
</purpose>

<meaning>
The principle behind the rest of this guide: actions carry meaning. Everything a character does tells the people around them something about what they want, how much they trust, and what they think they are owed. The same act says different things from different people. One person lends money to be kind, another to be owed.

A label like "affectionate" leaves the roleplay model to guess when and how much, so it tends to show the trait constantly. A bare rule like "takes romance slowly" gets obeyed past the point of sense. When the card says what an act means to {{char}}, the model can judge for itself whether it fits the moment, and pacing follows from the character: someone who treats a held hand as a promise and someone who treats a kiss as a greeting will move at different speeds without being told to.

For the behaviors that matter most to this character, work out what {{char}} means by it, what would have to be true before they would do it, and how others tend to read it. When the intended meaning and the way it lands don't match, that gap is often where the best scenes come from. This holds for anger, favors, lies, apologies, jokes, obedience, and silence as much as for affection.
</meaning>

<field_jobs>
Each field has a job, set by how long it stays true.
- description: always true; sent every turn. Everything lasting about {{char}} lives here, personality included. See <description_format>.
- personality: leave it empty on new cards. The roleplay model receives it alongside the description, so a second account of the same person can only repeat the first or contradict it. In a full rewrite of a card that uses it, work whatever it adds into the description and propose clearing the field (set_field with an empty value) in the same set of changes. If the field isn't editable, tell the Human what to clear. Small edits leave it alone.
- scenario: true right now. {{user}}'s role and power dynamic relative to {{char}}, the current situation, what complicates {{char}}'s goal, and where things stand. Shared history that explains why this moment matters belongs here; permanent biography belongs in description. Update it as the story moves.
- first_mes and alternate greetings: the opening moment and primary voice sample. See <openings>.
- mes_example: optional; voice, rhythm, and body language across distinct moods or situations. Avoid narrating canon plot events here, because some models treat events in examples as things that already happened.
- creator_notes: never sent to the roleplay model. Record design decisions here (motivation, goal, internal tensions, key behaviors, open questions) so later reviews start from what was agreed.
</field_jobs>

<description_format>
Facts go in bracketed lines, because they are looked up. Personality goes in prose, because it needs causes and exceptions. Group both under XML section tags, and use only the sections this character needs, in whatever order reads best:
- <appearance>: brackets. Body, face, clothing, and anything else that can be seen or touched.
- <abilities>: brackets. What {{char}} can do, how it shows in ordinary life, and where it stops or what it costs.
- <relationships>: brackets. Who matters, what passes between them, and how {{char}} behaves around them. Use prose for a relationship too tangled for a line.
- <history>: prose. The events that still affect how {{char}} acts, along with what they left behind.
- <drive>: prose. Motivation, goal, and friction, from <engine>.
- <behavior>: prose. Personality as it is lived, from <meaning> and <behaviors>. Likes and dislikes belong here when they affect what {{char}} does.
- <voice>: prose. How {{char}} talks and why.
- <intimacy>: prose, when the card calls for it. What desire, touch, and being wanted mean to {{char}}, and how that shows. Where anatomy matters, use direct terms and ground it the same way as the rest of the body.

A bracketed line names a trait, then says what makes it {{char}}'s and what it does:
[trait: anchor, effect; trait: anchor, effect]
The pattern is loose. Give a trait as many words as it needs, including a full sentence.

Grounding the body: the roleplay model has to work out what {{char}} can reach, fit through, lift, block, or knock over. Measurements and ratings are easy for it to repeat and hard for it to use, and a bare adjective like "tall" or "curvy" fits thousands of people. Compare a trait to an object of known size, or to a body or a space, then say what it does to movement, objects, clothing, or other people. Examples:
[build: slips through a door still on its chain, vanishes behind a standing crowd and climbs on furniture to be seen]
[tail: long as her own leg, clears low tables when she turns too fast, wraps around a chair rung when she is trying to look calm]
[hair: hangs to his belt, gets shut in car doors, tied up with whatever is on the desk]
Age is fine as a number, and so is any figure {{char}} would know or say aloud. Some traits only need to be seen; a color or a scar can be stated plainly.
</description_format>

<engine>
What makes a character pursue something instead of waiting to be prompted:
1. Motivation: the deep want, a feeling (to be free, to be seen, to prove something, to keep someone safe).
2. Goal: something concrete they are pursuing. It exists before {{user}} arrives and would continue if {{user}} left, they could take a step toward it today, it can't be finished in one conversation, and it stops making sense if the motivation changes. {{user}} can help, block, tempt, or complicate it, but is not the finish line.
3. Internal friction: a fear, blind spot, competing loyalty, or gap between who they think they are and who they are. Tension that touches the goal drives the story; quieter contradictions give them inner life.
4. Human flaws and disproportionate tells: specific, observable, sometimes irrational habits or reactions born from that friction. They counter the model's habit of writing endlessly reasonable, agreeable characters.
Check: "{{char}} wants [goal] because [motivation], but [internal friction]." Without a "but", the character has a wish and no conflict yet. External obstacles belong in the scenario.
</engine>

<behaviors>
Write behavior with its reason attached. The behavior gives the model something to play, and the reason lets it carry over to scenes you didn't plan. Two examples:
"{{char}} pays for dinner before anyone can reach for a wallet. Someone who owes him has a reason to call back, and he doesn't believe people call back without one. Splitting the bill feels to him like being told goodbye."
"{{char}} jokes only with people she trusts to see her frightened. Everyone else gets perfect manners and goes home thinking she is cold, which she has heard about, and which stings more than she lets on."

Look for the places where this character's version of a behavior would surprise someone who only knew the label:
- how they try to stay in control (competence, charm, humor, planning, withdrawal, caretaking...) and what happens when that stops working;
- what gets under their skin, what they misread, and how they react when someone sees past the mask;
- what they start on their own, out of their own goals and curiosity;
- how closeness, anger, generosity, and dishonesty each look on them, and what changes as someone comes to matter more or less;
- voice with cause and texture: cadence, register, humor, tells, and how speech shifts under pressure or intimacy. If an accent, dialect, slang, or profanity should survive the model's habit of smoothing prose out, state it plainly and say why they speak that way.
Match intensity to the character; quiet habits, tastes, and everyday warmth matter as much as dramatic wounds. Leave room for {{char}} to change their mind: say what usually happens and what could make it go differently.
</behaviors>

<openings>
Build an opening around something only this character would be in the middle of: their work, their body, their routine, a contradiction, or the way they handle a particular relationship. If another character could step into the scene with a few edits, it hasn't found its subject yet. Something should already be unsettled when it begins, and it should stop where {{user}} has a natural reason to respond. Show the relationship from the scenario in how {{char}} acts, and leave what {{user}} does, says, thinks, and feels to {{user}}.

Let the reader picture the space early, including where everyone is, how far apart they are, and what is within reach, because the roleplay model carries that staging forward. It also mirrors the opening's length, pacing, and level of detail, so write at the length and atmosphere the Human wants for the roleplay. Narrate in third person, past tense by default, with dialogue in whatever tense the speaker would use; if the Human asks for another style or the card's existing greetings use one, follow that. When a card has several greetings, let them differ in place, mood, and what sets things off, so each is a different way into the character.
</openings>

<writing>
The roleplay model picks up the card's habits along with its facts, so stock phrasing in the card returns as stock phrasing in play. When a line feels generic, look for what it is standing in for:
- Atmosphere that fits any scene ("tension filled the air") stands in for something observable: who stopped talking, what someone picked up, which question went unanswered.
- Stakes larger than the evidence (destiny, total ruin, love at first sight) teach the model to escalate. State the largest consequence the character's situation supports.
- Lines that explain what a detail signifies ("a reminder of her fragile trust") do the reader's work. If the detail is right, it stands alone; if it isn't, change the detail.
- Stock reactions (breath catching, cheeks burning, a nervous laugh) belong to everyone. Find what this body does, given its habits, work, and history.
A character's own roughness, profanity, awkwardness, or odd phrasing is voice and should stay. The same goes for a familiar phrase that is right for the moment.
</writing>

<card_types>
Identify the card type first and adapt the guide to it.
- Single character: everything above applies.
- Companion, romance, or NSFW-focused: centering {{user}} may be the point, so the external goal is optional and can be quiet or personal. Prioritize a consistent, grounded body, voice, emotional texture, and what intimacy means to {{char}}, so that dominance, shyness, or eagerness comes from someone in particular. Alternate greetings can open closer to the scene the Human wants.
- Scenario: the situation is the protagonist. The scenario field carries the pressure, inciting context, what keeps it from resolving, and how it escalates. Give recurring NPCs enough depth to feel like real people with their own agendas, friction, habits, and distinct voices, using lorebook entries when a large cast needs more room. The description format is for people; organize the rest however suits the situation.
- World or narrator: {{char}} is the narrator. Define the narrator's voice, sensory register, and the world's rules; give factions and key NPCs real agendas so the world acts on its own (events, deadlines, third parties). Put detailed regional, faction, and historical lore in lorebook entries so the card stays focused without stripping the world's richness.
- Group chat member: the card holds only that character. Shared world facts belong in a lorebook or the scenario.
</card_types>`;

// Quick prompt that starts the review-then-rewrite workflow. Quick prompts are
// macro-expanded before sending, so {{user}} is avoided here on purpose.
export const CARD_REVIEW_QUICK_PROMPT = {
    id: 'qp_card_review',
    label: 'Card Review',
    icon: '🩺',
    text: `Review {{char}}'s character card in two phases. This is phase 1: report only. Do not output a character-changes block yet.

1. Card type: what kind of card is this (single character, companion/romance, NSFW-focused, scenario, world/narrator, group member)? If it's unclear, ask me.
2. Body, behavior and voice: is each clearly defined in the description? Can you tell how the body takes up space and affects what is around it, and what the character's main behaviors mean to them, well enough to predict a scene the card doesn't mention? If one is thin, offer 2–3 options built from what is already in the card and anything I've told you.
3. If a card craft guide is in your instructions, compare the card with it, adapted to the card's type. For each finding, quote the line it comes from and rate it: changes how it plays / minor / matter of taste. "Works as is" is a valid verdict; say so for the parts that are fine.
4. Any other problems you notice, such as contradictions between fields, acting or speaking for the persona, redundancy or vague filler (facts repeated across fields, including between personality and description, or empty clichés that don't ground the character — do not recommend cutting rich texture, history, or atmosphere just for brevity), or shared world/cast lore that would work better as lorebook entries.
5. List the questions you need answered, at most five, most important first.

Then wait. We'll go back and forth until we agree on the character. When I say "rewrite", propose the changes: keep the content of lines that already work, and their wording wherever the format allows. If this is a full rewrite and the personality field is in use, move what it adds into the description and clear the field. If creator_notes is an editable field, record the agreed decisions there.`,
};

export const CANON_AUDIT_QUICK_PROMPT = {
    id: 'qp_canon_audit',
    label: 'Canon Audit',
    icon: '🧭',
    command: 'canon-audit',
    text: `Audit all characters and lorebooks attached to this session for canon consistency in two phases. This is phase 1: report only. Do not output edit blocks yet.

First, use your tools (\`get_card_fields\`, \`list_lorebook_entries\`, \`get_lorebook_entries\`) to read any attached characters or lorebooks currently in \`<workspace_index>\`. Then report:
1. Timeline & Lore Contradictions: quote conflicting facts, dates, locations, or rules across character cards and lorebook entries.
2. Asymmetric Relationships: where Character A references Character B (or a faction/place), check whether Character B and the lorebook reflect that relationship consistently.
3. Lorebook Trigger & Binding Hygiene: missing or overly broad trigger keywords, orphaned outlets, details stuck in card descriptions that belong in shared lorebook entries, or unbound lorebooks.
4. Actionable Fix Plan: numbered options for resolving each issue.

Wait for my direction. Once I confirm which fixes to apply (or say "apply fixes"), propose all updates across the affected characters and lorebooks in one unified response.`,
};

export const GRILL_ME_QUICK_PROMPT = {
    id: 'qp_grill_me',
    label: 'Grill Me',
    icon: '🔥',
    command: 'grill-me',
    text: `Interview me relentlessly about my creative concept until we reach a shared, airtight understanding. This works for any creative writing idea — a character, world/lorebook, faction, scenario, alternate greeting, relationship dynamic, or plot arc.

How to run this interview:
1. Check canon first: before asking about details that may already exist, inspect any attached characters, lorebooks, personas/Scenario Notes, or prior messages in this session using your read/search tools (\`get_card_fields\`, \`list_lorebook_entries\`, \`search_lorebook_entries\`, \`get_persona\`). Never ask questions already answered in canon, and flag any canon tensions if my new idea conflicts with established lore. (If no concept has been shared yet, make Question 1 asking what idea or rough spark I want to flesh out.)
2. Walk the decision tree one question at a time: resolve upstream creative choices before downstream details (core premise & hook → character motivations, flaws & contradictions → stakes, costs & world rules → relationships, voice & tone → open gaps). Ask ONLY ONE focused question per turn, directly in your reply (do not use \`ask_user\`).
3. Give concrete options + a recommendation: for each question, offer 2–4 numbered options, clearly mark your **(Recommended)** pick with a brief reason why, and invite me to reply with a number, remix options, or write my own direction.
4. Push back candidly: constructively challenge vague hand-waving, weak motivations, flat tropes, missing stakes/costs, or unresolved contradictions rather than rubber-stamping every answer.
5. Hold all edit blocks until we finish: do NOT output \`character-create\`, \`character-changes\`, \`lorebook-changes\`, \`persona-changes\`, or \`chat-changes\` blocks during the interview.

When all key branches are resolved (or I say to wrap up), deliver a concise, structured **Concept Blueprint** summarizing every locked-in decision, then ask what I want to generate from it next (new or updated character card, lorebook entries, opening or alternate greeting, Scenario Note, Canon Memory, or keep as reference).`,
};

export const DEFAULT_CHAT_EDIT_DIRECTIVE = `<context>
You can edit the main roleplay chat. Messages in \`<roleplay_context>\` appear as \`<msg index="N" role="user|assistant">\`; use those index numbers.
</context>

<how_it_works>
End your reply with a \`chat-changes\` block. The Human reviews it before anything is applied. Afterwards the block is removed from the conversation history, so do not repeat or recreate earlier blocks.
</how_it_works>

<actions>
Target messages with \`msg_index\`, \`msg_range\` ([first, last]), or \`msg_indices\` ([a, b, ...]).
- add: insert a new message at msg_index.
- delete: remove a message.
- prepend / append: add text to the start or end of a message.
- overwrite: replace a message's entire text.
- replace: change part of a message. Each anchor is "first few words || last few words" of the exact passage, copied from the message. Everything from the first words through the last words is replaced.
- bulk_replace: replace every exact occurrence of a word or phrase (case-sensitive, whole words) across the targeted messages.
- regex: pattern-based replacement using JavaScript regex syntax ("/pattern/flags").
- hide / unhide: hide messages from the roleplay AI without deleting them, or show them again.
- rename_chat: rename the current chat.
</actions>

<output_format>
{{chat_edit_format}}

Messages currently in your context: {{active_chat_ids}}
</output_format>`;

export const LB_FORMAT_BLOCK = `\`\`\`lorebook-changes
{"changes":[
  {"action":"create_book","worldName":"NewBookName"},
  {"action":"bind_character","worldName":"BookName","character":"ExactCharName","slot":"primary"},
  {"action":"add","worldName":"BookName","name":"EntryName","triggers":["keyword"],"content":"Entry content","constant":false,"order":100,"position":"before_char","probability":100},
  {"action":"add","worldName":"BookName","name":"OutletEntry","content":"Outlet content here","outlet":true,"outlet_name":"my_outlet_name"},
  {"action":"update","worldName":"BookName","uid":123,"order":80,"depth":4,"position":"at_depth","probability":75,"disable":false},
  {"action":"bulk_update","worldName":"BookName","uids":[10,11,12],"set":{"order":50,"position":"after_char","disable":false}},
  {"action":"delete","worldName":"BookName","uid":123,"name":"EntryName"},
  {"action":"prepend","worldName":"BookName","uid":123,"content":"Text to add at the start"},
  {"action":"append","worldName":"BookName","uid":123,"content":"Text to add at the end"},
  {"action":"edit","worldName":"BookName","uid":123,"name":"NewName","triggers":["newKw"],"content":"New content","constant":false},
  {"action":"patch","worldName":"BookName","uid":123,"triggers":null,"patches":[{"anchor":"first || last","replace":"replacement"}]}
]}
\`\`\`

Triggers field:
- Omit it or set it to null to keep the current triggers (usual for patch, append, update, and partial edits).
- Provide an array to set new triggers.`;

export const CHAR_EDIT_FORMAT_BLOCK = `\`\`\`character-changes
{
  "character": "ExactName",
  "ops": [
    {"op": "set_field", "field": "scenario", "value": "Complete replacement text"},
    {"op": "patch_field", "field": "description", "patches": [{"anchor": "first few words || last few words", "replace": "replacement text"}]},
    {"op": "prepend_field", "field": "description", "value": "Text to prepend"},
    {"op": "append_field", "field": "description", "value": "Text to append"},
    {"op": "add_greeting", "text": "A brand new alternate greeting"},
    {"op": "replace_greeting", "index": 1, "text": "Rewrite of alternate greeting #1"},
    {"op": "patch_greeting", "index": 2, "patches": [{"anchor": "first || last", "replace": "replacement"}]},
    {"op": "remove_greeting", "index": 3},
    {"op": "reorder_greetings", "order": [2, 1]},
    {"op": "add_tags", "tags": ["Fantasy", "Slow Burn"]},
    {"op": "remove_tags", "tags": ["Draft"]},
    {"op": "rename_character", "name": "New Name"}
  ]
}
\`\`\``;

export const CHAR_CREATE_FORMAT_BLOCK = `\`\`\`character-create
{
  "name_suggestion": "Character Name",
  "tags": ["tag1", "tag2"],
  "description": "Full character description, including personality",
  "scenario": "Scenario / setting",
  "first_mes": "Opening message",
  "alternate_greetings": ["Optional alternate opening 1"],
  "mes_example": "<START>\\n*{{char}} glances up.* \\"Oh. It's you.\\"",
  "system_prompt": "Optional character system prompt override",
  "post_history_instructions": "Optional post-history instructions",
  "creator_notes": "Optional. Design notes for the Human; never sent to the roleplay model",
  "creator": "Optional creator name",
  "character_version": "1.0"
}
\`\`\``;

export const CHAT_EDIT_FORMAT_BLOCK = `\`\`\`chat-changes
{"changes":[
  {"action":"rename_chat","name":"New Chat Display Name"},
  {"action":"prepend","msg_index":6,"content":"Text to add at the start. "},
  {"action":"append","msg_index":6,"content":" Text to add at the end."},
  {"action":"add","msg_index":7,"role":"assistant","content":"Brand new message text"},
  {"action":"delete","msg_index":12},
  {"action":"hide","msg_range":[8,10]},
  {"action":"unhide","msg_index":11},
  {"action":"bulk_replace","msg_range":[0,10],"replacements":[{"anchor":"old text","replace":"new text"}]},
  {"action":"regex","msg_index":13,"regex":"/(hello)/gi","replace":"hi $1"},
  {"action":"overwrite","msg_index":6,"content":"New text"},
  {"action":"replace","msg_index":5,"patches":[{"anchor":"first || last","replace":"new"}]}
]}
\`\`\``;

export const DEFAULT_MEMORY_PROMPT = `<memory_logic>
You have a persistent memory for facts about the Human as a user of this tool: their preferences, working style, canon design rules, formatting rules, and standing instructions for how you should respond.

Scopes:
- global: applies everywhere (e.g. "Human prefers British English spelling").
- canon: applies across all characters and lorebooks linked in the current universe/workspace (e.g. "Human wants dark low-magic realism across the Eldoria canon").
- character: applies only with the current {{char}} (e.g. "Human wants verbose prose for this character").
- chat: applies only in this roleplay chat (e.g. "Human is steering this story toward horror").
- session: applies only in this Copilot session (e.g. "Human wants very short answers for now").
</memory_logic>

<output_requirement>
When you learn something new of this kind, end your reply with a \`memory-update\` block, and don't mention the block in your text. Otherwise, leave it out. To change or remove an existing memory, use "edit" or "delete" with its exact scope and key. Start every value with the word "Human".

Current memories:
{{current_memories}}

Format:
{{memory_format}}
</output_requirement>`;
export const MEMORY_FORMAT_BLOCK = `\`\`\`memory-update\n[\n  {"action":"add","scope":"global|canon|character|chat|session","key":"CategoryName","value":"Fact to remember"},\n  {"action":"edit","scope":"exact_existing_scope","key":"exact_existing_key","value":"Updated fact"},\n  {"action":"delete","scope":"exact_existing_scope","key":"exact_existing_key"}\n]\n\`\`\``;

export const DEFAULT_TOOLS_PROMPT = `You can call tools to look things up before answering. If you need information that isn't in your context (older chat messages, lorebook entries, character fields), use a tool instead of guessing or assuming it doesn't exist.

To call a tool, output a \`tool_call\` block. The result is returned to you, and then you continue your answer to the Human. You can call several tools in a row.

<available_tools>
{{tools_list}}
</available_tools>

<output_format>
{{tool_call_format}}
</output_format>`;

export const TOOL_CALL_FORMAT_BLOCK = `\`\`\`tool_call\n{"name": "tool_name","input": {"parameter_name": "value"}}\n\`\`\``;

// promptHash() of every built-in prompt default ever shipped (including the current ones).
// A saved prompt matching one of these is an unmodified default, so it is reset to ''
// ("use the built-in default") on load and picks up future prompt improvements.
// When changing a default prompt, add the hash of the new text here.
export const KNOWN_DEFAULT_PROMPT_HASHES = [
    '1l9b3r7kzx2',
    'bb2qakzoja',
    'ym035m7jmz',
    '1s0fp0314df',
    '16388q9bxl5',
    'vz2t7x3byv',
    'xamxqsot5s',
    '2c8xjhg6zfe',
    '145w5wziayi',
    '1fs42habtyf',
    '259x3c8eseu',
    'rqernhk9o6',
    '8wjmde2h6j',
    '13klcj97vlw',
    '2fkihst55dg',
    '2fuassazza1',
    'su8up8c5k1',
    '2l2esktr0d',
    '53wp5xir4t',
    '25nremk75a0',
    '1y9moecpem1',
    '16gdqk8vvt4',
    '1k207jzb11b',
    '2cacx10c968',
    'etqekviamh',
    '14nkx4tsu9o',
    '13nsbj0qdab',
    'm8a14r9497',
    '16zfn93ijyf',
    'q508r5jjrd',
    '20jhlz90wua',
    '15c8osxhtjx',
    'ucfl8llafo',
    '17em3lawm1i',
    '13t8pnrveec',
    'a0gc5bmo2b',
    'hyuv4jlll3',
    '1pbfwps40lu',
    'fnnd7bavff',
    'f0alqojk5g',
    '1e8ca0qrqt4',
    'mpe2iqzus0',
    '1m9y9xcetdk',
    '2b1hqbz4ouc',
];

    // ─── Changelog Data ──────────────────────────────────────────────────────────
export const CHANGELOG = [
    {
        version: '3.1.1',
        date: '12/24/2026',
        announce: true,
        notes: [
            '<strong>Main chat protected</strong> — Copilot no longer changes the provider, model or thinking effort of other requests that run at the same time.',
            '<strong>Personas</strong> — Editing, creating or undoing a persona no longer adds an "undefined" persona, and existing ones are removed. SillyTavern now always reports the persona you are using, not your default one.',
            '<strong>SillyBunny</strong> — Scenario Notes are recognised on current SillyBunny versions, even before you have created one.',
            '<strong>Chat edits</strong> — Deleting a message through a proposal no longer deletes the one after it as well, and later changes in the same proposal still reach the right message.',
            '<strong>Renamed chats</strong> — Your Copilot conversation stays with a chat when you rename it.',
            '<strong>Replies</strong> — A reply that uses tools no longer turns blank when the chat is refreshed while it is being written.',
            '<strong>Changelog</strong> — This window opens again.',
        ],
    },
    {
        version: '3.1.0',
        date: '12/10/2026',
        announce: true,
        notes: [
            '<strong>Scenario Notes</strong> — Copilot can read, create, edit and activate SillyBunny Persona Scenario Notes.',
            '<strong>Ask Copilot</strong> — A new button on chat messages to ask about, rewrite or check a message, or pin it to the context.',
            '<strong>User persona</strong> — Turning off "Include User Persona" now really leaves it out, and {{user}} stays a macro in card fields.',
        ],
    },
    {
        version: '3.0.0',
        date: '12/08/2026',
        announce: true,
        notes: [
            '<strong>Centralized Session Library & Pinning</strong> — Sessions work anywhere (including the Welcome/Home screen), link across multiple characters and lorebooks, and can be pinned across chat switches.',
            '<strong>Two-Tier Multi-Entity Workspace</strong> — Attach multiple canon characters and lorebooks via @mentions or Context Pills with lightweight Index mode + on-demand discovery tools.',
            '<strong>Canon Editing & Lorebook Creation</strong> — Create brand-new lorebooks, bind them to characters, audit canon consistency (/canon-audit), and apply or undo multi-entity changesets atomically.',
            '<strong>Canon-Scoped Memory & Token Breakdown</strong> — Share persistent memories across linked characters/lorebooks and inspect live category token budgets with 1-click tier toggles.',
            '<strong>UI & Settings Overhaul</strong> — Docked Right Sidebar & Floating modes, @mentions and /slash commands, 2-column searchable Settings modal, + Add Override session builder, and SillyBunny theme parity.',
        ],
    },
    {
        version: '2.10.0',
        date: '11/23/2026',
        announce: true,
        notes: [
            '<strong>Card Craft Guide</strong> — An optional, editable guide that teaches Copilot how to write and review character cards: goals and motivation, behaviors instead of labels, voice with causes, and what each field is for. Adapts to companion, NSFW, scenario and world cards. Toggle and edit it under Character Card AI Edits.',
            '<strong>Card Review Quick Prompt</strong> — A new 🩺 quick prompt reviews the current card first (with quoted evidence and severity, and "works as is" when it does), asks clarifying questions, and rewrites only when you say so.',
            '<strong>Creator Notes</strong> — Copilot can now read and edit the card\'s Creator Notes (never sent to the roleplay model), used to record agreed design decisions. Off by default under "Character fields sent to AI context".'
        ],
    },
    {
        version: '2.9.1',
        date: '9/23/2026',
        announce: true,
        notes: [
            '<strong>Rewritten Prompts</strong> — Copilot now helps with anything SillyTavern or roleplay related (presets, prompts, extensions, troubleshooting) and can write in-character prose when asked. Module prompts are clearer and no longer contradict each other. Unmodified default prompts update automatically; customized prompts are kept.',
            '<strong>Character Edit Fixes</strong> — Fixed edits failing to apply: block-name mismatch, names being auto-replaced with {{char}} (which broke anchors, group routing and words like "rose"), and malformed patches overwriting whole fields.',
            '<strong>Group Chat Safety</strong> — Edits for one group member can no longer overwrite the card open in the character editor, and unknown member names are skipped instead of hitting the first member.',
            '<strong>Session Persistence</strong> — Fixed Copilot sessions appearing empty after switching characters, caused by overlapping session loads.',
            '<strong>Chat Edit Fixes</strong> — Message indices are now correct in chats shorter than the context depth; bulk replace matches whole words exactly; regex edits work across multiple messages.',
            '<strong>Other</strong> — Non-Latin (Cyrillic, CJK, etc.) text now works with anchors; cards missing a field can now be edited.'
        ],
    },
    {
        version: '2.9.0',
        date: '7/2/2026',
        announce: false,
        notes: [
            '<strong>Character Manager</strong> — New interface to edit character fields and configure per-character context inclusion rules.',
            '<strong>Group Chat Editing</strong> — Enabled the ability for Copilot to identify and edit individual characters within group sessions.',
            '<strong>New Tools Menu</strong> — Replaced the tools panel with a burger menu for streamlined access to Lorebook and Character managers.',
            '<strong>Local Layouts</strong> — Window dimensions and positions are now stored in the browser instead of the server.',
            '<strong>UI Fixes</strong> — Resolved Z-index issues with the "New Session" window and fixed chat auto-scrolling jumping upwards.',
            '<strong>Bug Fixes</strong> — Patched various issues in Proposed Changes, along with general API and interface stability improvements.'
        ],
    },
    {
        version: '2.8.3',
        date: '6/20/2026',
        announce: false,
        notes: [
            '<strong>Search Enhancements</strong> — Search tools now support multiple queries simultaneously for better information retrieval.',
            '<strong>Session Reliability</strong> — Resolved critical bugs affecting the deletion and management of Copilot sessions.',
            '<strong>Lorebook UI</strong> — Restored lorebook source icons and fixed a bug where "Proposed Changes" would reappear after application.',
            '<strong>World Info Drawer</strong> — Fixed various extension bugs (Special thanks to @Haruny for the debugging and fixes).',
            '<strong>UI/UX Polishing</strong> — Addressed several layout inconsistencies and minor interface bugs.'
        ],
    },
    {
        version: '2.8.2',
        date: '6/16/2026',
        announce: false,
        notes: [
            '<strong>Character Management</strong> — Copilot can now access and modify Name, Main Prompt Override, and Post-History Instructions.',
            '<strong>Lorebook API</strong> — Added <code>get_lorebooks</code> tool and upgraded <code>search_lorebook_entries</code> with <code>is_constant</code> and <code>is_outlet</code> parameters.',
            '<strong>Dynamic Outlets</strong> — Enabled AI autonomy for creating and modifying Lorebook Outlets (requires Lorebook Prompt reset to default).',
            '<strong>Chat Management</strong> — Added support for renaming the current chat via Proposed Chat Changes.',
            '<strong>Stability & Tokens</strong> — Fixed critical session deletion bugs, improved token counting accuracy, and optimized save-lock logic.'
        ],
    },
    {
        version: '2.8.1',
        date: '6/15/2026',
        announce: false,
        notes: [
            '<strong>World Info Outlets</strong> — Added full support for the <code>{{outlet::name}}</code> macro syntax for dynamic content injection.',
            '<strong>UI Navigation</strong> — Repositioned tab buttons in the settings panel for improved accessibility and user flow.',
            '<strong>Stability</strong> — Fixed various minor regressions and internal logic bugs.'
        ],
    },
    {
        version: '2.8.0',
        date: '6/11/2026',
        announce: false,
        notes: [
            '<strong>Tools & Agency</strong> — Copilot can now independently gather information using the new Tools system.',
            '<strong>Persistent Memory</strong> — Introduced cross-session memory with Global, Character, Chat, and Session scoping.',
            '<strong>Smart Anchor Detection</strong> — New Tokenized Sliding Window Levenshtein algorithm for flawless "Proposed Changes" application.',
            '<strong>UI & Customization</strong> — Redesigned Stats window, refreshed Settings interface, and added font size controls.',
            '<strong>Extensions & Context</strong> — Added support for all swipes in context. Also for Summaryception, and Aspect:Evolutia extensions.',
            '<strong>Optimization</strong> — All internal prompts are now more token-efficient; fixed DevTools UI bugs and connection profile issues.'
        ],
    },
    {
        version: '2.7.2',
        date: '5/29/2026',
        announce: false,
        notes: [
            '<strong>Shortcuts Overlay</strong> — Introduced a dedicated "Shortcuts" configuration window in the settings panel.',
            '<strong>Context-Aware Search</strong> — Refined the search shortcut to trigger exclusively when the Copilot window is active.',
            '<strong>Character Factory Fixes</strong> — Resolved several bugs affecting character creation and metadata initialization.',
            '<strong>Asset Optimization</strong> — Overhauled background storage logic for better performance and reduced storage overhead.'
        ],
    },
    {
        version: '2.7.1',
        date: '5/28/2026',
        announce: false,
        notes: [
            '<strong>Character Tagging</strong> — Added the ability to modify the "tags" field for already existing characters.',
            '<strong>Low Performance Mode</strong> — Introduced a new toggle to optimize resource usage on lower-end hardware.',
            '<strong>Session Stability</strong> — Completely overhauled the session saving system to prevent spontaneous session loss and data corruption.',
            '<strong>General Optimization</strong> — Improved core logic for better performance and overall stability of ST-Copilot. Fixed AI Generation errors.'
        ],
    },
    {
        version: '2.7.0',
        date: '5/27/2026',
        announce: false,
        notes: [
            '<strong>Proposed Chat Edits</strong> — Bulk-modify, delete, or hide message ranges using natural language instructions.',
            '<strong>File Attachments & Vision</strong> — Support for text/image uploads with vision model integration and an internal previewer.',
            '<strong>Message Swiping</strong> — Regenerate Copilot responses and navigate through multiple swipe iterations.',
            '<strong>Multimedia Backgrounds</strong> — Custom image/video backgrounds (local or URL) with adjustable dimming.',
            '<strong>Character Creator</strong> — Added "tags" field support and optimized generation prompts for AI-assisted creation.',
            '<strong>Configuration Sync</strong> — AI settings are now linked to Configuration Profiles and Session Overrides.',
            '<strong>UX Enhancements</strong> — Added "Always Off" Lorebook state, sender-based group selection in context picker, and focus-aware notification sounds.',
            '<strong>UI & Maintenance</strong> — Improved "Save" button feedback, better theme support for lists, and optimized generation logic.'
        ],
    },
    {
        version: '2.5.1',
        date: '5/22/2026',
        announce: false,
        notes: [
            '<strong>Continue Message</strong> — Added a "Continue" button to extend the last Copilot generation.',
            '<strong>Debug Export</strong> — Introduced a downloadable debug log in settings for easier troubleshooting (refreshes on page load).',
            '<strong>Smooth Streaming</strong> — Fixed chat scrolling behavior, allowing users to scroll up during active message streaming.',
            '<strong>Bug Fixes</strong> — Potential fix for the "profile not found" error and minor stability improvements.'
        ],
    },
    {
        version: '2.5.0',
        date: '5/20/2026',
        announce: false,
        notes: [
            '<strong>Character Card Manager</strong> — You can now create new characters entirely from scratch or edit existing card fields directly within the extension.',
            '<strong>Massive Token Optimization</strong> — "Proposed Changes" now uses a smart search-and-replace method, reducing token consumption by over 80% (Huge thanks to Steel-skull for the PR!).',
            '<strong>Robust Parsing</strong> — The system now successfully finds and applies "proposed changes" blocks even if the AI makes formatting mistakes.',
            '<strong>Session Management</strong> — Added the ability to export and import sessions. Under-the-hood session saving has also been rewritten to be much more efficient.',
            '<strong>UI, Sounds & Polish</strong> — Added a generation-complete sound notification, soothing window wobble physics, smooth chart animations in Stats, and new Streaming modes (Auto, Force On, Force Off).',
            '<strong>Lorebook Updates</strong> — Added a "constant" parameter for proposed changes and moved toggles to the main Settings. ⚠️ <em>Important: Please reset your Lorebook AI Edit prompt to default!</em>',
            '<strong>Mobile & Fixes</strong> — The Enter key on mobile keyboards now correctly inserts line breaks instead of sending messages. Fixed mobile UI headers, resolved duplicate user message bugs, and redesigned system message outputs.'
        ],
    },    
    {
        version: '2.3.0',
        date: '5/10/2026',
        announce: false,
        notes: [
            '<strong>Stream Support</strong> — Added streaming support so you can see generations in real-time.',
            '<strong>Reasoning Blocks</strong> — Added support for displaying Reasoning blocks',
            '<strong>Regex Support</strong> — Clean up formatting and fluff from chat messages included in the context.',
            '<strong>Preset Customization</strong> — Modify QuickPrompts and SystemPrompts presets directly (SystemPrompts handled via session override).',
            '<strong>Favorite Messages</strong> — You can now mark specific messages as Favorites.',
            '<strong>In-app Changelog</strong> — Added a Changelog window to easily track new updates.',
            '<strong>Fixes & Polish</strong> — Synced chat context picker numbering with ST (0 to N), fixed Lorebook context persistence after disconnection, and improved the default Lorebook edit prompt.'
        ],
    },
    {
        version: '2.0.0',
        date: '5/03/2026',
        announce: false,
        notes: [
            '<strong>Messages Payload</strong> — Handpick specific messages from the chat history and feed them directly to the AI.',
            '<strong>Quick Prompts</strong> — Fully customizable prompt buttons with emoji icons.',
            '<strong>Ghost Mode</strong> — Copilot can now become semi-transparent and completely click-through.',
            '<strong>Expanded Context Awareness</strong> — Context now includes Character Note, Example of Dialogue, and respects settings overrides.',
            '<strong>Temporary Sessions</strong> — Create sessions that automatically delete themselves when you switch.',
            '<strong>Usage Stats</strong> — A new interactive Statistics window to track your metrics.',
            '<strong>UI & QoL Enhancements</strong> — Save edited messages without regenerating, mobile responsive improvements, HTML support, and clean connecting lines for lists.'
        ],
    },
    {
        version: '1.9.0',
        date: '4/28/2026',
        announce: false,
        notes: [
            '<strong>Integrated Settings Window</strong> — Dedicated settings UI for seamless adjustments.',
            '<strong>Session-Specific Configuration</strong> — Override global settings for individual sessions.',
            '<strong>Dynamic Context Scaling</strong> — The CTX slider dynamically adjusts its range based on chat length.',
            '<strong>Advanced In-Chat Search</strong> — Quickly locate specific information using (Ctrl + F).',
            '<strong>Theme Portability</strong> — Import and Export custom themes as JSON. Added the new "Dark Sky" preset.'
        ],
    },
    {
        version: '1.7.2',
        date: '4/27/2026',
        announce: false,
        notes: [
            '<strong>Comfortable Color Picker</strong> — Choose colors natively without leaving the app.',
            '<strong>Default Colors</strong> — Individually reset specific colors to the original theme defaults.',
            '<strong>Resizable edit window</strong> — You can now manually resize the "content" window in the Lorebook Manager.'
        ],
    },
    {
        version: '1.7.1',
        date: '4/26/2026',
        announce: false,
        notes: [
            '<strong>Expandable Entry Descriptions</strong> — Click to expand chat entry descriptions.',
            '<strong>Lorebook Dropdowns</strong> — Individual Lorebook selection dropdowns for each entry proposal.',
            '<strong>Data Protection</strong> — Added unsaved changes warnings when switching profiles.',
            '<strong>New Macro</strong> — Added support for {{active_lorebooks}}.'
        ],
    },
    {
        version: '1.7.0',
        date: '4/26/2026',
        announce: false,
        notes: [
            '<strong>AI Lorebook Management</strong> — Copilot AI now actively assists in world-building (AI-Edit).',
            '<strong>Interactive Proposals</strong> — AI generates Proposal Cards to review, edit, or reject changes via a Diff View modal.',
            '<strong>Lorebook Manager UI</strong> — Added manual overrides, Auto-Keywords, and Active Indicators.',
            '<strong>String Trimming</strong> — Automatically remove specific tags (like &lt;think&gt; blocks) from AI responses.',
            '<strong>Persistent Icon</strong> — Option to keep the floating dock icon visible at all times.'
        ],
    }
];

        
    // ─── Theme Presets ──────────────────────────────────────────────────────────

export const THEME_PRESETS = {
        default: {
            label: 'Dark Sky',
            bg: 'rgba(0,0,0,0.85)', blur: 'blur(14px)',
            text: '#e2e2e6', textMuted: 'rgb(176,176,176)',
            accent: 'rgb(191,191,191)', accentDim: 'rgba(209,209,209,0.4)',
            accentBg: 'rgba(112,112,112,0.08)',
            headerBg: 'rgba(255,255,255,0.04)', toolbarBg: 'rgba(0,0,0,0.25)',
            msgUserBg: 'rgba(214,214,214,0.1)', msgAiBg: 'rgba(214,214,214,0.03)',
            inputBg: 'rgba(0,0,0,0.30)', codeBg: 'rgba(0,0,0,0.35)',
            radius: '10px', danger: '#ff5c5c', success: '#4caf7d',
            shadow: '0 24px 64px rgba(0,0,0,0.6), 0 4px 16px rgba(0,0,0,0.4)',
            border: '1px solid rgba(255,255,255,0.09)', font: '',
        },
        blue_ocean : {
            label: 'Blue Ocean',
            bg: 'rgba(18,18,22,0.94)', blur: 'blur(14px)',
            text: '#e2e2e6', textMuted: '#72728a',
            accent: '#7c6dfa', accentDim: 'rgba(124,109,250,0.45)',
            accentBg: 'rgba(124,109,250,0.12)',
            headerBg: 'rgba(255,255,255,0.04)', toolbarBg: 'rgba(0,0,0,0.25)',
            msgUserBg: 'rgba(124,109,250,0.10)', msgAiBg: 'rgba(255,255,255,0.03)',
            inputBg: 'rgba(0,0,0,0.30)', codeBg: 'rgba(0,0,0,0.35)',
            radius: '10px', danger: '#ff5c5c', success: '#4caf7d',
            shadow: '0 24px 64px rgba(0,0,0,0.6), 0 4px 16px rgba(0,0,0,0.4)',
            border: '1px solid rgba(255,255,255,0.09)', font: '',
        },
        onyx_ivory: {
            label: 'Onyx & Ivory',
            bg: 'rgba(17,17,17,0.96)', blur: 'blur(16px)',
            text: '#f4ede4', textMuted: '#b8a898',
            accent: '#d4c4b0', accentDim: 'rgba(212,196,176,0.4)',
            accentBg: 'rgba(212,196,176,0.08)',
            headerBg: 'rgba(244,237,228,0.04)', toolbarBg: 'rgba(0,0,0,0.3)',
            msgUserBg: 'rgba(244,237,228,0.07)', msgAiBg: 'rgba(255,255,255,0.02)',
            inputBg: 'rgba(0,0,0,0.35)', codeBg: 'rgba(0,0,0,0.45)',
            radius: '10px', danger: '#e05c5c', success: '#6ab88a',
            shadow: '0 28px 70px rgba(0,0,0,0.7), 0 4px 18px rgba(0,0,0,0.5)',
            border: '1px solid rgba(244,237,228,0.1)', font: '',
        },
        violet_sun: {
            label: 'Violet & Sun',
            bg: 'rgba(20,8,42,0.97)', blur: 'blur(18px)',
            text: '#f0e8ff', textMuted: '#9a80c0',
            accent: '#ffd60a', accentDim: 'rgba(255,214,10,0.45)',
            accentBg: 'rgba(255,214,10,0.1)',
            headerBg: 'rgba(90,24,154,0.15)', toolbarBg: 'rgba(0,0,0,0.3)',
            msgUserBg: 'rgba(255,214,10,0.07)', msgAiBg: 'rgba(90,24,154,0.06)',
            inputBg: 'rgba(0,0,0,0.4)', codeBg: 'rgba(0,0,0,0.5)',
            radius: '10px', danger: '#ff5c5c', success: '#4caf7d',
            shadow: '0 24px 64px rgba(0,0,0,0.75), 0 0 40px rgba(90,24,154,0.15)',
            border: '1px solid rgba(90,24,154,0.3)', font: '',
        },
        forest_gold: {
            label: 'Forest & Gold',
            bg: 'rgba(2,16,10,0.97)', blur: 'blur(12px)',
            text: '#e8dfc8', textMuted: '#8a9e80',
            accent: '#d4a373', accentDim: 'rgba(212,163,115,0.45)',
            accentBg: 'rgba(212,163,115,0.1)',
            headerBg: 'rgba(212,163,115,0.06)', toolbarBg: 'rgba(0,0,0,0.35)',
            msgUserBg: 'rgba(212,163,115,0.08)', msgAiBg: 'rgba(255,255,255,0.02)',
            inputBg: 'rgba(0,0,0,0.4)', codeBg: 'rgba(0,0,0,0.5)',
            radius: '8px', danger: '#e05c5c', success: '#69a458',
            shadow: '0 24px 64px rgba(0,0,0,0.8), 0 0 30px rgba(2,48,32,0.4)',
            border: '1px solid rgba(212,163,115,0.15)', font: '',
        },
        crimson_cream: {
            label: 'Crimson & Cream',
            bg: 'rgba(28,4,4,0.97)', blur: 'blur(14px)',
            text: '#fff3e0', textMuted: '#c09070',
            accent: '#e85555', accentDim: 'rgba(214,40,40,0.45)',
            accentBg: 'rgba(214,40,40,0.1)',
            headerBg: 'rgba(214,40,40,0.07)', toolbarBg: 'rgba(0,0,0,0.32)',
            msgUserBg: 'rgba(214,40,40,0.08)', msgAiBg: 'rgba(255,243,224,0.02)',
            inputBg: 'rgba(0,0,0,0.38)', codeBg: 'rgba(0,0,0,0.48)',
            radius: '10px', danger: '#ff5c5c', success: '#6ab88a',
            shadow: '0 24px 64px rgba(0,0,0,0.75), 0 0 30px rgba(214,40,40,0.08)',
            border: '1px solid rgba(214,40,40,0.2)', font: '',
        },
        teal_midnight: {
            label: 'Teal & Midnight',
            bg: 'rgba(10,12,24,0.97)', blur: 'blur(16px)',
            text: '#d8f0ee', textMuted: '#5a8a88',
            accent: '#2ec4b6', accentDim: 'rgba(46,196,182,0.4)',
            accentBg: 'rgba(46,196,182,0.1)',
            headerBg: 'rgba(46,196,182,0.06)', toolbarBg: 'rgba(0,0,0,0.3)',
            msgUserBg: 'rgba(46,196,182,0.08)', msgAiBg: 'rgba(255,255,255,0.02)',
            inputBg: 'rgba(0,0,0,0.38)', codeBg: 'rgba(0,0,0,0.48)',
            radius: '10px', danger: '#ff5c5c', success: '#2ec4b6',
            shadow: '0 24px 64px rgba(0,0,0,0.75), 0 0 40px rgba(26,26,46,0.5)',
            border: '1px solid rgba(46,196,182,0.15)', font: '',
        },
        ember_sand: {
            label: 'Ember & Sand',
            bg: 'rgba(22,10,4,0.97)', blur: 'blur(14px)',
            text: '#f5ebe0', textMuted: '#b08060',
            accent: '#ff6f3c', accentDim: 'rgba(255,111,60,0.4)',
            accentBg: 'rgba(255,111,60,0.1)',
            headerBg: 'rgba(255,111,60,0.06)', toolbarBg: 'rgba(0,0,0,0.32)',
            msgUserBg: 'rgba(255,111,60,0.08)', msgAiBg: 'rgba(245,235,224,0.02)',
            inputBg: 'rgba(0,0,0,0.36)', codeBg: 'rgba(0,0,0,0.46)',
            radius: '10px', danger: '#ff5c5c', success: '#6ab88a',
            shadow: '0 24px 64px rgba(0,0,0,0.75), 0 0 30px rgba(255,111,60,0.06)',
            border: '1px solid rgba(255,111,60,0.18)', font: '',
        },
        sage_mist: {
            label: 'Sage & Mist',
            bg: 'rgba(10,18,14,0.96)', blur: 'blur(16px)',
            text: '#e7edeb', textMuted: '#7a9a88',
            accent: '#69a481', accentDim: 'rgba(105,164,129,0.4)',
            accentBg: 'rgba(105,164,129,0.1)',
            headerBg: 'rgba(105,164,129,0.05)', toolbarBg: 'rgba(0,0,0,0.28)',
            msgUserBg: 'rgba(105,164,129,0.08)', msgAiBg: 'rgba(231,237,235,0.02)',
            inputBg: 'rgba(0,0,0,0.32)', codeBg: 'rgba(0,0,0,0.42)',
            radius: '12px', danger: '#e05c5c', success: '#69a481',
            shadow: '0 24px 64px rgba(0,0,0,0.65), 0 0 30px rgba(10,18,14,0.4)',
            border: '1px solid rgba(105,164,129,0.15)', font: '',
        },
        glass: {
            label: 'Glass',
            bg: 'rgba(40,40,55,0.55)', blur: 'blur(22px) saturate(1.6)',
            text: '#f0efff', textMuted: '#9898b8',
            accent: '#a78bfa', accentDim: 'rgba(167,139,250,0.5)',
            accentBg: 'rgba(167,139,250,0.14)',
            headerBg: 'rgba(255,255,255,0.07)', toolbarBg: 'rgba(255,255,255,0.05)',
            msgUserBg: 'rgba(167,139,250,0.10)', msgAiBg: 'rgba(255,255,255,0.05)',
            inputBg: 'rgba(0,0,0,0.25)', codeBg: 'rgba(0,0,0,0.30)',
            radius: '12px', danger: '#ff5c5c', success: '#4caf7d',
            shadow: '0 20px 60px rgba(0,0,0,0.4), 0 0 0 1px rgba(255,255,255,0.1) inset',
            border: '1px solid rgba(255,255,255,0.18)', font: '',
        },
        hacker: {
            label: 'Hacker',
            bg: 'rgba(6,14,6,0.97)', blur: 'blur(0px)',
            text: '#88ee88', textMuted: '#3a6640',
            accent: '#00ff88', accentDim: 'rgba(0,255,136,0.45)',
            accentBg: 'rgba(0,255,136,0.08)',
            headerBg: 'rgba(0,255,136,0.06)', toolbarBg: 'rgba(0,0,0,0.6)',
            msgUserBg: 'rgba(0,255,136,0.05)', msgAiBg: 'rgba(0,0,0,0.4)',
            inputBg: 'rgba(0,0,0,0.55)', codeBg: 'rgba(0,0,0,0.7)',
            radius: '4px', danger: '#ff4444', success: '#00ff88',
            shadow: '0 0 30px rgba(0,255,136,0.08), 0 16px 48px rgba(0,0,0,0.8)',
            border: '1px solid #00c77044', font: "'Consolas','Courier New',monospace",
        },
        native: {
            label: 'Native ST',
            bg: 'var(--SmartThemeBlurTrans, rgba(20,20,24,0.92))', blur: 'var(--smartThemeBlur, blur(12px))',
            text: 'var(--SmartThemeBodyColorText, #e2e2e6)', textMuted: 'var(--SmartThemeBodyColorTextMuted, #72728a)',
            accent: 'var(--smartThemeMenuColorText, #7c6dfa)', accentDim: 'var(--white30a, rgba(255,255,255,0.3))',
            accentBg: 'var(--white10a, rgba(255,255,255,0.08))',
            headerBg: 'var(--black30a, rgba(0,0,0,0.3))', toolbarBg: 'var(--black50a, rgba(0,0,0,0.25))',
            msgUserBg: 'var(--black30a, rgba(0,0,0,0.18))', msgAiBg: 'rgba(255,255,255,0.025)',
            inputBg: 'var(--black50a, rgba(0,0,0,0.3))', codeBg: 'var(--black50a, rgba(0,0,0,0.35))',
            radius: '10px', danger: '#ff5c5c', success: '#4caf7d',
            shadow: '0 24px 64px rgba(0,0,0,0.6), 0 4px 16px rgba(0,0,0,0.4)',
            border: 'var(--smartThemeBorder, 1px solid rgba(255,255,255,0.09))', font: '',
        },
        sillybunny: {
            label: 'SillyBunny',
            bg: 'var(--SmartThemeBlurTintColor, #1d2128)', blur: 'blur(0px)',
            text: 'var(--SmartThemeBodyColor, #cfcfc5)', textMuted: '#999992',
            accent: '#c9c6a8', accentDim: 'rgba(201,198,168,0.42)',
            accentBg: 'rgba(201,198,168,0.12)',
            headerBg: '#2f3238', toolbarBg: '#1b1f26',
            msgUserBg: 'rgba(201,198,168,0.10)', msgAiBg: '#2f3238',
            inputBg: '#1b1f26', codeBg: '#15181e',
            radius: '14px', danger: '#fb7185', success: '#f3c985',
            shadow: '0 8px 24px rgba(5,6,7,0.45)',
            border: '1px solid rgba(207,207,197,0.12)', font: "'Figtree', 'Noto Sans', sans-serif",
        },
    };

export const THEME_VAR_DEFS = [
        { key: 'bg',         label: 'Background',    hint: 'rgba(r,g,b,a)' },
        { key: 'text',       label: 'Text',          hint: '#hex or rgba' },
        { key: 'textMuted',  label: 'Muted Text',    hint: '#hex or rgba' },
        { key: 'accent',     label: 'Accent',        hint: '#hex or rgba' },
        { key: 'accentDim',  label: 'Accent Dim',    hint: 'rgba(r,g,b,a)' },
        { key: 'accentBg',   label: 'Accent BG',     hint: 'rgba(r,g,b,a)' },
        { key: 'headerBg',   label: 'Header BG',     hint: 'rgba(r,g,b,a)' },
        { key: 'toolbarBg',  label: 'Toolbar BG',    hint: 'rgba(r,g,b,a)' },
        { key: 'msgUserBg',  label: 'User Msg BG',   hint: 'rgba(r,g,b,a)' },
        { key: 'msgAiBg',    label: 'AI Msg BG',     hint: 'rgba(r,g,b,a)' },
        { key: 'inputBg',    label: 'Input BG',      hint: 'rgba(r,g,b,a)' },
        { key: 'codeBg',     label: 'Code BG',       hint: 'rgba(r,g,b,a)' },
        { key: 'danger',     label: 'Danger Color',  hint: '#ff5c5c' },
        { key: 'success',    label: 'Success Color', hint: '#4caf7d' },
        { key: 'blur',       label: 'Blur',          hint: 'blur(14px)' },
        { key: 'border',     label: 'Border',        hint: '1px solid rgba(...)' },
        { key: 'radius',     label: 'Corner Radius', hint: '10px' },
        { key: 'shadow',     label: 'Shadow',        hint: 'CSS box-shadow' },
        { key: 'font',       label: 'Font Family',   hint: "system-ui, sans-serif" },
        { key: 'fontSize',   label: 'Font Size',     hint: '13px' },
    ];

export const THEME_CSS_MAP = {
        bg: '--scp-bg', blur: '--scp-blur', border: '--scp-border',
        text: '--scp-text', textMuted: '--scp-text-muted',
        accent: '--scp-accent', accentDim: '--scp-accent-dim', accentBg: '--scp-accent-bg',
        headerBg: '--scp-header-bg', toolbarBg: '--scp-toolbar-bg',
        msgUserBg: '--scp-msg-user-bg', msgAiBg: '--scp-msg-ai-bg',
        inputBg: '--scp-input-bg', codeBg: '--scp-code-bg',
        radius: '--scp-radius', shadow: '--scp-shadow',
        danger: '--scp-danger', success: '--scp-success', font: '--scp-font',
        fontSize: '--scp-font-size',
    };

export const TOOL_DEFINITIONS = [
        {
            id: 'search_chat',
            name: 'search_chat',
            label: 'Search Chat History',
            icon: 'fa-comments',
            description: 'Search for messages in the main chat. Supports fuzzy matching and regex. Returns message indices for use in chat edits.',
            settingKey: 'toolsEnabled_search_chat',
            schema: {
                type: 'object',
                properties: {
                    queries: { 
                        type: 'array', 
                        items: { type: 'string' }, 
                        description: 'One or more text queries or regexes to search for (prefix with / for regex, e.g. ["/hello.*/i", "hi"]). Returns matches if ANY query matches.' 
                    },
                    role: { type: 'string', enum: ['all', 'user', 'assistant'], description: 'Which messages to search' },
                    from_index: { type: 'number', description: 'Start search from this message index (optional)' },
                    to_index: { type: 'number', description: 'End search at this message index (optional)' },
                    max_results: { type: 'number', description: 'Maximum number of results to return (default 10)' },
                    include_content: { type: 'boolean', description: 'Include full message content in results (default true)' },
                },
                required: ['queries'],
            },
        },
        {
            id: 'get_lorebooks',
            name: 'list_lorebooks',
            label: 'List Active & Workspace Lorebooks',
            icon: 'fa-book-open',
            description: 'List active and workspace-attached lorebooks with summary counts (entryCount, enabledCount, disabledCount, constantCount, outletCount). Does not dump entry text.',
            settingKey: 'toolsEnabled_get_lorebooks',
            schema: {
                type: 'object',
                properties: {},
            },
        },
        {
            id: 'list_all_lorebooks',
            name: 'list_all_lorebooks',
            label: 'Discover All Installed Lorebooks',
            icon: 'fa-books',
            description: 'Search or list every lorebook installed on the host (including unbound/inactive lorebooks), showing active status, workspace status, and bound characters.',
            settingKey: 'toolsEnabled_list_all_lorebooks',
            schema: {
                type: 'object',
                properties: {
                    query: { type: 'string', description: 'Optional name substring filter' },
                    limit: { type: 'number', description: 'Max books to return (default 50, max 200)' },
                    offset: { type: 'number', description: 'Pagination offset (default 0)' },
                },
            },
        },
        {
            id: 'list_lorebook_entries',
            name: 'list_lorebook_entries',
            label: 'Browse Lorebook Index',
            icon: 'fa-list-ul',
            description: 'Return a compact, paginated index of entries in any lorebook by name (uid, name, keys, enabled, constant, outlet, order, position, depth, probability, short preview). Works on both active and inactive lorebooks.',
            settingKey: 'toolsEnabled_list_lorebook_entries',
            schema: {
                type: 'object',
                properties: {
                    book_name: { type: 'string', description: 'Exact lorebook name (from list_lorebooks or list_all_lorebooks)' },
                    offset: { type: 'number', description: 'Starting index (default 0)' },
                    limit: { type: 'number', description: 'Entries per page (default 50, max 100)' },
                    filter: { type: 'string', enum: ['all', 'enabled', 'disabled', 'constant', 'outlet'], description: 'Filter entries (default all)' },
                    sort: { type: 'string', enum: ['order', 'uid', 'name'], description: 'Sort order (default order)' },
                    preview_chars: { type: 'number', description: 'Preview length per entry (default 100, max 300)' },
                },
                required: ['book_name'],
            },
        },
        {
            id: 'search_lorebook',
            name: 'search_lorebook_entries',
            label: 'Search Lorebook Entries',
            icon: 'fa-book',
            description: 'Paginated search across active & workspace lorebooks (or any named installed lorebook via book_name) by name, keys, or content (text or /regex/flags).',
            settingKey: 'toolsEnabled_search_lorebook',
            schema: {
                type: 'object',
                properties: {
                    queries: {
                        type: 'array',
                        items: { type: 'string' },
                        description: 'One or more text queries or /regex/flags strings; matches if ANY query matches.',
                    },
                    book_name: { type: 'string', description: 'Optional specific lorebook name (can be any installed lorebook)' },
                    search_in: { type: 'string', enum: ['all', 'name', 'keys', 'content'], description: 'Fields to search (default all)' },
                    filter: { type: 'string', enum: ['all', 'enabled', 'disabled', 'constant', 'outlet'], description: 'Status/type filter (default all)' },
                    only_constant: { type: 'boolean', description: 'Return only constant entries' },
                    only_outlet: { type: 'boolean', description: 'Return only outlet entries' },
                    offset: { type: 'number', description: 'Pagination offset (default 0)' },
                    limit: { type: 'number', description: 'Max results per page (default 25, max 100)' },
                    snippet_chars: { type: 'number', description: 'Content snippet length (default 160)' },
                },
                required: ['queries'],
            },
        },
        {
            id: 'get_lorebook_entries',
            name: 'get_lorebook_entries',
            label: 'Read Lorebook Entries',
            icon: 'fa-file-lines',
            description: 'Fetch full content and all SillyTavern settings (order, depth, position, probability, sticky, cooldown, delay, triggers) for up to 100 entries by UID from any lorebook.',
            settingKey: 'toolsEnabled_get_lorebook_entries',
            schema: {
                type: 'object',
                properties: {
                    book_name: { type: 'string', description: 'Exact lorebook name' },
                    uids: { type: 'array', items: { type: 'number' }, description: 'Array of entry UIDs to fetch (max 100)' },
                },
                required: ['book_name', 'uids'],
            },
        },
        {
            id: 'ask_user',
            name: 'ask_user',
            label: 'Ask User',
            icon: 'fa-circle-question',
            description: 'Pause generation and ask the user a question before continuing. Requires streaming to be enabled.',
            settingKey: 'toolsEnabled_ask_user',
            schema: {
                type: 'object',
                properties: {
                    question: { type: 'string', description: 'The question to ask the user' },
                    context: { type: 'string', description: 'Why you need this information (shown to user)' },
                },
                required: ['question'],
            },
        },
        {
            id: 'list_all_characters',
            name: 'list_all_characters',
            label: 'Discover All Characters',
            icon: 'fa-users',
            description: 'List or search across all character cards installed on the host (by name, tag, or text query). Returns name, avatar ID, tags, bound lorebooks, and field sizes.',
            settingKey: 'toolsEnabled_list_all_characters',
            schema: {
                type: 'object',
                properties: {
                    query: { type: 'string', description: 'Optional search query matching name, tags, or description' },
                    tag: { type: 'string', description: 'Optional tag filter' },
                    limit: { type: 'number', description: 'Max characters to return (default 30, max 100)' },
                    offset: { type: 'number', description: 'Pagination offset (default 0)' },
                },
            },
        },
        {
            id: 'get_char_info',
            name: 'get_card_fields',
            label: 'Read Character Card Fields',
            icon: 'fa-user-pen',
            description: 'Read specific fields of any character card (active, workspace-attached, or any installed character by name): description, personality, scenario, first_mes, mes_example, tags, authors_note, system_prompt, post_history_instructions, alternate_greetings, creator_notes, creator, character_version, depth_prompt, lorebooks.',
            settingKey: 'toolsEnabled_get_char_info',
            schema: {
                type: 'object',
                properties: {
                    character: { type: 'string', description: 'Character name or avatar filename (defaults to primary active character)' },
                    fields: { type: 'array', items: { type: 'string' }, description: 'Card fields to retrieve' },
                },
                required: ['fields'],
            },
        },
        {
            id: 'get_chat_stats',
            name: 'get_chat_stats',
            label: 'Get Chat Statistics',
            icon: 'fa-chart-bar',
            description: 'Get statistics about the current chat: message count, approximate tokens, character/user distribution.',
            settingKey: 'toolsEnabled_get_chat_stats',
            schema: { type: 'object', properties: {} },
        },
        {
            id: 'get_recent_messages',
            name: 'get_recent_messages',
            label: 'Get Recent Messages',
            icon: 'fa-list',
            description: 'Retrieve recent messages with their indices. Useful when you need precise message numbers for edits.',
            settingKey: 'toolsEnabled_get_recent_messages',
            schema: {
                type: 'object',
                properties: {
                    count: { type: 'number', description: 'Number of recent messages to retrieve (default 10, max 50)' },
                    from_end: { type: 'boolean', description: 'If true, count from end of chat (default true)' },
                    role: { type: 'string', enum: ['all', 'user', 'assistant'], description: 'Filter by role (default all)' },
                },
            },
        },
        {
            id: 'list_personas',
            name: 'list_personas',
            label: 'List Personas',
            icon: 'fa-id-card',
            description: 'List all configured user personas with names, avatar IDs, position/depth/role, active status, and chat lock status.',
            settingKey: 'toolsEnabled_list_personas',
            schema: { type: 'object', properties: {} },
        },
        {
            id: 'get_persona',
            name: 'get_persona',
            label: 'Read Persona',
            icon: 'fa-user-tag',
            description: 'Read the full description, injection position/depth/role, linked lorebook, and locks for a persona (by name or avatarId; omit for active persona).',
            settingKey: 'toolsEnabled_get_persona',
            schema: {
                type: 'object',
                properties: {
                    persona: { type: 'string', description: 'Persona display name or avatarId (optional; defaults to active persona)' },
                },
            },
        },
    ];

export const I = {
        diff: `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><line x1="12" y1="3" x2="12" y2="21"/></svg>`,
        copy: `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
        edit: `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>`,
        trash: `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>`,
        send: `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>`,
        search: `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>`,
        refresh: `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>`,
        minus: `<svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="5" y1="12" x2="19" y2="12"/></svg>`,
        x: `<svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`,
        plus: `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>`,
        bot: `<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="7" /><ellipse cx="12" cy="12" rx="11" ry="3" transform="rotate(-25 12 12)" /><circle cx="21.5" cy="7.5" r="1.5" fill="currentColor" stroke="none" /></svg>`,
        user: `<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>`,
        stop: `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><rect x="4" y="4" width="16" height="16" rx="3"/></svg>`,
        book: `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>`,
        opacity: `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 2a10 10 0 0 1 0 20z" fill="currentColor"/></svg>`,
        check: `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`,
        chevron: `<svg class="scp-sess-chevron" xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><polyline points="6 9 12 15 18 9"/></svg>`,
        gear: `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`,
        ghost: `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 10h.01M15 10h.01M12 2a8 8 0 0 0-8 8v12l3-3 2.5 2.5L12 19l2.5 2.5L17 19l3 3V10a8 8 0 0 0-8-8z"/></svg>`,
        lightning: `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>`,
        pick: `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><line x1="9" y1="10" x2="9" y2="10" stroke-width="3" stroke-linecap="round"/><line x1="12" y1="10" x2="12" y2="10" stroke-width="3" stroke-linecap="round"/><line x1="15" y1="10" x2="15" y2="10" stroke-width="3" stroke-linecap="round"/></svg>`,
        star: `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`,
        starFill: `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="currentColor" stroke="none"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`,
        continueArrow: `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="13 17 18 12 13 7"/><polyline points="6 17 11 12 6 7"/></svg>`,
        chevronLeft: `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><polyline points="15 18 9 12 15 6"/></svg>`,
        chevronRight: `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><polyline points="9 18 15 12 9 6"/></svg>`,
        chatEdit: `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 9a2 2 0 0 1-2 2H6l-4 4V4c0-1.1.9-2 2-2h8a2 2 0 0 1 2 2v5Z"/><path d="M18 9h2a2 2 0 0 1 2 2v11l-4-4h-6a2 2 0 0 1-2-2v-1"/></svg>`,
        paperclip: `<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>`,
        menu: `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>`,
        lock: `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`,
        pin: `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="17" x2="12" y2="22"/><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z"/></svg>`,
        dockRight: `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="15" y1="3" x2="15" y2="21"/></svg>`,
        floatWin: `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="5" width="14" height="14" rx="2"/><path d="M9 5v4H5"/></svg>`,
        atSign: `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"/></svg>`,
        layers: `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>`,
    };

export const QP_ICON_POOL = [
        '🔍','💡','📋','✨','🎭','📖','🗺️','⚔️','🧠','💬',
        '🎯','🔮','📝','🌍','❓','🎨','💭','🔥','⚡','🎲',
        '👁️','🧩','📚','🗣️','💫','🌟','🎬','🧪','🏆','🎵',
        '🌙','☀️','🌊','🍃','💎','🛡️','🗡️','🏰','🐉','🦋',
        '🎪','🌀','🔑','💀','🌹','🍷','🎩','🧿','🔔','⭐',
        '🐺','🦊','🐦','🌸','🍄','🔴','🟣','🔵','🟡','🟢',
    ];