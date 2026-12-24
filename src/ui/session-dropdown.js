import { isActiveSessionPinned, getChatBucket, getActiveSession, listCentralSessions, saveSessionsToMetadata, loadAndActivateSession, setActiveSession, getCurrentSession, togglePinActiveSession, showSessionDialog, createSession, deleteCurrentSession, exportCurrentSession, importSession } from '../session.js';
import { escHtml, showCustomDialog } from '../utils/util-dom.js';
import { renderSession } from './ui-chat.js';
import { renderContextPills } from './ui-composer.js';
import { EXT_DISPLAY } from '../constants.js';
import { state } from '../state.js';
import { _dbgAdd } from '../utils/util-debug.js';

let _sessFilter = 'current';

let _sessSearchQuery = '';

export function updatePinButtonUI() {
    const pinned = isActiveSessionPinned();
    const pinBtn = document.getElementById('scp-pin-sess-btn');
    const pinBadge = document.getElementById('scp-sess-trigger-pin');
    if (pinBtn) {
        pinBtn.classList.toggle('active', pinned);
        pinBtn.title = pinned
            ? 'Session is pinned across chats — click to unpin'
            : 'Pin session across chats (keeps this canon session open when you switch characters)';
    }
    if (pinBadge) pinBadge.style.display = pinned ? '' : 'none';
}

export function refreshSessionDropdown() {
    const bucket = getChatBucket();
    const activeSess = getActiveSession(false) || bucket.sessions.find(s => s.id === bucket.activeSessionId);
    const nameEl = document.getElementById('scp-sess-name');
    const listEl = document.getElementById('scp-sess-list');
    if (!nameEl || !listEl) return;

    nameEl.textContent = activeSess?.name || 'No Sessions';
    updatePinButtonUI();

    document.querySelectorAll('#scp-sess-tabs .scp-sess-filter-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.sessFilter === _sessFilter);
    });

    const entries = listCentralSessions({ filter: _sessFilter, query: _sessSearchQuery });
    listEl.innerHTML = '';

    if (!entries.length) {
        const msg = _sessSearchQuery
            ? 'No sessions match that search.'
            : (_sessFilter === 'pinned'
                ? 'No pinned sessions yet — click 📌 to pin a canon session.'
                : 'No sessions — create one below');
        listEl.innerHTML = `<div class="scp-sess-empty-label">${escHtml(msg)}</div>`;
        return;
    }

    for (const meta of entries) {
        const isCurrent = activeSess && meta.id === activeSess.id;
        const item = document.createElement('div');
        item.className = `scp-sess-item${isCurrent ? ' active' : ''}`;
        item.dataset.id = meta.id;

        const mainCol = document.createElement('div');
        mainCol.className = 'scp-sess-item-main';

        const topRow = document.createElement('div');
        topRow.className = 'scp-sess-item-top';

        const dot = document.createElement('span');
        dot.className = 'scp-sess-item-dot';
        const nameSpan = document.createElement('span');
        nameSpan.className = 'scp-sess-item-name';
        nameSpan.textContent = `${meta.isPinned ? '📌 ' : ''}${meta.name || 'Session'}`;
        const count = document.createElement('span');
        count.className = 'scp-sess-item-count';
        count.textContent = meta.messageCount ?? 0;

        topRow.append(dot, nameSpan, count);
        if (meta.isTemporary) {
            const badge = document.createElement('span');
            badge.className = 'scp-sess-tmp-badge';
            badge.title = 'Temporary session — will be deleted on switch';
            badge.textContent = 'tmp';
            topRow.appendChild(badge);
        }
        mainCol.appendChild(topRow);

        const charTags = (meta.links?.characters || []).slice(0, 3).map(c => `🎭 ${String(c).replace(/\.[^/.]+$/, '')}`);
        const bookTags = (meta.links?.lorebooks || []).slice(0, 2).map(b => `📚 ${b}`);
        const allTags = [...charTags, ...bookTags];
        if (allTags.length) {
            const tagsRow = document.createElement('div');
            tagsRow.className = 'scp-sess-item-tags';
            tagsRow.textContent = allTags.join(' · ');
            mainCol.appendChild(tagsRow);
        }

        item.appendChild(mainCol);

        if (isCurrent && activeSess) {
            const tmpBtn = document.createElement('button');
            tmpBtn.className = `scp-sess-tmp-btn${activeSess.isTemporary ? ' active' : ''}`;
            tmpBtn.title = activeSess.isTemporary ? 'Make permanent' : 'Make temporary';
            tmpBtn.innerHTML = '⏱';
            tmpBtn.addEventListener('click', e => {
                e.stopPropagation();
                activeSess.isTemporary = !activeSess.isTemporary;
                saveSessionsToMetadata();
                refreshSessionDropdown();
            });
            item.appendChild(tmpBtn);
        }

        item.addEventListener('click', async () => {
            if (activeSess && activeSess.isTemporary && activeSess.id !== meta.id) {
                const ok = await showCustomDialog({
                    type: 'confirm',
                    title: 'Delete Temporary Session?',
                    message: 'Your current session is temporary. Switching will permanently delete it. Continue?',
                });
                if (!ok) return;
            }

            const loaded = await loadAndActivateSession(meta.id);
            if (!loaded) {
                setActiveSession(meta.id);
            }
            refreshSessionDropdown();
            renderSession(getCurrentSession());
            renderContextPills();
            document.getElementById('scp-sess-panel')?.classList.remove('open');
            document.getElementById('scp-sess-trigger')?.classList.remove('open');
        });
        listEl.appendChild(item);
    }
}

