// Provider transport, live connection resolution, reasoning effort mapping,
// response/stream extraction, and accurate thinking-duration timing.

import { EXT_DISPLAY } from '../constants.js';
import { state } from '../state.js';
import { _dbgAdd } from '../utils/util-debug.js';
import { diagnoseResponse, isMaxTokensReason } from '../utils/util-stream-diag.js';
import { assembleMessages } from './prompt-builder.js';

// Chat-completion sources whose model setting is not stored under `${source}_model`.
const CC_MODEL_KEYS = { makersuite: 'google_model' };

// Reads the API the user has selected in SillyTavern right now. The live settings are the
// source of truth for "Use Currently Selected API": a Connection Manager profile or a saved
// preset only holds the model it had when it was last saved, so switching e.g. from Claude
// to Gemini without re-saving it would otherwise keep sending requests to the old model.
export function _getLiveConnection(ctx) {
    const mainApi = ctx.mainApi || ctx.main_api || window.main_api
        || (typeof document !== 'undefined' ? document.getElementById('main_api')?.value : null) || null;
    if (mainApi === 'openai') {
        const oai = ctx.chatCompletionSettings || window.oai_settings || {};
        const source = oai.chat_completion_source || null;
        let model = null;
        if (typeof ctx.getChatCompletionModel === 'function') {
            try { model = ctx.getChatCompletionModel(oai) || null; } catch (_) {}
        }
        if (!model && source) model = oai[CC_MODEL_KEYS[source] || `${source}_model`] || null;
        return { mainApi, source, model, settings: oai };
    }
    if (mainApi === 'textgenerationwebui') {
        const tg = ctx.textCompletionSettings || window.textgenerationwebui_settings || {};
        return { mainApi, source: tg.type || null, model: null, settings: tg };
    }
    return { mainApi, source: null, model: null, settings: null };
}

// Fields that pin a chat-completion request to the live connection rather than whatever
// a preset last saved.
export function _liveChatCompletionFields(live) {
    if (live?.mainApi !== 'openai' || !live.source) return {};
    const o = live.settings || {};
    const fields = { chat_completion_source: live.source };
    if (live.model) fields.model = live.model;
    if (live.source === 'custom' && o.custom_url) fields.custom_url = o.custom_url;
    if (o.reverse_proxy) {
        fields.reverse_proxy = o.reverse_proxy;
        if (o.proxy_password) fields.proxy_password = o.proxy_password;
    }
    return fields;
}

const VALID_REASONING_EFFORTS = new Set(['min', 'low', 'medium', 'high', 'max']);

// Translates Copilot's reasoningEffort / reasoningBudgetTokens settings into provider
// request fields. 'follow_st' leaves SillyTavern's own reasoning settings untouched.
export function resolveReasoningParams(settings = {}, live = null) {
    const effort = settings?.reasoningEffort || 'follow_st';
    const budget = Math.max(0, parseInt(settings?.reasoningBudgetTokens) || 0);
    if (effort === 'follow_st') {
        return { mode: 'follow_st', effort: null, budget, fields: {} };
    }
    if (effort === 'off') {
        return { mode: 'off', effort: 'off', budget: 0, fields: { include_reasoning: false } };
    }
    if (VALID_REASONING_EFFORTS.has(effort)) {
        return {
            mode: 'override',
            effort,
            budget,
            fields: { reasoning_effort: effort, include_reasoning: true },
        };
    }
    return { mode: 'follow_st', effort: null, budget, fields: {} };
}

