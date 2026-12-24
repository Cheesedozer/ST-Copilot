// Draws a reply while it is being generated. Shared by new replies, continuations,
// regenerated swipes and tool rounds.

import { state } from '../state.js';
import { getDisplayContent } from '../utils/util-reasoning.js';
import { stripMemoryBlock } from '../features/feature-memory.js';
import { parseToolCallsFromText } from '../features/feature-tools-engine.js';
import { postProcessToolCalls } from '../features/feature-tools-ui.js';
import { extractToolCallPlaceholders, postProcessHTMLBlocks, renderMarkdown } from './markdown.js';
import { smartScrollToBottom } from './scroll.js';

/** Finds the reasoning box of a message, adding a hidden one if there is none. */
export function ensureReasoningBlock(msgEl, contentEl) {
    let block = msgEl.querySelector('.scp-reasoning-block');
    const body = msgEl.querySelector('.scp-msg-body');
    if (!block && body) {
        block = document.createElement('details');
        block.className = 'scp-reasoning-block';
        block.style.display = 'none';
        block.innerHTML = '<summary class="scp-reasoning-summary">Thinking…</summary><div class="scp-reasoning-content"></div>';
        body.insertBefore(block, contentEl || body.firstChild);
    }
    return {
        reasoningBlockEl: block,
        reasoningSummaryEl: block?.querySelector('.scp-reasoning-summary') || null,
        reasoningContentEl: block?.querySelector('.scp-reasoning-content') || null,
    };
}

/** Creates the blinking stream cursor and shows the "thinking" bar. */
export function startStreamCursor() {
    const bar = document.getElementById('scp-thinking-bar');
    if (bar) bar.style.display = 'flex';
    return Object.assign(document.createElement('span'), { className: 'scp-stream-cursor' });
}

/** Tool calls found so far in a streaming reply, using the real entries where they already ran. */
export function streamingToolCalls(rawText, status = 'running') {
    return parseToolCallsFromText(rawText).map((tc, i) => state.activeToolCalls[i] || {
        id: `live_${i}`, name: tc.name, input: tc.input, status, result: undefined,
    });
}

/**
 * @param {object} els msgEl, contentEl and the elements from ensureReasoningBlock()
 * @param {object} reply
 * @param {string} reply.text
 * @param {string|null} reply.reasoning
 * @param {object} reply.settings
 * @param {(shown: { content: string, reasoning: string|null }) => string} reply.reasoningLabel
 *   shown.reasoning is only the thinking found in <think> tags inside the text
 * @param {(foundInText: boolean) => object[]|null} reply.toolCalls
 * @param {HTMLElement|null} [reply.cursorEl]
 */
export function renderLiveReply({ msgEl, contentEl, reasoningBlockEl, reasoningSummaryEl, reasoningContentEl }, {
    text, reasoning, settings, reasoningLabel, toolCalls, cursorEl = null,
}) {
    let tcIndex = 0;
    const withPlaceholders = raw => {
        const res = extractToolCallPlaceholders(raw, tcIndex);
        tcIndex = res.nextIndex;
        return res.text;
    };
    const structured = reasoning ? withPlaceholders(reasoning) : '';
    // Inline <think> tags (also unclosed ones) stream into the reasoning box instead of the reply.
    const shown = getDisplayContent(withPlaceholders(stripMemoryBlock(text)), settings, { streaming: true });
    const allReasoning = [structured, shown.reasoning].filter(Boolean).join('\n\n');

    if (allReasoning && reasoningBlockEl && reasoningContentEl) {
        reasoningBlockEl.style.display = '';
        reasoningContentEl.innerHTML = renderMarkdown(allReasoning);
        postProcessHTMLBlocks(reasoningContentEl);
        if (reasoningSummaryEl) reasoningSummaryEl.textContent = reasoningLabel(shown);
    }

    if (contentEl) {
        contentEl.innerHTML = renderMarkdown(shown.content);
        if (shown.content && cursorEl) contentEl.appendChild(cursorEl);
        postProcessHTMLBlocks(contentEl);
        const calls = toolCalls(tcIndex > 0);
        if (calls) postProcessToolCalls(msgEl, calls);
    }
    smartScrollToBottom();
}
