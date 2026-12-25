// Run from the project folder:  E2E_MODE=preview node tests/live/popups-e2e.mjs
// What pops up under the bar: one thing per reply. Short results and questions in the small white one; something to read (a summary, an
// explanation) in the black box, which leaves by itself after 90 seconds. SILENT (--mute-audio), no real microphone (the page's microphone is
// made inside the page and stays silent), no real mouse. The AI is a pretend OpenAI. Takes about 4 minutes (it waits the 90 seconds).
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, createWriteStream, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFakeOpenAi, textAnswer } from '../helpers/fakeOpenAi.mjs';

const PROJECT = process.cwd().split('\\').join('/');
const OUT = join(tmpdir(), 'eya-e2e-out');
mkdirSync(OUT, { recursive: true });
const CDP = 9349;
let failures = 0;
const check = (name, cond, extra) => {
  if (!cond) failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + JSON.stringify(extra ?? '').slice(0, 700)}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const openai = await startFakeOpenAi();
let reply = 'Okay.';
openai.state.answer = () => textAnswer(reply);
const asked = () => openai.state.responses.length;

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

// The page's microphone, silent for the whole test.
const LAB = `(async () => {
  const ctx = new AudioContext({ sampleRate: 48000 }); await ctx.resume();
  const mic = ctx.createMediaStreamDestination(), spk = ctx.createMediaStreamDestination();
  navigator.mediaDevices.getUserMedia = async (c) => ((c && c.audio && c.audio.mandatory) ? spk : mic).stream.clone();
  return ctx.state;
})()`;

const userData = mkdtempSync(join(tmpdir(), 'eya-popups-'));
writeFileSync(join(userData, 'settings.json'), JSON.stringify({ floatingNotes: true }));
const logPath = join(OUT, `popups-${Date.now()}.log`);
const log = createWriteStream(logPath);
const env = {
  ...process.env,
  EYA_CHATGPT_TEST_BASE: openai.base,
  EYA_GEMINI_BASE_URL: 'http://127.0.0.1:1/v1beta',
  EYA_BRIDGE_PORT: '47849',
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

const until = async (fn, ms = 30000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await sleep(200); }
  return false;
};

let c = null;
let note = null;
const noteWindow = async () => {
  if (note === null) {
    for (const t of (await targets()).filter((x) => x.type === 'page' && x.url.startsWith('data:') && /eyaNotes/.test(decodeURIComponent(x.url)))) note = await attach(t.webSocketDebuggerUrl);
  }
  return note;
};
/** The words in the black box, as long as it is on the screen. */
const black = async () => {
  const n = await noteWindow();
  return n === null ? '' : ((await n.evalIn('document.visibilityState === "visible" ? [...document.querySelectorAll(".card .text")].map((t) => t.textContent).join(" | ") : ""')) ?? '');
};
/** The words in the small white popup under the bar, and its buttons. */
const white = () => c.evalIn('[...document.querySelectorAll(".eb-heard")].map((e) => e.textContent).join(" | ")');
const buttons = () => c.evalIn('[...document.querySelectorAll(".eb-heard .eb-actions button")].map((b) => b.textContent).join("|")');

