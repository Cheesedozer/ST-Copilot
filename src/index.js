import { attachWindowListeners } from './ui/window-controls.js';
import { refreshSessionDropdown } from './ui/session-dropdown.js';
import { EXT_DISPLAY, I, WIN_ID, ICON_ID } from './constants.js';
import { state } from './state.js';
import {
    getSettings,
    getActiveSession,
    relinkRenamedChat,
} from './session.js';
import { _dbgSetupGlobalErrorHandlers, _dbgSnapshotSettings } from './utils/util-debug.js';
import { initHostModules } from './core/st-bridge.js';
import { removeJunkPersona } from './features/persona-engine.js';
import { setupExternalWIChangeListener } from './features/feature-lorebook-engine.js';

import { restoreWindowState, syncDockedLayout, toggleVisibility, updateIconVisibility, setupGhostHotkey, setupHotkey, bringWindowToFront } from './ui/ui-window.js';
import { setupSettingsPanelListeners, setupSettingsHandlers, updateSettingsUI, updateProfilesList, updateSPConnProfileList, _takeProfileSnapshot } from './ui/ui-settings.js';
import { setupLorebookManagerListeners } from './features/feature-lorebook-ui.js';
import { setupCharacterManagerListeners } from './features/feature-character-manager-ui.js';
import { updateMemoryDot } from './features/feature-memory.js';
import { setupChatPickerListeners, onChatChanged, updateDepthSlidersMax, renderSession, setupSearchHotkey, setupMessagesScrollTracking } from './ui/ui-chat.js';
import { checkChangelogAutoShow, setupChangelogListeners } from './ui/ui-widgets.js';
import { setupComposerListeners, renderContextPills } from './ui/ui-composer.js';
import { registerPersonaPromptBuilder } from './llm/prompt-builder.js';
import { buildPersonaAIInstructions } from './features/persona-engine.js';

import { __extPath, loadManifestVersion } from './version.js';
registerPersonaPromptBuilder(buildPersonaAIInstructions);

async function injectUI() {
    const ctx = SillyTavern.getContext();
    const parseTemplate = (html) => {
        if (!html) return '';
        return html.replace(/\$\{I\.([a-zA-Z0-9_]+)\}/g, (_, iconName) => I[iconName] || '');
    };
    const loadAndInject = async (templateName) => {
        const html = await ctx.renderExtensionTemplateAsync(__extPath, templateName);
        if (html) {
            const wrapper = document.createElement('div');
            wrapper.innerHTML = parseTemplate(html);
            while (wrapper.firstChild) document.body.appendChild(wrapper.firstChild);
        } else {
            console.error(`[${EXT_DISPLAY}] Couldn't load HTML: ${templateName}.html`);
        }
    };
    const templates = ['window', 'lorebook_manager', 'character_manager', 'settings_overlay', 'chat_picker'];
    await Promise.all(templates.map(loadAndInject));

    const iconEl = document.getElementById(ICON_ID);
    if (iconEl && iconEl.parentElement !== document.body) {
        document.body.appendChild(iconEl);
    }
}

function addWandButton() {
    const menu = document.getElementById('extensionsMenu');
    if (!menu || document.getElementById('scp-wand-btn')) return;
    const btn = document.createElement('div');
    btn.id = 'scp-wand-btn';
    btn.classList.add('list-group-item', 'flex-container', 'flexGap5');
    btn.innerHTML = `<div class="fa-solid fa-robot extensionsMenuExtensionButton"></div><span>${EXT_DISPLAY}</span>`;
    btn.style.display = getSettings().enabled ? '' : 'none';
    btn.addEventListener('click', () => toggleVisibility());
    menu.appendChild(btn);
}

