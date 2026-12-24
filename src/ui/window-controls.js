import { WIN_ID, ICON_ID, ICON_STORAGE_KEY, MODAL_ID } from '../constants.js';
import { makeDraggable, makeResizable, syncDockedLayout, toggleWindowMode, minimize, hideWindow, makeIconDraggable, toggleGhostMode } from './ui-window.js';
import { state } from '../state.js';
import { getSettings, getCurrentSession, truncateAfter, saveSettings, getEffectiveSettings, expandMacros, getActiveSession } from '../session.js';
import { openSettingsPanel, syncOverlayUI } from './ui-settings.js';
import { closeSessionPanel, bindSessionControls } from './session-dropdown.js';
import { removeMsgElAfter, closeSearch, openSearch, openChatPicker, navigateSearch, toggleSearchWholeWord, performSearch, setupDepthClickEdit } from './ui-chat.js';
import { runGenerate } from '../llm/tool-loop.js';
import { openLorebookManager } from '../features/feature-lorebook-ui.js';
import { openCharacterManager } from '../features/feature-character-manager-ui.js';
import { openFavoritesPanel, closeFavoritesPanel, renderQuickPromptsBar, openInspector, _lastInspectorMessages } from './ui-widgets.js';
import { _setupAttachButton, _processAttachmentsBeforeSend, _renderAttachmentPreviews } from '../features/feature-attachments.js';
import { autoResize, copyText } from '../utils/util-dom.js';
import { updateMsgCount } from './token-meter.js';
import { isAutocompleteOpen, renderContextPills } from './ui-composer.js';
import { formatPayloadAsText } from '../llm/prompt-builder.js';

function bindWindowControls() {
    const windowEl = document.getElementById(WIN_ID);
    const iconEl = document.getElementById(ICON_ID);

    if (windowEl) {
        makeDraggable(document.getElementById('scp-drag-handle'), windowEl);
        makeResizable(windowEl);
    }
    
    document.addEventListener('pointerdown', e => {
        const win = document.getElementById(WIN_ID);
        if (!win || win.style.display === 'none') {
            state.copilotActive = false;
            return;
        }
        const clickedInside = win.contains(e.target) || 
                              e.target.closest('.scp-dialog-overlay') ||
                              document.getElementById('scp-settings-overlay')?.contains(e.target) ||
                              document.getElementById('scp-lb-overlay')?.contains(e.target) ||
                              document.getElementById('scp-char-overlay')?.contains(e.target) ||
                              document.getElementById('scp-picker-overlay')?.contains(e.target) ||
                              document.getElementById('scp-diff-modal')?.contains(e.target);
        state.copilotActive = !!clickedInside;
    }, true);

    window.addEventListener('resize', () => {
        if (windowEl && windowEl.style.display !== 'none') {
            if (windowEl.classList.contains('scp-window--docked')) {
                const w = Math.max(340, Math.min(720, parseInt(getSettings().dockedWidth || 420, 10) || 420));
                windowEl.style.width = `${Math.min(w, window.innerWidth)}px`;
                syncDockedLayout();
            } else {
                try {
                    const saved = localStorage.getItem('scp-win-pos');
                    if (saved) {
                        const { x, y } = JSON.parse(saved);
                        if (x != null) {
                            const r = windowEl.getBoundingClientRect();
                            const maxLeft = Math.max(0, window.innerWidth - r.width);
                            const maxTop = Math.max(0, window.innerHeight - r.height);
                            windowEl.style.left = `${Math.max(0, Math.min(x, maxLeft))}px`;
                            windowEl.style.top = `${Math.max(0, Math.min(y, maxTop))}px`;
                        }
                    }
                } catch (e) {}
            }
        }
        if (iconEl && iconEl.style.display !== 'none') {
            const vw = window.innerWidth;
            const vh = window.innerHeight;
            const iconSize = 46;
            const savedIconPos = localStorage.getItem(ICON_STORAGE_KEY);
            if (savedIconPos) {
                try {
                    const pos = JSON.parse(savedIconPos);
                    const left = parseFloat(pos.left);
                    const top = parseFloat(pos.top);
                    if (!isNaN(left) && !isNaN(top)) {
                        let newLeft = Math.max(0, Math.min(left, vw - iconSize));
                        let newTop = Math.max(0, Math.min(top, vh - iconSize));
                        iconEl.style.left = `${newLeft}px`;
                        iconEl.style.top = `${newTop}px`;
                    }
                } catch (e) {}
            }
        }
    });

    document.getElementById('scp-dock-mode-btn')?.addEventListener('click', () => {
        toggleWindowMode();
    });
    document.getElementById('scp-min-btn')?.addEventListener('click', () => minimize());
    document.getElementById('scp-close-btn')?.addEventListener('click', () => hideWindow());
    document.getElementById('scp-ext-settings-btn')?.addEventListener('click', () => openSettingsPanel());
    if (iconEl) makeIconDraggable(iconEl);

    document.getElementById('scp-ghost-btn')?.addEventListener('click', () => toggleGhostMode());
}

