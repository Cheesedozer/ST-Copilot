// Boots a real SillyBunny or SillyTavern checkout with this extension installed and uses it
// the way a person would. Only the AI provider is faked.
//
//   HOST_DIR=/path/to/SillyBunny npm run test:browser
//
// HOST_DIR must have its dependencies installed. Data goes to a temporary folder, so the
// checkout's own chats and settings are never touched. Set SHOT_DIR to keep screenshots.
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const { chromium } = createRequire(import.meta.url)('playwright');
const repo = path.resolve(import.meta.dirname, '../..');
const hostDir = process.env.HOST_DIR && path.resolve(process.env.HOST_DIR);
if (!hostDir || !existsSync(path.join(hostDir, 'server.js'))) {
    console.error('Set HOST_DIR to a SillyBunny or SillyTavern checkout.');
    process.exit(2);
}

const extDir = path.join(hostDir, 'public/scripts/extensions/third-party/ST-Copilot');
const dataRoot = mkdtempSync(path.join(tmpdir(), 'copilot-smoke-'));
if (existsSync(extDir)) {
    console.error(`${extDir} already exists. Use a checkout without the extension installed.`);
    process.exit(2);
}
mkdirSync(extDir, { recursive: true });
for (const f of ['index.js', 'manifest.json', 'style.css', 'window.html', 'settings.html', 'settings_overlay.html',
    'chat_picker.html', 'lorebook_manager.html', 'character_manager.html']) cpSync(path.join(repo, f), path.join(extDir, f));

const port = await new Promise(resolve => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
        const { port } = probe.address();
        probe.close(() => resolve(port));
    });
});
let serverLog = '';
const server = spawn(process.execPath, ['--no-warnings', 'server.js', '--port', String(port), '--dataRoot', dataRoot, '--browserLaunchEnabled', 'false'],
    { cwd: hostDir, env: { ...process.env, NODE_ENV: 'production' } });
server.stdout.on('data', d => { serverLog += d; });
server.stderr.on('data', d => { serverLog += d; });

const url = `http://127.0.0.1:${port}/`;
let browser;
let failed = 0;

async function waitForServer() {
    const deadline = Date.now() + 120_000;
    while (Date.now() < deadline) {
        if (server.exitCode !== null) throw new Error('The host stopped while starting');
        try { if ((await fetch(url)).status < 500) return; } catch { /* not listening yet */ }
        await new Promise(r => setTimeout(r, 250));
    }
    throw new Error('The host did not start in time');
}

