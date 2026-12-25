// Run from the project folder:  E2E_MODE=preview node tests/live/cutoff-e2e.mjs
// A noise while she is still getting her voice ready must not count as talking over her; a noise while she is heard still must.
// SILENT (--mute-audio), no real microphone (the page's microphone is made inside the page), no mouse. The AI is a pretend OpenAI.
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, readFileSync, createWriteStream, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFakeOpenAi, textAnswer } from '../helpers/fakeOpenAi.mjs';

const PROJECT = process.cwd().split('\\').join('/');
const OUT = join(tmpdir(), 'eya-e2e-out');
mkdirSync(OUT, { recursive: true });
const CDP = 9347;
let failures = 0;
const check = (name, cond, extra) => {
  if (!cond) failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + JSON.stringify(extra ?? '').slice(0, 900)}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const openai = await startFakeOpenAi();
let reply = 'Okay.';
openai.state.answer = () => textAnswer(reply);

async function attach(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  let id = 1;
  const pending = new Map();
  ws.addEventListener('message', (e) => { const m = JSON.parse(e.data.toString()); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
  const send = (method, params = {}) => new Promise((resolve) => { const n = id++; pending.set(n, resolve); ws.send(JSON.stringify({ id: n, method, params })); });
  const evalIn = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: 60000 })).result?.result?.value;
  return { send, evalIn };
}
const targets = () => fetch(`http://127.0.0.1:${CDP}/json`).then((r) => r.json()).catch(() => []);

// The page's microphone, made inside the page: silent until the test puts a noise into it. The "speakers" it listens back to are silent.
const LAB = `(async () => {
  const ctx = new AudioContext({ sampleRate: 48000 }); await ctx.resume();
  const mic = ctx.createMediaStreamDestination(), spk = ctx.createMediaStreamDestination();
  navigator.mediaDevices.getUserMedia = async (c) => ((c && c.audio && c.audio.mandatory) ? spk : mic).stream.clone();
  window.__noise = (seconds) => {
    const b = ctx.createBuffer(1, 48000 * seconds, 48000); const d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * 0.25;
    const s = ctx.createBufferSource(); s.buffer = b; s.connect(mic); s.start();
    return true;
  };
  return ctx.state;
})()`;

const userData = mkdtempSync(join(tmpdir(), 'eya-cutoff-'));
const logPath = join(OUT, `cutoff-${Date.now()}.log`);
const log = createWriteStream(logPath);
const env = {
  ...process.env,
  EYA_CHATGPT_TEST_BASE: openai.base,
  EYA_GEMINI_BASE_URL: 'http://127.0.0.1:1/v1beta',
  EYA_BRIDGE_PORT: '47845',
  EYA_NO_BROWSER_LAUNCH: '1',
  EYA_OLLAMA_URL: 'http://127.0.0.1:1',
  EYA_ACCESS: 'all',
};
for (const k of ['EYA_BACKUP_AI_KEY', 'EYA_CLASSIC_UI', 'EYA_NO_MIC', 'EYA_GEMINI_API_KEY']) delete env[k];
const app = spawn('cmd.exe', ['/c', 'npx', 'electron-vite', process.env.E2E_MODE === 'preview' ? 'preview' : 'dev', '--', `--remote-debugging-port=${CDP}`, `--user-data-dir=${userData}`, '--mute-audio'], { cwd: PROJECT, env });
app.stdout.pipe(log);
app.stderr.pipe(log);
const stop = () => { try { execFileSync('taskkill', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } };
process.on('exit', stop);

const said = () => readFileSync(logPath, 'utf8');
const count = (pattern) => (said().match(pattern) ?? []).length;
const until = async (fn, ms = 60000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await sleep(100); }
  return false;
};
const FIRST = /voice: first audio \d+ms/g;
const FINISHED = /voice: finished /g;
const OVER = /talked over/g;

try {
  let c = null;
  for (let i = 0; i < 120 && c === null; i++) {
    for (const t of (await targets()).filter((x) => x.type === 'page' && !x.url.startsWith('data:'))) {
      const a = await attach(t.webSocketDebuggerUrl);
      if (await a.evalIn('typeof window.eya !== "undefined" && document.querySelector(".eb-root") !== null').catch(() => false)) { c = a; break; }
    }
    if (c === null) await sleep(2000);
  }
  if (c === null) throw new Error('the window never appeared');
  await until(() => count(FINISHED) >= 1); // the greeting

  const click = (selector, pattern = '/(.|^)/') => c.evalIn(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((b) => ${pattern}.test(b.textContent)); if (!el) return false; el.click(); return true; })()`);
  await click('.eb-icon[aria-label="Sign in and permissions"]');
  await until(() => c.evalIn('document.querySelector(".eb-primary") !== null'));
  await click('.eb-primary', '/Continue with ChatGPT/');
  check('signed in', await until(() => c.evalIn('/person@example\\.com/.test(document.body.innerText)')));
  await click('.eb-icon[aria-label="Sign in and permissions"]');
  await c.evalIn(LAB);
  await click('.is-mic');
  check('the microphone is on', await until(() => /live listening started/.test(said())), said().slice(-800));
  check('speech recognition is loaded', await until(() => /speech model: ready/.test(said()), 120000));
  await sleep(2000);

  const ask = async (words) => {
    await c.evalIn('document.querySelector(".eb-input").focus()');
    await c.send('Input.insertText', { text: words });
    await sleep(150);
    for (const type of ['keyDown', 'keyUp']) await c.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  };
  const state = () => c.evalIn('document.querySelector(".eb-root")?.dataset.state');

  // a noise BEFORE she makes a sound (a cough, typing): she still says it
  for (const [n, words] of [[1, 'The meeting is at five in the evening today.'], [2, 'There are three new messages waiting for you.']]) {
    reply = words;
    const before = { first: count(FIRST), over: count(OVER), done: count(FINISHED) };
    await ask(`question number ${n}`);
    await until(async () => (await state()) === 'speaking', 20000);
    await sleep(400);
    const early = count(FIRST) === before.first;
    await c.evalIn('window.__noise(1.5)');
    const spoken = await until(() => count(FINISHED) > before.done, 25000);
    check(`(${n}) the noise came before she made a sound`, early);
    check(`(${n}) a noise while she gets ready does not cut her off: the reply is spoken`, spoken && count(OVER) === before.over, { spoken, cutOff: count(OVER) - before.over });
    await sleep(2500);
  }

  // a noise while she IS heard: she stops, as before
  reply = 'This is a long answer that takes a while to say. It goes on about the weather in the north. Then it says a little more about the farms there.';
  const before = { first: count(FIRST), over: count(OVER) };
  await ask('question number three');
  check('(3) she starts to speak', await until(() => count(FIRST) > before.first, 30000));
  await sleep(1000);
  await c.evalIn('window.__noise(1.5)');
  check('(3) talking over her while she is heard still stops her', await until(() => count(OVER) > before.over, 6000), said().slice(-600));
} catch (e) {
  failures++;
  console.log('FAIL  harness error: ' + (e instanceof Error ? e.stack ?? e.message : String(e)));
} finally {
  stop();
  await sleep(2000);
  openai.close();
  if (existsSync(userData)) { try { rmSync(userData, { recursive: true, force: true }); } catch { /* in use */ } }
}
console.log(`log: ${logPath}`);
console.log(failures === 0 ? '\nALL PASSED' : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