function closeDropdownsOnOutsideClick() {
    document.addEventListener('click', e => {
        const dd = document.getElementById('scp-sess-dropdown');
        if (dd && !dd.contains(e.target)) {
            closeSessionPanel();
        }
        const menuDd = document.getElementById('scp-menu-dropdown');
        if (menuDd && !menuDd.contains(e.target)) {
            document.getElementById('scp-menu-panel')?.classList.remove('open');
            document.getElementById('scp-menu-trigger')?.classList.remove('active');
        }
        if (!e.target.closest('.scp-lb-proposal-world-dd')) {
            document.querySelectorAll('.scp-lb-proposal-world-panel.open').forEach(p => {
                p.classList.remove('open'); p.previousElementSibling?.classList.remove('open');
            });
        }
    });
}

function bindToolbar() {
    document.getElementById('scp-regen-btn')?.addEventListener('click', () => {
        const sess = getCurrentSession();
        if (!sess.messages.length || state.generating) return;
        let lastUserIdx = -1;
        for (let i = sess.messages.length - 1; i >= 0; i--) { if (sess.messages[i].role === 'user') { lastUserIdx = i; break; } }
        if (lastUserIdx === -1) return;
        const userMsg = sess.messages[lastUserIdx];
        truncateAfter(sess, userMsg.id);
        removeMsgElAfter(userMsg.id);
        runGenerate(sess, userMsg.content, false);
    });

    document.getElementById('scp-menu-trigger')?.addEventListener('click', e => {
        e.stopPropagation();
        const panel = document.getElementById('scp-menu-panel');
        const trigger = document.getElementById('scp-menu-trigger');
        const isOpen = panel.classList.contains('open');
        panel.classList.toggle('open', !isOpen);
        trigger.classList.toggle('active', !isOpen);
    });
    document.getElementById('scp-menu-lb-item')?.addEventListener('click', () => {
        document.getElementById('scp-menu-panel')?.classList.remove('open');
        document.getElementById('scp-menu-trigger')?.classList.remove('active');
        openLorebookManager();
    });
    document.getElementById('scp-menu-char-item')?.addEventListener('click', () => {
        document.getElementById('scp-menu-panel')?.classList.remove('open');
        document.getElementById('scp-menu-trigger')?.classList.remove('active');
        openCharacterManager();
    });

    document.getElementById('scp-search-btn')?.addEventListener('click', () => { state.searchOpen ? closeSearch() : openSearch(); });
    document.getElementById('scp-pick-btn')?.addEventListener('click', () => openChatPicker());

    document.getElementById('scp-fav-btn')?.addEventListener('click', () => {
        const panel = document.getElementById('scp-fav-panel');
        if (panel?.style.display === 'none' || !panel?.style.display) openFavoritesPanel();
        else closeFavoritesPanel();
    });
    document.getElementById('scp-fav-close')?.addEventListener('click', () => closeFavoritesPanel());

    document.getElementById('scp-qp-toggle-btn')?.addEventListener('click', () => {
        const s = getSettings(); s.quickPromptsVisible = !s.quickPromptsVisible; saveSettings();
        renderQuickPromptsBar();
    });

    document.getElementById('scp-inspect-btn')?.addEventListener('click', () => openInspector());

    const qpBar = document.getElementById('scp-qp-bar');
    if (qpBar) {
        qpBar.addEventListener('wheel', e => {
            if (Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
            e.preventDefault();
            const delta = e.deltaMode === 1 ? e.deltaY * 20 : e.deltaMode === 2 ? e.deltaY * 200 : e.deltaY;
            qpBar.scrollLeft += delta;
        }, { passive: false });
    }
}

function bindSearch() {
    document.getElementById('scp-search-close')?.addEventListener('click', () => closeSearch());
    document.getElementById('scp-search-prev')?.addEventListener('click', () => navigateSearch(-1));
    document.getElementById('scp-search-next')?.addEventListener('click', () => navigateSearch(1));
    document.getElementById('scp-search-word')?.addEventListener('click', () => toggleSearchWholeWord());

    const searchInputEl = document.getElementById('scp-search-input');
    if (searchInputEl) {
        searchInputEl.addEventListener('input', () => {
            state.searchQuery = searchInputEl.value;
            clearTimeout(state.searchDebounceId);
            state.searchDebounceId = setTimeout(performSearch, 220);
        });
        searchInputEl.addEventListener('keydown', e => {
            if (e.key === 'Enter') { e.preventDefault(); navigateSearch(e.shiftKey ? -1 : 1); }
            if (e.key === 'Escape') { e.stopPropagation(); closeSearch(); }
        });
    }
}

function bindComposer() {
    _setupAttachButton();

    document.getElementById('scp-stop-btn')?.addEventListener('click', () => {
        state.abortController?.abort();
        const { stopGeneration } = SillyTavern.getContext();
        if (typeof stopGeneration === 'function') stopGeneration();
    });

    const inputEl = document.getElementById('scp-input');
    if (inputEl) {
        inputEl.addEventListener('input', () => { 
            autoResize(inputEl); 
            updateMsgCount(getCurrentSession());
        });
        inputEl.addEventListener('keydown', e => { 
            if (isAutocompleteOpen()) return;
            if (e.key === 'Enter' && !e.shiftKey) { 
                const isMobile = window.innerWidth <= 900 || ('ontouchstart' in window);
                if (!isMobile) {
                    e.preventDefault(); 
                    document.getElementById('scp-send-btn')?.click(); 
                }
            } 
        });
    }
    document.getElementById('scp-send-btn')?.addEventListener('click', async () => {
        const rawText = inputEl?.value.trim();
        if (!rawText && !state.pendingAttachments.length || state.generating) return;
        
        const _s = getEffectiveSettings();
        const text = _s.autoExpandMacros ? expandMacros(rawText || '') : (rawText || '');
        if (inputEl) { inputEl.value = ''; autoResize(inputEl); }
        
        const processedAtts = await _processAttachmentsBeforeSend(state.pendingAttachments, false);
        state.pendingAttachments = [];
        _renderAttachmentPreviews();
        runGenerate(getCurrentSession(), text, true, processedAtts).catch(console.error);
    });
}

function bindInspector() {
    const modalEl = document.getElementById(MODAL_ID);

    document.getElementById('scp-modal-close')?.addEventListener('click', () => { if (modalEl) modalEl.style.display = 'none'; });
    let _modalMouseDown = null;
    modalEl?.addEventListener('mousedown', e => { _modalMouseDown = e.target; });
    modalEl?.addEventListener('click', e => { if (e.target === modalEl && _modalMouseDown === modalEl) modalEl.style.display = 'none'; });
    
    const diffModal = document.getElementById('scp-diff-modal');
    document.getElementById('scp-diff-close')?.addEventListener('click', () => { if (diffModal) diffModal.style.display = 'none'; });
    let _diffMouseDown = null;
    diffModal?.addEventListener('mousedown', e => { _diffMouseDown = e.target; });
    diffModal?.addEventListener('click', e => { if (e.target === diffModal && _diffMouseDown === diffModal) diffModal.style.display = 'none'; });

    document.querySelectorAll('.scp-modal-tab').forEach(tab => {
        tab.addEventListener('click', () => {
            document.querySelectorAll('.scp-modal-tab').forEach(t => t.classList.remove('active'));
            tab.classList.add('active');
            
            const isFormatted = tab.dataset.tab === 'formatted';
            const isJson = tab.dataset.tab === 'json';
            
            const fmtEl = document.getElementById('scp-ctx-formatted');
            const jsonEl = document.getElementById('scp-ctx-json');
            
            if (fmtEl) fmtEl.style.display = isFormatted ? '' : 'none';
            if (jsonEl) jsonEl.style.display = isJson ? '' : 'none';
            
            setTimeout(() => {
                const targetEl = isJson ? jsonEl : document.getElementById('scp-ctx-body');
                if (targetEl) {
                    const prevBehavior = targetEl.style.scrollBehavior;
                    targetEl.style.scrollBehavior = 'auto';
                    targetEl.scrollTop = targetEl.scrollHeight;
                    targetEl.style.scrollBehavior = prevBehavior;
                }
            }, 0);
        });
    });
    
    document.getElementById('scp-ctx-copy-btn')?.addEventListener('click', () => {
        const activeTab = document.querySelector('.scp-modal-tab.active');
        if (activeTab?.dataset.tab === 'json') {
            copyText(document.getElementById('scp-ctx-json')?.textContent || '');
        } else {
            copyText(formatPayloadAsText(_lastInspectorMessages || []));
        }
    });
}

function bindDepthAndEffort() {
    const depthSlider = document.getElementById('scp-depth-slider');
    if (depthSlider) {
        depthSlider.value = getSettings().contextDepth;
        const dv = document.getElementById('scp-depth-val');
        if(dv) dv.textContent = depthSlider.value;
        
        depthSlider.addEventListener('input', () => {
            const dv = document.getElementById('scp-depth-val');
            if(dv) dv.textContent = depthSlider.value;
        });
        
        depthSlider.addEventListener('change', () => {
            const val = parseInt(depthSlider.value);
            getSettings().contextDepth = val; 
            saveSettings();
            syncOverlayUI('contextDepth', val);
            renderContextPills();
            updateMsgCount(getActiveSession(false));
        });
    }
    const effortQuick = document.getElementById('scp-reasoning-effort-quick');
    if (effortQuick) {
        effortQuick.value = getSettings().reasoningEffort || 'follow_st';
        effortQuick.addEventListener('change', () => {
            const val = effortQuick.value || 'follow_st';
            getSettings().reasoningEffort = val;
            saveSettings();
            syncOverlayUI('reasoningEffort', val);
            renderContextPills();
            const stSel = document.getElementById('scp-reasoning-effort');
            if (stSel) stSel.value = val;
        });
    }
    setupDepthClickEdit();
}

export function attachWindowListeners() {
    bindWindowControls();
    bindSessionControls();
    closeDropdownsOnOutsideClick();
    bindToolbar();
    bindSearch();
    bindComposer();
    bindInspector();
    bindDepthAndEffort();
}
