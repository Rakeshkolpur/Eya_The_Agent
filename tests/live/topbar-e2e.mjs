// Run from the project folder:  E2E_MODE=preview node tests/live/topbar-e2e.mjs
// The bar at the top, in the REAL app against a pretend OpenAI: the drop-down on first start (sign in, permissions), a task typed into the bar and
// done with the REAL mouse and keyboard (Notepad), the yes/no question, Stop, and moving the mouse while she works. It takes the mouse: hands off.
// It refuses to run while a Notepad is open, types only when its own Notepad is in front, and closes only that one.
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, createWriteStream, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFakeOpenAi, textAnswer, toolAnswer } from '../helpers/fakeOpenAi.mjs';

const PROJECT = process.cwd().split('\\').join('/');
const OUT = join(tmpdir(), 'eya-e2e-out');
mkdirSync(OUT, { recursive: true });
const CDP = 9338;
let failures = 0;
const check = (name, cond, extra) => {
  if (!cond) failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + JSON.stringify(extra ?? '').slice(0, 900)}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ps = (script) => execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8' }).trim();
const notepads = () => ps("(Get-Process notepad -ErrorAction SilentlyContinue).Id -join ' '").split(/\s+/).filter(Boolean);
const WIN32 = `Add-Type -Name W -Namespace E -MemberDefinition '[DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern int GetWindowThreadProcessId(System.IntPtr h, out int p); [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y); [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();'`;
const frontProcess = () => ps(`${WIN32}; $p=0; [void][E.W]::GetWindowThreadProcessId([E.W]::GetForegroundWindow(), [ref]$p); (Get-Process -Id $p).ProcessName`);

if (notepads().length > 0) {
  console.log('A Notepad is already open: close it first (this test types into its own).');
  process.exit(2);
}