// Extracts visible text (t), structured reasoning (r), and thought/thinking signatures (sig)
// across SillyTavern ChatCompletionService chunks, OpenAI/OpenRouter, Anthropic SSE, Gemini, and Mistral.
export function deepExtract(obj) {
    if (!obj || typeof obj !== 'object') return { t: '', r: null, sig: null, isSigDelta: false };
    let r = null;
    let t = '';
    let sig = null;
    let isSigDelta = false;

    // Anthropic Messages API streaming deltas (direct/custom endpoint)
    if (obj.type === 'content_block_delta' && obj.delta && typeof obj.delta === 'object') {
        if (obj.delta.type === 'thinking_delta' && typeof obj.delta.thinking === 'string') {
            r = obj.delta.thinking || null;
        } else if (obj.delta.type === 'text_delta' && typeof obj.delta.text === 'string') {
            t = obj.delta.text;
        } else if (obj.delta.type === 'signature_delta' && typeof obj.delta.signature === 'string') {
            sig = obj.delta.signature || null;
            isSigDelta = true;
        }
        return { t, r, sig, isSigDelta };
    }

    if (typeof obj.state?.reasoning === 'string' && obj.state.reasoning !== '') r = obj.state.reasoning;
    else if (typeof obj.reasoning === 'string' && obj.reasoning !== '') r = obj.reasoning;
    else if (typeof obj.reasoning_content === 'string' && obj.reasoning_content !== '') r = obj.reasoning_content;
    else if (typeof obj.thinking === 'string' && obj.thinking !== '') r = obj.thinking;
    else if (typeof obj.original_response?.choices?.[0]?.message?.reasoning === 'string' && obj.original_response.choices[0].message.reasoning !== '') r = obj.original_response.choices[0].message.reasoning;
    else if (typeof obj.original_response?.choices?.[0]?.message?.reasoning_content === 'string' && obj.original_response.choices[0].message.reasoning_content !== '') r = obj.original_response.choices[0].message.reasoning_content;
    else if (typeof obj.choices?.[0]?.message?.reasoning === 'string' && obj.choices[0].message.reasoning !== '') r = obj.choices[0].message.reasoning;
    else if (typeof obj.choices?.[0]?.message?.reasoning_content === 'string' && obj.choices[0].message.reasoning_content !== '') r = obj.choices[0].message.reasoning_content;
    else if (typeof obj.choices?.[0]?.delta?.reasoning === 'string' && obj.choices[0].delta.reasoning !== '') r = obj.choices[0].delta.reasoning;
    else if (typeof obj.choices?.[0]?.delta?.reasoning_content === 'string' && obj.choices[0].delta.reasoning_content !== '') r = obj.choices[0].delta.reasoning_content;

    // Thought signature from ST stream state or top-level fields
    if (typeof obj.state?.signature === 'string' && obj.state.signature) sig = obj.state.signature;
    else if (typeof obj.signature === 'string' && obj.signature) sig = obj.signature;
    else if (typeof obj.original_response?.signature === 'string' && obj.original_response.signature) sig = obj.original_response.signature;

    // OpenRouter reasoning_details array (reasoning.text / reasoning.summary / signature)
    const orDetailSources = [
        obj.reasoning_details,
        obj.original_response?.reasoning_details,
        obj.choices?.[0]?.message?.reasoning_details,
        obj.choices?.[0]?.delta?.reasoning_details,
        obj.original_response?.choices?.[0]?.message?.reasoning_details,
    ].filter(Array.isArray);
    if (orDetailSources.length > 0) {
        const orTexts = [];
        for (const list of orDetailSources) {
            for (const item of list) {
                if (!item || typeof item !== 'object') continue;
                if (!sig && typeof item.signature === 'string' && item.signature) sig = item.signature;
                if (item.type === 'reasoning.text' && typeof item.text === 'string' && item.text) orTexts.push(item.text);
                else if (item.type === 'reasoning.summary' && typeof item.summary === 'string' && item.summary) orTexts.push(item.summary);
            }
        }
        if (!r && orTexts.length > 0) r = orTexts.join('\n\n');
    }

    // Gemini parts (thought text + thoughtSignature)
    const getGeminiParts = (src) => {
        if (Array.isArray(src?.responseContent?.parts)) return src.responseContent.parts;
        if (Array.isArray(src?.candidates?.[0]?.content?.parts)) return src.candidates[0].content.parts;
        return [];
    };
    const geminiParts = [...getGeminiParts(obj), ...getGeminiParts(obj.original_response)];
    if (geminiParts.length > 0) {
        if (!sig) {
            for (const p of geminiParts) {
                const s = p?.thoughtSignature || p?.thought_signature;
                if (typeof s === 'string' && s) { sig = s; break; }
            }
        }
        if (!r) {
            const geminiThoughts = geminiParts.filter(p => p.thought || p.thought === null).map(p => p.text).filter(Boolean);
            if (geminiThoughts.length > 0) r = geminiThoughts.join('\n\n');
        }
    }

    // Claude content blocks (thinking + signature)
    const getClaudeParts = (src) => Array.isArray(src?.content) ? src.content : [];
    const claudeParts = [...getClaudeParts(obj), ...getClaudeParts(obj.original_response)];
    if (claudeParts.length > 0) {
        if (!sig) {
            for (const p of claudeParts) {
                if (p?.type === 'thinking' && typeof p.signature === 'string' && p.signature) { sig = p.signature; break; }
            }
        }
        if (!r) {
            const claudeThoughts = claudeParts.filter(p => p.type === 'thinking').map(p => p.thinking).filter(Boolean);
            if (claudeThoughts.length > 0) r = claudeThoughts.join('\n\n');
        }
    }

    if (!r) {
        const getMistralContent = (src) => Array.isArray(src?.choices?.[0]?.message?.content) ? src.choices[0].message.content : [];
        const mistralParts = [...getMistralContent(obj), ...getMistralContent(obj.original_response)];
        let mistralThoughts = [];
        for (const part of mistralParts) {
            if (Array.isArray(part.thinking)) mistralThoughts.push(...part.thinking.map(x => x.text).filter(Boolean));
            else if (part.type === 'thinking' || part.thinking) mistralThoughts.push(typeof part.thinking === 'string' ? part.thinking : part.text);
        }
        if (mistralThoughts.length > 0) r = mistralThoughts.join('\n\n');
    }

    if (typeof obj.text === 'string' && obj.text !== '') t = obj.text;
    else if (typeof obj.content === 'string' && obj.content !== '') t = obj.content;
    else if (Array.isArray(obj.content)) {
        const textParts = obj.content.filter(p => p.type === 'text' || (p.text && !p.thought && p.type !== 'thinking')).map(p => p.text).filter(Boolean);
        if (textParts.length > 0) t = textParts.join('\n');
    }
    else if (Array.isArray(obj.responseContent?.parts)) {
        const textParts = obj.responseContent.parts.filter(p => !p.thought && p.thought !== null).map(p => p.text).filter(Boolean);
        if (textParts.length > 0) t = textParts.join('\n');
    }
    else if (typeof obj.message?.content === 'string' && obj.message.content !== '') t = obj.message.content;
    else if (typeof obj.original_response?.choices?.[0]?.message?.content === 'string' && obj.original_response.choices[0].message.content !== '') t = obj.original_response.choices[0].message.content;
    else if (typeof obj.choices?.[0]?.message?.content === 'string' && obj.choices[0].message.content !== '') t = obj.choices[0].message.content;
    else if (typeof obj.choices?.[0]?.delta?.content === 'string' && obj.choices[0].delta.content !== '') t = obj.choices[0].delta.content;
    else if (typeof obj.choices?.[0]?.text === 'string' && obj.choices[0].text !== '') t = obj.choices[0].text;
    else if (typeof obj.results?.[0]?.text === 'string' && obj.results[0].text !== '') t = obj.results[0].text;
    else if (Array.isArray(obj.original_response?.candidates?.[0]?.content?.parts)) {
        const textParts = obj.original_response.candidates[0].content.parts.filter(p => !p.thought && p.thought !== null).map(p => p.text).filter(Boolean);
        if (textParts.length > 0) t = textParts.join('\n');
    }
    else if (Array.isArray(obj.candidates?.[0]?.content?.parts)) {
        const textParts = obj.candidates[0].content.parts.filter(p => !p.thought && p.thought !== null).map(p => p.text).filter(Boolean);
        if (textParts.length > 0) t = textParts.join('\n');
    }

    return { t, r, sig, isSigDelta };
}

