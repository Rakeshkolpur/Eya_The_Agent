// Run from the project folder:  E2E_MODE=preview node tests/live/multitask-e2e.mjs
// Things said while she works: the box stays, other jobs wait their turn (shown under the bar), a question is answered at once, and Stop drops
// what was waiting. SILENT (--mute-audio), no microphone, no real mouse or keyboard: the AI is a pretend OpenAI that never asks for a step.
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, createWriteStream, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFakeOpenAi, textAnswer, toolAnswer } from '../helpers/fakeOpenAi.mjs';

const PROJECT = process.cwd().split('\\').join('/');
const OUT = join(tmpdir(), 'eya-e2e-out');
mkdirSync(OUT, { recursive: true });
const CDP = 9351;
let failures = 0;
const check = (name, cond, extra) => {
  if (!cond) failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + JSON.stringify(extra ?? '').slice(0, 900)}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const openai = await startFakeOpenAi();
// Each job's AI takes its time; what is said meanwhile is sorted by a second, quick question to it.
const jobs = [];
const asides = [];
openai.state.answer = (body) => {
  const all = JSON.stringify(body);
  const said = /The person now says: ([^"\\]+)/.exec(all)?.[1];
  if (said !== undefined) {
    asides.push(said);
    return said.startsWith('what') ? textAnswer('It is the electricity bill.') : toolAnswer('while_working', { do: 'next' });
  }
  const job = /The person asked: ([^"\\]+)/.exec(all)?.[1] ?? '?';
  jobs.push(job);
  const slow = job.includes('first') || job.includes('fourth');
  return new Promise((done) => setTimeout(() => done(textAnswer(`Finished: ${job}.`)), slow ? 6500 : 1000));
};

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

const userData = mkdtempSync(join(tmpdir(), 'eya-multitask-'));
const files = mkdtempSync(join(tmpdir(), 'eya-multitask-files-'));
for (const name of ['Desktop', 'Documents', 'Downloads', 'Pictures', 'Videos', 'Music']) mkdirSync(join(files, name));
writeFileSync(join(files, 'Downloads', 'made-up-bill.pdf'), Buffer.alloc(40 * 1024, 1));
writeFileSync(join(userData, 'settings.json'), JSON.stringify({ floatingNotes: true }));
const log = createWriteStream(join(OUT, `multitask-${Date.now()}.log`));
const env = {
  ...process.env,
  EYA_CHATGPT_TEST_BASE: openai.base,
  EYA_GEMINI_BASE_URL: 'http://127.0.0.1:1/v1beta',
  EYA_BRIDGE_PORT: '47851',
  EYA_NO_BROWSER_LAUNCH: '1',
  EYA_NO_MIC: '1',
  EYA_OLLAMA_URL: 'http://127.0.0.1:1',
  EYA_ACCESS: 'all',
  EYA_FILES_ROOT: files,
};
for (const k of ['EYA_BACKUP_AI_KEY', 'EYA_CLASSIC_UI', 'EYA_GEMINI_API_KEY']) delete env[k];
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
  const exists = (selector) => c.evalIn(`document.querySelector(${JSON.stringify(selector)}) !== null`);
  const textOf = (selector) => c.evalIn(`[...document.querySelectorAll(${JSON.stringify(selector)})].map((e) => e.textContent).join(' | ')`);
  const type = async (words) => {
    await c.evalIn('document.querySelector(".eb-input").focus()');
    await c.send('Input.insertText', { text: words });
    await sleep(150);
    for (const kind of ['keyDown', 'keyUp']) await c.send('Input.dispatchKeyEvent', { type: kind, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  };
  const shown = new Set();
  const watch = setInterval(() => void textOf('.eb-heard.is-said p').then((s) => s && shown.add(s)), 250);

  await type('do the first job');
  check('she starts working', await until(() => exists('.eb-working'), 20000));
  check('the box is still there while she works', await exists('.eb-input'));
  await until(() => jobs.length >= 1, 20000);
  await type('do the second job');
  await type('do the third job');
  check('both wait their turn, and are listed', await until(async () => /Next: do the second job \| |Next:.*second job.*Then:.*third job/.test(await textOf('.eb-next')), 15000), await textOf('.eb-next'));
  check('nothing is turned away', !/already have one waiting/.test([...shown].join(' ')));
  // (a picture of the bar, for looking at: the box, what she is doing, what waits)
  await c.evalIn('document.querySelector(".eb-input").focus()');
  await c.send('Input.insertText', { text: 'and then open my downloads folder for me' });
  await sleep(600);
  const picture = (await c.send('Page.captureScreenshot', { format: 'png' })).result?.data;
  if (picture) writeFileSync(join(OUT, 'multitask-bar.png'), Buffer.from(picture, 'base64'));
  await c.evalIn('(() => { const el = document.querySelector(".eb-input"); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(el, ""); el.dispatchEvent(new Event("input", { bubbles: true })); })()');
  await type('what is this file');
  check('a question is answered while the job goes on', await until(async () => shown.has('It is the electricity bill.') && (await exists('.eb-working')), 15000), { shown: [...shown], jobs });
  check('the waiting jobs have not started yet', jobs.length === 1, jobs);
  check('all of them run, in order', await until(() => jobs.length >= 3, 60000) && jobs[1].includes('second') && jobs[2].includes('third'), jobs);
  check('the last answer is shown', await until(() => shown.has('Finished: do the third job.'), 20000), [...shown]);
  check('the list is gone', await until(async () => !(await exists('.eb-next')), 5000), await textOf('.eb-next'));

  await type('do the fourth job');
  await until(() => jobs.length >= 4, 20000);
  await type('do the fifth job');
  await until(() => exists('.eb-next'), 15000);
  await click('.eb-stop');
  check('Stop ends the job', await until(async () => !(await exists('.eb-working')), 10000));
  await sleep(4000);
  check('and what was waiting is not started', jobs.length === 4 && !(await exists('.eb-next')), jobs);
  clearInterval(watch);
} catch (err) {
  check('the test ran', false, String(err?.stack ?? err));
} finally {
  stop();
  openai.close?.();
  console.log(failures === 0 ? 'ALL PASSED' : `${failures} FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}
