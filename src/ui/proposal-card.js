// Shared grouped Proposal Card UI component.
// Used by Lorebook, Character Card, and Persona proposals so large batches (30+ items)
// stay fast, filterable, reviewable with diffs, and 1-click undoable.

import { I } from '../constants.js';
import { escHtml } from '../utils/util-dom.js';

const FILTER_FROM = 6; // items; shorter lists need no filter

const _el = (tag, className, textContent = '') => Object.assign(document.createElement(tag), { className, textContent });
const _button = (className, label, onClick) => {
    const button = _el('button', className, label);
    button.addEventListener('click', onClick);
    return button;
};
const _actionOf = item => (item.action || 'edit').toLowerCase();

function _createHeader({ iconHtml, title, headerExtraEl }, bodyWrap) {
    const header = _el('div', 'scp-prop-header');
    const titleWrap = _el('div', 'scp-prop-title-wrap');
    titleWrap.innerHTML = `<span class="scp-prop-icon">${iconHtml}</span><span class="scp-prop-title">${escHtml(title)}</span>`;
    const summaryBadge = _el('span', 'scp-prop-summary');
    titleWrap.appendChild(summaryBadge);
    header.appendChild(titleWrap);
    if (headerExtraEl) {
        const extraWrap = _el('div', 'scp-prop-header-extra');
        extraWrap.appendChild(headerExtraEl);
        header.appendChild(extraWrap);
    }
    const collapseBtn = _button('scp-prop-icon-btn', '▾', () => {
        const collapse = bodyWrap.style.display !== 'none';
        bodyWrap.style.display = collapse ? 'none' : '';
        collapseBtn.textContent = collapse ? '▸' : '▾';
    });
    collapseBtn.title = 'Collapse / Expand';
    header.appendChild(collapseBtn);
    return { header, summaryBadge, collapseBtn };
}

/** Adds an "Edit" button that opens a drawer in the row. The drawer is filled on first use. */
function _addEditDrawer(item, row, buttons, renderEditPanel) {
    let drawer = null;
    const editBtn = _button('scp-prop-mini-btn', 'Edit', e => {
        e.stopPropagation();
        const open = !drawer || drawer.style.display === 'none';
        if (!drawer) {
            drawer = _el('div', 'scp-prop-edit-drawer');
            renderEditPanel(item, drawer);
            row.appendChild(drawer);
        }
        drawer.style.display = open ? '' : 'none';
        editBtn.classList.toggle('active', open);
    });
    editBtn.title = 'Modify before applying';
    buttons.appendChild(editBtn);
}

function _createItemRow(item, { onDiff, renderEditPanel, onToggle }) {
    const row = _el('div', `scp-prop-item${item._error ? ' scp-prop-item-error' : ''}`);
    const top = _el('div', 'scp-prop-item-top');

    const checkbox = _el('input', 'scp-prop-cb');
    checkbox.type = 'checkbox';
    checkbox.checked = item._selected;
    checkbox.addEventListener('change', () => { item._selected = checkbox.checked; onToggle(); });

    const badge = _el('span', `scp-prop-badge scp-prop-badge-${_actionOf(item).replace(/[^a-z0-9_-]/g, '')}`, item.actionLabel || _actionOf(item).toUpperCase());
    const info = _el('div', 'scp-prop-item-info');
    info.appendChild(_el('div', 'scp-prop-item-title', item.title || ''));
    if (item.subtitle) info.appendChild(_el('div', 'scp-prop-item-sub', item.subtitle));

    const buttons = _el('div', 'scp-prop-item-btns');
    if (onDiff && item.hasDiff !== false) {
        const diffBtn = _button('scp-prop-mini-btn', 'Diff', e => { e.stopPropagation(); onDiff(item); });
        diffBtn.title = 'Compare before & after';
        buttons.appendChild(diffBtn);
    }
    if (renderEditPanel) _addEditDrawer(item, row, buttons, renderEditPanel);

    top.append(checkbox, badge, info, buttons);
    row.appendChild(top);
    if (item.preview) row.appendChild(_el('div', 'scp-prop-item-preview', item.preview));
    if (item._error) row.appendChild(_el('div', 'scp-prop-item-err-msg', `⚠ ${item._error}`));
    return row;
}

