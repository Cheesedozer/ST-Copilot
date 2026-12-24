// Observes and adjusts Copilot's own generation requests, and nobody else's.
//
// The host's request services expose neither the raw provider response (needed to explain empty
// replies) nor a way to drop fields a preset adds, so Copilot has to look at the request on its
// way out. Every tapped request carries a private marker field. The marker is matched and removed
// here, and any request without one is passed through untouched: the main chat and other
// extensions can generate at the same time.

const MARKER = '__scp_request_id';
const pending = new Map();
let nextId = 0;
let hostFetch = null;
let installedFetch = null;

function readTap(input, init) {
    if (!pending.size || typeof init?.body !== 'string' || !init.body.includes(MARKER)) return null;
    const url = typeof input === 'string' ? input : String(input?.url || input || '');
    if (!url.includes('/generate')) return null;
    let body;
    try { body = JSON.parse(init.body); } catch { return null; }
    const tap = pending.get(body?.[MARKER]);
    if (!tap) return null;
    delete body[MARKER];
    return { tap, url, body };
}

function install() {
    if (installedFetch && window.fetch === installedFetch) return;
    const inner = window.fetch;
    hostFetch = inner;
    installedFetch = async function (input, init) {
        const match = readTap(input, init);
        if (!match) return inner.apply(this, arguments);
        const { tap, url, body } = match;
        tap.transform?.(body, url);
        const response = await inner.call(this, input, { ...init, body: JSON.stringify(body) });
        try { tap.onResponse?.(response.clone()); } catch { /* the body cannot be cloned: no diagnostics */ }
        return response;
    };
    window.fetch = installedFetch;
}

function uninstall() {
    // If something else wrapped fetch in the meantime, leave the chain alone: with nothing
    // pending the wrapper only passes requests through.
    if (window.fetch !== installedFetch) return;
    window.fetch = hostFetch;
    installedFetch = null;
    hostFetch = null;
}

/**
 * Starts watching for one generation request.
 * @param {object} handlers
 * @param {(body: object, url: string) => void} [handlers.transform] Adjusts the parsed request body in place
 * @param {(response: Response) => void} [handlers.onResponse] Receives a clone of the response
 * @returns {{ fields: object, release: () => void }} `fields` must be part of the request payload
 */
export function tapRequest({ transform, onResponse } = {}) {
    const id = `scp-${Date.now()}-${++nextId}`;
    pending.set(id, { transform, onResponse });
    install();
    return {
        fields: { [MARKER]: id },
        release() {
            pending.delete(id);
            if (!pending.size) uninstall();
        },
    };
}
