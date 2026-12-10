import { EXT_DISPLAY, I, THEME_PRESETS } from '../constants.js';
import { getSettings, saveSettings, getActiveSession, getCurrentSession } from '../session.js';
import { applyCustomTheme, bringWindowToFront } from '../ui/ui-window.js';
import { renderContextPills } from '../ui/ui-composer.js';
import { getUserPersona } from '../utils/util-st.js';
import { getActivePersonaId, getAllCharacters, supportsPersonaScenarioNotes } from '../core/st-bridge.js';
import { listBackups } from '../core/backup.js';
import {
    getEffectiveWorkspaceItems,
    attachWorkspaceItem,
    setWorkspaceItemMode,
    detachWorkspaceItem,
} from '../core/workspace.js';
import {
    getActiveCharacterEntities, getCharFieldValue, saveCharacterField,
    getEffectiveCharField, getCharFieldOverride, setCharFieldOverride,
    isCharacterExcluded, setCharacterExcluded, applyCardOpsEngine, undoCardEdit,
} from './feature-character-engine.js';
import { editPersona, undoPersonaEdit, getPersonaScenarioNotes } from './persona-engine.js';

const FIELD_GROUPS = [
    { title: 'Identity', fields: [
        { key: 'name', label: 'Name' },
        { key: 'tags', label: 'Tags' },
        { key: 'description', label: 'Description', multiline: true },
        { key: 'personality', label: 'Personality', multiline: true },
    ]},
    { title: 'Scene', fields: [
        { key: 'scenario', label: 'Scenario', multiline: true },
        { key: 'first_mes', label: 'First Message', multiline: true },
        { key: 'mes_example', label: 'Example Dialogue', multiline: true },
    ]},
    { title: 'Advanced', fields: [
        { key: 'system_prompt', label: 'Main Prompt Override', multiline: true },
        { key: 'post_history_instructions', label: 'Post-History Instructions', multiline: true },
        { key: 'creator_notes', label: 'Creator Notes', multiline: true },
    ]},
];

const OV_FIELDS = [
    { key: 'tags', label: 'Tags' }, { key: 'description', label: 'Description' },
    { key: 'personality', label: 'Personality' }, { key: 'scenario', label: 'Scenario' },
    { key: 'first_mes', label: 'First Message' }, { key: 'mes_example', label: 'Example Dialogue' },
    { key: 'authors_note', label: "Author's Note" }, { key: 'system_prompt', label: 'Main Prompt Override' },
    { key: 'post_history_instructions', label: 'Post-History Instructions' },
    { key: 'alternate_greetings', label: 'Alternate Greetings' },
    { key: 'creator_notes', label: 'Creator Notes' },
];

// ─── Module State ─────────────────────────────────────────────────────────────

let _selectedEntityId = null;
let _lastActiveTab = 'info';
let _lastScrollTop = 0;
let _currentIsDirty = false;
let _currentSaveFn = null;
let _charScope = 'session'; // 'session' | 'all'
let _charSearchQuery = '';

// ─── Helpers ──────────────────────────────────────────────────────────────────

function _showUnsavedDialog(onSave, onDiscard) {
    const overlay = document.createElement('div');
    overlay.className = 'scp-dialog-overlay';
    overlay.style.zIndex = '2147483055';
    overlay.innerHTML = `
        <div class="scp-dialog-box">
            <div class="scp-dialog-title">Unsaved Changes</div>
            <div class="scp-dialog-msg">You have unsaved changes to character fields. What would you like to do?</div>
            <div class="scp-dialog-btns">
                <button class="scp-dialog-btn scp-dialog-cancel" id="_uc_cancel">Cancel</button>
                <button class="scp-dialog-btn scp-dialog-cancel" id="_uc_discard" style="color:var(--scp-danger,#ff5c5c)">Discard</button>
                <button class="scp-dialog-btn scp-dialog-ok" id="_uc_save">Save &amp; Exit</button>
            </div>
        </div>`;
    document.body.appendChild(overlay);
    requestAnimationFrame(() => overlay.classList.add('visible'));
    const close = () => { overlay.classList.remove('visible'); setTimeout(() => overlay.remove(), 150); };
    let _md = null;
    overlay.addEventListener('mousedown', e => { _md = e.target; });
    overlay.addEventListener('click', e => { if (e.target === overlay && _md === overlay) close(); });
    overlay.querySelector('#_uc_cancel').addEventListener('click', () => close());
    overlay.querySelector('#_uc_discard').addEventListener('click', () => { close(); onDiscard(); });
    overlay.querySelector('#_uc_save').addEventListener('click', async () => { close(); await onSave(); });
}

function _getPersonaEntity() {
    const ctx = SillyTavern.getContext();
    const avatar = getActivePersonaId();
    return { id: '__persona__', name: ctx.name1 || 'User', avatar: avatar || '', isPersona: true };
}

