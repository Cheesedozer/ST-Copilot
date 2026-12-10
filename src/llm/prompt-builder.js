// System prompt assembly, main-chat context slicing, message history assembly, and token estimation.

import { DEFAULT_SYSTEM_PROMPT } from '../constants.js';
import { state } from '../state.js';
import { getEffectiveSettings, getActiveSession } from '../session.js';
import { escHtml } from '../utils/util-dom.js';
import { _ensureWrapped } from '../utils/util-text.js';
import { getCharInfo, getUserPersona, buildActivePresetBlock } from '../utils/util-st.js';
import { _mergeContent } from '../features/feature-attachments.js';

import { _getAspectEvolutiaPersonaFields } from '../integrations/integ-evolutia.js';
import { _getSummaryceptionSummary } from '../integrations/integ-summaryception.js';
import { applyRegexIfEnabled } from '../integrations/integ-regex.js';

import { buildLorebookContextBlock, buildLBAIInstructions, expandOutletsAsync } from '../features/feature-lorebook-engine.js';
import { buildCharEditAIInstructions, buildCardGuideInstructions } from '../features/feature-character-engine.js';
import { buildChatEditAIInstructions } from '../features/feature-chatedit-engine.js';
import { buildMemoryContextBlock, buildMemoryAIInstructions } from '../features/feature-memory.js';
import { buildToolCallsSystemBlock } from '../features/feature-tools-engine.js';
import { getSessionPreset, buildPresetContextBlock, buildPresetEditAIInstructions, transformOutsideVerbatim } from '../features/feature-preset-engine.js';
import { buildStructuredUserPersonaXml } from '../features/persona-engine.js';
import { buildWorkspaceContextBlocks, calculateTokenBreakdown } from '../core/workspace.js';

let _personaInstrHook = null;
export function registerPersonaPromptBuilder(fn) {
    _personaInstrHook = fn;
}

export function buildUserPersonaPromptBlock(settings) {
    if (!settings?.includeUserPersonality) return '';
    const ctx = SillyTavern.getContext();
    const userName = ctx.name1 || 'User';

    if (settings.useAspectEvolutia) {
        const aeUserFields = _getAspectEvolutiaPersonaFields();
        if (aeUserFields && aeUserFields.length) {
            const aeContent = aeUserFields
                .map(f => `<evolutia_user_field name="${escHtml(f.name)}">\n${f.content}\n</evolutia_user_field>`)
                .join('\n\n');
            return `<user_persona name="${escHtml(userName)}">\n${aeContent}\n</user_persona>`;
        }
    }

    return buildStructuredUserPersonaXml(null, getUserPersona());
}

export function buildMacroContextBlock(settings, session = null) {
    const ctx = SillyTavern.getContext();
    const depth = Math.max(0, parseInt(settings?.contextDepth) || 0);
    const hasPicked = !!(session?.pickedChatIndices && session.pickedChatIndices.length > 0);
    const hasChatMessages = (depth > 0 || hasPicked) && Array.isArray(ctx.chat) && ctx.chat.length > 0;
    const lines = [
        'Character card fields are provided as raw stored text: `{{user}}` is a placeholder macro for the Human\'s roleplay character and `{{char}}` is a placeholder macro for each character card\'s own name. Keep literal `{{user}}` and `{{char}}` macros when editing card fields.',
    ];
    if (settings?.includeUserPersonality) {
        lines.push('Active user persona details for `{{user}}` are provided in `<user_persona>`.');
    } else if (hasChatMessages && ctx.name1) {
        lines.push(`User persona details are omitted by user setting. In \`<roleplay_context>\` chat messages, \`{{user}}\` appears as "${ctx.name1}".`);
    } else {
        lines.push('User persona details are omitted by user setting; treat `{{user}}` as a generic placeholder for the Human\'s roleplay character.');
    }
    return `<macro_context>\n${lines.join('\n')}\n</macro_context>`;
}