/** Filter buttons per action and a search box. Hidden while the list is short. */
function _renderFilterBar(bar, items, filter, onChange) {
    bar.style.display = items.length < FILTER_FROM ? 'none' : 'flex';
    if (items.length < FILTER_FROM) return;
    bar.innerHTML = '';
    const pills = _el('div', 'scp-prop-pills');
    for (const action of ['all', ...new Set(items.map(_actionOf))]) {
        const count = action === 'all' ? items.length : items.filter(it => _actionOf(it) === action).length;
        pills.appendChild(_button(`scp-prop-pill${filter.action === action ? ' active' : ''}`, `${action === 'all' ? 'All' : action.toUpperCase()} (${count})`, () => {
            filter.action = action;
            _renderFilterBar(bar, items, filter, onChange);
            onChange();
        }));
    }
    const search = Object.assign(_el('input', 'scp-prop-search'), { type: 'text', placeholder: 'Filter items…', value: filter.query });
    search.addEventListener('input', () => { filter.query = search.value; onChange(); });
    bar.append(pills, search);
}

function _matchesFilter(item, filter) {
    if (filter.action !== 'all' && _actionOf(item) !== filter.action) return false;
    const text = `${item.group || ''} ${item.title || ''} ${item.subtitle || ''} ${item.preview || ''}`;
    return text.toLowerCase().includes(filter.query.trim().toLowerCase());
}

/** Says what was applied and offers to undo it. */
function _showResult(banner, { appliedCount, failedCount, backupId, onUndo, undoLabel }) {
    const failedNote = failedCount ? ` (${failedCount} failed — kept below)` : '';
    const text = _el('span', 'scp-prop-result-text', `✓ Applied ${appliedCount} change${appliedCount === 1 ? '' : 's'}${failedNote}.`);
    banner.replaceChildren(text);
    banner.style.display = 'flex';
    if (!backupId || !onUndo) return;
    const undoBtn = _button('scp-prop-btn scp-prop-btn-undo', undoLabel, async () => {
        undoBtn.disabled = true;
        undoBtn.textContent = 'Undoing…';
        if (await onUndo(backupId)) {
            text.textContent = '↺ Changes undone and previous state restored.';
            undoBtn.remove();
        } else {
            undoBtn.disabled = false;
            undoBtn.textContent = 'Undo failed — retry';
        }
    });
    banner.appendChild(undoBtn);
}

/**
 * Render a grouped, filterable, checkbox-selectable Proposal Card with lazy edit drawers,
 * Diff Modal hooks, partial-failure retention, and 1-click Undo.
 *
 * @param {object} opts
 * @param {string} opts.cardClass       Extra CSS class (e.g. 'scp-lb-proposal-card')
 * @param {string} opts.msgId           Parent message ID for data-for attribute
 * @param {string} opts.iconHtml        Header icon HTML
 * @param {string} opts.title           Card title (e.g. 'Lorebook Changes')
 * @param {HTMLElement|null} [opts.headerExtraEl] Optional element rendered in header (e.g. book picker)
 * @param {string|null} [opts.warningText] Optional warning banner text
 * @param {Array<object>} opts.items    Items to render. Each item:
 *   {
 *     id: string,
 *     action: string,          // e.g. 'add' | 'edit' | 'delete' | 'set' | 'patch' | 'rename' | 'create'
 *     actionLabel?: string,    // badge text (defaults to action.toUpperCase())
 *     title: string,           // primary item title
 *     subtitle?: string,       // optional meta (e.g. UID, keys, target field)
 *     preview?: string,        // short summary/preview text
 *     selected?: boolean,      // default true
 *     hasDiff?: boolean,       // show Diff button
 *     data?: any,              // domain payload
 *   }
 * @param {(item: object) => void} [opts.onDiff]           Open diff modal for an item
 * @param {(item: object, container: HTMLElement) => void} [opts.renderEditPanel] Lazy edit panel builder
 * @param {(selectedItems: Array<object>) => Promise<{
 *   applied: Array<{ item: object, summary: string }>,
 *   failed: Array<{ item: object, error: string }>,
 *   backupId?: string | null,
 *   historyLines?: string[],
 * }>} opts.onApply
 * @param {(backupId: string) => Promise<boolean>} [opts.onUndo]
 * @param {() => void} [opts.onDismiss]
 * @returns {HTMLElement}
 */