function _avatarUrl(entity) {
    const ctx = SillyTavern.getContext();
    try {
        if (entity.isPersona) {
            if (typeof ctx.getThumbnailUrl === 'function') return ctx.getThumbnailUrl('persona', entity.avatar);
            return `/User Avatars/${entity.avatar}`;
        }
        if (typeof ctx.getThumbnailUrl === 'function') return ctx.getThumbnailUrl('avatar', entity.avatar);
        return `/characters/${entity.avatar}`;
    } catch (_) { return ''; }
}

async function _calcTotalTokens(entity) {
    const apiMod = await import('../api.js');
    let text = '';
    if (entity.isPersona) {
        text = getUserPersona();
    } else {
        const fields = ['description', 'personality', 'scenario', 'first_mes', 'mes_example', 'system_prompt', 'post_history_instructions'];
        text = fields.map(f => String(getCharFieldValue(entity.char, f) || '')).join('\n');
    }
    return apiMod.estimateTokens(text);
}

// ─── List ─────────────────────────────────────────────────────────────────────

function _getCharWorkspaceMode(avatar) {
    const ws = getEffectiveWorkspaceItems(getActiveSession(false));
    const found = ws.find(it => it.type === 'character' && it.id === avatar);
    return found ? found.mode : null;
}

function _buildCharListRow(entity, s) {
    const row = document.createElement('div');
    row.className = 'scp-char-row';
    row.dataset.id = entity.id;

    const avatarImg = document.createElement('img');
    avatarImg.className = 'scp-char-row-avatar';
    avatarImg.src = _avatarUrl(entity);
    avatarImg.onerror = () => { avatarImg.style.visibility = 'hidden'; };

    const name = document.createElement('span');
    name.className = 'scp-char-row-name';
    name.textContent = entity.name;

    row.appendChild(avatarImg);
    row.appendChild(name);

    if (entity.isPersona) {
        const lock = document.createElement('span');
        lock.className = 'scp-char-row-lock';
        lock.innerHTML = I.lock;
        lock.title = 'Adding Persona to context is managed in global settings.';
        row.appendChild(lock);
    } else {
        const wsMode = _getCharWorkspaceMode(entity.id);
        const wsPill = document.createElement('button');
        wsPill.type = 'button';
        wsPill.className = `scp-mgr-ws-pill${wsMode ? ` scp-mgr-ws-pill--${wsMode}` : ''}`;
        wsPill.textContent = wsMode === 'full' ? 'Full' : wsMode === 'index' ? 'Idx' : wsMode === 'muted' ? 'Mute' : '+ Sess';
        wsPill.title = wsMode
            ? `In session workspace (${wsMode}) — click to cycle Idx → Full → Remove`
            : 'Add character to active session workspace (Index tier)';
        wsPill.addEventListener('click', e => {
            e.stopPropagation();
            const sess = getCurrentSession();
            const cur = _getCharWorkspaceMode(entity.id);
            if (!cur) {
                attachWorkspaceItem(sess, { type: 'character', id: entity.id, label: entity.name, mode: 'index' });
            } else if (cur === 'index') {
                setWorkspaceItemMode(sess, 'character', entity.id, 'full');
            } else if (cur === 'full') {
                if (entity.isActiveChatChar) {
                    setWorkspaceItemMode(sess, 'character', entity.id, 'index');
                } else {
                    detachWorkspaceItem(sess, 'character', entity.id);
                }
            } else {
                setWorkspaceItemMode(sess, 'character', entity.id, 'index');
            }
            renderContextPills();
            _renderCharList();
        });
        row.appendChild(wsPill);
    }

    row.addEventListener('click', () => _selectEntity(entity));
    return row;
}

function _selectEntity(entity) {
    if (_selectedEntityId === entity.id) return;

    const doSelect = () => {
        _lastScrollTop = 0;
        _selectedEntityId = entity.id;
        document.querySelectorAll('#scp-char-list .scp-char-row').forEach(r => r.classList.toggle('selected', r.dataset.id === entity.id));
        _renderCharDetail(entity);
    };

    if (_currentIsDirty && _currentSaveFn) {
        _showUnsavedDialog(
            async () => {
                const ok = await _currentSaveFn();
                if (ok !== false) doSelect();
            },
            () => doSelect()
        );
    } else {
        doSelect();
    }
}

