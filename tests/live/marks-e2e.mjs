// Run from the project folder:  E2E_MODE=preview node tests/live/marks-e2e.mjs
// "Where is ...?" in the REAL app: the ring Eya draws on a throwaway Chrome page, and her REAL cursor going there without clicking. It moves the mouse
// a few times: hands off for about a minute. The AI is a pretend OpenAI.
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, createWriteStream, writeFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFakeOpenAi, textAnswer, toolAnswer } from '../helpers/fakeOpenAi.mjs';

const PROJECT = process.cwd().split('\\').join('/');
const OUT = join(tmpdir(), 'eya-e2e-out');
mkdirSync(OUT, { recursive: true });
const CDP = 9344;
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
let failures = 0;
const check = (name, cond, extra) => {
  if (!cond) failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + JSON.stringify(extra ?? '').slice(0, 1500)}`);
};
const measured = (name, value) => console.log(`MEASURED  ${name}: ${value}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ps = (script) => execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8' }).trim();
const WIN32 = `Add-Type -Name W -Namespace E -MemberDefinition '[DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow(); [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(System.IntPtr h, System.Text.StringBuilder s, int n);'`;
const frontTitle = () => ps(`${WIN32}; $s = New-Object System.Text.StringBuilder 300; [void][E.W]::GetWindowText([E.W]::GetForegroundWindow(), $s, 300); $s.ToString()`);

// ---------------------------------------------------------------------- the test website
const PAGE = `<!doctype html><meta charset="utf-8"><title>Marks test</title>
<style>body{font:20px Segoe UI;margin:60px 80px}input,button{font:20px Segoe UI;padding:8px 16px;margin:6px}td{padding:4px 30px}</style>
<h1>Your order</h1>
<input id="q" type="search" aria-label="Search" placeholder="Search" style="width:420px"> <button id="login">Sign in</button>
<p id="note">The total you pay may include a delivery charge, which is added to the total at the end.</p>
<p id="total" style="font-size:30px;font-weight:700;width:max-content">Total: Rs 1,499</p>
<table><tr><td>Blue pen</td><td><button class="del">Delete</button></td></tr><tr><td>Notebook</td><td><button class="del">Delete</button></td></tr><tr><td>Stapler</td><td><button class="del">Delete</button></td></tr></table>
<div style="height:2000px"></div>
<script>
const log = (o) => fetch('/log', { method: 'POST', body: JSON.stringify(o) });
const box = (e) => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; };
addEventListener('load', () => log({ ev: 'rects', dpr: devicePixelRatio, login: box(document.getElementById('login')), q: box(document.getElementById('q')), total: box(document.getElementById('total')), del: [...document.querySelectorAll('.del')].map(box) }));
addEventListener('mousemove', (e) => log({ ev: 'move', id: e.target.id || e.target.className || e.target.tagName, ox: e.screenX - e.clientX, oy: e.screenY - e.clientY }));
addEventListener('mousedown', (e) => log({ ev: 'down', id: e.target.id }));
setInterval(async () => { if ((await (await fetch('/scroll')).text()) === 'yes') scrollBy(0, 420); }, 100);
</script>`;
const events = [];
let scroll = false;
const site = createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    if (req.url === '/log') events.push(JSON.parse(body));
    if (req.url === '/scroll') {
      res.end(scroll ? 'yes' : 'no');
      scroll = false;
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(PAGE);
  });
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${site.address().port}`;

// ---------------------------------------------------------------------- the pretend model
const openai = await startFakeOpenAi();
let turns = [];
const seen = [];
openai.state.answer = (body) => {
  const parts = body.input.flatMap((i) => (Array.isArray(i.content) ? i.content : []));
  seen.push(parts.filter((c) => c.type === 'input_text').map((c) => c.text).join('\n'));
  const next = turns.shift();
  return next ? next() : textAnswer('I cannot see that here.');
};

async function attach(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  let id = 1;
  const pending = new Map();
  ws.addEventListener('message', (e) => { const m = JSON.parse(e.data.toString()); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
  const send = (method, params = {}) => new Promise((resolve) => { const n = id++; pending.set(n, resolve); ws.send(JSON.stringify({ id: n, method, params })); });
  const evalIn = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: 60000 });
    if (r.result?.exceptionDetails) throw new Error('page error: ' + JSON.stringify(r.result.exceptionDetails).slice(0, 300));
    return r.result?.result?.value;
  };
  await send('Runtime.enable');
  return { send, evalIn };
}
const targets = () => fetch(`http://127.0.0.1:${CDP}/json`).then((r) => r.json()).catch(() => []);

