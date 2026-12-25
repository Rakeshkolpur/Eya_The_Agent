// Run from the project folder:  E2E_MODE=preview node tests/live/own-voice-e2e.mjs
// Her own voice in the REAL app: made on this PC, played in pieces. SILENT (--mute-audio), no mouse, no microphone; the AI is a pretend OpenAI
// and the cloud voice is unreachable, so only the voice on this PC can speak.
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, readFileSync, createWriteStream, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFakeOpenAi, textAnswer } from '../helpers/fakeOpenAi.mjs';

const PROJECT = process.cwd().split('\\').join('/');
const OUT = join(tmpdir(), 'eya-e2e-out');
mkdirSync(OUT, { recursive: true });
const CDP = 9346;
let failures = 0;
const check = (name, cond, extra) => {
  if (!cond) failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + JSON.stringify(extra ?? '').slice(0, 900)}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const openai = await startFakeOpenAi();
const REPLIES = ['I looked at the page. You pay one thousand four hundred and ninety nine rupees, and delivery is free.', 'Sure. I will open it for you now, and tell you when it is ready.'];
let turn = 0;
openai.state.answer = () => textAnswer(REPLIES[turn++] ?? 'Okay.');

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

const userData = mkdtempSync(join(tmpdir(), 'eya-voice-own-'));
const logPath = join(OUT, `own-voice-${Date.now()}.log`);
const log = createWriteStream(logPath);
const env = {
  ...process.env,
  EYA_CHATGPT_TEST_BASE: openai.base,
  EYA_GEMINI_API_KEY: 'AIzaSyTESTTESTTESTTESTTESTTESTTEST123',
  EYA_GEMINI_BASE_URL: 'http://127.0.0.1:1/v1beta',
  EYA_BRIDGE_PORT: '47843',
  EYA_NO_MIC: '1',
  EYA_NO_BROWSER_LAUNCH: '1',
  EYA_OLLAMA_URL: 'http://127.0.0.1:1',
};
for (const k of ['EYA_BACKUP_AI_KEY', 'EYA_ACCESS', 'EYA_CLASSIC_UI']) delete env[k];
const app = spawn('cmd.exe', ['/c', 'npx', 'electron-vite', process.env.E2E_MODE === 'preview' ? 'preview' : 'dev', '--', `--remote-debugging-port=${CDP}`, `--user-data-dir=${userData}`, '--mute-audio'], { cwd: PROJECT, env });
app.stdout.pipe(log);
app.stderr.pipe(log);
const stop = () => { try { execFileSync('taskkill', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } };
process.on('exit', stop);

const said = () => readFileSync(logPath, 'utf8');
const all = (pattern) => [...said().matchAll(pattern)];
const until = async (fn, ms = 60000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await sleep(250); }
  return false;
};
const FIRST = /voice: first audio (\d+)ms after request: \\?"(.{0,40})/g;
const FINISHED = /voice: finished ([\d.]+)s of audio (\d+)ms after request/g;

try {
  let c = null;
  for (let i = 0; i < 120 && c === null; i++) {
    for (const t of (await targets()).filter((x) => x.type === 'page')) {
      const a = await attach(t.webSocketDebuggerUrl);
      if (await a.evalIn('typeof window.eya !== "undefined" && typeof window.eya.takeKeyboard === "function"').catch(() => false)) { c = a; break; }
    }
    if (c === null) await sleep(2000);
  }
  if (c === null) throw new Error('the window never appeared');

  check('her greeting is spoken by the voice on this PC', await until(() => /on-device af_heart/.test(said())), said().slice(-1500));
  check('and was heard by the page as sound', await until(() => all(FINISHED).length >= 1), said().slice(-1500));
  await sleep(1500);

  const click = (selector, pattern = '/(.|^)/') => c.evalIn(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((b) => ${pattern}.test(b.textContent)); if (!el) return false; el.click(); return true; })()`);
  await click('.eb-primary', '/Continue with ChatGPT/');
  await until(async () => /person@example\.com/.test(await c.evalIn('document.body.innerText')));
  await click('.eb-small', '/Allow all/');
  await sleep(600);
  await click('.eb-icon.is-open');
  await sleep(600);

  const ask = async (words) => {
    const before = all(FINISHED).length;
    await c.evalIn('document.querySelector(".eb-input").focus()');
    await c.send('Input.insertText', { text: words });
    await sleep(200);
    await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    check(`an answer to "${words}" is spoken to the end`, await until(() => all(FINISHED).length > before), said().slice(-1500));
    const first = all(FIRST).at(-1), done = all(FINISHED).at(-1);
    console.log(`MEASURED  first sound ${first?.[1]} ms after asking to speak; ${done?.[1]} s of speech over ${done?.[2]} ms  "${first?.[2]}"`);
    await sleep(800);
  };
  await ask('how much is the total on this page');
  await ask('open the report for me');
  console.log('MEASURED  made by the engine:', all(/"model":"on-device af_heart","ms":(\d+),"bytes":(\d+)/g).map((m) => `${(m[2] / 48000).toFixed(1)} s of speech in ${m[1]} ms`).join('; '));

  // A SPOKEN request (no microphone: sent as one): her words are on the screen while she is still making and saying them.
  let note = null;
  const cards = async () => {
    if (note === null) {
      for (const t of (await targets()).filter((x) => x.type === 'page' && x.url.startsWith('data:'))) {
        const a = await attach(t.webSocketDebuggerUrl);
        if (await a.evalIn('typeof window.eyaNotes !== "undefined"').catch(() => false)) { note = a; break; }
      }
    }
    return note === null ? [] : note.evalIn("[...document.querySelectorAll('.card .text')].map((t) => t.textContent)");
  };
  const spoken = async (reply, closeAtOnce) => {
    REPLIES[turn] = reply;
    const before = all(FINISHED).length;
    const asked = Date.now();
    await c.evalIn(`void window.eya.submit({ requestId: 'spoken-${turn}', text: 'tell me about this page', source: 'voice' })`);
    const shown = await until(async () => (await cards()).length > 0 && (await note.evalIn('document.body.innerText')).includes(reply.slice(0, 20)), 20000);
    const shownAfter = Date.now() - asked;
    const early = shown && all(FINISHED).length === before;
    if (closeAtOnce) await note.evalIn("[...document.querySelectorAll('.close')].forEach((b) => b.click())");
    await until(() => all(FINISHED).length > before);
    console.log(`MEASURED  spoken request: words on screen after ${shownAfter} ms, voice finished after ${Date.now() - asked} ms`);
    await sleep(1500);
    return { early, cards: await cards() };
  };
  const kept = await spoken('The page shows your April bill for electricity. It is paid already, and nothing at all is overdue.', false);
  check('a spoken request: the words show before she has finished saying them', kept.early, kept);
  check('and there is one box with them afterwards', kept.cards.length === 1, kept.cards);
  const closed = await spoken('There is nothing else due this month, and your next bill comes in the first week of May.', true);
  check('closed while she was still talking: it does not come back', closed.early && !closed.cards.some((t) => /nothing else due/.test(t)), closed);

  check('no Windows voice and no cloud voice were needed', !/no audio from the/.test(said()), all(/no audio from the.{0,80}/g).map((m) => m[0]));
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
