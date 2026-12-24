// The form for changing a proposed chat edit before it is applied.

import { I } from '../constants.js';

function _row(label, el) {
    const row = document.createElement('div');
    row.className = 'scp-lb-pe-row';
    const labelEl = document.createElement('label');
    labelEl.className = 'scp-lb-pe-label';
    labelEl.textContent = label;
    row.append(labelEl, el);
    return row;
}

/** Fills `panel` with inputs that write to `change`. onEdit runs after every edit. */
export function renderChatChangeForm(panel, change, onEdit) {
    panel.innerHTML = '';
    const rebuild = () => renderChatChangeForm(panel, change, onEdit);
    const input = (type, value, set) => {
        const el = Object.assign(document.createElement('input'), { type, className: 'scp-lb-pe-input', value });
        el.addEventListener('input', () => { set(el.value); onEdit(); });
        return el;
    };
    const textarea = (rows, value, set) => {
        const el = Object.assign(document.createElement('textarea'), { className: 'scp-lb-pe-textarea', rows, value: value || '' });
        el.addEventListener('input', () => { set(el.value); onEdit(); });
        return el;
    };
    const add = (label, el) => panel.appendChild(_row(label, el));
    const addPatch = (patch, rows, anchorLabel) => {
        add(anchorLabel, textarea(rows[0], patch.search || patch.anchor, v => { patch.search = v; }));
        add('Replace', textarea(rows[1], patch.replace, v => { patch.replace = v; }));
    };

    if (change.action === 'rename_chat') {
        add('New Name', input('text', change.name || '', v => { change.name = v; }));
        return;
    }
    _addTarget(change, add, input);

    switch (change.action) {
        case 'hide': case 'unhide': break;
        case 'add': {
            const role = Object.assign(document.createElement('select'), { className: 'scp-lb-pe-input' });
            role.append(...['user', 'assistant', 'system'].map(r => new Option(r, r)));
            role.value = change.role || 'assistant';
            role.addEventListener('change', () => { change.role = role.value; onEdit(); });
            add('Role', role);
            const content = textarea(4, change.content, v => { change.content = v; });
            content.placeholder = 'Type the message content here...';
            add('Content', content);
            break;
        }
        case 'replace': {
            change.patches ??= [];
            change.patches.forEach((patch, i) => {
                panel.appendChild(_patchHeader(i, change.patches.length > 1 && (() => { change.patches.splice(i, 1); rebuild(); onEdit(); })));
                addPatch(patch, [2, 3], 'Anchor');
            });
            const more = Object.assign(document.createElement('button'), { className: 'scp-action-btn', innerHTML: `${I.plus}<span>Add Patch</span>` });
            more.style.marginTop = '8px';
            more.addEventListener('click', () => { change.patches.push({ search: '', replace: '' }); rebuild(); });
            panel.appendChild(more);
            break;
        }
        case 'bulk_replace':
            (change.replacements || []).forEach((pair, i) => addPatch(pair, [1, 1], `Replace pair ${i + 1} — Anchor`));
            break;
        case 'regex':
            add('Regex Pattern', textarea(1, change.regex, v => { change.regex = v; }));
            add('Replace', textarea(2, change.replace, v => { change.replace = v; }));
            break;
        default:
            add('Content', textarea(5, change.content, v => { change.content = v; }));
    }
}

function _addTarget(change, add, input) {
    if (Array.isArray(change.msg_indices) && change.msg_indices.length) {
        const el = input('text', change.msg_indices.join(', '), v => {
            change.msg_indices = v.split(',').map(s => parseInt(s.trim())).filter(n => !isNaN(n));
        });
        el.placeholder = 'e.g. 12, 17, 19';
        add('Message Indices (comma-separated)', el);
    } else if (change.msg_range) {
        const range = document.createElement('div');
        range.style.cssText = 'display:flex;gap:8px;';
        range.append(...[0, 1].map(i => input('number', change.msg_range[i], v => { change.msg_range[i] = parseInt(v) || 0; })));
        add('Msg Range (Start - End)', range);
    } else if (change.msg_index !== undefined || change.msg_id !== undefined) {
        add('Message Index', input('number', change.msg_index ?? change.msg_id, v => { change.msg_index = parseInt(v) || 0; }));
    }
}

function _patchHeader(index, onRemove) {
    const header = document.createElement('div');
    header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;margin-bottom:4px';
    header.innerHTML = `<span style="font-size:10px;font-weight:700;color:var(--scp-accent);text-transform:uppercase;letter-spacing:.04em">Patch ${index + 1}</span>`;
    if (onRemove) {
        const remove = Object.assign(document.createElement('button'), { textContent: '✕ Remove' });
        remove.style.cssText = 'background:none;border:none;color:var(--scp-danger);cursor:pointer;font-size:11px;padding:0;font-family:var(--scp-font)';
        remove.addEventListener('click', onRemove);
        header.appendChild(remove);
    }
    return header;
}