try {
    await waitForServer();
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    page.setDefaultTimeout(6_000);

    const problems = [];
    const isOurs = text => /ST-Copilot|scp-/.test(text);
    page.on('pageerror', e => { if (isOurs(e.stack || '')) problems.push(`page error: ${e.stack}`); });
    page.on('console', m => { if (m.type() === 'error' && isOurs(`${m.text()} ${m.location().url}`)) problems.push(`console error: ${m.text()}`); });
    page.on('response', r => {
        if (r.status() !== 404) return;
        const from = r.request().headers().referer || '';
        if (isOurs(r.url()) || /tokencount|image-captioning/.test(r.url())) problems.push(`404: ${r.url()} ${from}`);
    });

    // Stand in for the AI provider. Replies are queued by the steps below.
    const replies = [];
    const requests = [];
    await page.route('**/api/backends/chat-completions/generate', async route => {
        requests.push(route.request().postDataJSON());
        const { content, finish = 'stop', hang = false, during } = [replies.shift() ?? 'OK'].map(r => typeof r === 'string' ? { content: r } : r)[0];
        if (hang) return; // never answers, until the page aborts the request
        await during?.();
        if (requests.at(-1).stream) {
            const chunk = choice => `data: ${JSON.stringify({ choices: [{ index: 0, ...choice }] })}\n\n`;
            const parts = content.match(/[\s\S]{1,7}/g).map(text => chunk({ delta: { content: text } }));
            await route.fulfill({ contentType: 'text/event-stream', body: `${parts.join('')}${chunk({ delta: {}, finish_reason: finish })}data: [DONE]\n\n` });
            return;
        }
        await route.fulfill({ json: { choices: [{ message: { role: 'assistant', content }, finish_reason: finish }] } });
    });

    let shot = 0;
    async function step(name, fn) {
        const before = problems.length;
        try {
            await fn();
            assert.deepEqual(problems.slice(before), []);
            console.log(`ok   ${name}`);
        } catch (e) {
            failed++;
            console.log(`FAIL ${name}\n     ${String(e.message).replaceAll('\n', '\n     ')}`);
        }
        if (process.env.SHOT_DIR) await page.screenshot({ path: path.join(process.env.SHOT_DIR, `${String(++shot).padStart(2, '0')}.png`) }).catch(() => {});
    }
    // Clicks through the DOM, so first-run dialogs from the host cannot get in the way.
    const click = selector => page.locator(selector).first().evaluate(el => el.click());
    const ctx = (fn, arg) => page.evaluate(`(${fn})(SillyTavern.getContext(), ${JSON.stringify(arg) ?? 'undefined'})`);
    async function openSeraphina() {
        await ctx(async c => {
            await c.getCharacters();
            await c.selectCharacterById(SillyTavern.getContext().characters.findIndex(x => x.name === 'Seraphina'));
        });
        await page.waitForFunction(() => SillyTavern.getContext().chat.length > 0);
    }
    const lastReply = page.locator('.scp-msg.scp-msg-assistant, .scp-msg[data-role="assistant"]').last();
    async function ask(text, ...answers) {
        replies.push(...answers);
        await page.locator('#scp-input').evaluate((el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }, text);
        await click('#scp-send-btn');
        await page.waitForFunction(() => {
            const bar = document.getElementById('scp-thinking-bar');
            return bar && getComputedStyle(bar).display !== 'none';
        }, null, { timeout: 3000 }).catch(() => { /* the fake reply can beat the check */ });
        await page.waitForFunction(() => getComputedStyle(document.getElementById('scp-thinking-bar')).display === 'none');
    }

    await step('loads and adds its button', async () => {
        await page.goto(url);
        await page.waitForFunction(() => document.getElementById('scp-wand-btn') && globalThis.SillyTavern?.getContext, null, { timeout: 60_000 });
        await page.waitForTimeout(1000);
    });

    await step('opens a character and the Copilot window', async () => {
        await openSeraphina();
        await page.locator('#main_api').evaluate(el => { el.value = 'openai'; el.dispatchEvent(new Event('change', { bubbles: true })); });
        await ctx(c => { c.chatCompletionSettings.chat_completion_source = 'openai'; });
        await ctx(c => {
            const s = Object.entries(c.extensionSettings).find(([k]) => /copilot/i.test(k))[1];
            Object.assign(s, { enabled: true, forceStreaming: 'off', connectionSource: 'default', charEditEnabled: true, lorebookManageEnabled: true, chatEditEnabled: true });
        });
        if (!await page.locator('#scp-window').isVisible()) await click('#scp-wand-btn');
        await page.locator('#scp-window').waitFor({ state: 'visible' });
    });

    await step('sends a message and renders the reply', async () => {
        await ask('Hello there', '**Bold** and `code`');
        assert.match(await lastReply.locator('.scp-msg-content').innerHTML(), /<strong>Bold<\/strong>.*<code/);
        assert.ok(JSON.stringify(requests.at(-1).messages).includes('Hello there'));
        assert.ok(!JSON.stringify(requests.at(-1)).includes('__scp_request_id'), 'private marker reached the provider');
    });

    await step('runs a tool call and continues with its result', async () => {
        const sent = requests.length;
        await ask('Look it up', '```tool_call\n{"name":"list_all_lorebooks","input":{}}\n```', 'Tool round finished.');
        assert.equal(requests.length - sent, 2);
        assert.match(await lastReply.innerText(), /Tool round finished/);
    });

    await step('applies a lorebook proposal', async () => {
        const changes = [
            { action: 'create_book', worldName: 'Smoke Book' },
            { action: 'add', worldName: 'Smoke Book', name: 'Smoke Entry', triggers: ['smoke'], content: 'Smoke content.' },
        ];
        await ask('Make a book', `Here:\n\`\`\`lorebook-changes\n${JSON.stringify({ changes })}\n\`\`\``);
        await lastReply.locator('button', { hasText: /^(Apply|Accept)/i }).last().evaluate(el => el.click());
        await page.waitForFunction(async () => {
            const book = await SillyTavern.getContext().loadWorldInfo('Smoke Book').catch(() => null);
            return Object.values(book?.entries || {}).some(e => e.comment === 'Smoke Entry');
        });
    });

    await step('applies a character proposal', async () => {
        await ask('Edit the card', '```character-changes\n<overwrite field="personality">Calm and smoky.</overwrite>\n```');
        await lastReply.locator('button', { hasText: /^(Apply|Accept)/i }).last().evaluate(el => el.click());
        await page.waitForFunction(() => {
            const c = SillyTavern.getContext();
            return c.characters[c.characterId].personality === 'Calm and smoky.';
        });
    });

    await step('undoes a combined character and lorebook proposal', async () => {
        const lore = { changes: [{ action: 'add', worldName: 'Smoke Book', name: 'Second Entry', triggers: ['two'], content: 'Two.' }] };
        await ask('Edit both', `\`\`\`character-changes\n<overwrite field="personality">Changed twice.</overwrite>\n\`\`\`\n\`\`\`lorebook-changes\n${JSON.stringify(lore)}\n\`\`\``);
        const state = () => page.evaluate(async () => {
            const c = SillyTavern.getContext();
            const book = await c.loadWorldInfo('Smoke Book');
            return [c.characters[c.characterId].personality, Object.keys(book.entries).length];
        });
        const settles = async expected => {
            for (let i = 0; i < 40 && JSON.stringify(await state()) !== JSON.stringify(expected); i++) await page.waitForTimeout(100);
            assert.deepEqual(await state(), expected);
        };
        await lastReply.locator('button', { hasText: /^(Apply|Accept)/i }).last().evaluate(el => el.click());
        await settles(['Changed twice.', 2]);
        await page.locator('button', { hasText: /Undo/ }).last().evaluate(el => el.click());
        await settles(['Calm and smoky.', 1]);
    });

    await step('applies a chat edit proposal', async () => {
        await ask('Edit the chat', `\`\`\`chat-changes\n${JSON.stringify({ changes: [{ action: 'overwrite', msg_index: 0, content: 'Smoke greeting.' }] })}\n\`\`\``);
        await lastReply.locator('button', { hasText: /^(Apply|Accept)/i }).last().evaluate(el => el.click());
        await page.waitForFunction(() => SillyTavern.getContext().chat[0].mes === 'Smoke greeting.');

        const texts = () => ctx(c => c.chat.map(m => m.mes));
        const accept = () => lastReply.locator('.scp-lb-proposal-item-apply:enabled').first().evaluate(el => el.click());
        const chatIs = expected => page.waitForFunction(want => JSON.stringify(SillyTavern.getContext().chat.map(m => m.mes)) === want, JSON.stringify(expected))
            .catch(async () => assert.deepEqual(await texts(), expected));
        const block = changes => `\`\`\`chat-changes\n${JSON.stringify({ changes })}\n\`\`\``;
        const [greeting, ...others] = await texts();
        await ask('Add messages', block(['One', 'Two', 'Three'].map(content => ({ action: 'add', role: 'user', content }))));
        await lastReply.locator('.scp-lb-proposal-apply').evaluate(el => el.click());
        await chatIs([greeting, ...others, 'One', 'Two', 'Three']);

        const first = others.length + 1;
        await ask('Delete and edit', block([{ action: 'delete', msg_index: first }, { action: 'overwrite', msg_index: first + 2, content: 'Last' }]));
        // Right after each other: the second must wait for the first, and follow its message.
        await lastReply.evaluate(el => el.querySelectorAll('.scp-lb-proposal-item-apply').forEach(b => b.click()));
        await chatIs([greeting, ...others, 'Two', 'Last']);
        await ask('Clean up', block([{ action: 'delete', msg_indices: [first, first + 1] }]));
        await accept();
        await chatIs([greeting, ...others]);
        await page.waitForTimeout(300); // the redraw after an edit
        assert.equal(await page.locator('#chat .mes').count(), first);
    });

    await step('keeps the session linked when the chat is renamed', async () => {
        const before = await page.locator('#scp-messages .scp-msg').count();
        await ask('Rename the chat', `\`\`\`chat-changes\n${JSON.stringify({ changes: [{ action: 'rename_chat', name: 'Smoke Chat' }] })}\n\`\`\``);
        await lastReply.locator('button', { hasText: /^(Apply|Accept)/i }).last().evaluate(el => el.click());
        await page.waitForFunction(() => /Smoke Chat/.test(SillyTavern.getContext().getCurrentChatId()));
        await page.waitForTimeout(500);
        assert.ok(await page.locator('#scp-messages .scp-msg').count() > before, 'the conversation disappeared');
    });

    await step('regenerates into a second swipe', async () => {
        replies.push('Another take.');
        await click('#scp-regen-btn');
        await lastReply.getByText('Another take.').waitFor();
    });

    const setStreaming = mode => ctx((c, value) => {
        Object.entries(c.extensionSettings).find(([k]) => /copilot/i.test(k))[1].forceStreaming = value;
    }, mode);

    await step('streams a reply, with thinking and a tool round', async () => {
        await setStreaming('on');
        await ask('Stream please', '<think>Let me look.</think>Checking.\n```tool_call\n{"name":"get_chat_stats","input":{}}\n```', {
            content: 'Streamed **answer**.',
            // The host announces the open chat again, which must not disturb the reply.
            during: async () => {
                await ctx(c => c.eventSource.emit(c.event_types.CHAT_CHANGED, c.getCurrentChatId()));
                await page.waitForTimeout(300); // time for a redraw
            },
        });
        assert.equal(requests.at(-1).stream, true);
        assert.equal(await page.getByText('CONTINUE your response').count(), 0);
        assert.match(await lastReply.locator('.scp-msg-content').innerHTML(), /Checking\.[\s\S]*Streamed <strong>answer<\/strong>/);
        assert.match(await lastReply.locator('.scp-reasoning-content').innerHTML(), /Let me look/);
        assert.equal(await page.locator('.scp-stream-cursor').count(), 0);
    });

    await step('continues a reply that was cut off', async () => {
        await ask('Write a lot', { content: 'The first half', finish: 'length' });
        replies.push(' and the second half.');
        await lastReply.locator('.scp-cutoff-btn').first().evaluate(el => el.click());
        await lastReply.getByText('The first half and the second half.').waitFor();
        assert.equal(await lastReply.locator('.scp-cutoff-banner').count(), 0);
    });

    await step('regenerates while streaming, and goes back when stopped', async () => {
        replies.push('Streamed swipe.');
        await lastReply.locator('.scp-swipe-next').evaluate(el => el.click());
        await lastReply.getByText('Streamed swipe.').waitFor();
        await page.waitForFunction(() => getComputedStyle(document.getElementById('scp-thinking-bar')).display === 'none');
        const count = await page.locator('#scp-messages .scp-msg').count();
        replies.push({ hang: true });
        await lastReply.locator('.scp-swipe-next').evaluate(el => el.click());
        await page.waitForFunction(() => getComputedStyle(document.getElementById('scp-thinking-bar')).display !== 'none');
        await page.waitForTimeout(500);
        await click('#scp-stop-btn');
        await lastReply.getByText('Streamed swipe.').waitFor();
        assert.equal(await page.locator('#scp-messages .scp-msg').count(), count);
        await setStreaming('off');
    });

    await step('leaves other requests alone while generating', async () => {
        const body = { messages: [{ role: 'user', content: 'MAIN CHAT' }], model: 'main-model', reasoning_effort: 'low', chat_completion_source: 'claude' };
        await page.locator('#scp-input').evaluate(el => { el.value = 'busy'; });
        await click('#scp-send-btn');
        await page.evaluate(b => fetch('/api/backends/chat-completions/generate', { method: 'POST', body: JSON.stringify(b) }).then(r => r.text()), body);
        assert.deepEqual(requests.find(r => r.messages?.[0]?.content === 'MAIN CHAT'), body);
        await page.waitForFunction(() => getComputedStyle(document.getElementById('scp-thinking-bar')).display === 'none');
    });

    await step('finds text with search', async () => {
        await click('#scp-search-btn');
        await page.locator('#scp-search-input').evaluate(el => { el.value = 'Bold'; el.dispatchEvent(new Event('input', { bubbles: true })); });
        await page.waitForFunction(() => /1/.test(document.getElementById('scp-search-count').textContent));
        await click('#scp-search-close');
    });

    await step('opens every settings tab', async () => {
        await click('#scp-ext-settings-btn');
        await page.locator('#scp-sp-close').waitFor({ state: 'visible' });
        const tabs = page.locator('[data-sptab]');
        assert.ok(await tabs.count() > 3);
        for (const tab of await tabs.all()) { await tab.evaluate(el => el.click()); await page.waitForTimeout(50); }
        await click('#scp-sp-close');
    });

    await step('opens the character and lorebook managers', async () => {
        await click('#scp-menu-lb-item');
        await page.locator('#scp-lb-close').waitFor({ state: 'visible' });
        await click('#scp-lb-scope-tabs [data-scope="all"]');
        await page.locator('#scp-lb-book-list').getByText('Smoke Book').waitFor();
        await click('#scp-lb-close');
        await click('#scp-menu-char-item');
        await page.locator('#scp-char-close').waitFor({ state: 'visible' });
        await click('#scp-char-close');
    });

    await step('opens the context inspector and changelog', async () => {
        await click('#scp-inspect-btn');
        await page.locator('#scp-ctx-modal').waitFor({ state: 'visible' });
        await page.waitForFunction(() => document.getElementById('scp-ctx-formatted').textContent.length > 100);
        await click('#scp-modal-close');
        await click('#scp-sp-open-changelog');
        await page.waitForFunction(() => document.getElementById('scp-changelog-body').textContent.length > 100);
        await click('#scp-changelog-close');
    });

    await step('keeps the conversation after a reload', async () => {
        await page.waitForTimeout(1500);
        await page.reload();
        await page.waitForFunction(() => document.getElementById('scp-wand-btn') && globalThis.SillyTavern?.getContext, null, { timeout: 60_000 });
        await page.waitForTimeout(1000);
        await openSeraphina();
        // SillyTavern itself can come back to the chat's old name after a rename.
        await ctx(c => c.openCharacterChat('Smoke Chat'));
        if (!await page.locator('#scp-window').isVisible()) await click('#scp-wand-btn');
        await page.locator('#scp-messages').getByText('Hello there').waitFor();
    });

    // Lets a one-off script inspect the running page while debugging.
    if (process.env.KEEP_PAGE) await (await import(path.resolve(process.env.KEEP_PAGE))).default({ page, ask, ctx, click });
} catch (e) {
    failed++;
    console.error(e);
    console.error(serverLog.slice(-3000));
} finally {
    await browser?.close();
    server.kill();
    rmSync(extDir, { recursive: true, force: true });
    rmSync(dataRoot, { recursive: true, force: true });
}
console.log(failed ? `${failed} step(s) failed` : 'All steps passed');
process.exit(failed ? 1 : 0);
