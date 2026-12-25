// Run from the project folder:  E2E_MODE=preview node tests/live/chatgpt-plan-e2e.mjs
// The real app against a pretend OpenAI and a pretend Google on this PC: "Continue with ChatGPT" pressed in Settings, a question that
// needs a tool, the sign-in kept over a restart, and Disconnect. No real account, no browser opened, no mouse or keyboard taken.
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, createWriteStream, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { startFakeOpenAi, textAnswer, toolAnswer } from '../helpers/fakeOpenAi.mjs';
process.env.EYA_CLASSIC_UI = '1'; // (this test drives the older bubble and window, not the bar at the top)

const PROJECT = process.cwd().split('\\').join('/');
const OUT = join(tmpdir(), 'eya-e2e-out');
mkdirSync(OUT, { recursive: true });
const CDP = 9336;
let failures = 0;
const check = (name, cond, extra) => {
  if (!cond) failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + JSON.stringify(extra ?? '').slice(0, 900)}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// a folder with one file for the tool step to find (inside the project: Eya rightly refuses to search the protected temp folders)
const files = mkdtempSync(join(process.cwd(), 'tests', 'tmp-cg-files-'));
process.on('exit', () => { try { rmSync(files, { recursive: true, force: true }); } catch { /* gone */ } });
for (const d of ['Desktop', 'Documents', 'Downloads', 'Pictures', 'Videos', 'Music']) mkdirSync(join(files, d));
writeFileSync(join(files, 'Documents', 'zebra-budget-2026.txt'), 'numbers');

const openai = await startFakeOpenAi();
let toolOutput = '';
const pictures = [];
openai.state.answer = (body) => {
  // (a picture to read: the screen, sent by the tool that looks at it. It stays in this process and is not written anywhere)
  const picture = body.input.flatMap((i) => (Array.isArray(i.content) ? i.content : [])).find((c) => c.type === 'input_image');
  if (picture) {
    pictures.push({ kind: picture.image_url.slice(0, 23), size: picture.image_url.length });
    return textAnswer('PRETEND-SIGHT: a Windows desktop.');
  }
  // (only what follows the newest thing the person said belongs to this request)
  const from = body.input.map((i) => i.type === 'message' && i.role === 'user').lastIndexOf(true);
  const results = body.input.slice(from).filter((i) => i.type === 'function_call_output');
  if (results.length > 0) {
    toolOutput = results.at(-1).output;
    if (/PRETEND-SIGHT/.test(toolOutput)) return textAnswer('ChatGPT saw the screen.');
    return textAnswer(/zebra-budget-2026/.test(toolOutput) ? 'ChatGPT found zebra-budget-2026.' : 'ChatGPT saw no such file.');
  }
  if (/my screen/i.test(body.input[from]?.content?.[0]?.text ?? '')) return toolAnswer('describe_screen', { target: 'screen' });
  if (/zebra/i.test(body.input[from]?.content?.[0]?.text ?? '')) return toolAnswer('find_file', { query: 'zebra', folder: join(files, 'Documents') });
  return textAnswer('Plain answer from the pretend ChatGPT.');
};

let cloudCalls = 0;
const google = createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => (raw += d));
  req.on('end', () => {
    if (req.method === 'GET') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"models":[]}'); return; }
    if (!/tts/i.test(req.url ?? '') && !raw.includes('"AUDIO"')) cloudCalls += 1;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: 'Gemini answer' }] }, finishReason: 'STOP' }], usageMetadata: { totalTokenCount: 5 } }));
  });
});
await new Promise((r) => google.listen(0, '127.0.0.1', r));

async function attach(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  let id = 1;
  const pending = new Map();
  ws.addEventListener('message', (e) => { const m = JSON.parse(e.data.toString()); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
  const send = (method, params = {}) => new Promise((resolve) => { const n = id++; pending.set(n, resolve); ws.send(JSON.stringify({ id: n, method, params })); });
  const evalIn = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: 120000 });
    if (r.result?.exceptionDetails) throw new Error('page error: ' + JSON.stringify(r.result.exceptionDetails).slice(0, 300));
    return r.result?.result?.value;
  };
  await send('Runtime.enable');
  return { send, evalIn };
}

const userData = mkdtempSync(join(tmpdir(), 'eya-cg-'));

