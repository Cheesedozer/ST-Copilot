// Provider transport, live connection resolution, reasoning effort mapping,
// response/stream extraction, and accurate thinking-duration timing.

import { EXT_DISPLAY } from '../constants.js';
import { state } from '../state.js';
import { _dbgAdd } from '../utils/util-debug.js';
import { diagnoseResponse, isMaxTokensReason } from '../utils/util-stream-diag.js';
import { assembleMessages } from './prompt-builder.js';
import { tapRequest } from './request-tap.js';

// Chat-completion sources whose model setting is not stored under `${source}_model`.
const CC_MODEL_KEYS = { makersuite: 'google_model' };

// Reads the API the user has selected in SillyTavern right now. The live settings are the
// source of truth for "Use Currently Selected API": a Connection Manager profile or a saved
// preset only holds the model it had when it was last saved, so switching e.g. from Claude
// to Gemini without re-saving it would otherwise keep sending requests to the old model.
export function _getLiveConnection(ctx) {
    const mainApi = ctx.mainApi
        || (typeof document !== 'undefined' ? document.getElementById('main_api')?.value : null) || null;
    if (mainApi === 'openai') {
        const oai = ctx.chatCompletionSettings || {};
        const source = oai.chat_completion_source || null;
        let model = null;
        if (typeof ctx.getChatCompletionModel === 'function') {
            try { model = ctx.getChatCompletionModel(oai) || null; } catch (_) {}
        }
        if (!model && source) model = oai[CC_MODEL_KEYS[source] || `${source}_model`] || null;
        return { mainApi, source, model, settings: oai };
    }
    if (mainApi === 'textgenerationwebui') {
        const tg = ctx.textCompletionSettings || {};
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

const isAbort = (err, signal) => signal.aborted || err?.name === 'AbortError' || err?.message === 'userStopped';

const finishReasonOf = data => data?.choices?.[0]?.finish_reason || data?.finish_reason || data?.state?.finish_reason
    || data?.delta?.stop_reason || data?.stop_reason || data?.candidates?.[0]?.finishReason || null;

/** Collects a reply as it arrives, and times how long the model thought before it started writing. */
class ReplyCollector {
    text = '';
    reasoning = null;
    signature = null;
    finishReason = null;
    #startedAt = null;
    #thoughtMs = null;

    constructor(onChunk) { this.onChunk = onChunk; }

    /** @param {boolean} isDelta whether chunks hold only new text, or everything so far */
    add(data, isDelta) {
        const { t, r, sig, isSigDelta } = deepExtract(data);
        // An empty trailing metadata chunk must not replace the text collected so far.
        if (t) this.text = isDelta ? this.text + t : t;
        if (r) {
            this.#startedAt ??= performance.now();
            this.reasoning = isDelta ? (this.reasoning || '') + r : r;
        }
        if (sig) this.signature = isSigDelta ? (this.signature || '') + sig : sig;
        if (this.text.trim() && this.reasoning) this.#thoughtMs ??= this.#elapsed();
        const isDone = this.#thoughtMs !== null;
        this.onChunk?.(this.text, this.reasoning, this.#thoughtMs ?? this.#elapsed(), isDone);
    }

    #elapsed() { return this.#startedAt === null ? null : performance.now() - this.#startedAt; }

    result() {
        return {
            text: this.text.trim(),
            reasoning: this.reasoning,
            reasoningMs: this.#thoughtMs ?? this.#elapsed(),
            signature: this.signature,
            isMaxTokens: isMaxTokensReason(this.finishReason),
        };
    }
}

/** Reads a reply that arrived in one piece. There is nothing to time. */
function _readWhole(data) {
    const { t, r, sig } = typeof data === 'string' ? { t: data } : deepExtract(data);
    return { text: (t || '').trim(), reasoning: r || null, reasoningMs: null, signature: sig || null, isMaxTokens: isMaxTokensReason(finishReasonOf(data)) };
}

function _wantsStream(ctx, settings) {
    if (settings.forceStreaming === 'on' || settings.forceStreaming === true) return true;
    if (settings.forceStreaming === 'off') return false;
    return !!(document.getElementById('stream_toggle')?.checked
        ?? ctx.chatCompletionSettings?.stream_openai
        ?? ctx.textCompletionSettings?.streaming
        ?? true);
}

// ─── Custom endpoint ─────────────────────────────────────────────────────────

/** Sends straight to the OpenAI-compatible URL from Copilot's own settings. */
async function _callCustomEndpoint({ settings, messages, maxTokens, stream, reasoningParams, signal, onChunk }) {
    const url = (settings.customUrl || 'http://localhost:5000/v1').replace(/\/+$/, '') + '/chat/completions';
    const payload = { model: settings.customModel || 'gpt-3.5-turbo', messages: _withoutSignatures(messages), max_tokens: maxTokens, stream };
    if (reasoningParams.mode === 'override') {
        const { effort, budget } = reasoningParams;
        payload.reasoning_effort = effort;
        if (budget > 0) {
            if (String(payload.model).toLowerCase().includes('claude')) payload.thinking = { type: 'enabled', budget_tokens: budget };
            else payload.reasoning = { effort, max_tokens: budget };
        }
    }
    const headers = { 'Content-Type': 'application/json' };
    if (settings.customKey) headers['Authorization'] = `Bearer ${settings.customKey}`;

    const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(payload), signal });
    if (!res.ok) throw new Error(`Custom API Error ${res.status}: ${await res.text().catch(() => res.statusText)}`);
    if (!stream) return _readWhole(await res.json());

    const reply = new ReplyCollector(onChunk);
    for await (const data of _readServerEvents(res.body, signal)) {
        reply.finishReason = finishReasonOf(data) || reply.finishReason;
        reply.add(data, true);
    }
    return signal.aborted ? null : reply.result();
}

/** Yields the JSON payload of each "data:" line. */
async function* _readServerEvents(body, signal) {
    const reader = body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    while (!signal.aborted) {
        const { done, value } = await reader.read();
        if (done) return;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop();
        for (const line of lines) {
            const payload = line.trim().match(/^data: (.*)$/)?.[1];
            if (!payload || payload === '[DONE]') continue;
            let data;
            try { data = JSON.parse(payload); } catch { continue; } // not JSON: nothing to show
            yield data;
        }
    }
}

// ─── Host connection ─────────────────────────────────────────────────────────

const _canUseLive = (ctx, live) => (live.mainApi === 'openai' && !!ctx.ChatCompletionService)
    || (live.mainApi === 'textgenerationwebui' && !!ctx.TextCompletionService);

/**
 * The Connection Manager profile to send through, or null to use the host's live API settings.
 *
 * "Use Currently Selected API" goes through the live settings so the request uses the model
 * selected right now. The selected profile is only a fallback for APIs the live services can't
 * drive, since it carries the model saved in the profile, which goes stale as soon as the user
 * switches models.
 */
function _resolveProfileId(ctx, settings, live) {
    if (settings.connectionSource === 'profile') {
        const wanted = settings.connectionProfileId;
        if (!wanted) throw new Error('No profile selected in ST-Copilot settings.');
        const profiles = ctx.ConnectionManagerRequestService?.getSupportedProfiles?.()
            ?? ctx.extensionSettings?.connectionManager?.profiles ?? [];
        const found = profiles.find(p => p.id === wanted || p.name === wanted);
        if (!found) throw new Error(`Connection profile "${wanted}" not found. Available: ${profiles.map(p => p.name).join(', ') || 'None'}`);
        return found.id;
    }
    if (_canUseLive(ctx, live)) return null;
    return document.getElementById('connection_profiles')?.value || ctx.extensionSettings?.connectionManager?.selectedProfile || null;
}

/**
 * Whether the host can send a thought signature back to this model. Only Gemini takes them, as in
 * SillyTavern's own chat. For other sources the host passes the field on as it is, and Claude
 * rejects requests with fields it does not know.
 */
function _takesSignatures({ chat_completion_source: source, model }) {
    if (['makersuite', 'vertexai', 'gemini_interactions'].includes(source)) return true;
    return ['openrouter', 'linkapi'].includes(source) && /gemini/i.test(model || '');
}

const _withoutSignatures = messages => messages.map(({ signature: _signature, ...message }) => message);

/** Last changes to the request body, after the host has applied the preset (see request-tap.js). */
function _adjustRequest(body, url, reasoningParams, liveFields) {
    if (url.includes('/chat-completions/generate')) {
        // The preset can bring its own reasoning settings; an explicit Thinking Effort wins.
        // With 'follow_st', SillyTavern's own reasoning_effort stays as it is.
        if (reasoningParams.mode === 'off') {
            body.include_reasoning = false;
            delete body.reasoning_effort;
            delete body.reasoning;
        } else if (reasoningParams.mode === 'override') {
            body.reasoning_effort = reasoningParams.effort;
            body.include_reasoning = true;
            if (body.reasoning && typeof body.reasoning === 'object') body.reasoning.effort = reasoningParams.effort;
        }
        // Applying the saved preset can put the preset's own source/model back in.
        if (liveFields.chat_completion_source) Object.assign(body, liveFields);
        if (Array.isArray(body.messages) && !_takesSignatures(body)) body.messages = _withoutSignatures(body.messages);
    }

    for (const key of ['custom_prompt_post_processing', 'request_image_resolution', 'request_image_aspect_ratio']) {
        if (body[key] === '') delete body[key];
    }

    if (body.chat_completion_source === 'zai' || (typeof body.model === 'string' && body.model.toLowerCase().includes('glm'))) {
        delete body.reasoning_effort;
        delete body.reasoning;
        if (Array.isArray(body.messages)) body.messages.forEach(m => { delete m.name; });
    }
}

/** Adds what the provider's raw response said about why it stopped. */
async function _withDiagnosis(result, diagnosis) {
    const diag = diagnosis ? await Promise.race([diagnosis, new Promise(r => setTimeout(() => r(null), 2000))]) : null;
    if (!diag) return result;
    result.diag = diag;
    if (isMaxTokensReason(diag.finishReason)) result.isMaxTokens = true;
    // Keep reply text out of the log unless the reply is short (empty or a lone tool call),
    // which is exactly when seeing it is needed to diagnose a dead end.
    const { providerTextHead, ...rest } = diag;
    const short = result.text.length < 400;
    _dbgAdd('GEN_PROVIDER_DIAG', {
        ...rest, textChars: result.text.length, hasReasoning: !!result.reasoning,
        ...(short ? { replyPreview: result.text.slice(0, 400), providerTextHead } : {}),
    });
    return result;
}

async function _callHost({ ctx, settings, messages, maxTokens, stream, live, reasoningParams, signal, onChunk }) {
    const profileId = _resolveProfileId(ctx, settings, live);
    const liveFields = settings.connectionSource === 'profile' ? {} : _liveChatCompletionFields(live);
    let diagnosis = null;
    let keepSignature = true;
    const tap = tapRequest({
        transform: (body, url) => {
            _adjustRequest(body, url, reasoningParams, liveFields);
            keepSignature = _takesSignatures(body);
        },
        onResponse: response => { diagnosis = diagnoseResponse(response); },
    });

    const send = stream => {
        if (profileId && ctx.ConnectionManagerRequestService) {
            return ctx.ConnectionManagerRequestService.sendRequest(profileId, messages, maxTokens,
                { stream, signal, extractData: false, includePreset: true },
                { ...reasoningParams.fields, ...tap.fields });
        }
        if (live.mainApi === 'openai' && ctx.ChatCompletionService) {
            return ctx.ChatCompletionService.processRequest(
                { messages, max_tokens: maxTokens, stream, ...liveFields, ...reasoningParams.fields, ...tap.fields },
                { presetName: live.settings?.preset_settings_openai }, false, signal);
        }
        if (live.mainApi === 'textgenerationwebui' && ctx.TextCompletionService) {
            return ctx.TextCompletionService.processRequest(
                { prompt: messages, max_tokens: maxTokens, stream, ...tap.fields },
                { presetName: live.settings?.preset_settings_textgenerationwebui }, false, signal);
        }
        throw new Error('No active API connection found. Please select a profile in Connection Manager or configure the main API.');
    };

    let response;
    try {
        try {
            response = await send(stream);
        } catch (e) {
            if (!stream || isAbort(e, signal)) throw e;
            console.warn(`[${EXT_DISPLAY}] Streaming failed, falling back to non-streaming:`, e);
            _dbgAdd('GEN_STREAM_FALLBACK', { error: e.message || String(e) });
            response = await send(false);
        }
    } catch (e) {
        if (e?.cause && !isAbort(e, signal)) e.message = `${e.message} — CAUSE: ${e.cause.message || String(e.cause)}`;
        throw e;
    } finally {
        tap.release();
    }

    // A signature this model cannot take back must not be saved: a later switch to Gemini would send it.
    const finish = result => _withDiagnosis(keepSignature ? result : { ...result, signature: null }, diagnosis);
    const chunks = typeof response === 'function' ? response() : response;
    if (typeof chunks?.next !== 'function' && typeof chunks?.[Symbol.asyncIterator] !== 'function') {
        return finish(_readWhole(response));
    }

    const reply = new ReplyCollector(onChunk);
    const iterator = typeof chunks.next === 'function' ? chunks : chunks[Symbol.asyncIterator]();
    let last = null;
    while (true) {
        if (signal.aborted) return null;
        const { value, done } = await iterator.next();
        if (value) last = value; // the closing value can carry the finish reason
        if (done) break;
        reply.add(value, false);
    }
    reply.finishReason = finishReasonOf(last);
    return finish(reply.result());
}

/**
 * Asks the model for a reply. Returns null when the user stopped it.
 * onChunk(text, reasoning, reasoningMs, reasoningDone) gets everything received so far.
 */
export async function callGenerate(session, settings, pendingText, onChunk) {
    const ctx = SillyTavern.getContext();
    const messages = await assembleMessages(session, settings, pendingText);
    const abort = new AbortController();
    state.abortController = abort;
    const live = _getLiveConnection(ctx);
    const request = {
        ctx, settings, messages, live, onChunk,
        maxTokens: parseInt(settings.maxTokens) || 8200,
        stream: _wantsStream(ctx, settings),
        reasoningParams: resolveReasoningParams(settings, live),
        signal: abort.signal,
    };
    try {
        return await (settings.connectionSource === 'custom' ? _callCustomEndpoint(request) : _callHost(request));
    } catch (e) {
        if (isAbort(e, abort.signal)) return null;
        throw e;
    } finally {
        // A stopped request can end after the next one has started.
        if (state.abortController === abort) state.abortController = null;
    }
}