try {
  for (let i = 0; i < 120 && c === null; i++) {
    for (const t of (await targets()).filter((x) => x.type === 'page' && !x.url.startsWith('data:'))) {
      const a = await attach(t.webSocketDebuggerUrl);
      if (await a.evalIn('typeof window.eya !== "undefined" && document.querySelector(".eb-root") !== null').catch(() => false)) { c = a; break; }
    }
    if (c === null) await sleep(2000);
  }
  if (c === null) throw new Error('the window never appeared');
  await sleep(2000);

  const click = (selector, pattern = '/(.|^)/') => c.evalIn(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((b) => ${pattern}.test(b.textContent)); if (!el) return false; el.click(); return true; })()`);
  await click('.eb-icon[aria-label="Sign in and permissions"]');
  await until(() => c.evalIn('document.querySelector(".eb-primary") !== null'));
  await click('.eb-primary', '/Continue with ChatGPT/');
  check('signed in', await until(() => c.evalIn('/person@example\\.com/.test(document.body.innerText)')));
  await click('.eb-icon[aria-label="Sign in and permissions"]');
  // (the microphone on, as in real use: that is when the same words showed twice)
  await c.evalIn(LAB);
  await click('.is-mic');
  check('the microphone is on', await until(() => c.evalIn('document.querySelector(".is-mic").getAttribute("aria-pressed") === "true"')));

  const ask = async (words, answer) => {
    reply = answer;
    const before = asked();
    await until(() => c.evalIn('document.querySelector(".eb-input") !== null'));
    await c.evalIn('document.querySelector(".eb-input").focus()');
    await c.send('Input.insertText', { text: words });
    await sleep(150);
    for (const type of ['keyDown', 'keyUp']) await c.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await until(() => asked() > before);
    await until(async () => (await white()).includes(answer.slice(0, 30)) || (await black()).includes(answer.slice(0, 30)), 20000);
    await sleep(1500); // (the box types its words out)
  };

  const short = 'Chrome is closed.';
  await ask('shut that window for me', short);
  check('a short result: in the small white popup', (await white()).includes(short), await white());
  check('a short result: no black box as well', !(await black()).includes(short), await black());

  const summary = 'This page is your electricity bill for April. The total is 1,240 rupees, it includes a delivery charge of 40 rupees, and it was paid on the fourth. The next bill is due in the first week of May, and nothing is overdue.';
  const startedAt = Date.now();
  await ask('summarize this page', summary);
  check('a summary: in the black box', await until(async () => (await black()).includes(summary), 8000), await black());
  check('a summary: not in the small popup as well', !(await white()).includes(summary.slice(0, 40)), await white());

  const explained = 'A delivery charge is what the company adds for bringing the gas cylinder to your home.';
  await ask('explain the delivery charge', explained);
  check('an explanation, even a brief one: in the black box', await until(async () => (await black()).includes(explained), 8000), await black());
  check('the newer box takes the older one’s place', !(await black()).includes('electricity bill'), await black());
  const shownAt = Date.now();

  const question = 'Shall I send it to them?';
  await ask('send the message', question);
  check('asking permission: in the small popup, with Yes and No', (await white()).includes(question) && (await buttons()) === 'Yes|No', { white: await white(), buttons: await buttons() });
  check('asking permission: no black box for it', !(await black()).includes(question), await black());
  check('the explanation is still there to read', (await black()).includes(explained), await black());
  reply = 'Sent.';
  const before = asked();
  await click('.eb-heard .eb-actions button', '/^Yes$/');
  check('Yes on the small popup answers her', (await until(() => asked() > before, 8000)) && /\byes\b/i.test(JSON.stringify(openai.state.responses.at(-1)?.input ?? '', (k, v) => (typeof v === 'string' && v.startsWith('data:') ? 'image' : v))));
  check('and the result shows in the small popup only', (await until(async () => (await white()).includes('Sent.'), 10000)) && !(await black()).includes('Sent.'), { white: await white(), black: await black() });

  // ------------------------------------------------------------------ 90 seconds
  await sleep(Math.max(0, shownAt + 75_000 - Date.now()));
  check('after 75 seconds the black box is still there', (await black()).includes(explained), await black());
  check('after 90 seconds it has closed by itself', await until(async () => !(await black()).includes(explained), 25_000), await black());
  console.log(`MEASURED  the box had gone ${Math.round((Date.now() - shownAt) / 1000)} s after it was seen; first request ${Math.round((shownAt - startedAt) / 1000)} s earlier`);
  check('the small popup left by itself too', await until(async () => !(await white()).includes('Sent.'), 25_000), await white());

  // ------------------------------------------------------------------ closing it by hand
  const again = 'Your April bill is paid. There is nothing else due on this page until the first week of May.';
  await ask('tell me about this page', again);
  check('a new one shows', await until(async () => (await black()).includes(again), 8000), await black());
  await note.evalIn('document.querySelector(".close").click()');
  check('× closes it at once', await until(async () => !(await black()).includes(again), 3000), await black());
  check('and it does not turn up in the small popup instead', !(await white()).includes(again.slice(0, 30)), await white());

  // ------------------------------------------------------------------ with the floating box switched off
  await c.evalIn('window.eya.setSettings({ floatingNotes: false })');
  await sleep(2000);
  await ask('open the report', 'The report is open.');
  check('box switched off, short result: the small popup', (await white()).includes('The report is open.') && !(await c.evalIn('document.querySelector(".eb-caption") !== null')), await white());
  await ask('summarize it', summary);
  check('box switched off, a summary: the black card under the bar, once', (await c.evalIn('document.querySelector(".eb-caption p")?.textContent ?? ""')) === summary && !(await white()).includes(summary.slice(0, 40)) && (await black()) === '', { white: await white(), black: await black() });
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
