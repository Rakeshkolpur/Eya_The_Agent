// Run from the project folder:  E2E_MODE=preview node tests/live/realtime-e2e.mjs
// The screen agent in the REAL app, with the REAL mouse, against a pretend OpenAI (scripted: it reads the numbered list Eya sends, like the model would):
// a form in a throwaway Chrome with a CAPTCHA-like box that "the person" (this script) types; Eya has to notice and carry on by herself. Also a click
// that does nothing, going to an address, a request that needs no AI, and timings. It takes the mouse: hands off. It refuses to run with a Notepad open.
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, createWriteStream, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFakeOpenAi, textAnswer, toolAnswer } from '../helpers/fakeOpenAi.mjs';

const PROJECT = process.cwd().split('\\').join('/');
const OUT = join(tmpdir(), 'eya-e2e-out');
mkdirSync(OUT, { recursive: true });
const CDP = 9338;
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
let failures = 0;
const check = (name, cond, extra) => {
  if (!cond) failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + JSON.stringify(extra ?? '').slice(0, 1500)}`);
};
const measured = (name, value) => console.log(`MEASURED  ${name}: ${value}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ps = (script) => execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8' }).trim();
const notepads = () => ps("(Get-Process notepad -ErrorAction SilentlyContinue).Id -join ' '").split(/\s+/).filter(Boolean);
const WIN32 = `Add-Type -Name W -Namespace E -MemberDefinition '[DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow(); [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(System.IntPtr h, System.Text.StringBuilder s, int n);'`;
const frontTitle = () => ps(`${WIN32}; $s = New-Object System.Text.StringBuilder 300; [void][E.W]::GetWindowText([E.W]::GetForegroundWindow(), $s, 300); $s.ToString()`);

if (notepads().length > 0) {
  console.log('A Notepad is already open: close it first.');
  process.exit(2);
}

// ---------------------------------------------------------------------- the test website
const PAGE = `<!doctype html><meta charset="utf-8"><title>Case search test</title>
<style>body{font:20px Segoe UI;margin:40px 60px}input,button{font:20px Segoe UI;padding:10px;margin:10px}</style>
<h1>Case search</h1>
<label>Member code <input id="code" aria-label="Member code" autocomplete="off"></label><br>
<div style="font:30px monospace;letter-spacing:8px;background:#ddd;display:inline-block;padding:8px">K7P2</div>
<label>Enter Captcha <input id="captcha" aria-label="Enter Captcha" autocomplete="off"></label><br>
<button id="go" type="button">Search</button> <button id="dead" type="button">Help</button>
<div id="result" style="font-size:28px"></div>
<script>
const log = (o) => fetch('/log', { method: 'POST', body: JSON.stringify({ t: Date.now(), ...o }) });
document.addEventListener('mousedown', (e) => { const r = e.target.getBoundingClientRect(); log({ ev: 'click', id: e.target.id, dx: Math.round((e.clientX - (r.left + r.width / 2)) * devicePixelRatio), dy: Math.round((e.clientY - (r.top + r.height / 2)) * devicePixelRatio) }); });
document.getElementById('go').addEventListener('click', () => {
  const ok = document.getElementById('captcha').value.toUpperCase() === 'K7P2' && document.getElementById('code').value === '12345';
  document.getElementById('result').textContent = ok ? 'Results: 84 cases listed' : 'Wrong captcha';
  log({ ev: 'search', ok });
});
setInterval(async () => { const w = await (await fetch('/flash')).text(); if (w === 'yes') { document.body.style.background = '#3355ff'; requestAnimationFrame(() => log({ ev: 'flashed' })); } }, 60);
</script>`;
const events = [];
let flash = false;
const site = createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    if (req.url === '/log') events.push(JSON.parse(body));
    if (req.url === '/flash') {
      res.end(flash ? 'yes' : 'no');
      flash = false;
      return;
    }
    if (req.url === '/second') events.push({ t: Date.now(), ev: 'second' });
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(req.url === '/second' ? '<!doctype html><title>Second page test</title><h1 style="font:48px Segoe UI">Second page</h1>' : PAGE);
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
  const picture = parts.find((c) => c.type === 'input_image');
  const words = parts.filter((c) => c.type === 'input_text').map((c) => c.text).join('\n');
  seen.push({ t: Date.now(), words, picture: picture?.image_url ?? null });
  const next = turns.shift();
  return next ? next(words) : textAnswer('Nothing more to do.');
};
const item = (words, pattern) => {
  const found = new RegExp(`\\[(\\d+)\\] ${pattern}`, 'i').exec(words);
  return found ? Number(found[1]) : null;
};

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