function _renderCharList() {
    const listEl = document.getElementById('scp-char-list');
    if (!listEl) return;
    listEl.innerHTML = '';
    const s = getSettings();
    const personaEntity = _getPersonaEntity();

    document.querySelectorAll('#scp-char-scope-tabs .scp-mgr-scope-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.scope === _charScope);
    });

    const activeChatEnts = getActiveCharacterEntities();
    const activeIds = new Set(activeChatEnts.map(e => e.id));
    const allInstalled = getAllCharacters();
    let charEntities = [];

    if (_charScope === 'all') {
        charEntities = allInstalled
            .filter(c => c && c.avatar)
            .map(c => ({
                id: c.avatar,
                name: c.name || c.avatar,
                avatar: c.avatar,
                char: c,
                isActiveChatChar: activeIds.has(c.avatar),
            }));
    } else {
        const wsItems = getEffectiveWorkspaceItems(getActiveSession(false));
        const seen = new Set();
        for (const e of activeChatEnts) {
            seen.add(e.id);
            charEntities.push({ ...e, isActiveChatChar: true });
        }
        for (const it of wsItems) {
            if (it.type !== 'character' || seen.has(it.id)) continue;
            const ch = allInstalled.find(c => c?.avatar === it.id);
            if (ch) {
                seen.add(it.id);
                charEntities.push({
                    id: ch.avatar,
                    name: ch.name || ch.avatar,
                    avatar: ch.avatar,
                    char: ch,
                    isActiveChatChar: false,
                });
            }
        }
    }

    const q = _charSearchQuery.trim().toLowerCase();
    const filteredChars = q
        ? charEntities.filter(e => String(e.name || '').toLowerCase().includes(q) || String(e.id || '').toLowerCase().includes(q))
        : charEntities;

    const frag = document.createDocumentFragment();
    if (!q || personaEntity.name.toLowerCase().includes(q)) {
        frag.appendChild(_buildCharListRow(personaEntity, s));
    }
    filteredChars.forEach(ent => frag.appendChild(_buildCharListRow(ent, s)));
    listEl.appendChild(frag);

    if (!filteredChars.length) {
        const empty = document.createElement('div');
        empty.className = 'scp-char-list-empty';
        empty.textContent = q
            ? 'No characters match your filter.'
            : (_charScope === 'session' ? 'No characters in session. Switch to "All Cards" to browse all installed cards.' : 'No installed characters found.');
        listEl.appendChild(empty);
    }

    const allEntities = [personaEntity, ...filteredChars];
    const lastEntity = _selectedEntityId ? allEntities.find(e => e.id === _selectedEntityId) : null;
    if (lastEntity || allEntities[0]) {
        const target = lastEntity || allEntities[0];
        if (_selectedEntityId === target.id) {
            document.querySelectorAll('#scp-char-list .scp-char-row').forEach(r => r.classList.toggle('selected', r.dataset.id === target.id));
        } else {
            _selectEntity(target);
        }
    }
}

// ─── Banner ───────────────────────────────────────────────────────────────────

function _buildBanner(entity) {
    const banner = document.createElement('div');
    banner.className = 'scp-char-banner';
    banner.style.setProperty('--scp-char-banner-img', `url("${_avatarUrl(entity)}")`);

    const avatar = document.createElement('img');
    avatar.className = 'scp-char-banner-avatar';
    avatar.src = _avatarUrl(entity);
    avatar.onerror = () => { avatar.style.visibility = 'hidden'; };

    const info = document.createElement('div');
    info.className = 'scp-char-banner-info';
    const nameEl = document.createElement('div');
    nameEl.className = 'scp-char-banner-name';
    nameEl.textContent = entity.name;
    const tokenEl = document.createElement('div');
    tokenEl.className = 'scp-char-banner-tokens';
    tokenEl.textContent = '~… tkns total';
    info.appendChild(nameEl);
    info.appendChild(tokenEl);

    banner.appendChild(avatar);
    banner.appendChild(info);

    _calcTotalTokens(entity).then(n => { if (tokenEl.isConnected) tokenEl.textContent = `~${n} tkns total`; });

    return banner;
}

// ─── Field Row ────────────────────────────────────────────────────────────────

function _buildFieldRow(fieldDef, getValueFn, onDirtyFn) {
    const row = document.createElement('div');
    row.className = 'scp-char-field-row';

    const labelRow = document.createElement('div');
    labelRow.className = 'scp-char-field-label-row';
    const label = document.createElement('span');
    label.className = 'scp-char-field-label';
    label.textContent = fieldDef.label;
    const tokenSpan = document.createElement('span');
    tokenSpan.className = 'scp-char-field-tokens';
    labelRow.appendChild(label);
    labelRow.appendChild(tokenSpan);
    row.appendChild(labelRow);

    const initialVal = String(getValueFn() || '');
    const input = document.createElement(fieldDef.multiline ? 'textarea' : 'input');
    if (fieldDef.multiline) { input.rows = 5; input.className = 'scp-char-field-textarea'; }
    else { input.type = 'text'; input.className = 'scp-char-field-input'; }
    input.value = initialVal;
    row.appendChild(input);

    const triggerExactCalc = async (text) => {
        try {
            const apiMod = await import('../api.js');
            const n = await apiMod.estimateTokens(text);
            if (tokenSpan.isConnected) tokenSpan.textContent = `[~${n} tkns]`;
        } catch (e) {
            if (tokenSpan.isConnected) tokenSpan.textContent = `[Error]`;
        }
    };

    triggerExactCalc(initialVal);

    let debounceId = null;
    input.addEventListener('input', () => {
        tokenSpan.textContent = `[...]`;
        if (onDirtyFn) onDirtyFn(input.value, initialVal);
        clearTimeout(debounceId);
        debounceId = setTimeout(() => triggerExactCalc(input.value), 600);
    });

    return row;
}