export async function callGenerate(session, settings, pendingText, onChunk) {
    const ctx = SillyTavern.getContext();
    const messages = await assembleMessages(session, settings, pendingText);
    const maxTokens = parseInt(settings.maxTokens) || 8200;

    const abort = new AbortController();
    state.abortController = abort;

    const streamSetting = settings.forceStreaming;
    let useStream;

    if (streamSetting === 'on' || streamSetting === true) {
        useStream = true;
    } else if (streamSetting === 'off') {
        useStream = false;
    } else {
        useStream = !!(document.getElementById('stream_toggle')?.checked
            ?? ctx.chatCompletionSettings?.stream_openai
            ?? ctx.textCompletionSettings?.streaming
            ?? true);
    }

    const live = _getLiveConnection(ctx);
    const reasoningParams = resolveReasoningParams(settings, live);

    if (settings.connectionSource === 'custom') {
        let text = '';
        let reasoning = null;
        let signature = null;
        let reasoningStartMs = null;
        let finalReasoningMs = null;
        let reasoningDone = false;
        let customFinishReason = null;

        try {
            const url = (settings.customUrl || 'http://localhost:5000/v1').replace(/\/+$/, '') + '/chat/completions';
            const payload = {
                model: settings.customModel || 'gpt-3.5-turbo',
                messages: messages,
                max_tokens: maxTokens,
                stream: useStream
            };
            if (reasoningParams.mode === 'override') {
                payload.reasoning_effort = reasoningParams.effort;
                if (reasoningParams.budget > 0) {
                    if (String(payload.model || '').toLowerCase().includes('claude')) {
                        payload.thinking = { type: 'enabled', budget_tokens: reasoningParams.budget };
                    } else {
                        payload.reasoning = { effort: reasoningParams.effort, max_tokens: reasoningParams.budget };
                    }
                }
            }
            const headers = { 'Content-Type': 'application/json' };
            if (settings.customKey) headers['Authorization'] = `Bearer ${settings.customKey}`;

            const res = await fetch(url, {
                method: 'POST',
                headers,
                body: JSON.stringify(payload),
                signal: abort.signal
            });

            if (!res.ok) {
                const errText = await res.text().catch(() => res.statusText);
                throw new Error(`Custom API Error ${res.status}: ${errText}`);
            }

            if (useStream) {
                const reader = res.body.getReader();
                const decoder = new TextDecoder("utf-8");
                let buffer = "";

                while (true) {
                    if (abort.signal.aborted) { state.abortController = null; return null; }
                    const { done, value } = await reader.read();
                    if (done) break;

                    buffer += decoder.decode(value, { stream: true });
                    const lines = buffer.split('\n');
                    buffer = lines.pop();

                    for (const line of lines) {
                        const l = line.trim();
                        if (!l || l.startsWith(':') || l === 'data: [DONE]') continue;
                        if (l.startsWith('data: ')) {
                            try {
                                const data = JSON.parse(l.slice(6));
                                const fr = data?.choices?.[0]?.finish_reason || data?.delta?.stop_reason || data?.stop_reason || data?.candidates?.[0]?.finishReason;
                                if (fr) customFinishReason = fr;
                                const ext = deepExtract(data);
                                if (ext.t) text += ext.t;
                                if (ext.r) {
                                    if (reasoningStartMs === null) reasoningStartMs = performance.now();
                                    reasoning = (reasoning || '') + ext.r;
                                }
                                if (ext.sig) {
                                    signature = ext.isSigDelta ? (signature || '') + ext.sig : ext.sig;
                                }
                                if (text.trim().length > 0 && !reasoningDone && reasoning) {
                                    reasoningDone = true;
                                    finalReasoningMs = performance.now() - reasoningStartMs;
                                }
                                if (typeof onChunk === 'function') {
                                    const rMs = reasoningDone && finalReasoningMs !== null
                                        ? finalReasoningMs
                                        : (reasoningStartMs !== null ? performance.now() - reasoningStartMs : null);
                                    onChunk(text, reasoning, rMs, reasoningDone);
                                }
                            } catch (e) {}
                        }
                    }
                }
                if (reasoningStartMs !== null && finalReasoningMs === null) {
                    finalReasoningMs = performance.now() - reasoningStartMs;
                }
            } else {
                const data = await res.json();
                customFinishReason = data?.choices?.[0]?.finish_reason || data?.stop_reason || data?.candidates?.[0]?.finishReason || null;
                const ext = deepExtract(data);
                text = ext.t || '';
                reasoning = ext.r;
                signature = ext.sig || null;
            }
        } catch (e) {
            state.abortController = null;
            if (abort.signal.aborted || e?.name === 'AbortError') return null;
            throw e;
        }

        state.abortController = null;
        return { text: text.trim(), reasoning, reasoningMs: finalReasoningMs, signature, isMaxTokens: isMaxTokensReason(customFinishReason) };
    }

    const service = ctx.ConnectionManagerRequestService;
    let profiles = [];
    if (service && typeof service.getSupportedProfiles === 'function') {
        profiles = service.getSupportedProfiles();
    } else {
        profiles = ctx.extensionSettings?.connectionManager?.profiles || [];
    }

    let useConnectionManager = false;
    let profileId = null;

    if (settings.connectionSource === 'profile') {
        if (settings.connectionProfileId) {
            const found = profiles.find(p =>
                p.id === settings.connectionProfileId || p.name === settings.connectionProfileId
            );
            if (found) {
                profileId = found.id;
                useConnectionManager = true;
            } else {
                throw new Error(`Connection profile "${settings.connectionProfileId}" not found. Available: ${profiles.map(p => p.name).join(', ') || 'None'}`);
            }
        } else {
            throw new Error('No profile selected in ST-Copilot settings.');
        }
    }

    // "Use Currently Selected API": send through ST's live API settings so the request uses
    // the model selected right now. The selected Connection Manager profile is only a
    // fallback for APIs the live services below can't drive, since it carries the model
    // saved in the profile, which goes stale as soon as the user switches models.
    const liveCC = settings.connectionSource === 'profile' ? {} : _liveChatCompletionFields(live);
    const canUseLive = (live.mainApi === 'openai' && !!ctx.ChatCompletionService)
        || (live.mainApi === 'textgenerationwebui' && !!ctx.TextCompletionService);

    if (settings.connectionSource !== 'profile' && !canUseLive) {
        const domSelect = document.getElementById('connection_profiles');
        if (domSelect && domSelect.value) {
            profileId = domSelect.value;
        } else if (ctx.extensionSettings?.connectionManager?.selectedProfile) {
            profileId = ctx.extensionSettings.connectionManager.selectedProfile;
        }

        if (profileId) {
            useConnectionManager = true;
        }
    }

    const sendLive = (stream) => {
        if (live.mainApi === 'openai' && ctx.ChatCompletionService) {
            return ctx.ChatCompletionService.processRequest({
                messages: messages,
                max_tokens: maxTokens,
                stream,
                ...liveCC,
                ...(reasoningParams.mode !== 'follow_st' ? reasoningParams.fields : {}),
            }, { presetName: live.settings?.preset_settings_openai }, false, abort.signal);
        }
        if (live.mainApi === 'textgenerationwebui' && ctx.TextCompletionService) {
            return ctx.TextCompletionService.processRequest({
                prompt: messages,
                max_tokens: maxTokens,
                stream
            }, { presetName: live.settings?.preset_settings_textgenerationwebui }, false, abort.signal);
        }
        throw new Error('No active API connection found. Please select a profile in Connection Manager or configure the main API.');
    };

    let asyncGeneratorFn;
    const origFetch = window.fetch;
    // Background read of a clone of the provider response, to learn why it stopped.
    let diagPromise = null;
    const withDiag = async result => {
        const diag = diagPromise ? await Promise.race([diagPromise, new Promise(r => setTimeout(() => r(null), 2000))]) : null;
        if (diag) {
            result.diag = diag;
            if (!result.isMaxTokens && isMaxTokensReason(diag.finishReason)) result.isMaxTokens = true;
            // Keep reply text out of the log unless the reply is short (empty or a lone tool call),
            // which is exactly when seeing it is needed to diagnose a dead end.
            const { providerTextHead, ...rest } = diag;
            const short = (result.text?.length || 0) < 400;
            _dbgAdd('GEN_PROVIDER_DIAG', {
                ...rest, textChars: result.text?.length || 0, hasReasoning: !!result.reasoning,
                ...(short ? { replyPreview: (result.text || '').slice(0, 400), providerTextHead } : {}),
            });
        }
        return result;
    };

    window.fetch = async function(...args) {
        let requestUrl = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url ? args[0].url : '');
        if ((requestUrl.includes('/generate') || requestUrl.includes('/caption-image')) && args[1] && typeof args[1].body === 'string') {
            try {
                let reqBody = JSON.parse(args[1].body);
                let changed = false;

                // Apply Copilot's explicit Thinking Effort override if set; leave SillyTavern's
                // own reasoning_effort ('auto' / 'min' / 'max' / etc.) untouched when 'follow_st'.
                if (requestUrl.includes('/chat-completions/generate')) {
                    if (reasoningParams.mode === 'off') {
                        reqBody.include_reasoning = false;
                        if (reqBody.reasoning_effort !== undefined) delete reqBody.reasoning_effort;
                        if (reqBody.reasoning !== undefined) delete reqBody.reasoning;
                        changed = true;
                    } else if (reasoningParams.mode === 'override') {
                        reqBody.reasoning_effort = reasoningParams.effort;
                        reqBody.include_reasoning = true;
                        if (reqBody.reasoning && typeof reqBody.reasoning === 'object') {
                            reqBody.reasoning.effort = reasoningParams.effort;
                        }
                        changed = true;
                    }
                }

                // Applying the saved preset can put the preset's own source/model back in.
                if (requestUrl.includes('/chat-completions/generate') && liveCC.chat_completion_source) {
                    for (const [k, v] of Object.entries(liveCC)) {
                        if (reqBody[k] !== v) { reqBody[k] = v; changed = true; }
                    }
                }

                if (reqBody.custom_prompt_post_processing === '') { delete reqBody.custom_prompt_post_processing; changed = true; }
                if (reqBody.request_image_resolution === '') { delete reqBody.request_image_resolution; changed = true; }
                if (reqBody.request_image_aspect_ratio === '') { delete reqBody.request_image_aspect_ratio; changed = true; }

                if (reqBody.chat_completion_source === 'zai' || (typeof reqBody.model === 'string' && reqBody.model.toLowerCase().includes('glm'))) {
                    if (reqBody.reasoning_effort !== undefined) { delete reqBody.reasoning_effort; changed = true; }
                    if (reqBody.reasoning !== undefined) { delete reqBody.reasoning; changed = true; }
                    if (Array.isArray(reqBody.messages)) {
                        reqBody.messages.forEach(m => { if (m.name !== undefined) { delete m.name; changed = true; } });
                    }
                }

                if (changed) args[1].body = JSON.stringify(reqBody);
            } catch (_) {}
        }
        const res = await origFetch.apply(this, args);
        if (requestUrl.includes('/generate')) {
            try { diagPromise = diagnoseResponse(res.clone()); } catch (_) {}
        }
        return res;
    };

    try {
        if (useConnectionManager && service && typeof service.sendRequest === 'function') {
            asyncGeneratorFn = await service.sendRequest(profileId, messages, maxTokens, {
                stream: useStream,
                signal: abort.signal,
                extractData: false,
                includePreset: true
            });
        } else {
            asyncGeneratorFn = await sendLive(useStream);
        }
    } catch (e) {
        if (useStream && !abort.signal.aborted && e?.name !== 'AbortError' && e?.message !== 'userStopped') {
            console.warn(`[${EXT_DISPLAY}] Streaming failed, falling back to non-streaming:`, e);
            _dbgAdd('GEN_STREAM_FALLBACK', { error: e.message || String(e) });
            useStream = false;
            try {
                if (useConnectionManager && service && typeof service.sendRequest === 'function') {
                    asyncGeneratorFn = await service.sendRequest(profileId, messages, maxTokens, {
                        stream: false,
                        signal: abort.signal,
                        extractData: false,
                        includePreset: true
                    });
                } else {
                    asyncGeneratorFn = await sendLive(false);
                }
            } catch (err2) {
                state.abortController = null;
                if (abort.signal.aborted || err2?.name === 'AbortError' || err2?.message === 'userStopped') return null;
                if (err2.cause) err2.message = `${err2.message} — CAUSE: ${err2.cause.message || String(err2.cause)}`;
                throw err2;
            }
        } else {
            state.abortController = null;
            if (abort.signal.aborted || e?.name === 'AbortError' || e?.message === 'userStopped') return null;
            if (e.cause) e.message = `${e.message} — CAUSE: ${e.cause.message || String(e.cause)}`;
            throw e;
        }
    } finally {
        window.fetch = origFetch;
    }

    let text = '';
    let reasoning = null;
    let signature = null;
    let reasoningStartMs = null;
    let finalReasoningMs = null;
    let reasoningDone = false;

    const isGen = typeof asyncGeneratorFn === 'function' ||
        (asyncGeneratorFn != null && typeof asyncGeneratorFn[Symbol.asyncIterator] === 'function') ||
        (asyncGeneratorFn != null && typeof asyncGeneratorFn.next === 'function');

    let lastValue = null;

    if (!isGen) {
        const value = asyncGeneratorFn;
        if (typeof value === 'string') {
            text = value.trim();
        } else {
            const ext = deepExtract(value);
            text = ext.t.trim();
            reasoning = ext.r;
            signature = ext.sig || null;
            lastValue = value;
        }

        const finishReason = lastValue?.finish_reason || lastValue?.state?.finish_reason || lastValue?.stop_reason || lastValue?.candidates?.[0]?.finishReason;
        const isMaxTokens = isMaxTokensReason(finishReason);

        state.abortController = null;
        return withDiag({ text, reasoning, reasoningMs: null, signature, isMaxTokens });
    }

    const gen = typeof asyncGeneratorFn === 'function' ? asyncGeneratorFn() : asyncGeneratorFn;

    try {
        while (true) {
            if (abort.signal.aborted) { state.abortController = null; return null; }
            const { value, done } = await gen.next();
            if (done) {
                if (value) lastValue = value;
                break;
            }
            lastValue = value;

            const ext = deepExtract(value);
            // Never overwrite accumulated visible text with an empty trailing metadata chunk.
            if (ext.t !== '') text = ext.t;
            if (ext.sig) {
                signature = ext.isSigDelta ? (signature || '') + ext.sig : ext.sig;
            }
            const newReasoning = ext.r;

            if (newReasoning) {
                if (reasoningStartMs === null) reasoningStartMs = performance.now();
                reasoning = newReasoning;
            }
            if (text.trim().length > 0 && !reasoningDone && reasoning) {
                reasoningDone = true;
                finalReasoningMs = performance.now() - reasoningStartMs;
            }

            if (typeof onChunk === 'function') {
                const reasoningMs = reasoningDone && finalReasoningMs !== null
                    ? finalReasoningMs
                    : (reasoningStartMs !== null ? performance.now() - reasoningStartMs : null);
                onChunk(text, reasoning, reasoningMs, reasoningDone);
            }
        }
    } catch (e) {
        state.abortController = null;
        if (abort.signal.aborted || e?.name === 'AbortError' || e?.message === 'userStopped') return null;
        throw e;
    }

    if (reasoningStartMs !== null && finalReasoningMs === null) {
        finalReasoningMs = performance.now() - reasoningStartMs;
    }

    const finishReason = lastValue?.finish_reason || lastValue?.state?.finish_reason || lastValue?.stop_reason || lastValue?.candidates?.[0]?.finishReason;
    const isMaxTokens = isMaxTokensReason(finishReason);

    state.abortController = null;
    return withDiag({ text: text.trim(), reasoning, reasoningMs: finalReasoningMs, signature, isMaxTokens });
}