async function init() {
    _dbgSetupGlobalErrorHandlers();
    
    await initHostModules();
    
    await loadManifestVersion();
    
    getSettings();
    removeJunkPersona();
    _dbgSnapshotSettings(getSettings());
    await injectUI();
    
    const ctx = SillyTavern.getContext();
    const container = document.getElementById('extensions_settings') || document.getElementById('extensions_settings2');
    if (container) {
        try {
            const html = await ctx.renderExtensionTemplateAsync(__extPath, 'settings');
            if (html) container.insertAdjacentHTML('beforeend', html);
        } catch (e) {}
    }
    
    restoreWindowState(document.getElementById(WIN_ID), document.getElementById(ICON_ID)); 
    attachWindowListeners(); 
    setupComposerListeners();
    setupSettingsHandlers(); 
    updateSettingsUI(); 
    setupSettingsPanelListeners(); 
    setupLorebookManagerListeners(); 
    setupCharacterManagerListeners();
    setupExternalWIChangeListener();
    setupChatPickerListeners(); 
    setupChangelogListeners();
    setupSearchHotkey();
    setupGhostHotkey();
    setupHotkey();
    setupMessagesScrollTracking();
    
    const s = getSettings();
    const windowEl = document.getElementById(WIN_ID);
    
    if (s.windowVisible && !s.minimized && windowEl) {
        windowEl.style.display = 'flex';
        state.copilotActive = true;
    } else if (windowEl) {
        windowEl.style.display = 'none';
        state.copilotActive = false;
    }
    
    updateIconVisibility(document.getElementById(ICON_ID));
    syncDockedLayout();
    bringWindowToFront();
    
    await onChatChanged();
    refreshSessionDropdown();
    renderContextPills();
    
    const es = ctx.eventSource;
    const et = ctx.event_types || {};

    if (es) {
        const showCurrentChat = async () => {
            await onChatChanged();
            refreshSessionDropdown();
            // Hosts also send this for the chat that is already open. A reply being written keeps its place.
            if (!state.generating) renderSession(getActiveSession(false));
            renderContextPills();
        };
        es.on(et.CHAT_CHANGED || 'chat_changed', showCurrentChat);
        es.on(et.CHAT_RENAMED || 'chat_renamed', async event => {
            if (await relinkRenamedChat(event)) await showCurrentChat();
        });
        es.on(et.APP_READY || 'app_ready', () => {
            updateProfilesList();
            updateSPConnProfileList();
            addWandButton();
        });

        const cmEvents = [
            et.CONNECTION_PROFILE_CREATED || 'connection_profile_created',
            et.CONNECTION_PROFILE_UPDATED || 'connection_profile_updated',
            et.CONNECTION_PROFILE_DELETED || 'connection_profile_deleted',
            et.CONNECTION_PROFILE_LOADED || 'connection_profile_loaded'
        ];
        cmEvents.forEach(evt => {
            es.on(evt, () => {
                updateProfilesList();
                updateSPConnProfileList();
            });
        });
        
        const dynEvents =[
            et.MESSAGE_RECEIVED || 'message_received',
            et.MESSAGE_SENT || 'message_sent',
            et.MESSAGE_DELETED || 'message_deleted',
            et.MESSAGE_UPDATED || 'message_updated',
            et.MESSAGE_SWIPED || 'message_swiped'
        ];
        
        dynEvents.forEach(e => { 
            if (e) es.on(e, updateDepthSlidersMax); 
        });
    }
    
    addWandButton();
    import('./features/feature-message-actions.js').then(m => m.initChatMessageActions()).catch(console.error);
    checkChangelogAutoShow();
    _takeProfileSnapshot();
    updateMemoryDot();

    window.addEventListener('message', e => {
        if (!e.data || typeof e.data !== 'object') return;
        if (e.data.type === 'scp-iframe-h') {
            document.querySelectorAll('.scp-html-block-iframe').forEach(f => {
                try { if (f.contentWindow === e.source) f.style.height = `${Math.max(40, Math.min(1200, e.data.h + 16))}px`; } catch(_) {}
            });
        } else if (e.data.type === 'scp-iframe-bg') {
            document.querySelectorAll('.scp-html-block-iframe').forEach(f => {
                try { if (f.contentWindow === e.source) f.style.background = e.data.hasBg ? 'transparent' : '#ffffff'; } catch(_) {}
            });
        } else if (e.data.type === 'scp-iframe-err') {
            document.querySelectorAll('.scp-html-block-iframe').forEach(f => {
                try {
                    if (f.contentWindow === e.source) {
                        const errEl = f.closest('.scp-html-block')?.querySelector('.scp-html-block-error');
                        if (errEl) { errEl.textContent = `⚠ ${e.data.msg}`; errEl.style.display = ''; }
                    }
                } catch(_) {}
            });
        }
    });

    const preventSpinBug = e => { if (e.target && e.target.tagName === 'INPUT' && e.target.type === 'number') e.stopPropagation(); };
    [
        windowEl, 
        document.getElementById('scp-settings-overlay'), 
        document.getElementById('scp-lb-overlay'), 
        document.getElementById('scp-char-overlay'),
        document.getElementById('scp-picker-overlay')
    ].filter(Boolean).forEach(el => {
        el.addEventListener('mousedown', preventSpinBug);
        el.addEventListener('pointerdown', preventSpinBug);
    });

    console.log(`[${EXT_DISPLAY}] Initialized.`);
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    setTimeout(init, 0);
}