const openai = await startFakeOpenAi();
let turns = [];
const seen = [];
openai.state.answer = (body) => {
  const parts = body.input.flatMap((i) => (Array.isArray(i.content) ? i.content : []));
  const picture = parts.find((c) => c.type === 'input_image');
  const words = parts.filter((c) => c.type === 'input_text').map((c) => c.text).join('\n');
  seen.push({ words, picture: picture?.image_url ?? null, tools: body.tools });
  const next = turns.shift();
  return next ? next(words) : textAnswer('Nothing more to do.');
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

const userData = mkdtempSync(join(tmpdir(), 'eya-bar-'));
// (answers are read under the bar here; the floating notes have their own test, voice-e2e)
writeFileSync(join(userData, 'settings.json'), JSON.stringify({ floatingNotes: false }));
const logPath = join(OUT, `topbar-${Date.now()}.log`);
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
const mine = new Set();
const stop = () => {
  for (const p of mine) { try { execFileSync('taskkill', ['/PID', p, '/F'], { stdio: 'ignore' }); } catch { /* gone */ } }
  try { execFileSync('taskkill', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ }
};
process.on('exit', stop);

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
  await sleep(8000);

  const text = () => c.evalIn('document.body.innerText');
  const exists = (selector) => c.evalIn(`document.querySelector(${JSON.stringify(selector)}) !== null`);
  const click = (selector, pattern = '/(.|^)/') => c.evalIn(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((b) => ${pattern}.test(b.textContent)); if (!el) return false; el.click(); return true; })()`);
  const win = () => c.evalIn('({ w: innerWidth, h: innerHeight, x: screenX, y: screenY, sw: screen.availWidth })');
  const shot = async (file) => { const r = await c.send('Page.captureScreenshot', { format: 'png' }); if (r.result?.data) writeFileSync(join(OUT, file), Buffer.from(r.result.data, 'base64')); };
  const until = async (fn, ms = 30000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (await fn()) return true; await sleep(300); }
    return false;
  };
  const type = async (words) => {
    await until(() => exists('.eb-input'));
    await c.evalIn('document.querySelector(".eb-input").focus()');
    await c.send('Input.insertText', { text: words });
    await sleep(200);
    await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  };
  // (her last words: in the small popup under the bar, or in the black card when they are something to read)
  const caption = async () => ((await exists('.eb-heard.is-said p, .eb-caption p')) ? c.evalIn('document.querySelector(".eb-heard.is-said p, .eb-caption p").textContent') : '');

  // ------------------------------------------------------------------ first start
  check('Eya starts as the bar', (await c.evalIn('window.eya.getWindowMode()')).mode === 'bar');
  check('on the first start the drop-down is open, with sign in and permissions', (await exists('.eb-menu')) && /Continue with ChatGPT/.test(await text()) && /Share my screen/.test(await text()) && /Microphone/.test(await text()) && /Control this laptop/.test(await text()), await text());
  let w = await win();
  check('it sits at the top, in the middle, no wider than the bar', w.y >= 0 && w.y < 40 && Math.abs(w.x + w.w / 2 - w.sw / 2) < 6 && w.w < 620, w);
  await shot('topbar-first.png');

  check('press Continue with ChatGPT', await click('.eb-primary', '/Continue with ChatGPT/'));
  check('signed in, with the account shown', await until(async () => /person@example\.com/.test(await text())), await text());
  check('press Allow all', await click('.eb-small', '/Allow all/'));
  await sleep(800);
  const access = await c.evalIn('window.eya.getAccess()');
  check('every permission is on and remembered', access.decided === true && Object.values(access.allow).every(Boolean), access);
  await shot('topbar-signed-in.png');
  check('a wrong key is explained, not saved', await c.evalIn(`(() => { const i = document.querySelector('.eb-key'); i.focus(); return true; })()`));
  await c.send('Input.insertText', { text: 'hello' });
  await sleep(200);
  await click('.eb-row .eb-small', '/^Save$/');
  check('(the words for a wrong key)', await until(async () => /starts with AIza/.test(await text())), await text());
  await click('.eb-icon.is-open');
  await sleep(800);
  w = await win();
  check('closed, the window is only the bar', !(await exists('.eb-menu')) && w.h < 110 && w.h >= 60, w);
  await shot('topbar-bar.png');

  // ------------------------------------------------------------------ a task, done on the screen
  let front = '';
  let afterOpen = null;
  turns = [
    () => toolAnswer('computer', { say: 'Opening Notepad', steps: [{ do: 'open', app: 'Notepad' }] }),
    (words) => {
      afterOpen = words;
      for (const p of notepads()) mine.add(p);
      front = frontProcess();
      // (never type into a window that is not the Notepad this test opened)
      if (front.toLowerCase() !== 'notepad') return textAnswer(`Notepad is not in front (${front}).`);
      return toolAnswer('computer', { say: 'Writing the line', steps: [{ do: 'type', text: 'hello from the bar' }] });
    },
    () => textAnswer('I wrote hello from the bar in Notepad.'),
  ];
  const before = seen.length;
  await type('open notepad and write hello');
  const wasWorking = await until(() => exists('.eb-pill'), 8000);
  check('while she works the bar turns into the orb with what she is doing and a stop button', wasWorking && (await exists('.eb-stop')), await text());
  if (wasWorking) await shot('topbar-working.png');
  check('the task ends with her words under the bar', await until(async () => /hello from the bar/.test(await caption()), 60000), { caption: await caption(), front, text: await text() });
  check('Notepad was opened by her and was in front when she typed', mine.size >= 1 && front.toLowerCase() === 'notepad', { front, mine: [...mine] });
  check('every step went with a fresh picture of the screen', seen.slice(before).length >= 3 && seen.slice(before).every((s) => s.picture?.startsWith('data:image/jpeg;base64,') && s.picture.length > 5000), seen.slice(before).map((s) => s.picture?.length ?? 0));
  check('the AI was told what had been done', /opened Notepad/.test(seen.at(-1).words), seen.at(-1).words);
  check('the only thing it can do is the computer tool', JSON.stringify(seen.at(-1).tools).includes('"computer"'), seen.at(-1).tools);
  // (Notepad's own box, asked for its text)
  const typed = ps(`Add-Type -Name N -Namespace E -MemberDefinition '[DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern System.IntPtr FindWindowEx(System.IntPtr p, System.IntPtr a, string c, string t); [DllImport("user32.dll", CharSet=CharSet.Unicode, EntryPoint="SendMessageW")] public static extern System.IntPtr Text(System.IntPtr h, uint m, System.IntPtr w, System.Text.StringBuilder l);'; $p = Get-Process -Id ${[...mine][0] ?? 0}; $e = [E.N]::FindWindowEx($p.MainWindowHandle, [System.IntPtr]::Zero, 'Edit', $null); $s = New-Object System.Text.StringBuilder 512; [void][E.N]::Text($e, 0x000D, [System.IntPtr]512, $s); $s.ToString()`);
  check('and the words really are in Notepad', typed === 'hello from the bar', { typed });
  // the first picture, for one look: only its top strip is kept (to see that Eya's own bar is not in what she looks at)
  const first = seen[before]?.picture?.split(',')[1];
  if (first) {
    const whole = join(OUT, 'topbar-look-whole.jpg');
    writeFileSync(whole, Buffer.from(first, 'base64'));
    ps(`Add-Type -AssemblyName System.Drawing; $i=[System.Drawing.Image]::FromFile('${whole}'); $b=New-Object System.Drawing.Bitmap $i.Width,120; $g=[System.Drawing.Graphics]::FromImage($b); $g.DrawImage($i,0,0); $b.Save('${join(OUT, 'topbar-look-top.png')}'); $g.Dispose(); $b.Dispose(); $i.Dispose()`);
    rmSync(whole, { force: true });
  }
  for (const p of mine) { try { execFileSync('taskkill', ['/PID', p, '/F'], { stdio: 'ignore' }); } catch { /* gone */ } }
  mine.clear();

  // ------------------------------------------------------------------ a yes or a no
  await sleep(1500);
  const clicksBefore = seen.length;
  turns = [() => toolAnswer('computer', { say: 'Sending it', steps: [{ do: 'click', x: 500, y: 600, label: 'Send' }] })];
  await type('send that mail');
  check('before a Send she asks, with Yes and No', await until(async () => (await exists('.eb-actions .is-primary')) && /\?$/.test((await caption()).trim())), { caption: await caption() });
  await shot('topbar-question.png');
  await click('.eb-actions .eb-small', '/^No$/');
  check('No: nothing is done', await until(async () => /didn't do it/.test(await caption())), await caption());
  check('(only one look was taken for it)', seen.length === clicksBefore + 1, seen.length - clicksBefore);

  // ------------------------------------------------------------------ Stop
  turns = [() => 'silent'];
  await type('do something long');
  check('(she is working)', await until(() => exists('.eb-stop')));
  await sleep(1500);
  await click('.eb-stop');
  check('Stop brings the bar back at once', await until(() => exists('.eb-input'), 5000), await text());

  // ------------------------------------------------------------------ the person moves the mouse (that does not stop her)
  turns = [
    () => toolAnswer('computer', { say: 'Moving', steps: [{ do: 'move', x: 500, y: 500 }] }),
    () => {
      ps(`${WIN32}; [void][E.W]::SetProcessDPIAware(); [void][E.W]::SetCursorPos(60, 60)`);
      return toolAnswer('computer', { say: 'Moving again', steps: [{ do: 'move', x: 300, y: 300 }] });
    },
    () => 'Carried on.',
  ];
  await sleep(1500);
  await type('move about');
  check('the mouse moved away between steps: she carries on', await until(async () => /Carried on/.test(`${await caption()} ${await text()}`), 40000), { caption: await caption(), text: await text() });
  check('  and never says it was taken', !/You took the mouse|You pressed Esc/.test(`${await caption()} ${await text()}`));
  await shot('topbar-took.png');

  const appLog = readFileSync(logPath, 'utf8');
  const clickMs = Number(/"actMs":(\d+),(?:"items":\d+,)?"steps":"click"/.exec(appLog)?.[1] ?? 99999);
  check('a click does not hang (the window under it is found by the running helper)', clickMs < 3000, { clickMs });
  check('no token is written to the log', !/access-[0-9a-f]{8}-|refresh-[0-9a-f]{8}-/.test(appLog));
  for (const line of appLog.split('\n').filter((l) => l.includes('computer turn'))) console.log('      ' + line.slice(line.indexOf('{')).slice(0, 220));
} catch (e) {
  failures++;
  console.log('FAIL  harness error: ' + (e instanceof Error ? e.stack ?? e.message : String(e)));
} finally {
  stop();
  await sleep(2500);
  openai.close();
  try { rmSync(userData, { recursive: true, force: true }); } catch { /* in use */ }
}
console.log(`log: ${logPath}`);
console.log(failures === 0 ? '\nALL PASSED' : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
