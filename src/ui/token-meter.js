import { getEffectiveSettings, getActiveSession } from '../session.js';
import { state } from '../state.js';
import { assembleMessages, estimateTokens } from '../llm/prompt-builder.js';
import { buildToolResultHistory } from '../llm/tool-results.js';

let _tokenCalcTid = null;

let _isTokenCalculating = false;

let _pendingTokenCalc = false;

export function updateMsgCount(session) {
    const msgs = Array.isArray(session?.messages) ? session.messages : [];
    const el = document.getElementById('scp-msg-count');
    if (el) el.textContent = `${msgs.length} msgs`;

    const tel = document.getElementById('scp-token-count');
    if (!tel) return;

    clearTimeout(_tokenCalcTid);
    _tokenCalcTid = setTimeout(() => {
        if (_isTokenCalculating) { _pendingTokenCalc = true; return; }

        const runCalc = async () => {
            _isTokenCalculating = true;
            try {
                const settings = getEffectiveSettings();
                const currentInput = document.getElementById('scp-input')?.value || '';
                
                try {
                    const tempSess = session ? { ...session, messages: [...msgs] } : { id: 'empty', messages: [] };
                    if (currentInput.trim() || state.pendingAttachments?.length) {
                        tempSess.messages.push({ 
                            id: 'tmp', 
                            role: 'user', 
                            content: currentInput, 
                            timestamp: Date.now(),
                            attachments: state.pendingAttachments || []
                        });
                    }
                    const builtMsgs = await assembleMessages(tempSess, settings, null);
                    const fullText = builtMsgs.map(m => m.content).join('\n');
                    const tokens = await estimateTokens(fullText);
                    const node = document.getElementById('scp-token-count');
                    if (node) node.textContent = `~${tokens} tkns`;
                    return;
                } catch (e) {
                    console.warn('ST-Copilot: Exact token calculation failed, falling back', e);
                }

                const ctx = SillyTavern.getContext();
                const incHidden = !!settings.includeHiddenMessages;

                let totalChars = (settings.systemPrompt || '').length;

                const depth = Math.max(0, parseInt(settings.contextDepth) || 0);
                const chat = ctx.chat || [];
                let chatSlice = [];
                try {
                    const sess = getActiveSession(false);
                    const picked = sess?.pickedChatIndices;
                    if (picked && picked.length > 0) {
                        chatSlice = picked.filter(i => i >= 0 && i < chat.length).map(i => chat[i]);
                    } else if (depth > 0) {
                        chatSlice = chat.slice(-depth);
                    }
                } catch(_) {
                    if (depth > 0) chatSlice = chat.slice(-depth);
                }

                for (const m of chatSlice) {
                    if (!incHidden && (m.is_system || m.is_hidden || m.extra?.is_hidden || m.extra?.sc_ghosted)) continue;
                    totalChars += (m.mes || '').length;
                }

                const limit = Math.max(1, parseInt(settings.localHistoryLimit) || 50);
                const history = msgs.slice(-limit);
                for (const m of history) {
                    totalChars += (m.content || '').length;
                }
                for (const results of buildToolResultHistory(history, settings).values()) totalChars += results.length;

                totalChars += currentInput.length;
                const count = Math.ceil(totalChars / 3.5);
                const node = document.getElementById('scp-token-count');
                if (node) node.textContent = `~${count} tkns`;
            } finally {
                _isTokenCalculating = false;
                if (_pendingTokenCalc) { _pendingTokenCalc = false; runCalc(); }
            }
        };
        runCalc();
    }, 400);
}