const userData = mkdtempSync(join(tmpdir(), 'eya-marks-'));
writeFileSync(join(userData, 'settings.json'), JSON.stringify({ floatingNotes: false }));
const profile = mkdtempSync(join(tmpdir(), 'eya-marks-chrome-'));
const logPath = join(OUT, `marks-${Date.now()}.log`);
const log = createWriteStream(logPath);
const env = {
  ...process.env,
  EYA_CHATGPT_TEST_BASE: openai.base,
  EYA_GEMINI_API_KEY: 'AIzaSyTESTTESTTESTTESTTESTTESTTEST123',
  EYA_GEMINI_BASE_URL: 'http://127.0.0.1:1/v1beta',
  EYA_BRIDGE_PORT: '47839',
  EYA_NO_MIC: '1',
  EYA_NO_BROWSER_LAUNCH: '1',
  EYA_OLLAMA_URL: 'http://127.0.0.1:1',
};
for (const k of ['EYA_BACKUP_AI_KEY', 'EYA_ACCESS', 'EYA_CLASSIC_UI']) delete env[k];
const app = spawn('cmd.exe', ['/c', 'npx', 'electron-vite', process.env.E2E_MODE === 'preview' ? 'preview' : 'dev', '--', `--remote-debugging-port=${CDP}`, `--user-data-dir=${userData}`], { cwd: PROJECT, env });
app.stdout.pipe(log);
app.stderr.pipe(log);
let chrome = null;
let helper = null;
const kill = (args) => { try { execFileSync('taskkill', args, { stdio: 'ignore' }); } catch { /* gone */ } };
const stop = () => {
  if (chrome) kill(['/PID', String(chrome.pid), '/T', '/F']);
  if (helper) kill(['/PID', String(helper.pid), '/F']);
  kill(['/PID', String(app.pid), '/T', '/F']);
};
process.on('exit', stop);

/** A second copy of the app's screen helper, to photograph the screen. */
async function startHelper() {
  helper = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(userData, 'scripts', 'input-helper.ps1')], { stdio: ['pipe', 'pipe', 'pipe'] });
  let buffer = '';
  const waiting = new Map();
  let ready;
  const isReady = new Promise((r) => (ready = r));
  helper.stdout.setEncoding('utf8');
  helper.stdout.on('data', (d) => {
    buffer += d;
    for (let at = buffer.indexOf('\n'); at >= 0; at = buffer.indexOf('\n')) {
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      if (!line) continue;
      const m = JSON.parse(line);
      if (m.ready) ready();
      else waiting.get(m.id)?.(m);
    }
  });
  await isReady;
  let id = 0;
  return (cmd, extra = {}) => new Promise((resolve) => { const n = ++id; waiting.set(n, resolve); helper.stdin.write(JSON.stringify({ id: n, cmd, ...extra }) + '\n'); });
}

