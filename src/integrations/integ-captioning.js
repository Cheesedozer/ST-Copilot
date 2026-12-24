import { _fileToDataUrl } from '../utils/util-dom.js';

export async function _getCaptionViaExtension(file) {
    const ctx = SillyTavern.getContext();
    try {
        const dataUrl = await _fileToDataUrl(file);
        const base64 = dataUrl.split(',')[1];
        const res = await fetch('/api/extra/caption', {
            method: 'POST',
            headers: { ...ctx.getRequestHeaders(), 'Content-Type': 'application/json' },
            body: JSON.stringify({ image: base64 }),
        });
        if (res.ok) {
            const data = await res.json();
            return data.caption || '';
        }
    } catch (_) {}
    return '';
}