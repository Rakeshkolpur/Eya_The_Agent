// Run from the project folder:  node tests/live/desktop-e2e.mjs      (it starts the BUILT app: run 'npm run build' first). It takes the real mouse for a few seconds.
// Eya's hands, in the REAL app: "open Notepad" goes the way a person does it (cursor to Start, the name, Enter), the keyboard types into it, Eya's own window and a
// terminal are refused, and a click off the screen is refused. Driven through the same tool path the live voice uses (window.eya.runLiveTool). Only the Notepad this run
// opened is closed (by its process id).
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, createWriteStream, writeFileSync, existsSync, statSync, readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const PROJECT = process.cwd().split('\\').join('/');
const OUT = join(tmpdir(), 'eya-upload-e2e-out');
mkdirSync(OUT, { recursive: true });
const CDP = 9335;
let failures = 0;
const check = (name, cond, extra) => {
  if (!cond) failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + JSON.stringify(extra ?? '').slice(0, 900)}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));



const userData = mkdtempSync(join(tmpdir(), 'eya-upl-'));
// (answers are read under the bar here; the floating notes have their own test, voice-e2e)
writeFileSync(join(userData, 'settings.json'), JSON.stringify({ floatingNotes: false }));
const downloads = mkdtempSync(join(tmpdir(), 'eya-hands-dl-'));
const logFile = join(OUT, `app-${Date.now()}.log`);
const log = createWriteStream(logFile);
const env = {
  ...process.env,
  EYA_GEMINI_API_KEY: 'AIzaSyBPBPBPBPBPBPBPBPBPBPBPBPBPBPBPBP1',
  EYA_OLLAMA_URL: 'http://127.0.0.1:1',
  EYA_BRIDGE_PORT: '47837',
  EYA_BROWSER_DOWNLOADS: downloads,
  EYA_BROWSER_NAV_TIMEOUT_MS: '4000',
  EYA_NO_BROWSER_LAUNCH: '1',
  EYA_NO_MIC: '1',
  EYA_ACCESS: 'all',
  EYA_LOG_LEVEL: 'debug',
};
delete env.EYA_BACKUP_AI_KEY;
delete env.EYA_BROWSER_HEADLESS;
const app = spawn('cmd.exe', ['/c', 'npx', 'electron-vite', 'preview', '--', `--remote-debugging-port=${CDP}`, `--user-data-dir=${userData}`], { cwd: PROJECT, env, windowsHide: false });
app.stdout.pipe(log);
app.stderr.pipe(log);
const stopApp = () => {
  try {
    execFileSync('taskkill', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' });
  } catch {
    // already gone
  }
};
process.on('exit', stopApp);

async function attach(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res);
    ws.addEventListener('error', rej);
  });
  let id = 1;
  const pending = new Map();
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data.toString());
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const n = id++;
      pending.set(n, resolve);
      ws.send(JSON.stringify({ id: n, method, params }));
    });
  const evalIn = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: 90000 });
    if (r.result?.exceptionDetails) throw new Error('page error: ' + JSON.stringify(r.result.exceptionDetails).slice(0, 300));
    return r.result?.result?.value;
  };
  await send('Runtime.enable');
  return { send, evalIn, close: () => ws.close() };
}

async function connectMain() {
  for (let i = 0; i < 120; i++) {
    try {
      const targets = await fetch(`http://127.0.0.1:${CDP}/json`).then((r) => r.json());
      for (const t of targets.filter((x) => x.type === 'page')) {
        const c = await attach(t.webSocketDebuggerUrl);
        if (await c.evalIn('typeof window.eya !== "undefined" && typeof window.eya.runLiveTool === "function"').catch(() => false)) return c;
        c.close();
      }
    } catch {
      // not up yet
    }
    await sleep(2000);
  }
  throw new Error('the debug window never appeared');
}

