// Pure reasoning / thinking text extraction & timing label formatting.
// Kept DOM-free so both UI modules and LLM orchestration can share it cleanly.

export function getDisplayContent(rawText, settings = {}, { streaming = false } = {}) {
    let text = String(rawText || '');
    const trimLines = (settings?.reasoningTrimStrings || '').split('\n').map(s => s.trim()).filter(Boolean);
    for (const ts of trimLines) text = text.split(ts).join('');

    const parts = [];
    text = text.replace(/<(think|thinking)>([\s\S]*?)<\/\1>/gi, (_, _tag, inner) => {
        const trimmed = inner.trim();
        if (trimmed) parts.push(trimmed);
        return '';
    });
    if (streaming) {
        const unclosed = text.match(/<(think|thinking)>([\s\S]*)$/i);
        if (unclosed) {
            const trimmed = unclosed[2].trim();
            if (trimmed) parts.push(trimmed);
            text = text.slice(0, unclosed.index);
        }
    }
    const reasoning = parts.length ? parts.join('\n\n') : null;
    return { reasoning, content: text.trim() };
}

export function formatReasoningLabel(reasoningMs, roundsCount = 1, inProgress = false) {
    const hasMs = typeof reasoningMs === 'number' && Number.isFinite(reasoningMs) && reasoningMs > 0;
    const secs = hasMs ? (reasoningMs / 1000).toFixed(1) : null;
    const stepSuffix = roundsCount > 1 ? ` (${roundsCount} steps)` : '';
    if (inProgress) {
        const stepInProg = roundsCount > 1 ? ` (step ${roundsCount})` : '';
        return secs ? `Thinking${stepInProg} for ${secs}s…` : `Thinking${stepInProg}…`;
    }
    if (secs) return `Thought for ${secs}s${stepSuffix}`;
    return roundsCount > 1 ? `Thoughts${stepSuffix}` : 'Thoughts';
}
