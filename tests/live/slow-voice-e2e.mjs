// Run from the project folder:  E2E_MODE=preview node tests/live/slow-voice-e2e.mjs
// Her own voice made very slow (as on a busy PC): she must wait for it and speak in it, never in the Windows machine voice or another one, and
// the words must be on the screen meanwhile. SILENT (--mute-audio), no microphone, no mouse. The AI is a pretend OpenAI.
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, readFileSync, createWriteStream, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFakeOpenAi, textAnswer } from '../helpers/fakeOpenAi.mjs';

const PROJECT = process.cwd().split('\\').join('/');
const OUT = join(tmpdir(), 'eya-e2e-out');
mkdirSync(OUT, { recursive: true });
const CDP = 9348;
const SLOW_MS = 18_000;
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
  return { send, evalIn, close: () => ws.close() };
}
const targets = () => fetch(`http://127.0.0.1:${CDP}/json`).then((r) => r.json()).catch(() => []);

const userData = mkdtempSync(join(tmpdir(), 'eya-slowvoice-'));
const logPath = join(OUT, `slowvoice-${Date.now()}.log`);
const log = createWriteStream(logPath);
const env = {
  ...process.env,
  EYA_VOICE_TEST_DELAY_MS: String(SLOW_MS),
  EYA_CHATGPT_TEST_BASE: openai.base,
  EYA_GEMINI_BASE_URL: 'http://127.0.0.1:1/v1beta',
  EYA_BRIDGE_PORT: '47847',
  EYA_NO_BROWSER_LAUNCH: '1',
  EYA_NO_MIC: '1',
  EYA_OLLAMA_URL: 'http://127.0.0.1:1',
  EYA_ACCESS: 'all',
};
for (const k of ['EYA_BACKUP_AI_KEY', 'EYA_CLASSIC_UI', 'EYA_GEMINI_API_KEY']) delete env[k];
const app = spawn('cmd.exe', ['/c', 'npx', 'electron-vite', process.env.E2E_MODE === 'preview' ? 'preview' : 'dev', '--', `--remote-debugging-port=${CDP}`, `--user-data-dir=${userData}`, '--mute-audio'], { cwd: PROJECT, env });
app.stdout.pipe(log);
app.stderr.pipe(log);
const stop = () => { try { execFileSync('taskkill', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } };
process.on('exit', stop);

const said = () => readFileSync(logPath, 'utf8');
const until = async (fn, ms = 60000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await sleep(200); }
  return false;
};
const firstAudio = () => (said().match(/voice: first audio \d+ms/g) ?? []).length;
const finished = () => (said().match(/voice: finished /g) ?? []).length;
/** Her own voice given up on, another cloud voice asked, or her own voice missing. */
const gaveUp = () => said().split(/\r?\n/).filter((l) => /voice: no audio from|tts model failed|speech streamed.*(gemini|gpt)/.test(l)).map((l) => l.slice(0, 160));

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
  // (every 100 ms from here on: did the Windows machine voice ever speak?)
  await c.evalIn('window.__machine = 0; setInterval(() => { if (speechSynthesis.speaking || speechSynthesis.pending) window.__machine += 1; }, 100); true');

  /** The words anywhere on screen: the bar's own window, or a floating note. */
  const onScreen = async (words) => {
    for (const t of (await targets()).filter((x) => x.type === 'page')) {
      const a = await attach(t.webSocketDebuggerUrl).catch(() => null);
      if (a === null) continue;
      const text = await a.evalIn('document.body.innerText').catch(() => '');
      a.close();
      if (String(text).includes(words)) return true;
    }
    return false;
  };

  const greeted = await until(() => finished() >= 1, 70000);
  check('the greeting is spoken in her own voice, however slow', greeted && gaveUp().length === 0, gaveUp());
  check('and never in the machine voice', (await c.evalIn('window.__machine')) === 0, await c.evalIn('window.__machine'));

  const click = (selector, pattern = '/(.|^)/') => c.evalIn(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((b) => ${pattern}.test(b.textContent)); if (!el) return false; el.click(); return true; })()`);
  await click('.eb-icon[aria-label="Sign in and permissions"]');
  await until(() => c.evalIn('document.querySelector(".eb-primary") !== null'));
  await click('.eb-primary', '/Continue with ChatGPT/');
  check('signed in', await until(() => c.evalIn('/person@example\\.com/.test(document.body.innerText)')));
  await click('.eb-icon[aria-label="Sign in and permissions"]');

  for (const [n, words] of [[1, 'The meeting is at five today.'], [2, 'You have three new messages.']]) {
    reply = words;
    const before = { first: firstAudio(), done: finished() };
    await c.evalIn('document.querySelector(".eb-input").focus()');
    await c.send('Input.insertText', { text: `question number ${n}` });
    await sleep(150);
    for (const type of ['keyDown', 'keyUp']) await c.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    check(`(${n}) the words are on the screen before she is heard`, (await until(() => onScreen(words), 15000)) && firstAudio() === before.first);
    const spoken = await until(() => finished() > before.done, 70000);
    check(`(${n}) she waits for her own voice and speaks in it`, spoken && gaveUp().length === 0, { spoken, gaveUp: gaveUp() });
    check(`(${n}) never the machine voice`, (await c.evalIn('window.__machine')) === 0, await c.evalIn('window.__machine'));
    await sleep(2000);
  }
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