export async function buildSystemContent(settings, preset = null, session = null) {
    const sess = session || getActiveSession(false);
    let sysPromptRaw = (typeof settings.systemPrompt === 'string' && settings.systemPrompt.trim()) ? settings.systemPrompt : DEFAULT_SYSTEM_PROMPT;
    const parts = [_ensureWrapped(sysPromptRaw, 'system_prompt')];
    const charInfo = getCharInfo();
    const ctx = SillyTavern.getContext();

    if (settings.includeSystemPrompt) {
        const sp = ctx.systemPrompt || ctx.system_prompt || '';
        if (sp) parts.push(`\n\n<st_system_prompt>\n${sp}\n</st_system_prompt>`);
    }

    if (settings.includeActivePreset) {
        const presetBlock = buildActivePresetBlock();
        if (presetBlock) parts.push(presetBlock);
    }

    if (preset) parts.push(buildPresetContextBlock(preset));

    if (ctx.groupId && ctx.groups) {
        const group = ctx.groups.find(g => g.id === ctx.groupId);
        if (group && Array.isArray(group.members)) {
            const memberNames = group.members.map(m => {
                const c = ctx.characters.find(char => char.avatar === m);
                return c ? c.name : m;
            }).filter(Boolean);
            if (memberNames.length > 0) {
                parts.push(`\n<chat_group_members>\nThis is a group chat. Members: ${memberNames.join(', ')}\n</chat_group_members>`);
            }
        }
    }

    const memoryBlock = buildMemoryContextBlock(settings);
    if (memoryBlock) parts.push(memoryBlock);

    const lbBlock = await buildLorebookContextBlock(settings);
    if (lbBlock) parts.push(lbBlock);

    const wsBlocks = await buildWorkspaceContextBlocks(sess, settings);
    if (wsBlocks.extraLoreXml) parts.push(wsBlocks.extraLoreXml);

    {
        const editXml = wsBlocks.charactersXml;
        if (ctx.groupId) {
            if (editXml) parts.push(`\n\n<character_information>\n${editXml}\n</character_information>`);
        } else if (charInfo || ctx.name2 || editXml) {
            let inner = (charInfo || ctx.name2)
                ? `Name: ${charInfo ? charInfo.name : ctx.name2}\n`
                : '';
            if (editXml) inner += (inner ? '\n' : '') + editXml;
            if (inner.trim()) parts.push(`\n\n<character_information>\n${inner}\n</character_information>`);
        }
    }

    if (wsBlocks.workspaceIndexXml) {
        parts.push(wsBlocks.workspaceIndexXml);
    }

    parts.push(`\n\n${buildMacroContextBlock(settings, sess)}`);

    const userPersonaBlock = buildUserPersonaPromptBlock(settings);
    if (userPersonaBlock) {
        parts.push(`\n\n${userPersonaBlock}`);
    }

    if (wsBlocks.extraPersonaXml) {
        parts.push(wsBlocks.extraPersonaXml);
    }

    const aiInstructions = buildLBAIInstructions(settings).trim();
    const charEditDirective = buildCharEditAIInstructions(settings).trim();
    const cardGuide = buildCardGuideInstructions(settings).trim();
    const chatEditDirective = buildChatEditAIInstructions(settings).trim();
    const personaDirective = typeof _personaInstrHook === 'function' ? (_personaInstrHook(settings) || '').trim() : '';
    const memoryAIInstr = buildMemoryAIInstructions(settings).trim();
    const toolsBlock = buildToolCallsSystemBlock().trim();
    const presetDirective = preset ? buildPresetEditAIInstructions(preset) : '';

    const modules = [memoryAIInstr, aiInstructions, charEditDirective, cardGuide, personaDirective, chatEditDirective, presetDirective, toolsBlock].filter(Boolean);
    if (modules.length > 0) {
        const reminder = `\n\n[Reminder: changes are only applied through the structured blocks described above. Describing a change in plain text does not apply it.]`;
        parts.push(`\n\n<modules>\n${modules.join('\n\n')}${reminder}\n</modules>`);
    }

    return parts.join('\n');
}