// ─── Current Info Tab ─────────────────────────────────────────────────────────

function _buildCurrentInfoTab(entity, saveBtn, revertBtn) {
    const pane = document.createElement('div');
    pane.className = 'scp-char-pane scp-char-pane-info';

    const groups = entity.isPersona
        ? [{ title: 'Identity', fields: [{ key: 'user_persona', label: 'Persona Description', multiline: true }] }]
        : FIELD_GROUPS;
    const charRef = entity.isPersona ? null : entity.char;
    const dirty = {};

    const initialGreetings = !entity.isPersona && Array.isArray(charRef?.data?.alternate_greetings)
        ? [...charRef.data.alternate_greetings]
        : [];
    let draftGreetings = [...initialGreetings];
    let greetingsDirty = false;

    const updateBtns = () => {
        const has = Object.keys(dirty).length > 0 || greetingsDirty;
        saveBtn.disabled = !has;
        revertBtn.disabled = !has;
        saveBtn.style.opacity = has ? '1' : '0.4';
        revertBtn.style.opacity = has ? '1' : '0.4';
        _currentIsDirty = has;
    };

    const personaNotesInfo = entity.isPersona ? getPersonaScenarioNotes(entity.avatar || null) : null;
    const showScenarioNotesSection = entity.isPersona && (supportsPersonaScenarioNotes() || (personaNotesInfo?.notes?.length || 0) > 0);

    groups.forEach(group => {
        const section = document.createElement('div');
        section.className = 'scp-char-section';
        const h = document.createElement('div');
        h.className = 'scp-char-section-title';
        h.textContent = entity.isPersona && showScenarioNotesSection ? 'Base Persona' : group.title;
        section.appendChild(h);
        group.fields.forEach(f => {
            const getFieldFn = () => {
                if (entity.isPersona && f.key === 'user_persona') {
                    const info = getPersonaScenarioNotes(entity.avatar || null);
                    if (info.baseDescription || info.notes.length > 0) return info.baseDescription;
                    return getUserPersona();
                }
                return getCharFieldValue(charRef, f.key);
            };
            section.appendChild(_buildFieldRow(f, getFieldFn, (val, initialVal) => {
                if (val === initialVal) delete dirty[f.key];
                else dirty[f.key] = val;
                updateBtns();
            }));
        });
        pane.appendChild(section);
    });

    if (showScenarioNotesSection) {
        const snSection = document.createElement('div');
        snSection.className = 'scp-char-section';
        const snHeader = document.createElement('div');
        snHeader.style.cssText = 'display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;gap:8px;';
        const snTitle = document.createElement('div');
        snTitle.className = 'scp-char-section-title';
        snTitle.style.marginBottom = '0';
        const addNoteBtn = document.createElement('button');
        addNoteBtn.type = 'button';
        addNoteBtn.className = 'scp-action-btn';
        addNoteBtn.innerHTML = `${I.plus}<span>Add Scenario Note</span>`;
        snHeader.append(snTitle, addNoteBtn);
        snSection.appendChild(snHeader);

        const snHint = document.createElement('div');
        snHint.style.cssText = 'font-size:11px;color:var(--scp-text-muted);margin-bottom:8px;';
        snHint.textContent = `Check notes to activate them for the current character/group (${personaNotesInfo?.scopeKey || '__default__'}).`;
        snSection.appendChild(snHint);

        const snList = document.createElement('div');
        snList.style.cssText = 'display:flex;flex-direction:column;gap:8px;';
        snSection.appendChild(snList);

        const renderNotes = () => {
            const fresh = getPersonaScenarioNotes(entity.avatar || null);
            snTitle.textContent = `Scenario Notes (${fresh.activeNotes.length}/${fresh.notes.length} active)`;
            snList.innerHTML = '';
            if (!fresh.notes.length) {
                const empty = document.createElement('div');
                empty.style.cssText = 'font-size:11px;color:var(--scp-text-muted);font-style:italic;';
                empty.textContent = 'No Scenario Notes yet. Add one for route-, alternate-greeting-, or character-specific persona details.';
                snList.appendChild(empty);
                return;
            }
            for (const note of fresh.notes) {
                const cardRow = document.createElement('div');
                cardRow.className = 'scp-char-field-row';
                const top = document.createElement('div');
                top.className = 'scp-char-field-label-row';

                const leftWrap = document.createElement('label');
                leftWrap.style.cssText = 'display:flex;align-items:center;gap:6px;cursor:pointer;flex:1;min-width:0;';
                const toggleCb = document.createElement('input');
                toggleCb.type = 'checkbox';
                toggleCb.checked = !!note.isActive;
                toggleCb.title = 'Toggle active for current character/group';
                toggleCb.addEventListener('change', async () => {
                    await editPersona(entity.avatar || null, [{ op: 'set_scenario_note_active', id: note.id, active: toggleCb.checked }]);
                    renderNotes();
                });

                const nameInp = document.createElement('input');
                nameInp.type = 'text';
                nameInp.className = 'scp-char-field-input';
                nameInp.style.cssText = 'flex:1;min-width:0;padding:3px 7px;font-size:12px;';
                nameInp.value = note.name;
                leftWrap.append(toggleCb, nameInp);

                const ctrls = document.createElement('div');
                ctrls.style.cssText = 'display:flex;gap:4px;flex-shrink:0;';

                const saveNoteBtn = document.createElement('button');
                saveNoteBtn.type = 'button';
                saveNoteBtn.className = 'scp-prop-mini-btn';
                saveNoteBtn.textContent = 'Save';
                saveNoteBtn.title = 'Save Scenario Note changes';

                const delNoteBtn = document.createElement('button');
                delNoteBtn.type = 'button';
                delNoteBtn.className = 'scp-prop-mini-btn';
                delNoteBtn.textContent = '✕';
                delNoteBtn.title = 'Delete Scenario Note';
                delNoteBtn.addEventListener('click', async () => {
                    await editPersona(entity.avatar || null, [{ op: 'delete_scenario_note', id: note.id }]);
                    toastr.info(`Deleted Scenario Note "${note.name}".`, EXT_DISPLAY);
                    renderNotes();
                });

                ctrls.append(saveNoteBtn, delNoteBtn);
                top.append(leftWrap, ctrls);

                const ta = document.createElement('textarea');
                ta.rows = 3;
                ta.className = 'scp-char-field-textarea';
                ta.value = note.description;

                saveNoteBtn.addEventListener('click', async () => {
                    const nextName = nameInp.value.trim() || note.name;
                    const res = await editPersona(entity.avatar || null, [{
                        op: 'edit_scenario_note',
                        id: note.id,
                        new_name: nextName,
                        description: ta.value,
                    }]);
                    if (res.failed.length) {
                        toastr.error(res.failed[0].error || 'Failed to save Scenario Note', EXT_DISPLAY);
                    } else {
                        toastr.success(`Saved Scenario Note "${nextName}".`, EXT_DISPLAY);
                        renderNotes();
                    }
                });

                cardRow.append(top, ta);
                snList.appendChild(cardRow);
            }
        };

        addNoteBtn.addEventListener('click', async () => {
            const fresh = getPersonaScenarioNotes(entity.avatar || null);
            const defaultName = `Scenario Note ${fresh.notes.length + 1}`;
            const res = await editPersona(entity.avatar || null, [{
                op: 'add_scenario_note',
                name: defaultName,
                description: '',
                activate: true,
            }]);
            if (res.failed.length) {
                toastr.error(res.failed[0].error || 'Failed to add Scenario Note', EXT_DISPLAY);
            } else {
                renderNotes();
            }
        });

        renderNotes();
        pane.appendChild(snSection);
    }

    // Dedicated Alternate Greetings list editor for character cards
    if (!entity.isPersona) {
        const agSection = document.createElement('div');
        agSection.className = 'scp-char-section';
        const agHeader = document.createElement('div');
        agHeader.style.cssText = 'display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;';
        const agTitle = document.createElement('div');
        agTitle.className = 'scp-char-section-title';
        agTitle.style.marginBottom = '0';
        const addBtn = document.createElement('button');
        addBtn.type = 'button';
        addBtn.className = 'scp-action-btn';
        addBtn.innerHTML = `${I.plus}<span>Add Greeting</span>`;
        agHeader.append(agTitle, addBtn);
        agSection.appendChild(agHeader);

        const agList = document.createElement('div');
        agList.style.cssText = 'display:flex;flex-direction:column;gap:8px;';
        agSection.appendChild(agList);

        const markGreetingsDirty = () => {
            greetingsDirty = JSON.stringify(draftGreetings) !== JSON.stringify(initialGreetings);
            updateBtns();
        };

        const renderGreetings = () => {
            agTitle.textContent = `Alternate Greetings (${draftGreetings.length})`;
            agList.innerHTML = '';
            if (!draftGreetings.length) {
                const empty = document.createElement('div');
                empty.style.cssText = 'font-size:11px;color:var(--scp-text-muted);font-style:italic;';
                empty.textContent = 'No alternate greetings yet.';
                agList.appendChild(empty);
                return;
            }
            draftGreetings.forEach((text, idx) => {
                const cardRow = document.createElement('div');
                cardRow.className = 'scp-char-field-row';
                const top = document.createElement('div');
                top.className = 'scp-char-field-label-row';
                const lbl = document.createElement('span');
                lbl.className = 'scp-char-field-label';
                lbl.textContent = `Greeting #${idx + 1}`;
                const ctrls = document.createElement('div');
                ctrls.style.cssText = 'display:flex;gap:4px;';

                const mkMini = (txt, title, disabled, onClick) => {
                    const b = document.createElement('button');
                    b.type = 'button';
                    b.className = 'scp-prop-mini-btn';
                    b.textContent = txt;
                    b.title = title;
                    b.disabled = disabled;
                    b.addEventListener('click', onClick);
                    return b;
                };
                ctrls.append(
                    mkMini('↑', 'Move up', idx === 0, () => {
                        [draftGreetings[idx - 1], draftGreetings[idx]] = [draftGreetings[idx], draftGreetings[idx - 1]];
                        markGreetingsDirty(); renderGreetings();
                    }),
                    mkMini('↓', 'Move down', idx === draftGreetings.length - 1, () => {
                        [draftGreetings[idx + 1], draftGreetings[idx]] = [draftGreetings[idx], draftGreetings[idx + 1]];
                        markGreetingsDirty(); renderGreetings();
                    }),
                    mkMini('✕', 'Remove greeting', false, () => {
                        draftGreetings.splice(idx, 1);
                        markGreetingsDirty(); renderGreetings();
                    }),
                );
                top.append(lbl, ctrls);

                const ta = document.createElement('textarea');
                ta.rows = 3;
                ta.className = 'scp-char-field-textarea';
                ta.value = text;
                ta.addEventListener('input', () => {
                    draftGreetings[idx] = ta.value;
                    markGreetingsDirty();
                });

                cardRow.append(top, ta);
                agList.appendChild(cardRow);
            });
        };

        addBtn.addEventListener('click', () => {
            draftGreetings.push('');
            markGreetingsDirty();
            renderGreetings();
        });
        renderGreetings();
        pane.appendChild(agSection);
    }

    // Expose save function at module level for close dialog
    _currentSaveFn = async () => {
        if (!Object.keys(dirty).length && !greetingsDirty) return true;
        const origLabel = saveBtn.innerHTML;
        saveBtn.disabled = true;
        saveBtn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i><span>Saving…</span>`;
        try {
            if (entity.isPersona) {
                if (dirty.user_persona !== undefined) {
                    const res = await editPersona(entity.avatar || null, [{ op: 'set_description', description: dirty.user_persona }]);
                    if (res.failed.length) throw new Error(res.failed[0].error || 'Failed to save persona');
                    delete dirty.user_persona;
                }
            } else {
                const ops = [];
                for (const [key, val] of Object.entries(dirty)) {
                    if (key === 'name') ops.push({ field: 'name', action: 'rename_character', value: val });
                    else if (key === 'tags') ops.push({ field: 'tags', action: 'set_tags', tags: String(val || '').split(',').map(s => s.trim()).filter(Boolean) });
                    else ops.push({ field: key, action: 'overwrite', value: val });
                }
                if (greetingsDirty) {
                    ops.push({ field: 'alternate_greetings', action: 'set_all_greetings', value: [...draftGreetings] });
                }
                const res = await applyCardOpsEngine(charRef, ops);
                if (res.failed.length) {
                    throw new Error(res.failed.map(f => f.error).join('; '));
                }
                for (const key of Object.keys(dirty)) delete dirty[key];
                greetingsDirty = false;
            }
            _currentIsDirty = false;
            toastr.success('Saved.', EXT_DISPLAY);
            _renderCharDetail(entity);
            return true;
        } catch (e) {
            toastr.error(`Failed: ${e.message}`, EXT_DISPLAY);
            saveBtn.innerHTML = origLabel;
            updateBtns();
            return false;
        }
    };

    saveBtn.addEventListener('click', async () => {
        if (saveBtn.disabled) return;
        await _currentSaveFn();
    });

    revertBtn.addEventListener('click', () => {
        for (const key of Object.keys(dirty)) delete dirty[key];
        draftGreetings = [...initialGreetings];
        greetingsDirty = false;
        _currentIsDirty = false;
        _renderCharDetail(entity);
    });

    return pane;
}

// ─── Overrides Tab ────────────────────────────────────────────────────────────

function _buildOverrideRow(entity, fieldDef) {
    const row = document.createElement('div');
    row.className = 'scp-char-ov-row';

    const label = document.createElement('label');
    label.className = 'scp-sp-check';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    const span = document.createElement('span');
    span.textContent = fieldDef.label;
    label.appendChild(cb);
    label.appendChild(span);

    const resetBtn = document.createElement('button');
    resetBtn.className = 'scp-sp-ov-clear';
    resetBtn.title = 'Clear override';
    resetBtn.textContent = '↺';

    const refresh = () => {
        const s = getSettings();
        let ov = getCharFieldOverride(s, entity.id, fieldDef.key);
        const globalDefault = getEffectiveCharField(s, fieldDef.key);
        
        if (ov !== undefined && ov === globalDefault) {
            setCharFieldOverride(s, entity.id, fieldDef.key, undefined);
            saveSettings();
            ov = undefined;
        }
        
        const hasOv = ov !== undefined;
        cb.checked = hasOv ? ov : globalDefault;
        row.classList.toggle('scp-char-ov-row-active', hasOv);
        resetBtn.disabled = !hasOv;
        resetBtn.classList.toggle('active', hasOv);
    };
    refresh();
    
    row._refreshOverride = refresh;

    cb.addEventListener('change', () => {
        const s = getSettings();
        const globalDefault = getEffectiveCharField(s, fieldDef.key);
        if (cb.checked === globalDefault) {
            setCharFieldOverride(s, entity.id, fieldDef.key, undefined);
        } else {
            setCharFieldOverride(s, entity.id, fieldDef.key, cb.checked);
        }
        saveSettings();
        refresh();
    });

    resetBtn.addEventListener('click', () => {
        setCharFieldOverride(getSettings(), entity.id, fieldDef.key, undefined);
        saveSettings();
        refresh();
    });

    row.appendChild(label);
    row.appendChild(resetBtn);
    return row;
}

function _buildOverridesTab(entity) {
    const pane = document.createElement('div');
    pane.className = 'scp-char-pane scp-char-pane-overrides';

    const hint = document.createElement('div');
    hint.className = 'scp-char-ov-hint';
    hint.textContent = `Override which fields of ${entity.name} are sent to AI context. Unchecked falls back to global settings.`;
    pane.appendChild(hint);

    OV_FIELDS.forEach(f => pane.appendChild(_buildOverrideRow(entity, f)));
    return pane;
}

// ─── Detail Panel ─────────────────────────────────────────────────────────────

function _renderCharDetail(entity) {
    const main = document.getElementById('scp-char-main');
    if (!main) return;
    main.innerHTML = '';

    // Reset dirty state for new entity render
    _currentIsDirty = false;
    _currentSaveFn = null;

    const banner = _buildBanner(entity);
    main.appendChild(banner);

    // Action buttons in banner top-right
    const bannerActions = document.createElement('div');
    bannerActions.className = 'scp-char-banner-actions';

    const saveBtn = document.createElement('button');
    saveBtn.className = 'scp-action-btn scp-char-banner-save-btn';
    saveBtn.innerHTML = `${I.check}<span>Save</span>`;
    saveBtn.disabled = true;
    saveBtn.style.opacity = '0.4';

    const revertBtn = document.createElement('button');
    revertBtn.className = 'scp-action-btn';
    revertBtn.innerHTML = `${I.x}<span>Revert</span>`;
    revertBtn.disabled = true;
    revertBtn.style.opacity = '0.4';

    bannerActions.appendChild(saveBtn);
    bannerActions.appendChild(revertBtn);

    const backupResourceKey = entity.isPersona
        ? (entity.avatar ? `persona:${entity.avatar}` : null)
        : (entity.char?.avatar ? `card:${entity.char.avatar}` : null);
    if (backupResourceKey) {
        const backups = listBackups(backupResourceKey);
        if (backups.length) {
            const bkSel = document.createElement('select');
            bkSel.className = 'scp-sp-select';
            bkSel.style.cssText = 'font-size:11px;max-width:130px;padding:3px 6px;';
            bkSel.title = entity.isPersona ? 'Restore a pre-edit backup of this persona' : 'Restore a pre-edit backup of this character card';
            const ph = document.createElement('option');
            ph.value = '';
            ph.textContent = `↺ Backups (${backups.length})`;
            bkSel.appendChild(ph);
            for (const b of backups) {
                const o = document.createElement('option');
                o.value = b.id;
                const ts = new Date(b.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
                o.textContent = `${ts} — ${b.label.slice(0, 32)}`;
                bkSel.appendChild(o);
            }
            bkSel.addEventListener('change', async () => {
                const bId = bkSel.value;
                if (!bId) return;
                bkSel.disabled = true;
                const ok = entity.isPersona
                    ? await undoPersonaEdit(entity.avatar, bId)
                    : await undoCardEdit(entity.char, bId);
                bkSel.disabled = false;
                bkSel.value = '';
                if (ok) {
                    toastr.success(entity.isPersona ? 'Persona restored from backup.' : 'Character restored from backup.', EXT_DISPLAY);
                    _renderCharDetail(entity);
                } else {
                    toastr.error('Failed to restore backup.', EXT_DISPLAY);
                }
            });
            bannerActions.appendChild(bkSel);
        }
    }

    banner.appendChild(bannerActions);

    const tabs = document.createElement('div');
    tabs.className = 'scp-char-tabs';
    const tabInfo = document.createElement('button');
    tabInfo.className = 'scp-char-tab active';
    tabInfo.textContent = 'Current Info';
    const tabOv = document.createElement('button');
    tabOv.className = 'scp-char-tab';
    tabOv.textContent = 'Overrides';
    tabOv.disabled = entity.isPersona;
    tabs.appendChild(tabInfo);
    tabs.appendChild(tabOv);
    main.appendChild(tabs);

    const paneInfo = _buildCurrentInfoTab(entity, saveBtn, revertBtn);
    const paneOv = entity.isPersona ? null : _buildOverridesTab(entity);
    main.appendChild(paneInfo);
    if (paneOv) { paneOv.style.display = 'none'; main.appendChild(paneOv); }

    const showInfoTab = () => {
        tabInfo.classList.add('active'); tabOv.classList.remove('active');
        paneInfo.style.display = ''; if (paneOv) paneOv.style.display = 'none';
        bannerActions.style.display = 'flex';
        _lastActiveTab = 'info';
    };
    const showOvTab = () => {
        if (entity.isPersona) return;
        tabOv.classList.add('active'); tabInfo.classList.remove('active');
        paneInfo.style.display = 'none'; paneOv.style.display = '';
        bannerActions.style.display = 'none';
        _lastActiveTab = 'overrides';
    };

    tabInfo.addEventListener('click', showInfoTab);
    tabOv.addEventListener('click', showOvTab);

    // Restore last active tab
    if (_lastActiveTab === 'overrides' && !entity.isPersona) {
        showOvTab();
    }

    // Restore scroll position after layout
    requestAnimationFrame(() => { main.scrollTop = _lastScrollTop; });
}

// ─── Public API ───────────────────────────────────────────────────────────────

export function openCharacterManager() {
    const overlay = document.getElementById('scp-char-overlay');
    if (!overlay) return;

    // Move panel inside copilot window for inline display
    const win = document.getElementById('scp-window');
    if (win && overlay.parentElement !== win) {
        win.appendChild(overlay);
    }

    applyCustomTheme(getSettings().customTheme || THEME_PRESETS.default);
    _renderCharList();
    overlay.style.display = 'flex';
    bringWindowToFront();
}

export async function closeCharacterManager() {
    const overlay = document.getElementById('scp-char-overlay');
    if (!overlay) return;

    // Save scroll position before close
    const mainEl = document.getElementById('scp-char-main');
    if (mainEl) _lastScrollTop = mainEl.scrollTop;

    if (_currentIsDirty && _currentSaveFn) {
        _showUnsavedDialog(
            async () => {
                const ok = await _currentSaveFn();
                if (ok !== false) {
                    _currentIsDirty = false; _currentSaveFn = null;
                    overlay.style.display = 'none';
                }
            },
            () => {
                _currentIsDirty = false; _currentSaveFn = null;
                overlay.style.display = 'none';
            }
        );
        return;
    }

    _currentIsDirty = false;
    _currentSaveFn = null;
    overlay.style.display = 'none';
}

export function resetCharManagerOnChatChange() {
    if (_currentIsDirty) return;
    _selectedEntityId = null;
    _lastScrollTop = 0;
    const overlay = document.getElementById('scp-char-overlay');
    if (overlay && overlay.style.display !== 'none' && overlay.style.display !== '') {
        _renderCharList();
    }
}

export function setupCharacterManagerListeners() {
    const overlay = document.getElementById('scp-char-overlay');
    if (!overlay) return;
    let _mouseDownTarget = null;
    overlay.addEventListener('mousedown', e => { _mouseDownTarget = e.target; });
    overlay.addEventListener('click', e => { if (e.target === overlay && _mouseDownTarget === overlay) closeCharacterManager(); });
    document.getElementById('scp-char-close')?.addEventListener('click', () => closeCharacterManager());

    document.querySelectorAll('#scp-char-scope-tabs .scp-mgr-scope-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            _charScope = btn.dataset.scope || 'session';
            _renderCharList();
        });
    });

    document.getElementById('scp-char-search')?.addEventListener('input', (e) => {
        _charSearchQuery = e.target.value || '';
        _renderCharList();
    });
}