export function createGroupedProposalCard(opts) {
    const {
        cardClass = '', msgId = '', iconHtml = I.edit, title = 'Proposed Changes', headerExtraEl = null, warningText = null,
        onDiff = null, renderEditPanel = null, onApply, onUndo = null, undoLabel = 'Undo', onDismiss = null,
    } = opts;

    let items = (opts.items || []).map((it, idx) => ({
        ...it,
        _key: it.id || `item_${idx}`,
        _selected: it.selected !== false,
        _error: null,
    }));
    const filter = { action: 'all', query: '' };
    let applying = false;

    const card = _el('div', `scp-prop-card ${cardClass}`.trim());
    if (msgId) card.dataset.for = msgId;
    const bodyWrap = _el('div', 'scp-prop-body');
    const { header, summaryBadge, collapseBtn } = _createHeader({ iconHtml, title, headerExtraEl }, bodyWrap);
    const filterBar = _el('div', 'scp-prop-filter-bar');
    const listEl = _el('div', 'scp-prop-list');
    const footer = _el('div', 'scp-prop-footer');
    const resultBanner = _el('div', 'scp-prop-result');
    resultBanner.style.display = 'none';

    const visible = () => items.filter(it => _matchesFilter(it, filter));
    const selectVisible = selected => {
        for (const it of visible()) it._selected = selected;
        renderList();
    };
    const selControls = _el('div', 'scp-prop-sel-controls');
    selControls.append(
        _button('scp-prop-link-btn', 'All', () => selectVisible(true)),
        _button('scp-prop-link-btn', 'None', () => selectVisible(false)),
    );
    const actionBtns = _el('div', 'scp-prop-actions');
    const applyBtn = _button('scp-prop-btn scp-prop-btn-primary', '', applySelected);
    actionBtns.append(_button('scp-prop-btn scp-prop-btn-ghost', 'Dismiss', () => { onDismiss?.(); card.remove(); }), applyBtn);
    footer.append(selControls, actionBtns);

    if (warningText) bodyWrap.appendChild(_el('div', 'scp-prop-warning', warningText));
    bodyWrap.append(filterBar, listEl, footer);
    card.append(header, bodyWrap, resultBanner);

    function updateSummary() {
        const counts = {};
        for (const it of items) counts[_actionOf(it)] = (counts[_actionOf(it)] || 0) + 1;
        const breakdown = Object.entries(counts).map(([action, n]) => `${n} ${action}`).join(', ');
        summaryBadge.textContent = `${items.length} item${items.length === 1 ? '' : 's'}${breakdown ? ` · ${breakdown}` : ''}`;
        const selected = items.filter(it => it._selected).length;
        applyBtn.textContent = `Apply Selected (${selected})`;
        applyBtn.disabled = applying || selected === 0;
        selControls.style.display = items.length > 1 ? 'flex' : 'none';
    }

    function renderList() {
        listEl.innerHTML = '';
        const shown = visible();
        if (!shown.length) listEl.appendChild(_el('div', 'scp-prop-empty', items.length ? 'No items match this filter.' : 'All items processed.'));
        let lastGroup = null;
        for (const it of shown) {
            if (it.group && it.group !== lastGroup) {
                lastGroup = it.group;
                listEl.appendChild(_el('div', 'scp-prop-group-hdr', it.group));
            }
            listEl.appendChild(_createItemRow(it, { onDiff, renderEditPanel, onToggle: updateSummary }));
        }
        updateSummary();
    }

    function render() {
        _renderFilterBar(filterBar, items, filter, renderList);
        renderList();
    }

    async function applySelected() {
        const selected = items.filter(it => it._selected);
        if (applying || !selected.length) return;
        applying = true;
        applyBtn.disabled = true;
        applyBtn.textContent = 'Applying…';
        try {
            const { applied = [], failed = [], backupId = null } = await onApply(selected) || {};
            const appliedKeys = new Set(applied.map(a => a.item?._key));
            const errors = new Map(failed.map(f => [f.item?._key, f.error || 'Failed to apply']));
            // Items that were not selected or that failed stay, so nothing is silently lost.
            items = items.filter(it => !appliedKeys.has(it._key))
                .map(it => errors.has(it._key) ? { ...it, _error: errors.get(it._key), _selected: true } : it);
            if (applied.length) _showResult(resultBanner, { appliedCount: applied.length, failedCount: failed.length, backupId, onUndo, undoLabel });
            if (items.length) render();
        } catch (err) {
            resultBanner.style.display = 'flex';
            resultBanner.replaceChildren(_el('span', 'scp-prop-result-text scp-prop-result-err', `⚠ ${err?.message || String(err)}`));
        } finally {
            applying = false;
            updateSummary();
        }
        if (!items.length) {
            bodyWrap.style.display = 'none';
            collapseBtn.style.display = 'none';
            summaryBadge.textContent = 'Applied';
        }
    }

    render();
    return card;
}