try {
  let c = null;
  for (let i = 0; i < 120 && c === null; i++) {
    for (const t of (await targets()).filter((x) => x.type === 'page')) {
      const a = await attach(t.webSocketDebuggerUrl);
      if (await a.evalIn('typeof window.eya !== "undefined" && typeof window.eya.setBarShape === "function"').catch(() => false)) { c = a; break; }
    }
    if (c === null) await sleep(2000);
  }
  if (c === null) throw new Error('the window never appeared');
  await sleep(4000);

  const text = () => c.evalIn('document.body.innerText');
  const exists = (selector) => c.evalIn(`document.querySelector(${JSON.stringify(selector)}) !== null`);
  const click = (selector, pattern = '/(.|^)/') => c.evalIn(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((b) => ${pattern}.test(b.textContent)); if (!el) return false; el.click(); return true; })()`);
  const until = async (fn, ms = 30000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (await fn()) return true; await sleep(120); }
    return false;
  };
  const type = async (words) => {
    await until(() => exists('.eb-input'));
    await c.evalIn('document.querySelector(".eb-input").focus()');
    await c.send('Input.insertText', { text: words });
    await sleep(150);
    await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  };
  // (her last words: in the small popup under the bar, or in the black card when they are something to read)
  const caption = async () => ((await exists('.eb-heard.is-said p, .eb-caption p')) ? c.evalIn('document.querySelector(".eb-heard.is-said p, .eb-caption p").textContent') : '');

  check('press Continue with ChatGPT', await click('.eb-primary', '/Continue with ChatGPT/'));
  check('signed in', await until(async () => /person@example\.com/.test(await text())), await text());
  await click('.eb-small', '/Allow all/');
  await sleep(600);
  await click('.eb-icon.is-open');

  chrome = spawn(CHROME, [`--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--start-maximized', '--new-window', BASE], { stdio: 'ignore' });
  if (!(await until(() => /Marks test/.test(frontTitle()), 6000))) ps(`Add-Type -Name F -Namespace E -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetForegroundWindow(System.IntPtr h); [DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, int f, int e); [DllImport("user32.dll")] public static extern bool ShowWindow(System.IntPtr h, int c);'; $w = (Get-Process chrome | Where-Object { $_.MainWindowTitle -like 'Marks test*' } | Select-Object -First 1).MainWindowHandle; if ($w) { [E.F]::keybd_event(0x12,0,0,0); [void][E.F]::ShowWindow($w,3); [void][E.F]::SetForegroundWindow($w); [E.F]::keybd_event(0x12,0,2,0) }`);
  check('the test page is open in front', await until(() => /Marks test/.test(frontTitle()), 25000), frontTitle());
  if (!/Marks test/.test(frontTitle())) throw new Error('the test page is not in front');
  await until(() => events.some((e) => e.ev === 'rects'), 10000);
  const page = events.find((e) => e.ev === 'rects');
  const mouse = await startHelper();
  await sleep(2000);

  let mark = null;
  /** What the mark window is showing, in the screen's scaled units. */
  const marks = async () => {
    if (mark === null) {
      const t = (await targets()).find((x) => x.type === 'page' && x.title === 'Eya mark');
      if (t) mark = await attach(t.webSocketDebuggerUrl);
    }
    if (mark === null) return { rings: [], labels: [], up: false };
    return mark.evalIn(`({ rings: [...document.querySelectorAll('.ring')].map((r) => ({ x: screenX + parseFloat(r.style.left), y: screenY + parseFloat(r.style.top), w: +r.getAttribute('width'), h: +r.getAttribute('height') })), labels: [...document.querySelectorAll('.tag')].map((t) => t.textContent), up: document.visibilityState === 'visible' })`);
  };
  /** Where the page is on the screen: from what the page felt of the mouse. */
  const origin = () => events.filter((e) => e.ev === 'move').at(-1);
  const around = (ring, rect) => {
    const o = origin();
    if (!ring || !rect || !o) return false;
    const gaps = [o.ox + rect.x - ring.x, o.oy + rect.y - ring.y, ring.x + ring.w - (o.ox + rect.x + rect.w), ring.y + ring.h - (o.oy + rect.y + rect.h)];
    return gaps.every((g) => g >= 0 && g <= 12);
  };
  /** A photograph of the screen; then, for each ring, whether its left, right and bottom sides are violet in it. */
  const photo = async (file, rings) => {
    const r = await mouse('snap', { a: 1920, b: 85 });
    const path = join(OUT, file);
    writeFileSync(path, Buffer.from(String(r.r).split('\t')[1], 'base64'));
    console.log(`      photo: ${path}`);
    const spots = rings.flatMap((g) => [[g.x + 2, g.y + g.h / 2], [g.x + g.w - 2, g.y + g.h / 2], [g.x + g.w / 2, g.y + g.h - 2]]).map(([x, y]) => `@(${Math.round(x * page.dpr)},${Math.round(y * page.dpr)})`);
    const violet = Number(ps(`Add-Type -AssemblyName System.Drawing; $b = New-Object System.Drawing.Bitmap '${path}'; $n = 0; foreach ($p in @(${spots.join(',')})) { $hit = $false; foreach ($dx in -3..3) { foreach ($dy in -3..3) { $c = $b.GetPixel($p[0] + $dx, $p[1] + $dy); if ($c.B -gt 180 -and $c.R -gt 80 -and $c.R -lt 180 -and $c.G -lt 120) { $hit = $true } } }; if ($hit) { $n++ } }; $b.Dispose(); $n`));
    check(`on the screen itself the ring can be seen (${file})`, rings.length > 0 && violet === rings.length * 3, `${violet} of ${rings.length * 3} sides`);
  };
  const ask = async (words, rings) => {
    const moves = events.filter((e) => e.ev === 'move').length;
    const asked = Date.now();
    await type(words);
    const drawn = await until(async () => (await marks()).rings.length === rings, 25000);
    measured(`"${words}" -> ${rings} ring(s) on the screen`, `${Date.now() - asked} ms`);
    await sleep(900);
    return { drawn, shows: await marks(), felt: events.filter((e) => e.ev === 'move').slice(moves) };
  };

  // ------------------------------------------------------------------ a button, by name, without any AI
  let r = await ask('where is the sign in button', 1);
  check('a ring is drawn for the Sign in button', r.drawn && r.shows.up, r.shows);
  check('the cursor went onto that button', r.felt.at(-1)?.id === 'login', r.felt.slice(-3));
  check('the ring is around the button', around(r.shows.rings[0], page.login), { ring: r.shows.rings[0], rect: page.login, o: origin() });
  check('the label says what it is', r.shows.labels[0] === 'Sign in', r.shows.labels);
  check('no AI was asked', seen.length === 0, seen.length);
  check('she says so', /Here is Sign in/.test(await caption()), await caption());
  await photo('marks-button.jpg', r.shows.rings);

  // ------------------------------------------------------------------ the page's search box, not the address bar
  await sleep(1000);
  r = await ask('show me the search box', 1);
  await until(async () => around((await marks()).rings[0], page.q), 8000);
  r.shows = await marks();
  check('the ring is around the search box of the page', around(r.shows.rings[0], page.q), { ring: r.shows.rings[0], rect: page.q, o: origin() });

  // ------------------------------------------------------------------ several of the same
  await sleep(1000);
  r = await ask('where is the delete button', 3);
  check('all three Delete buttons are ringed and numbered', r.drawn && r.shows.labels.join('|') === '1. Delete|2. Delete|3. Delete' && r.shows.rings.every((ring, i) => around(ring, page.del[i])), { shows: r.shows, del: page.del });
  await photo('marks-three.jpg', r.shows.rings);

  // ------------------------------------------------------------------ scrolled: the rings go
  scroll = true;
  const scrolled = Date.now();
  check('scrolling the page takes the rings away', await until(async () => (await marks()).rings.length === 0, 6000), await marks());
  measured('page scrolled -> rings gone', `${Date.now() - scrolled} ms`);
  ps('Start-Sleep -Milliseconds 300');
  await mouse('key', { s: 'ctrl+home' });
  await sleep(1200);

  // ------------------------------------------------------------------ plain text, found by the AI: the ring snaps to the words
  const o = origin();
  const grid = (rect, shift) => ({ x: Math.round(((o.ox + rect.x + shift) * page.dpr * 1000) / 1920), y: Math.round(((o.oy + rect.y + shift) * page.dpr * 1000) / 1080), to_x: Math.round(((o.ox + rect.x + rect.w + shift) * page.dpr * 1000) / 1920), to_y: Math.round(((o.oy + rect.y + rect.h + shift) * page.dpr * 1000) / 1080) });
  turns = [() => toolAnswer('computer', { say: 'Showing the total', steps: [{ do: 'mark', text: 'Total', label: 'Total to pay', ...grid(page.total, 14) }], answer: 'You pay 1,499 rupees.' })];
  r = await ask('how much do I have to pay here', 1);
  check('the ring is around the total itself, though the AI saw it a little off', around(r.shows.rings[0], page.total), { ring: r.shows.rings[0], rect: page.total, o: origin() });
  check('one AI request: the answer came with the mark', seen.length === 1 && /1,499/.test(await caption()), { asked: seen.length, caption: await caption() });
  await photo('marks-total.jpg', r.shows.rings);

  // ------------------------------------------------------------------ a thing that is not there
  await sleep(1000);
  const before = seen.length;
  await type('where is the banana button');
  check('nothing so named: the AI is asked, and no ring is drawn', await until(async () => /cannot see that/.test(await caption()), 30000) && seen.length === before + 1 && (await marks()).rings.length === 0, { caption: await caption(), shows: await marks() });

  // ------------------------------------------------------------------ left alone, it goes by itself
  await sleep(1000);
  r = await ask('where is the sign in button', 1);
  check('(a ring again)', r.drawn, r.shows);
  await sleep(2500);
  await photo('marks-again.jpg', (await marks()).rings);
  const left = Date.now();
  check('a ring left alone goes away by itself', await until(async () => (await marks()).rings.length === 0, 30000), await marks());
  measured('ring left alone -> gone', `${Date.now() - left + 900} ms`);

  check('not one click was made on the page', !events.some((e) => e.ev === 'down'), events.filter((e) => e.ev === 'down'));
} catch (e) {
  failures++;
  console.log('FAIL  harness error: ' + (e instanceof Error ? e.stack ?? e.message : String(e)));
} finally {
  stop();
  await sleep(2000);
  openai.close();
  site.close();
  for (const d of [userData, profile]) if (existsSync(d)) { try { rmSync(d, { recursive: true, force: true }); } catch { /* in use */ } }
}
console.log(`log: ${logPath}`);
console.log(failures === 0 ? '\nALL PASSED' : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
