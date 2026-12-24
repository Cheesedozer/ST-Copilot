import { DBG_STATE, DBG_SKIP } from '../state.js';

function _dbgStrip(s) {
    const r = {};
    for (const [k, v] of Object.entries(s)) { if (!DBG_SKIP.has(k)) r[k] = v; }
    return r;
}

export function _dbgAdd(type, payload) {
    DBG_STATE.log.push({ ts: Date.now(), type, payload });
    if (DBG_STATE.log.length > DBG_STATE.MAX) DBG_STATE.log.splice(0, DBG_STATE.log.length - DBG_STATE.MAX);
}

export function _dbgSnapshotSettings(settings) {
    try {
        const s = _dbgStrip(settings);
        DBG_STATE.snapshot = JSON.parse(JSON.stringify(s));
        _dbgAdd('SETTINGS_SNAPSHOT', s);
    } catch(_) {}
}

export function _dbgDiffSettings(settings) {
    if (!DBG_STATE.snapshot) return;
    try {
        const cur = _dbgStrip(settings);
        const diff = {};
        const keys = new Set([...Object.keys(cur), ...Object.keys(DBG_STATE.snapshot)]);
        for (const k of keys) {
            if (JSON.stringify(cur[k]) !== JSON.stringify(DBG_STATE.snapshot[k])) {
                diff[k] = { prev: DBG_STATE.snapshot[k], now: cur[k] };
            }
        }
        if (Object.keys(diff).length) {
            _dbgAdd('SETTINGS_CHANGED', diff);
            DBG_STATE.snapshot = JSON.parse(JSON.stringify(cur));
        }
    } catch(_) {}
}

export function _dbgSetupGlobalErrorHandlers() {
    const origErr = console.error;
    console.error = function(...a) {
        origErr.apply(console, a);
        try {
            _dbgAdd('CONSOLE_ERROR', a.map(x =>
                x instanceof Error ? (x.stack || x.message) :
                (typeof x === 'object' ? JSON.stringify(x) : String(x))
            ).join(' '));
        } catch(_) {}
    };
    window.addEventListener('error', e => {
        _dbgAdd('WINDOW_ERROR', { msg: e.message, src: e.filename, line: e.lineno, col: e.colno, stack: e.error?.stack });
    });
    window.addEventListener('unhandledrejection', e => {
        _dbgAdd('UNHANDLED_REJECTION', { msg: String(e.reason), stack: e.reason?.stack });
    });

    if (typeof toastr !== 'undefined') {
        const origToastrError = toastr.error;
        toastr.error = function(message, title, options) {
            try { _dbgAdd('UI_ERROR_POPUP', { title: title || 'Error', message: String(message) }); } catch(_) {}
            return origToastrError.apply(toastr, [message, title, options]);
        };

        const origToastrWarning = toastr.warning;
        toastr.warning = function(message, title, options) {
            try { _dbgAdd('UI_WARNING_POPUP', { title: title || 'Warning', message: String(message) }); } catch(_) {}
            return origToastrWarning.apply(toastr, [message, title, options]);
        };
    }
}
