// Run from the project folder:  E2E_MODE=preview node tests/live/filejobs-e2e.mjs
// A job on a file, through the real app: the AI is told to do it on a website and is given the file's whole path, and a try at Word or
// PowerShell is refused. SILENT (--mute-audio), no microphone, no real mouse or keyboard: the AI is a pretend OpenAI that only asks for steps
// which are refused. The files are made up, in a temporary folder (EYA_FILES_ROOT).
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, createWriteStream, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFakeOpenAi, textAnswer, toolAnswer } from '../helpers/fakeOpenAi.mjs';

const PROJECT = process.cwd().split('\\').join('/');
const OUT = join(tmpdir(), 'eya-e2e-out');
mkdirSync(OUT, { recursive: true });
const CDP = 9350;
let failures = 0;
const check = (name, cond, extra) => {
  if (!cond) failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + JSON.stringify(extra ?? '').slice(0, 900)}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const openai = await startFakeOpenAi();
let script = [];
openai.state.answer = () => script.shift() ?? textAnswer('Okay.');
const asked = () => openai.state.responses.map((r) => JSON.stringify(r));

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

const userData = mkdtempSync(join(tmpdir(), 'eya-filejobs-'));
const files = mkdtempSync(join(tmpdir(), 'eya-filejobs-files-'));
for (const name of ['Desktop', 'Documents', 'Downloads', 'Pictures', 'Videos', 'Music']) mkdirSync(join(files, name));
writeFileSync(join(files, 'Downloads', 'made-up-bill.pdf'), Buffer.alloc(40 * 1024, 1));
writeFileSync(join(userData, 'settings.json'), JSON.stringify({ floatingNotes: true }));
const log = createWriteStream(join(OUT, `filejobs-${Date.now()}.log`));
const env = {
  ...process.env,
  EYA_CHATGPT_TEST_BASE: openai.base,
  EYA_GEMINI_BASE_URL: 'http://127.0.0.1:1/v1beta',
  EYA_BRIDGE_PORT: '47850',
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
  await sleep(6000); // (the file list is read shortly after start)

  // What a model did in real use: reach for Word, then for PowerShell. Both are refused, so nothing is opened or typed.
  script = [
    toolAnswer('computer', { say: 'Opening Word', steps: [{ do: 'open', app: 'Microsoft Word' }] }),
    toolAnswer('computer', { say: 'Opening PowerShell', steps: [{ do: 'open', app: 'Windows PowerShell' }] }),
    textAnswer('Stopping here.'),
  ];
  const before = asked().length;
  await c.evalIn('document.querySelector(".eb-input").focus()');
  await c.send('Input.insertText', { text: 'i want this pdf in word, make it 10kb' });
  await sleep(150);
  for (const type of ['keyDown', 'keyUp']) await c.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  check('the AI was asked three times', await until(() => asked().length >= before + 3, 90000), { asked: asked().length - before });
  const turns = asked().slice(before);
  const path = join(files, 'Downloads', 'made-up-bill.pdf').split('\\').join('\\\\');
  check('told to do a file job on a website', /done on a website in the browser/.test(turns[0] ?? ''), turns[0]);
  check('given the whole path of the file', (turns[0] ?? '').includes(path) && /40 KB/.test(turns[0] ?? ''), (turns[0] ?? '').slice(-900));
  check('Word is refused', /NOT opened: a job on a file is done on a website/.test(turns[1] ?? ''), (turns[1] ?? '').slice(-900));
  check('PowerShell is refused', /not with Windows PowerShell/.test(turns[2] ?? ''), (turns[2] ?? '').slice(-900));
} catch (err) {
  check('the test ran', false, String(err?.stack ?? err));
} finally {
  stop();
  openai.close?.();
  console.log(failures === 0 ? 'ALL PASSED' : `${failures} FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}