const userData = mkdtempSync(join(tmpdir(), 'eya-rt-'));
// (answers are read under the bar here; the floating notes have their own test, voice-e2e)
writeFileSync(join(userData, 'settings.json'), JSON.stringify({ floatingNotes: false }));
const profile = mkdtempSync(join(tmpdir(), 'eya-rt-chrome-'));
const logPath = join(OUT, `realtime-${Date.now()}.log`);
const log = createWriteStream(logPath);
const env = {
  ...process.env,
  EYA_CHATGPT_TEST_BASE: openai.base,
  EYA_GEMINI_API_KEY: 'AIzaSyTESTTESTTESTTESTTESTTESTTEST123',
  EYA_GEMINI_BASE_URL: 'http://127.0.0.1:1/v1beta',
  EYA_BRIDGE_PORT: '47838',
  EYA_NO_MIC: '1',
  EYA_NO_BROWSER_LAUNCH: '1',
  EYA_OLLAMA_URL: 'http://127.0.0.1:1',
  EYA_LOG_LEVEL: 'debug',
};
for (const k of ['EYA_BACKUP_AI_KEY', 'EYA_ACCESS', 'EYA_CLASSIC_UI']) delete env[k];
const app = spawn('cmd.exe', ['/c', 'npx', 'electron-vite', process.env.E2E_MODE === 'preview' ? 'preview' : 'dev', '--', `--remote-debugging-port=${CDP}`, `--user-data-dir=${userData}`], { cwd: PROJECT, env });
app.stdout.pipe(log);
app.stderr.pipe(log);
let chrome = null;
let helper = null;
const mine = new Set();
const kill = (args) => { try { execFileSync('taskkill', args, { stdio: 'ignore' }); } catch { /* gone */ } };
const stop = () => {
  for (const p of mine) kill(['/PID', p, '/F']);
  if (chrome) kill(['/PID', String(chrome.pid), '/T', '/F']);
  if (helper) kill(['/PID', String(helper.pid), '/F']);
  kill(['/PID', String(app.pid), '/T', '/F']);
};
process.on('exit', stop);

/** A second copy of the same mouse-and-eyes helper the app uses, to time it on its own. */
async function startHelper() {
  const script = join(userData, 'scripts', 'input-helper.ps1');
  helper = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], { stdio: ['pipe', 'pipe', 'pipe'] });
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

/** CPU seconds and memory of each process of the app (the helper included). */
const processes = () => JSON.parse(ps(`$all = Get-CimInstance Win32_Process; $ids = New-Object System.Collections.Generic.HashSet[int]; [void]$ids.Add(${app.pid}); do { $n = $ids.Count; foreach ($p in $all) { if ($ids.Contains([int]$p.ParentProcessId)) { [void]$ids.Add([int]$p.ProcessId) } } } while ($ids.Count -ne $n); $rows = foreach ($p in $all) { if ($ids.Contains([int]$p.ProcessId) -and $p.Name -match 'electron|Eya|powershell') { $g = Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue; $kind = if ($p.CommandLine -match '--type=([a-z-]+)') { $matches[1] } elseif ($p.Name -match 'powershell') { if ($p.CommandLine -match '([a-z-]+)\.ps1') { $matches[1] } else { 'powershell' } } else { 'main' }; if ($g) { @{ id = [int]$p.ProcessId; kind = $kind; cpu = [double]$g.CPU; mb = [int]($g.PrivateMemorySize64 / 1MB) } } } }; ConvertTo-Json -Compress @($rows)`));
/** Over `seconds`: the share of one processor core each kind of process used, and its private memory. */
async function usage(seconds) {
  const first = processes();
  const started = Date.now();
  await sleep(seconds * 1000);
  const second = processes();
  const took = (Date.now() - started) / 1000;
  const rows = second.map((p) => ({ kind: p.kind, mb: p.mb, cpu: Math.round(((p.cpu - (first.find((x) => x.id === p.id)?.cpu ?? p.cpu)) / took) * 100) })).sort((x, y) => y.mb - x.mb);
  return { cpu: rows.reduce((n, r) => n + r.cpu, 0), mb: rows.reduce((n, r) => n + r.mb, 0), each: rows.map((r) => `${r.kind} ${r.mb}MB ${r.cpu}%`).join(', ') };
}