export function _buildAiContextForHistoryMsg(msg) {
    try {
        const swipe = msg.swipes?.[msg.swipeIndex || 0];
        const lines = swipe?.historyLines || msg.appliedLines || [];
        const charName = swipe?._charName || msg._charName || null;

        const entries = lines.map(line => {
            const plain = line.replace(/\*\*/g, '').replace(/`/g, '');
            const statusMatch = plain.match(/^[✓✕·]\s+(ACCEPTED|REJECTED|DISMISSED[^:]*)/);
            const status = statusMatch ? statusMatch[1] : 'UNKNOWN';
            const restMatch = plain.match(/(?:ACCEPTED|REJECTED|DISMISSED[^:]*): (.+)/);
            const detail = restMatch ? restMatch[1].trim() : plain;
            return { status, detail };
        });

        const ctg = msg.isPresetEditHistory
            ? 'preset_changes'
            : msg.isPersonaEditHistory
                ? 'persona_changes'
                : msg.isCharEditHistory
                    ? 'character_card_changes'
                    : (msg.isChatEditHistory ? 'chat_messages_edits' : 'lorebook_changes');
        const obj = { type: 'system_notification', category: ctg, entries };
        if (charName) obj.character = charName;

        return `${JSON.stringify(obj)}\n\n[System Note: \`${ctg}\` block deleted to save tokens. DO NOT regenerate it. Proceed with user's next request.]`;
    } catch (_) {
        return msg.content || '';
    }
}

export function getMainChatSlice(depth, session = null) {
    const ctx = SillyTavern.getContext();
    if (!ctx.chat) return [];

    const _incHidden = getEffectiveSettings().includeHiddenMessages;
    const extractData = (m, i) => ({
        role: m.is_user ? 'user' : 'assistant',
        name: m.is_user ? (ctx.name1 || 'User') : (m.name || getCharInfo()?.name || 'Character'),
        content: typeof m.mes === 'string' ? m.mes : '',
        chatIndex: i,
        is_hidden: (!_incHidden && (!!m.is_system || !!m.is_hidden || !!(m.extra && m.extra.is_hidden))) || !!(m.extra?.sc_ghosted)
    });

    try {
        const sess = session || getActiveSession(false);
        const picked = sess?.pickedChatIndices;
        if (picked && picked.length > 0) {
            return picked
                .filter(i => i >= 0 && i < ctx.chat.length)
                .map(i => extractData(ctx.chat[i], i));
        }
    } catch (_) {}

    if (depth === 0) return [];
    const start = Math.max(0, ctx.chat.length - depth);
    return ctx.chat.slice(start).map((m, i) => extractData(m, start + i));
}

export async function assembleMessages(session, settings, pendingUserText, pendingAtts = null) {
    // A preset in the pending attachments (Raw Context preview) is shown as if already attached.
    const pendingPreset = pendingAtts?.find(a => a.presetPayload)?.presetPayload;
    const preset = pendingPreset ? { ...pendingPreset, version: 1 } : getSessionPreset(session);
    const messages = [{ role: 'system', content: await buildSystemContent(settings, preset, session) }];
    const depth = Math.max(0, parseInt(settings.contextDepth) || 0);
    const hasPicked = !!(session?.pickedChatIndices && session.pickedChatIndices.length > 0);

    if (depth > 0 || hasPicked) {
        const slice = getMainChatSlice(depth, session);
        if (slice.length) {
            const chatTotal = SillyTavern.getContext().chat?.length ?? 0;
            const processedSlice = await Promise.all(slice.map(async m => ({
                ...m, content: await applyRegexIfEnabled(m.content, m.role === 'user', chatTotal - m.chatIndex - 1),
            })));
            const ctx = SillyTavern.getContext();
            const visibleSlice = processedSlice.filter(m => !m.is_hidden);

            if (settings.includeAlternateSwipes && visibleSlice.length > 0) {
                let lastAstMsg = null;
                for (let i = visibleSlice.length - 1; i >= 0; i--) {
                    if (visibleSlice[i].role === 'assistant') {
                        lastAstMsg = visibleSlice[i];
                        break;
                    }
                }
                if (lastAstMsg) {
                    const stChatMsg = ctx.chat[lastAstMsg.chatIndex];
                    if (stChatMsg && Array.isArray(stChatMsg.swipes) && stChatMsg.swipes.length > 1) {
                        let swipesXml = '<alternate_swipes>\n';
                        const activeSwipeId = stChatMsg.swipe_id ?? 0;
                        stChatMsg.swipes.forEach((sw, idx) => {
                            if (idx === activeSwipeId) return;
                            const text = typeof sw === 'string' ? sw : (sw.mes || '');
                            if (text) swipesXml += `<swipe index="${idx}">\n${text}\n</swipe>\n`;
                        });
                        swipesXml += '</alternate_swipes>\n';
                        lastAstMsg.content = swipesXml + lastAstMsg.content;
                    }
                }
            }

            const block = visibleSlice.map(m => {
                return `<msg index="${m.chatIndex}" role="${m.role === 'user' ? 'user' : 'assistant'}">\n${m.content}\n</msg>`;
            }).join('\n\n');

            let summaryText = '';
            if (settings.includeSummaryception !== false) {
                const scSummary = _getSummaryceptionSummary();
                if (scSummary) summaryText = `\n<summary_context>\n${scSummary}\n</summary_context>\n\n`;
            }

            const ctxAttr = hasPicked ? `picked_messages="${visibleSlice.length}"` : `last_messages="${visibleSlice.length}"`;
            messages.push({
                role: 'user',
                content: `<roleplay_context ${ctxAttr}>\n${summaryText}${block}\n\n</roleplay_context>`,
            });
            messages.push({ role: 'assistant', content: 'Understood. I have reviewed the current roleplay context. How can I help?' });
        }
    }
    const limit = Math.max(1, parseInt(settings.localHistoryLimit) || 50);
    for (const m of (session?.messages || []).slice(-limit)) {
        let content = m.content;

        const currentSwipe = m.swipes?.[m.swipeIndex || 0];
        const hasAttachedHistory = currentSwipe?.historyLines?.length > 0;

        if (m.isLBHistory || m.isCharEditHistory || m.isChatEditHistory || m.isPersonaEditHistory) {
            content = _buildAiContextForHistoryMsg(m);
            messages.push({ role: 'user', content: _mergeContent(content, m.attachments) });
        } else {
            const finalContent = _mergeContent(content, m.attachments);
            let apiRole = m.role;
            if (apiRole === 'system') apiRole = 'user';

            const outMsg = { role: apiRole, content: finalContent };
            if (apiRole === 'assistant' && m.signature) outMsg.signature = m.signature;
            messages.push(outMsg);

            if (hasAttachedHistory) {
                let cat = 'system_action_results';
                const firstLine = currentSwipe.historyLines[0] || '';
                if (firstLine.includes('preset')) cat = 'preset_changes';
                else if (firstLine.includes('Persona')) cat = 'persona_changes';
                else if (firstLine.includes('Character') || firstLine.includes('Tags') || firstLine.includes('Description') || firstLine.includes('Personality')) cat = 'character_card_changes';
                else if (firstLine.includes('message')) cat = 'chat_messages_edits';
                else cat = 'lorebook_changes';

                const dummy = {
                    appliedLines: currentSwipe.historyLines,
                    isCharEditHistory: cat === 'character_card_changes',
                    isChatEditHistory: cat === 'chat_messages_edits',
                    isPresetEditHistory: cat === 'preset_changes',
                    isPersonaEditHistory: cat === 'persona_changes',
                };
                const historyContext = _buildAiContextForHistoryMsg(dummy);

                messages.push({ role: 'user', content: historyContext });
            }
        }
    }
    if (pendingUserText !== null && pendingUserText !== undefined) {
        const finalContent = _mergeContent(pendingUserText, pendingAtts);
        if (finalContent || (Array.isArray(finalContent) && finalContent.length)) {
            messages.push({ role: 'user', content: finalContent });
        }
    }

    // Expand {{outlet::...}} in Copilot's own text, but never inside attached files or preset
    // text, which must reach the model exactly as written.
    const expand = t => expandOutletsAsync(t);
    for (let m of messages) {
        if (typeof m.content === 'string') {
            m.content = await transformOutsideVerbatim(m.content, expand);
        } else if (Array.isArray(m.content)) {
            for (let part of m.content) {
                if (part.type === 'text') {
                    part.text = await transformOutsideVerbatim(part.text, expand);
                }
            }
        }
    }

    return messages;
}

export function formatPayloadAsText(messages) {
    return messages.map(m => {
        const label = m.role === 'system' ? '■ SYSTEM' : m.role === 'user' ? '▶ USER' : '◀ ASSISTANT';
        let c = m.content;
        if (Array.isArray(c)) {
            c = c.map(part => {
                if (part.type === 'text') return part.text;
                if (part.type === 'image_url') return `[Image Base64 Attached]`;
                return `[Unknown Block]`;
            }).join('\n');
        }
        return `${label}\n${'─'.repeat(50)}\n${c}`;
    }).join('\n\n');
}

export async function estimateTokens(text) {
    if (!text) return 0;
    let str = text;
    if (Array.isArray(text)) {
        str = text.map(t => t.type === 'text' ? t.text : '').join('\n');
    }

    if (state.tokenCountCache.has(str)) return state.tokenCountCache.get(str);
    if (state.tokenCountPromises.has(str)) return state.tokenCountPromises.get(str);

    const promise = (async () => {
        const ctx = SillyTavern.getContext();

        try {
            if (typeof ctx.getTokenCountAsync === 'function') return await ctx.getTokenCountAsync(str);
            if (typeof window.getTokenCountAsync === 'function') return await window.getTokenCountAsync(str);
        } catch (_) {}

        await new Promise(resolve => setTimeout(resolve, 0));

        try {
            if (typeof ctx.getTokenCount === 'function') return ctx.getTokenCount(str);
            if (typeof window.getTokenCount === 'function') return window.getTokenCount(str);
        } catch (_) {}

        try {
            const res = await fetch('/api/tokencount', {
                method: 'POST',
                headers: { ...ctx.getRequestHeaders(), 'Content-Type': 'application/json' },
                body: JSON.stringify({ text: str })
            });
            if (res.ok) {
                const data = await res.json();
                if (typeof data.length === 'number') return data.length;
                if (typeof data.count === 'number') return data.count;
                if (typeof data === 'number') return data;
            }
        } catch (_) {}

        return Math.ceil(str.length / 3.5);
    })();

    state.tokenCountPromises.set(str, promise);
    try {
        const count = await promise;
        if (state.tokenCountCache.size > 500) {
            const keysToDel = Array.from(state.tokenCountCache.keys()).slice(0, 100);
            keysToDel.forEach(k => state.tokenCountCache.delete(k));
        }
        state.tokenCountCache.set(str, count);
        return count;
    } finally {
        state.tokenCountPromises.delete(str);
    }
}

export async function getPayloadTokenBreakdown(session = null, settings = null, pendingUserText = '', pendingAtts = null) {
    if (typeof settings === 'string') {
        pendingUserText = settings;
        settings = null;
    }
    const sess = session || getActiveSession(false);
    const eff = (settings && typeof settings === 'object') ? settings : getEffectiveSettings();
    const pendingPreset = pendingAtts?.find(a => a.presetPayload)?.presetPayload;
    const preset = pendingPreset ? { ...pendingPreset, version: 1 } : getSessionPreset(sess);

    const sysRaw = (typeof eff.systemPrompt === 'string' && eff.systemPrompt.trim()) ? eff.systemPrompt : DEFAULT_SYSTEM_PROMPT;
    const modules = [
        buildMemoryAIInstructions(eff),
        buildLBAIInstructions(eff),
        buildCharEditAIInstructions(eff),
        buildCardGuideInstructions(eff),
        typeof _personaInstrHook === 'function' ? (_personaInstrHook(eff) || '') : '',
        buildChatEditAIInstructions(eff),
        preset ? buildPresetEditAIInstructions(preset) : '',
        buildToolCallsSystemBlock(),
    ].filter(Boolean).join('\n\n');

    const systemBaseText = [
        sysRaw,
        eff.includeSystemPrompt ? (SillyTavern.getContext().systemPrompt || '') : '',
        eff.includeActivePreset ? buildActivePresetBlock() : '',
        preset ? buildPresetContextBlock(preset) : '',
        buildMacroContextBlock(eff, sess),
        buildUserPersonaPromptBlock(eff),
        modules,
    ].filter(Boolean).join('\n');

    const memoryText = buildMemoryContextBlock(eff);
    const lbTriggeredText = await buildLorebookContextBlock(eff);

    const depth = Math.max(0, parseInt(eff.contextDepth) || 0);
    const hasPicked = !!(sess?.pickedChatIndices && sess.pickedChatIndices.length > 0);
    let rpChatText = '';
    if (depth > 0 || hasPicked) {
        const slice = getMainChatSlice(depth, sess).filter(m => !m.is_hidden);
        rpChatText = slice.map(m => m.content).join('\n');
    }

    const limit = Math.max(1, parseInt(eff.localHistoryLimit) || 50);
    const historyText = (sess?.messages || []).slice(-limit).map(m => typeof m.content === 'string' ? m.content : '').join('\n');
    const draftText = typeof pendingUserText === 'string' ? pendingUserText : '';

    const baseBreakdown = await calculateTokenBreakdown(sess, eff, estimateTokens, {
        systemBaseText,
        rpChatText,
        memoryText,
        historyText,
        draftText,
    });

    if (lbTriggeredText) {
        const trigTk = await estimateTokens(lbTriggeredText);
        baseBreakdown.categories.lorebooks += trigTk;
        baseBreakdown.total += trigTk;
    }

    return baseBreakdown;
}