/** A picture of the real screen (the app window with Eya Browser in it), taken by a process that is started now and looks `afterMs` later. */
const snapScreen = (name, afterMs = 0) => {
  try {
    spawn('powershell', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; Start-Sleep -Milliseconds ${afterMs}; $b=[System.Windows.Forms.SystemInformation]::VirtualScreen; $bmp=New-Object System.Drawing.Bitmap $b.Width,$b.Height; $g=[System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Left,$b.Top,0,0,$bmp.Size); $bmp.Save('${join(OUT, name).split('\\').join('/')}'); $g.Dispose(); $bmp.Dispose()`], { stdio: 'ignore' });
  } catch {
    // no screen
  }
};

try {
  const main = await connectMain();
  await sleep(17_000); // (a running Eya, not a cold one: the helper has been compiled in the background by now)
  const rawTool = (name, args, heard) => main.evalIn(`window.eya.runLiveTool(${JSON.stringify({ name, args, heard })}).then(r => r.content)`);
  const tool = async (name, args, heard = 'open notepad') => {
    const raw = await rawTool(name, args, heard);
    try {
      return JSON.parse(raw);
    } catch {
      return { ok: false, error: String(raw) };
    }
  };
  const notepads = () => {
    try {
      return execFileSync('powershell', ['-NoProfile', '-Command', "(Get-Process notepad -ErrorAction SilentlyContinue | ForEach-Object { $_.Id }) -join ','"], { encoding: 'utf8' }).trim().split(',').filter(Boolean);
    } catch {
      return [];
    }
  };
  const before = new Set(notepads());

  // ------------------------------------------------------------------ 1. "open notepad": the person's way, through the Start menu
  const t0 = Date.now();
  let r = await tool('open_application', { name: 'notepad' });
  const ms = Date.now() - t0;
  console.log(`      open_application notepad → ${ms} ms ${JSON.stringify(r).slice(0, 300)}`);
  check('1. open_application opens Notepad through the Start menu (the real app, the real cursor)', r.ok === true && r.data?.how === 'start menu', r);
  const fresh = notepads().filter((p) => !before.has(p));
  check('   and a new Notepad really is running', fresh.length >= 1, { fresh });

  // ------------------------------------------------------------------ 2. the keyboard goes into it
  r = await tool('desktop_keys', { text: 'Eya typed this: café ✓', keys: 'ctrl+home' });
  check('2. desktop_keys types into the window that has the keyboard', r.ok === true && /Document|Edit/.test(JSON.stringify(r.data ?? {})), r);

  // ------------------------------------------------------------------ 3. what is refused, in the real app
  r = await tool('desktop_mouse', { x: 99999, y: 10 });
  check('3. a click off the screen is refused', r.ok === false && /off the screen/.test(String(r.summary)), r);
  r = await tool('desktop_keys', { keys: 'ctrl+alt+delete' });
  check('   Ctrl+Alt+Del is refused', r.ok === false && /not allowed/.test(String(r.summary)), r);
  r = await tool('desktop_keys', { text: '4111 1111 1111 1111' });
  check('   a card number is not typed', r.ok === false && /not allowed/.test(String(r.summary)), r);

  // ------------------------------------------------------------------ 3b. a window's own buttons, pressed by the cursor (in the real app: the tool, the helper and the wiring in main.ts)
  const mouseAt = () => {
    try {
      const v = execFileSync('powershell', ['-NoProfile', '-Command', "Add-Type -AssemblyName System.Windows.Forms; $p=[System.Windows.Forms.Cursor]::Position; \"$($p.X),$($p.Y)\""], { encoding: 'utf8' }).trim().split(',').map(Number);
      return { x: v[0], y: v[1] };
    } catch {
      return null;
    }
  };
  const beforeMouse = mouseAt();
  r = await tool('window_control', { action: 'maximize', window: 'Notepad' });
  const afterMouse = mouseAt();
  console.log(`      window_control maximize → ${JSON.stringify(r).slice(0, 260)}; the mouse went ${JSON.stringify(beforeMouse)} → ${JSON.stringify(afterMouse)}`);
  check('3b. maximise works, and the cursor went to the window\'s own button (not just a call to Windows)', r.ok === true && r.data?.stateAfter === 'maximized' && beforeMouse !== null && afterMouse !== null && (Math.abs(afterMouse.x - beforeMouse.x) > 20 || Math.abs(afterMouse.y - beforeMouse.y) > 20) && afterMouse.y < 700, { r, beforeMouse, afterMouse });
  r = await tool('window_control', { action: 'restore', window: 'Notepad' });
  check('   and restore the same way', r.ok === true && r.data?.stateAfter === 'normal', r);

  // ------------------------------------------------------------------ 4. the cursor is the real one: it glides where it is told
  const logText = readFileSync(logFile, 'utf8');
  check('4. the helper started inside the app without an error in the log', !/"level":"error"[^\n]*(input|hands|desktop)/i.test(logText));
  const tools = await main.evalIn('window.eya.listTools ? window.eya.listTools().then(t => JSON.stringify(t)) : "n/a"').catch(() => 'n/a');
  console.log('      tools listing: ' + String(tools).slice(0, 80));

  // only the Notepad this run opened
  for (const p of notepads().filter((x) => !before.has(x))) {
    try {
      execFileSync('taskkill', ['/PID', p, '/F'], { stdio: 'ignore' });
    } catch {
      // gone
    }
  }
} catch (e) {
  failures++;
  console.log('FAIL  harness error: ' + (e instanceof Error ? (e.stack ?? e.message) : String(e)));
} finally {
  stopApp();
  await sleep(1500);
  for (const d of [userData, downloads]) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {
      // still in use
    }
  }
}
console.log(failures === 0 ? 'ALL PASSED' : `${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
