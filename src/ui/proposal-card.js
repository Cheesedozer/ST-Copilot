// Shared grouped Proposal Card UI component.
// Used by Lorebook, Character Card, and Persona proposals so large batches (30+ items)
// stay fast, filterable, reviewable with diffs, and 1-click undoable.

import { I } from '../constants.js';
import { escHtml } from '../utils/util-dom.js';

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
        cardClass = '',
        msgId = '',
        iconHtml = I.edit,
        title = 'Proposed Changes',
        headerExtraEl = null,
        warningText = null,
        items: initialItems = [],
        onDiff = null,
        renderEditPanel = null,
        onApply,
        onUndo = null,
        undoLabel = 'Undo',
        onDismiss = null,
    } = opts;

    let activeItems = initialItems.map((it, idx) => ({
        ...it,
        _key: it.id || `item_${idx}`,
        _selected: it.selected !== false,
        _error: null,
    }));

    let activeFilter = 'all';
    let searchQuery = '';
    let collapsed = false;
    let applying = false;

    const card = document.createElement('div');
    card.className = `scp-prop-card ${cardClass}`.trim();
    if (msgId) card.dataset.for = msgId;

    // ── Header ──
    const header = document.createElement('div');
    header.className = 'scp-prop-header';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'scp-prop-title-wrap';
    titleWrap.innerHTML = `<span class="scp-prop-icon">${iconHtml}</span><span class="scp-prop-title">${escHtml(title)}</span>`;

    const summaryBadge = document.createElement('span');
    summaryBadge.className = 'scp-prop-summary';
    titleWrap.appendChild(summaryBadge);

    const collapseBtn = document.createElement('button');
    collapseBtn.className = 'scp-prop-icon-btn';
    collapseBtn.title = 'Collapse / Expand';
    collapseBtn.textContent = '▾';

    header.append(titleWrap);
    if (headerExtraEl) {
        const extraWrap = document.createElement('div');
        extraWrap.className = 'scp-prop-header-extra';
        extraWrap.appendChild(headerExtraEl);
        header.appendChild(extraWrap);
    }
    header.appendChild(collapseBtn);
    card.appendChild(header);

    const bodyWrap = document.createElement('div');
    bodyWrap.className = 'scp-prop-body';
    card.appendChild(bodyWrap);

    if (warningText) {
        const warn = document.createElement('div');
        warn.className = 'scp-prop-warning';
        warn.textContent = warningText;
        bodyWrap.appendChild(warn);
    }

    // ── Filter bar (auto-shown for >= 6 items) ──
    const filterBar = document.createElement('div');
    filterBar.className = 'scp-prop-filter-bar';
    bodyWrap.appendChild(filterBar);

    // ── Items container ──
    const listEl = document.createElement('div');
    listEl.className = 'scp-prop-list';
    bodyWrap.appendChild(listEl);

    // ── Footer ──
    const footer = document.createElement('div');
    footer.className = 'scp-prop-footer';

    const selControls = document.createElement('div');
    selControls.className = 'scp-prop-sel-controls';
    const selAllBtn = document.createElement('button');
    selAllBtn.className = 'scp-prop-link-btn';
    selAllBtn.textContent = 'All';
    const selNoneBtn = document.createElement('button');
    selNoneBtn.className = 'scp-prop-link-btn';
    selNoneBtn.textContent = 'None';
    selControls.append(selAllBtn, selNoneBtn);

    const actionBtns = document.createElement('div');
    actionBtns.className = 'scp-prop-actions';

    const dismissBtn = document.createElement('button');
    dismissBtn.className = 'scp-prop-btn scp-prop-btn-ghost';
    dismissBtn.textContent = 'Dismiss';

    const applyBtn = document.createElement('button');
    applyBtn.className = 'scp-prop-btn scp-prop-btn-primary';

    actionBtns.append(dismissBtn, applyBtn);
    footer.append(selControls, actionBtns);
    bodyWrap.appendChild(footer);

    // ── Result / Undo Banner ──
    const resultBanner = document.createElement('div');
    resultBanner.className = 'scp-prop-result';
    resultBanner.style.display = 'none';
    card.appendChild(resultBanner);

    const _updateSummary = () => {
        const counts = {};
        for (const it of activeItems) {
            const k = (it.action || 'edit').toLowerCase();
            counts[k] = (counts[k] || 0) + 1;
        }
        const breakdown = Object.entries(counts).map(([k, n]) => `${n} ${k}`).join(', ');
        summaryBadge.textContent = `${activeItems.length} item${activeItems.length === 1 ? '' : 's'}${breakdown ? ` · ${breakdown}` : ''}`;

        const selectedCount = activeItems.filter(it => it._selected).length;
        applyBtn.textContent = `Apply Selected (${selectedCount})`;
        applyBtn.disabled = applying || selectedCount === 0;
        selControls.style.display = activeItems.length > 1 ? 'flex' : 'none';
    };

    const _renderFilterBar = () => {
        if (activeItems.length < 6) {
            filterBar.style.display = 'none';
            return;
        }
        filterBar.style.display = 'flex';
        filterBar.innerHTML = '';

        const actions = ['all', ...new Set(activeItems.map(it => (it.action || 'edit').toLowerCase()))];
        const pillsWrap = document.createElement('div');
        pillsWrap.className = 'scp-prop-pills';
        for (const act of actions) {
            const pill = document.createElement('button');
            pill.className = `scp-prop-pill${activeFilter === act ? ' active' : ''}`;
            const cnt = act === 'all' ? activeItems.length : activeItems.filter(i => (i.action || 'edit').toLowerCase() === act).length;
            pill.textContent = `${act === 'all' ? 'All' : act.toUpperCase()} (${cnt})`;
            pill.addEventListener('click', () => {
                activeFilter = act;
                _renderFilterBar();
                _renderList();
            });
            pillsWrap.appendChild(pill);
        }

        const searchInp = document.createElement('input');
        searchInp.type = 'text';
        searchInp.className = 'scp-prop-search';
        searchInp.placeholder = 'Filter items…';
        searchInp.value = searchQuery;
        searchInp.addEventListener('input', () => {
            searchQuery = searchInp.value;
            _renderList();
        });

        filterBar.append(pillsWrap, searchInp);
    };

    const _getVisibleItems = () => {
        const lq = searchQuery.trim().toLowerCase();
        return activeItems.filter(it => {
            if (activeFilter !== 'all' && (it.action || 'edit').toLowerCase() !== activeFilter) return false;
            if (lq) {
                const hay = `${it.group || ''} ${it.title || ''} ${it.subtitle || ''} ${it.preview || ''}`.toLowerCase();
                if (!hay.includes(lq)) return false;
            }
            return true;
        });
    };

    const _renderList = () => {
        listEl.innerHTML = '';
        const visible = _getVisibleItems();
        if (!visible.length) {
            const empty = document.createElement('div');
            empty.className = 'scp-prop-empty';
            empty.textContent = activeItems.length ? 'No items match this filter.' : 'All items processed.';
            listEl.appendChild(empty);
            _updateSummary();
            return;
        }

        const frag = document.createDocumentFragment();
        let lastGroup = null;
        for (const it of visible) {
            if (it.group && it.group !== lastGroup) {
                lastGroup = it.group;
                const grpEl = document.createElement('div');
                grpEl.className = 'scp-prop-group-hdr';
                grpEl.textContent = it.group;
                frag.appendChild(grpEl);
            }
            const row = document.createElement('div');
            const actCls = (it.action || 'edit').toLowerCase().replace(/[^a-z0-9_-]/g, '');
            row.className = `scp-prop-item${it._error ? ' scp-prop-item-error' : ''}`;

            const top = document.createElement('div');
            top.className = 'scp-prop-item-top';

            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.className = 'scp-prop-cb';
            cb.checked = it._selected;
            cb.addEventListener('change', () => {
                it._selected = cb.checked;
                _updateSummary();
            });

            const badge = document.createElement('span');
            badge.className = `scp-prop-badge scp-prop-badge-${actCls}`;
            badge.textContent = it.actionLabel || (it.action || 'edit').toUpperCase();

            const info = document.createElement('div');
            info.className = 'scp-prop-item-info';
            const tEl = document.createElement('div');
            tEl.className = 'scp-prop-item-title';
            tEl.textContent = it.title || '';
            info.appendChild(tEl);
            if (it.subtitle) {
                const subEl = document.createElement('div');
                subEl.className = 'scp-prop-item-sub';
                subEl.textContent = it.subtitle;
                info.appendChild(subEl);
            }

            const itemBtns = document.createElement('div');
            itemBtns.className = 'scp-prop-item-btns';

            if (onDiff && it.hasDiff !== false) {
                const diffBtn = document.createElement('button');
                diffBtn.className = 'scp-prop-mini-btn';
                diffBtn.textContent = 'Diff';
                diffBtn.title = 'Compare before & after';
                diffBtn.addEventListener('click', e => { e.stopPropagation(); onDiff(it); });
                itemBtns.appendChild(diffBtn);
            }

            let editDrawer = null;
            if (renderEditPanel) {
                const editBtn = document.createElement('button');
                editBtn.className = 'scp-prop-mini-btn';
                editBtn.textContent = 'Edit';
                editBtn.title = 'Modify before applying';
                editBtn.addEventListener('click', e => {
                    e.stopPropagation();
                    if (!editDrawer) {
                        editDrawer = document.createElement('div');
                        editDrawer.className = 'scp-prop-edit-drawer';
                        renderEditPanel(it, editDrawer);
                        row.appendChild(editDrawer);
                        editBtn.classList.add('active');
                    } else {
                        const hidden = editDrawer.style.display === 'none';
                        editDrawer.style.display = hidden ? '' : 'none';
                        editBtn.classList.toggle('active', hidden);
                    }
                });
                itemBtns.appendChild(editBtn);
            }

            top.append(cb, badge, info, itemBtns);
            row.appendChild(top);

            if (it.preview) {
                const prev = document.createElement('div');
                prev.className = 'scp-prop-item-preview';
                prev.textContent = it.preview;
                row.appendChild(prev);
            }

            if (it._error) {
                const errEl = document.createElement('div');
                errEl.className = 'scp-prop-item-err-msg';
                errEl.textContent = `⚠ ${it._error}`;
                row.appendChild(errEl);
            }

            frag.appendChild(row);
        }
        listEl.appendChild(frag);
        _updateSummary();
    };

    collapseBtn.addEventListener('click', () => {
        collapsed = !collapsed;
        bodyWrap.style.display = collapsed ? 'none' : '';
        collapseBtn.textContent = collapsed ? '▸' : '▾';
    });

    selAllBtn.addEventListener('click', () => {
        for (const it of _getVisibleItems()) it._selected = true;
        _renderList();
    });
    selNoneBtn.addEventListener('click', () => {
        for (const it of _getVisibleItems()) it._selected = false;
        _renderList();
    });

    dismissBtn.addEventListener('click', () => {
        if (onDismiss) onDismiss();
        card.remove();
    });

    applyBtn.addEventListener('click', async () => {
        if (applying) return;
        const selected = activeItems.filter(it => it._selected);
        if (!selected.length) return;
        applying = true;
        applyBtn.disabled = true;
        applyBtn.textContent = 'Applying…';

        try {
            const res = await onApply(selected);
            const appliedList = Array.isArray(res?.applied) ? res.applied : [];
            const failedList = Array.isArray(res?.failed) ? res.failed : [];
            const backupId = res?.backupId || null;

            const appliedKeys = new Set(appliedList.map(a => a.item?._key));
            const failedMap = new Map(failedList.map(f => [f.item?._key, f.error || 'Failed to apply']));

            // Retain unselected items AND failed items (with error banners) so nothing is silently lost.
            activeItems = activeItems
                .filter(it => !appliedKeys.has(it._key))
                .map(it => failedMap.has(it._key) ? { ...it, _error: failedMap.get(it._key), _selected: true } : it);

            // Show result + 1-click Undo banner when anything was applied
            if (appliedList.length > 0) {
                resultBanner.style.display = 'flex';
                resultBanner.innerHTML = '';
                const msgSpan = document.createElement('span');
                msgSpan.className = 'scp-prop-result-text';
                msgSpan.textContent = `✓ Applied ${appliedList.length} change${appliedList.length === 1 ? '' : 's'}${failedList.length ? ` (${failedList.length} failed — kept below)` : ''}.`;
                resultBanner.appendChild(msgSpan);

                if (backupId && onUndo) {
                    const undoBtn = document.createElement('button');
                    undoBtn.className = 'scp-prop-btn scp-prop-btn-undo';
                    undoBtn.textContent = undoLabel;
                    undoBtn.addEventListener('click', async () => {
                        undoBtn.disabled = true;
                        undoBtn.textContent = 'Undoing…';
                        const ok = await onUndo(backupId);
                        if (ok) {
                            msgSpan.textContent = '↺ Changes undone and previous state restored.';
                            undoBtn.remove();
                        } else {
                            undoBtn.disabled = false;
                            undoBtn.textContent = 'Undo failed — retry';
                        }
                    });
                    resultBanner.appendChild(undoBtn);
                }
            }

            if (activeItems.length === 0) {
                bodyWrap.style.display = 'none';
                collapseBtn.style.display = 'none';
                summaryBadge.textContent = 'Applied';
            } else {
                _renderFilterBar();
                _renderList();
            }
        } catch (err) {
            resultBanner.style.display = 'flex';
            resultBanner.innerHTML = `<span class="scp-prop-result-text scp-prop-result-err">⚠ ${escHtml(err?.message || String(err))}</span>`;
        } finally {
            applying = false;
            _updateSummary();
        }
    });

    _renderFilterBar();
    _renderList();
    return card;
}
