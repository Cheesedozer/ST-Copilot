import { CHANGELOG } from './constants.js';

/** Where the host serves this extension from, and the version its manifest declares. */
export let extVersion = '?';
export let __extPath = 'third-party/ST-Copilot';

if (document.currentScript && document.currentScript.src) {
    const match = new URL(document.currentScript.src).pathname.match(/\/scripts\/extensions\/(.+)\/[^/]+\.js$/);
    if (match) __extPath = match[1];
} else {
    for (let s of document.getElementsByTagName('script')) {
        if (s.src && s.src.includes('index.js') && s.src.toLowerCase().includes('copilot')) {
            const match = new URL(s.src).pathname.match(/\/scripts\/extensions\/(.+)\/[^/]+\.js$/);
            if (match) { __extPath = match[1]; break; }
        }
    }
}

export async function loadManifestVersion() {
    try {
        const res = await fetch(`/scripts/extensions/${__extPath}/manifest.json`);
        if (res.ok) {
            const manifest = await res.json();
            extVersion = manifest.version || CHANGELOG[0]?.version || '?';
        } else {
            extVersion = CHANGELOG[0]?.version || '?';
        }
    } catch (_) {
        extVersion = CHANGELOG[0]?.version || '?';
    }
}