try {
  let c = null;
  for (let i = 0; i < 120 && c === null; i++) {
    try {
      const targets = await fetch(`http://127.0.0.1:${CDP}/json`).then((r) => r.json());
      for (const t of targets.filter((x) => x.type === 'page')) {
        const a = await attach(t.webSocketDebuggerUrl);
        if (await a.evalIn('typeof window.eya !== "undefined" && typeof window.eya.setBarShape === "function"').catch(() => false)) { c = a; break; }
      }
    } catch { /* not up yet */ }
    if (c === null) await sleep(2000);
  }
  if (c === null) throw new Error('the window never appeared');
  await sleep(5000);

  const text = () => c.evalIn('document.body.innerText');
  const exists = (selector) => c.evalIn(`document.querySelector(${JSON.stringify(selector)}) !== null`);
  const click = (selector, pattern = '/(.|^)/') => c.evalIn(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((b) => ${pattern}.test(b.textContent)); if (!el) return false; el.click(); return true; })()`);
  const shot = async (file) => { const r = await c.send('Page.captureScreenshot', { format: 'png' }); if (r.result?.data) writeFileSync(join(OUT, file), Buffer.from(r.result.data, 'base64')); };
  const until = async (fn, ms = 30000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (await fn()) return true; await sleep(150); }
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
  // (Windows does not always give a newly started program the front: then its own window is asked for)
  // (a tap of Alt first: without it Windows refuses a program in the background the front)
  if (!(await until(() => /Case search test/.test(frontTitle()), 6000))) ps(`Add-Type -Name F -Namespace E -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetForegroundWindow(System.IntPtr h); [DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, int f, int e); [DllImport("user32.dll")] public static extern bool ShowWindow(System.IntPtr h, int c);'; $w = (Get-Process chrome | Where-Object { $_.MainWindowTitle -like 'Case search test*' } | Select-Object -First 1).MainWindowHandle; if ($w) { [E.F]::keybd_event(0x12,0,0,0); [void][E.F]::ShowWindow($w,3); [void][E.F]::SetForegroundWindow($w); [E.F]::keybd_event(0x12,0,2,0) }`);
  check('the test page is open in front', await until(() => /Case search test/.test(frontTitle()), 25000), frontTitle());
  if (!/Case search test/.test(frontTitle())) throw new Error('the test page is not in front');
  await sleep(2500);

  // ------------------------------------------------------------------ the CAPTCHA: wait, notice, carry on
  let secondWords = '';
  let resumedAt = 0;
  turns = [
    (words) => {
      const code = item(words, 'edit "Member code');
      const box = item(words, 'edit "Enter Captcha');
      if (code === null || box === null) return textAnswer('LIST MISSING\n' + words.slice(0, 1500));
      return toolAnswer('computer', { say: 'Filling the form', steps: [{ do: 'click', item: code }, { do: 'type', text: '12345' }, { do: 'click', item: box }], wait_for_user: 'Type the CAPTCHA, I will press Search.' });
    },
    (words) => {
      resumedAt = Date.now();
      secondWords = words;
      const search = item(words, 'button "Search"');
      return search === null ? textAnswer('NO SEARCH BUTTON') : toolAnswer('computer', { say: 'Searching', steps: [{ do: 'click', item: search }] });
    },
    () => textAnswer('The site shows 84 cases listed.'),
  ];
  // as the person does it: the bar is clicked with the real mouse (so it holds the keyboard), then typed into
  const mouse = await startHelper();
  const where = await c.evalIn('(() => { const r = document.querySelector(".eb-input").getBoundingClientRect(); return { x: (screenX + r.x + 60) * devicePixelRatio, y: (screenY + r.y + r.height / 2) * devicePixelRatio }; })()');
  await mouse('click', { a: Math.round(where.x), b: Math.round(where.y), c: 'left', d: 1 });
  await sleep(700);
  check('(the bar has the keyboard after that click)', frontTitle() === 'Eya', frontTitle());
  const asked = Date.now();
  await type('how many cases for member code 12345');
  check('she fills the code, then says it is your turn', await until(async () => /Your turn: Type the CAPTCHA/.test(await text()), 40000), { text: await text(), caption: await caption() });
  measured('asked -> code typed and waiting at the CAPTCHA', `${Date.now() - asked} ms (scripted AI: no model time)`);
  await shot('realtime-your-turn.png');
  await sleep(12_000);
  const waiting = await usage(6);
  measured('watching and waiting for the person: CPU and private memory', `${waiting.cpu} %, ${waiting.mb} MB  [${waiting.each}]`);
  check('nothing was asked of the AI while waiting', seen.length === 1, seen.length);
  if (!/Case search test/.test(frontTitle())) throw new Error('the test page is not in front; not typing into another window');
  ps('Add-Type -AssemblyName System.Windows.Forms; foreach ($k in "K","7","P","2") { [System.Windows.Forms.SendKeys]::SendWait($k); Start-Sleep -Milliseconds 350 }');
  const typedAt = Date.now();
  check('the keyboard went back to the browser, not to the task bar', /The window in front: chrome/.test(seen[0]?.words ?? ''), seen[0]?.words.slice(0, 200));
  check('after the CAPTCHA she carries on by herself and finishes', await until(async () => /84 cases/.test(await caption()), 40000), { caption: await caption(), text: await text(), secondWords: secondWords.slice(0, 900) });
  check('the AI was told she had waited for the person', /waited for the person/.test(secondWords), secondWords.slice(0, 700));
  check('the page really searched, with the right code and CAPTCHA', events.some((e) => e.ev === 'search' && e.ok === true), events.filter((e) => e.ev !== 'click'));
  const searchClick = events.find((e) => e.ev === 'click' && e.id === 'go');
  if (searchClick) {
    measured('last CAPTCHA key -> Eya looks again (includes her 1.6 s rest for your typing)', `${resumedAt - typedAt} ms`);
    measured('last CAPTCHA key -> Search pressed', `${searchClick.t - typedAt} ms`);
  }
  const clicks = events.filter((e) => e.ev === 'click' && ['code', 'captcha', 'go'].includes(e.id));
  check('every click landed on the thing meant, near its middle', clicks.length === 3 && clicks.every((e) => Math.abs(e.dx) <= 12 && Math.abs(e.dy) <= 8), clicks);
  measured('click distance from the middle of the box, real pixels (x,y)', clicks.map((e) => `${e.id} ${e.dx},${e.dy}`).join('  '));
  const top = seen[0]?.picture?.split(',')[1];
  if (top) {
    const whole = join(OUT, 'realtime-look.jpg');
    writeFileSync(whole, Buffer.from(top, 'base64'));
    measured('picture sent to the AI', `${Math.round(Buffer.from(top, 'base64').length / 1024)} KB`);
  }

  // ------------------------------------------------------------------ Stop while she is waiting, then "continue"
  await sleep(1200);
  turns = [() => toolAnswer('computer', { say: 'Waiting', steps: [], wait_for_user: 'Type the code.' })];
  await type('wait for my code');
  check('(she is waiting again)', await until(async () => /Your turn: Type the code/.test(await text()), 30000), await text());
  const askedSoFar = seen.length;
  await click('.eb-stop');
  check('Stop while she waits ends it at once', (await until(() => exists('.eb-input'), 5000)) && seen.length === askedSoFar, await text());
  await sleep(1200);
  let resumed = '';
  turns = [(words) => {
    resumed = words;
    return textAnswer('Picked it up again.');
  }];
  await type('continue');
  check('"continue" picks the same task up', (await until(async () => /Picked it up/.test(await caption()), 30000)) && /The person asked: wait for my code/.test(resumed) && /asked you to carry on/.test(resumed), { resumed: resumed.slice(0, 500), caption: await caption() });

  // ------------------------------------------------------------------ a click that does nothing (the same search, again)
  await sleep(1200);
  let told = '';
  turns = [
    (words) => toolAnswer('computer', { say: 'Pressing Search again', steps: [{ do: 'click', item: item(words, 'button "Search"') ?? 0 }] }),
    (words) => {
      told = words;
      return textAnswer('It does nothing more.');
    },
  ];
  await type('press search once more');
  check('a click that changed nothing is noticed and told to the AI', await until(async () => /does nothing/.test(await caption()), 40000) && /nothing on the screen changed/.test(told), { told: told.slice(0, 900), caption: await caption() });

  // ------------------------------------------------------------------ going to an address
  await sleep(1200);
  turns = [() => toolAnswer('computer', { say: 'Going there', steps: [{ do: 'goto', text: `${BASE}/second` }] }), () => textAnswer('The second page is showing.')];
  const gone = Date.now();
  await type('show me the second page of that site');
  check('she goes to the address in the browser', await until(async () => /second page is showing/.test(await caption()), 40000) && events.some((e) => e.ev === 'second') && /Second page test/.test(frontTitle()), { title: frontTitle(), caption: await caption() });
  const arrived = events.find((e) => e.ev === 'second');
  if (arrived) measured('asked -> page requested (address bar, scripted AI)', `${arrived.t - gone} ms`);

  // ------------------------------------------------------------------ a request that needs no AI
  await sleep(1200);
  const before = seen.length;
  const opened = Date.now();
  await type('open notepad');
  check('"open notepad" is done with the Start menu and no AI at all', await until(async () => /Notepad is open/i.test(await caption()), 40000) && seen.length === before && notepads().length === 1, { caption: await caption(), asked: seen.length - before });
  measured('"open notepad": asked -> said done', `${Date.now() - opened} ms`);
  for (const p of notepads()) mine.add(p);
  for (const p of mine) kill(['/PID', p, '/F']);
  mine.clear();

  // ------------------------------------------------------------------ the helper on its own
  const ask = mouse;
  const time = async (cmd, extra) => { const t = Date.now(); const r = await ask(cmd, extra); return { ms: Date.now() - t, r }; };
  await time('eyes');
  const many = async (cmd, extra) => { const all = []; for (let i = 0; i < 8; i++) all.push((await time(cmd, extra)).ms); all.sort((a, b) => a - b); return all[4]; };
  kill(['/PID', String(chrome.pid), '/T', '/F']);
  await sleep(1500);
  chrome = spawn(CHROME, [`--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--start-maximized', '--new-window', BASE], { stdio: 'ignore' });
  await until(() => /Case search test/.test(frontTitle()), 30000);
  await sleep(2500);
  measured('one change check (median)', `${await many('eyes')} ms`);
  measured('one picture for the AI (median)', `${await many('snap', { a: 1280, b: 70 })} ms`);
  measured('one list of clickable things, test page (median)', `${await many('elements', { a: 250 })} ms`);
  const delays = [];
  for (let i = 0; i < 5; i++) {
    const first = (await ask('eyes')).r.split('\t')[1];
    const n = events.filter((e) => e.ev === 'flashed').length;
    flash = true;
    let seenAt = 0;
    for (let k = 0; k < 60 && !seenAt; k++) {
      const now = (await ask('eyes')).r.split('\t')[1];
      const a = Buffer.from(first, 'base64'), b = Buffer.from(now, 'base64');
      let cells = 0;
      for (let x = 0; x < a.length; x++) if (Math.abs(a[x] - b[x]) > 10) cells++;
      if (cells > 500) seenAt = Date.now();
      else await sleep(70);
    }
    const painted = events.filter((e) => e.ev === 'flashed')[n];
    if (seenAt && painted) delays.push(seenAt - painted.t);
    await ask('key', { s: 'f5' });
    await sleep(1500);
  }
  check('a change on the screen is detected', delays.length >= 3, delays);
  measured('page changes -> Eya can see it', `${delays.join(', ')} ms`);

  // ------------------------------------------------------------------ a real website: only looked at
  if (process.env.REAL_SITE) {
    await ask('key', { s: 'ctrl+l' });
    await ask('type', { s: process.env.REAL_SITE, a: 5 });
    await ask('key', { s: 'enter' });
    await sleep(9000);
    const list = await time('elements', { a: 250 });
    const rows = String(list.r.r ?? '').split('\n');
    measured(`real site ${process.env.REAL_SITE}: clickable things found`, `${rows.length - 1} in ${list.ms} ms (window: ${rows[0]?.split('\t')[3] ?? '?'})`);
    console.log('      first few: ' + rows.slice(1, 9).map((r) => r.split('\t').slice(0, 2).join(' ')).join(' | '));
  }

  const appLog = readFileSync(logPath, 'utf8');
  for (const line of appLog.split('\n').filter((l) => /computer (turn|quick|waited|done)|app opened/.test(l))) console.log('      ' + line.slice(line.indexOf('"message"')).slice(0, 230));
} catch (e) {
  failures++;
  console.log('FAIL  harness error: ' + (e instanceof Error ? e.stack ?? e.message : String(e)));
} finally {
  stop();
  await sleep(2500);
  openai.close();
  site.close();
  for (const d of [userData, profile]) if (existsSync(d)) { try { rmSync(d, { recursive: true, force: true }); } catch { /* in use */ } }
}
console.log(`log: ${logPath}`);
console.log(failures === 0 ? '\nALL PASSED' : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
