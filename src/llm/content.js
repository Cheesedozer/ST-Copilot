import { protectVerbatim } from '../features/feature-preset-engine.js';

export function _mergeContent(baseText, atts) {
    if (!atts || !atts.length) return baseText;
    // Attachment text is wrapped as verbatim so macro/outlet expansion never touches it.
    const textParts = atts.filter(a => a.textContent).map(a => protectVerbatim(
        a.isTextFile || !a.sendAsText ? `[Attached file "${a.name}"]\n${a.textContent}\n[End of attached file "${a.name}"]` : a.textContent
    ));
    const textPrefix = textParts.join('\n\n');
    
    let combinedText = '';
    if (textPrefix && baseText) combinedText = `${textPrefix}\n\n${baseText}`;
    else if (textPrefix) combinedText = textPrefix;
    else combinedText = baseText;
    
    const imgBlocks = atts.filter(a => a.isImage && !a.sendAsText).map(a => ({ type: 'image_url', image_url: { url: a.dataUrl } }));
    
    if (imgBlocks.length > 0) {
        return [...imgBlocks, { type: 'text', text: combinedText }];
    }
    return combinedText;
}