export function closeSessionPanel() {
    document.getElementById('scp-sess-panel')?.classList.remove('open');
    document.getElementById('scp-sess-trigger')?.classList.remove('open');
}

export function bindSessionControls() {
    document.getElementById('scp-pin-sess-btn')?.addEventListener('click', () => {
        const pinned = togglePinActiveSession();
        updatePinButtonUI();
        refreshSessionDropdown();
        toastr.info(
            pinned
                ? 'Session pinned — stays open across character & chat switches.'
                : 'Session unpinned.',
            EXT_DISPLAY,
            { timeOut: 2500 }
        );
    });

    document.querySelectorAll('#scp-sess-tabs .scp-sess-filter-btn').forEach(btn => {
        btn.addEventListener('click', e => {
            e.stopPropagation();
            _sessFilter = btn.dataset.sessFilter || 'current';
            refreshSessionDropdown();
        });
    });

    const sessSearchInp = document.getElementById('scp-sess-search');
    if (sessSearchInp) {
        sessSearchInp.addEventListener('click', e => e.stopPropagation());
        sessSearchInp.addEventListener('input', () => {
            _sessSearchQuery = sessSearchInp.value;
            refreshSessionDropdown();
        });
    }

    // Session dropdown
    document.getElementById('scp-sess-trigger')?.addEventListener('click', e => {
        e.stopPropagation();
        if (state.generating) { toastr.warning('Please wait for generation to finish.', EXT_DISPLAY); return; }
        const panel = document.getElementById('scp-sess-panel'); const trigger = document.getElementById('scp-sess-trigger');
        const isOpen = panel.classList.contains('open');
        panel.classList.toggle('open', !isOpen); trigger.classList.toggle('open', !isOpen);
        if (!isOpen) {
            refreshSessionDropdown();
            setTimeout(() => document.getElementById('scp-sess-search')?.focus(), 40);
        }
    });

    document.getElementById('scp-new-sess-btn')?.addEventListener('click', async () => {
        const bucket = getChatBucket();
        const activeSess = bucket.sessions.find(s => s.id === bucket.activeSessionId);
        if (activeSess && activeSess.isTemporary) {
            const ok = await showCustomDialog({
                type: 'confirm',
                title: 'Delete Temporary Session?',
                message: 'Your current session is temporary. Creating a new one will permanently delete it. Continue?'
            });
            if (!ok) return;
        }

        const defaultName = `Session ${bucket.sessions.length + 1}`;
        const result = await showSessionDialog({ defaultName });
        if (result === null) return;
        
        createSession(result.name.trim() || defaultName, result.isTemporary);
        refreshSessionDropdown(); 
        renderSession(getCurrentSession());
        closeSessionPanel();
    });

    document.getElementById('scp-rename-sess-btn')?.addEventListener('click', async () => {
        const sess = getCurrentSession();
        const oldName = sess.name;
        const newName = await showCustomDialog({ type: 'prompt', title: 'Rename Session', message: 'New session name:', defaultValue: sess.name });
        if (!newName?.trim() || newName.trim() === oldName) return;
        sess.name = newName.trim(); 
        saveSessionsToMetadata();
        refreshSessionDropdown();
        _dbgAdd('SESSION_RENAMED', { id: sess.id, oldName, newName: sess.name });
    });

    document.getElementById('scp-del-sess-btn')?.addEventListener('click', async () => {
        const bucket = getChatBucket();
        if (!bucket.sessions.length) return;
        const ok = await showCustomDialog({ type: 'confirm', title: 'Delete Session', message: 'Delete this session and all its messages? This cannot be undone.' });
        if (!ok) return;
        const newSess = deleteCurrentSession();
        refreshSessionDropdown(); renderSession(newSess);
    });

    document.getElementById('scp-export-sess-btn')?.addEventListener('click', () => { 
        closeSessionPanel();
        exportCurrentSession(); 
    });
    
    document.getElementById('scp-import-sess-btn')?.addEventListener('click', () => { 
        closeSessionPanel();
        importSession(() => {
            refreshSessionDropdown();
            renderSession(getCurrentSession());
        }); 
    });
}