async function withApp(name, scenario) {
  const logPath = join(OUT, `chatgpt-${name}-${Date.now()}.log`);
  const log = createWriteStream(logPath);
  const env = {
    ...process.env,
    EYA_CHATGPT_TEST_BASE: openai.base,
    EYA_GEMINI_API_KEY: 'AIzaSyTESTTESTTESTTESTTESTTESTTEST123',
    EYA_GEMINI_BASE_URL: `http://127.0.0.1:${google.address().port}/v1beta`,
    EYA_BRIDGE_PORT: '47836',
    EYA_NO_MIC: '1',
    EYA_ACCESS: 'all',
    EYA_NO_BROWSER_LAUNCH: '1',
    EYA_FILES_ROOT: files,
    EYA_OLLAMA_URL: 'http://127.0.0.1:1',
    EYA_LOG_LEVEL: 'debug',
  };
  delete env.EYA_BACKUP_AI_KEY;
  const app = spawn('cmd.exe', ['/c', 'npx', 'electron-vite', process.env.E2E_MODE === 'preview' ? 'preview' : 'dev', '--', `--remote-debugging-port=${CDP}`, `--user-data-dir=${userData}`], { cwd: PROJECT, env });
  app.stdout.pipe(log);
  app.stderr.pipe(log);
  const stop = () => { try { execFileSync('taskkill', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } };
  process.on('exit', stop);
  try {
    let main = null;
    for (let i = 0; i < 120 && main === null; i++) {
      try {
        const targets = await fetch(`http://127.0.0.1:${CDP}/json`).then((r) => r.json());
        for (const t of targets.filter((x) => x.type === 'page')) {
          const c = await attach(t.webSocketDebuggerUrl);
          if (await c.evalIn('typeof window.eya !== "undefined" && typeof window.eya.getChatGptPlan === "function"').catch(() => false)) { main = c; break; }
        }
      } catch { /* not up yet */ }
      if (main === null) await sleep(2000);
    }
    if (main === null) throw new Error('the window never appeared');
    await sleep(8000);
    await main.evalIn('window.eya.setWindowMode("app")');
    await main.send('Page.bringToFront');
    await sleep(2500);
    const click = (selector, pattern) => main.evalIn(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((b) => ${pattern}.test(b.textContent)); if (!el) return false; el.click(); return true; })()`);
    const ctx = {
      ...main,
      click,
      text: () => main.evalIn('document.body.innerText'),
      openChatGptSettings: async () => {
        await click('.nav-item', /^\s*Settings\s*$/);
        await sleep(800);
        await click('.settings-nav-item', /ChatGPT/);
        await sleep(1200);
      },
      appLog: () => { try { return readFileSync(logPath, 'utf8'); } catch { return ''; } },
      shot: async (file) => { const r = await main.send('Page.captureScreenshot', { format: 'png' }); if (r.result?.data) writeFileSync(join(OUT, file), Buffer.from(r.result.data, 'base64')); },
    };
    await scenario(ctx);
  } catch (e) {
    failures++;
    console.log(`FAIL  harness error (${name}): ` + (e instanceof Error ? e.stack ?? e.message : String(e)));
  } finally {
    stop();
    await sleep(2500);
  }
}

const ask = (c, text, id) => c.evalIn(`window.eya.submit({ text: ${JSON.stringify(text)}, source: 'text', requestId: ${JSON.stringify(id)} }).then((r) => r.spoken)`);

await withApp('first', async (c) => {
  const before = await c.evalIn('window.eya.getChatGptPlan()');
  check('nobody is signed in to begin with', before.state === 'off' && before.canSave === true, before);
  check('and Gemini answers', (await c.evalIn('window.eya.getAiRoute()')).using?.role === 'gemini');

  await c.openChatGptSettings();
  check('Settings has the "Continue with ChatGPT" button', await c.click('.btn', /Continue with ChatGPT/), (await c.text()).slice(0, 900));
  await sleep(3500);
  const page = await c.text();
  check('it shows as connected, with the account and "Using ChatGPT plan"', /person@example\.com/.test(page) && /Using ChatGPT plan/.test(page) && /Manage usage/.test(page), page.slice(0, 1400));
  check('the one-time "You\'re using your ChatGPT plan" card is shown', /You're using your ChatGPT plan/.test(page));
  await c.shot('chatgpt-connected.png');
  await c.click('.btn', /^Got it$/);
  await sleep(1200);
  check('"Got it" closes it', !/You're using your ChatGPT plan\./.test(await c.text()));

  const route = await c.evalIn('window.eya.getAiRoute()');
  check('ChatGPT is now the AI asked first', route.using?.role === 'chatgpt' && route.using.model === 'gpt-test-large', route);
  const plain = await ask(c, 'Tell me something nice about mornings in one line. Just chat.', 'cg-0');
  console.log(`      (${JSON.stringify(plain)})`);

  const calls0 = openai.state.responses.length;
  const found = await ask(c, 'Which of my documents is about the zebra money plan? Think and check.', 'cg-1');
  check('a question that needs a tool: ChatGPT asks for it, Eya runs it, ChatGPT answers from the result', /zebra-budget-2026/.test(found), { found, toolOutput, calls: openai.state.responses.length - calls0 });
  console.log(`      (tool result sent to ChatGPT: ${JSON.stringify(toolOutput).slice(0, 200)})`);
  const last = openai.state.responses.at(-1);
  check('the tool step went back with the sealed reasoning and without item ids', last.input.some((i) => i.type === 'reasoning' && i.encrypted_content === 'sealed-thoughts' && !('id' in i)) && last.input.some((i) => i.type === 'function_call' && !('id' in i)), last.input.map((i) => i.type));
  check('the request stored nothing at OpenAI and streamed', last.store === false && last.stream === true);
  check('Gemini was not asked for these', cloudCalls === 0, cloudCalls);
  console.log(`      (tools offered to ChatGPT: ${openai.state.responses.at(-1).tools?.[0]?.tools?.length})`);

  const looked = await ask(c, 'What is on my screen right now? Look and tell me.', 'cg-look');
  check('asked about the screen, the picture goes to ChatGPT and its words come back', /saw the screen/.test(looked) && pictures.length === 1 && pictures[0].kind === 'data:image/jpeg;base64,' && pictures[0].size > 2000, { looked, pictures, toolOutput: toolOutput.slice(0, 300) });
  check('and Gemini was not asked to read it', cloudCalls === 0, cloudCalls);

  await c.click('.nav-item', /^\s*Chat\s*$/);
  await sleep(1000);
  await c.shot('chatgpt-chat.png');
  check('the badge says the plan is in use', /ChatGPT · gpt-test-large/.test(await c.text()) && /Using ChatGPT plan/.test(await c.text()), (await c.text()).slice(0, 700));

  const log = c.appLog();
  check('no token is written to the log', !/access-[0-9a-f]{8}-|refresh-[0-9a-f]{8}-/.test(log));
});

const saved = readFileSync(join(userData, 'chatgpt-plan.bin'));
check('the sign-in on disk is encrypted (no token, no e-mail readable)', saved.length > 0 && !/access-|refresh-|person@example/.test(saved.toString('latin1')));

await withApp('restart', async (c) => {
  const status = await c.evalIn('window.eya.getChatGptPlan()');
  check('still connected after a restart, and no second sign-in', status.state === 'connected' && openai.state.authorizeRequests.length === 1, { status, asked: openai.state.authorizeRequests.length });
  check('ChatGPT still answers first', (await c.evalIn('window.eya.getAiRoute()')).using?.role === 'chatgpt');

  // the plan runs out: another AI answers, and Eya says so
  openai.state.answer = () => ({ status: 429, body: { error: { code: 'subscription_sharing_usage_limit_exceeded', message: 'limit' } } });
  const calls = cloudCalls;
  const after = await ask(c, 'What do you think about mornings? Just chat with me.', 'cg-2');
  check('at the plan limit the next AI answers', /Gemini answer/.test(after) && cloudCalls === calls + 1, { after, cloudCalls });
  check('and Eya says why it changed', /ChatGPT plan has reached its limit/i.test(after), after);

  await c.openChatGptSettings();
  check('Disconnect is there', await c.click('.btn', /^Disconnect$/));
  await sleep(2500);
  const status2 = await c.evalIn('window.eya.getChatGptPlan()');
  check('after Disconnect nobody is signed in, and the sign-in was taken back at OpenAI', status2.state === 'off' && openai.state.revoked.length === 1, { status2, revoked: openai.state.revoked.length });
  check('Gemini answers again', (await c.evalIn('window.eya.getAiRoute()')).using?.role === 'gemini');
  await c.shot('chatgpt-disconnected.png');
});

openai.close();
google.close();
rmSync(files, { recursive: true, force: true });
try { rmSync(userData, { recursive: true, force: true }); } catch { /* in use */ }
console.log(failures === 0 ? '\nALL PASSED' : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
