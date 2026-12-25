// Run from the project folder:  node tests/live/upload-e2e.mjs      (it starts the BUILT app: run 'npx electron-vite build' first)
// A file job on a website, in the REAL app: Eya Browser (an Electron WebContentsView inside the Eya window) driven through the same tool path the live voice uses
// (window.eya.runLiveTool), against the stand-in compressor site (tests/fixtures/chrome-test-site/shrink.html):
//   open the site → upload_file_to_page → pick Extreme → press Compress (the page must feel the real mouse move onto the button) → wait_on_page → press Download (a real download)
//   → move_file to a folder → the small file is there, the original untouched.
// The app runs with its own throwaway profile and its own debugging port, so the user's own Eya is left alone. The made-up PDF lives in a throwaway folder under Pictures
// (the app only lets files inside the user's folder go out) and is removed at the end.
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, createWriteStream, writeFileSync, existsSync, statSync, readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
process.env.EYA_CLASSIC_UI = '1'; // (this test drives the older bubble and window, not the bar at the top)

const PROJECT = process.cwd().split('\\').join('/');
const OUT = join(tmpdir(), 'eya-upload-e2e-out');
mkdirSync(OUT, { recursive: true });
const CDP = 9334;
let failures = 0;
const check = (name, cond, extra) => {
  if (!cond) failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + JSON.stringify(extra ?? '').slice(0, 900)}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const { startTestSite } = await import(pathToFileURL(`${PROJECT}/tests/fixtures/chrome-test-site/server.mjs`).href);
const site = await startTestSite(0);
const base = `http://127.0.0.1:${site.port}`;

const work = mkdtempSync(join(homedir(), 'Pictures', 'eya-upload-e2e-'));
const pdf = join(work, 'Ikigai-e2e.pdf');
writeFileSync(pdf, Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(60_000, 0x41), Buffer.from('\n%%EOF\n')]));
const saveTo = join(work, 'Small');
mkdirSync(saveTo);

const userData = mkdtempSync(join(tmpdir(), 'eya-upl-'));
// (answers are read under the bar here; the floating notes have their own test, voice-e2e)
writeFileSync(join(userData, 'settings.json'), JSON.stringify({ floatingNotes: false }));
// (the browser saves into a folder of the throwaway one too: the app only moves files that are inside the user's own folder, and a temp folder is not)
const downloads = join(work, 'dl');
mkdirSync(downloads);
const logFile = join(OUT, `app-${Date.now()}.log`);
const log = createWriteStream(logFile);
const env = {
  ...process.env,
  EYA_GEMINI_API_KEY: 'AIzaSyBPBPBPBPBPBPBPBPBPBPBPBPBPBPBPBP1',
  EYA_OLLAMA_URL: 'http://127.0.0.1:1',
  EYA_BRIDGE_PORT: '47836',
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

const embeddedTargets = async () => (await fetch(`http://127.0.0.1:${CDP}/json`).then((r) => r.json())).filter((x) => x.type === 'page' && x.url.startsWith('http://127.0.0.1:' + site.port));
async function userPage(match) {
  for (let i = 0; i < 40; i++) {
    const ts = (await embeddedTargets()).filter((x) => !match || x.url.includes(match));
    if (ts[0]) return attach(ts[0].webSocketDebuggerUrl);
    await sleep(250);
  }
  throw new Error('no embedded page' + (match ? ' matching ' + match : ''));
}
async function user(match, fn) {
  const p = await userPage(match);
  try {
    return await fn(p);
  } finally {
    p.close();
  }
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
  await sleep(8000);
  const rawTool = (name, args, heard) => main.evalIn(`window.eya.runLiveTool(${JSON.stringify({ name, args, heard })}).then(r => r.content)`);
  const tool = async (name, args, heard = 'make the pdf smaller on a website') => {
    const raw = await rawTool(name, args, heard);
    try {
      return JSON.parse(raw);
    } catch {
      return { ok: false, error: String(raw) };
    }
  };
  await main.evalIn('window.eya.setWindowMode("app")');
  await main.send('Page.bringToFront');
  await sleep(2500);

  // ------------------------------------------------------------------ 1. the site opens inside Eya Browser
  let r = await tool('open_website', { url: `${base}/shrink.html` }, 'make the ikigai pdf 10 kb on a website');
  check('1. the compressor site opens in Eya Browser', r.ok === true && JSON.stringify(r.data).includes('eya_browser') && /Shrink PDF online/.test(JSON.stringify(r.data)), JSON.stringify(r).slice(0, 400));
  await sleep(1200);

  // ------------------------------------------------------------------ 2. the file goes into the page's own upload box
  r = await tool('upload_file_to_page', { path: pdf }, 'make the ikigai pdf 10 kb on a website');
  check('2. upload_file_to_page puts the file in the page', r.ok === true && /uploaded Ikigai-e2e\.pdf/.test(String(r.summary)), JSON.stringify(r).slice(0, 500));
  const chosen = await user('shrink.html', (p) => p.evalIn(`document.getElementById('chosen').textContent`));
  check('   the page itself reports the file (name and size)', chosen === `Selected: Ikigai-e2e.pdf (${statSync(pdf).size} bytes)`, chosen);

  // ------------------------------------------------------------------ 3. choose the level, press Compress, and look while it works
  r = await tool('fill_on_page', { label: 'Compression level', value: 'Extreme compression' });
  check('3. the level is chosen', r.ok === true, JSON.stringify(r).slice(0, 300));
  // The page notes where the REAL mouse passes over it (only real mouse events are "trusted": a click made by script is not).
  await user('shrink.html', (p) => p.evalIn(`window.__moves = []; addEventListener('mousemove', (e) => { if (e.isTrusted) window.__moves.push([e.clientX, e.clientY]); }, true); 'ok'`));
  snapScreen('upload-e2e-cursor.png', 600); // (started now; Windows PowerShell takes about a second to get going, so it looks at the screen about 1.5 s into the click)
  const compress = tool('click_on_page', { text: 'Compress PDF' });
  await sleep(900);
  // the picture of the page itself first, then the checks: the cursor fades 2.6 s after its last move, so nothing slow may come before
  try {
    const shot = await user('shrink.html', (p) => p.send('Page.captureScreenshot', { format: 'png' }));
    if (shot.result?.data) writeFileSync(join(OUT, 'upload-e2e-page.png'), Buffer.from(shot.result.data, 'base64'));
  } catch {
    // a picture is a bonus
  }
  r = await compress;
  const led = await user('shrink.html', (p) => p.evalIn(`(() => {
    const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Compress PDF').getBoundingClientRect();
    const painted = document.getElementById('__eya_cursor');
    const moves = window.__moves || [];
    return { moves: moves.length, onButton: moves.some(([x, y]) => x >= b.left && x <= b.right && y >= b.top && y <= b.bottom), last: moves[moves.length - 1] || null, button: [b.left, b.top, b.right, b.bottom], painted: painted ? painted.style.opacity : null };
  })()`));
  console.log('      the real mouse over the page: ' + JSON.stringify(led));
  check("   the REAL cursor glided to the Compress button (the page felt it), and no second, painted cursor was shown", led.moves >= 3 && led.onButton && led.painted !== '1', led);
  check('   the Compress click went through', r.ok === true, JSON.stringify(r).slice(0, 300));

  // ------------------------------------------------------------------ 4. wait, then download
  r = await tool('wait_on_page', { text: 'Download compressed PDF', seconds: 20 });
  check('4. wait_on_page returns once the site shows its Download link', r.ok === true && /now shows/.test(String(r.summary)), JSON.stringify(r).slice(0, 300));
  r = await tool('click_on_page', { text: 'Download compressed PDF' });
  const saved = String(r.data?.path ?? '');
  check('5. the download is a real file on disk, verified (6000 bytes at Extreme)', r.ok === true && saved !== '' && existsSync(saved) && statSync(saved).size === 6000, JSON.stringify(r).slice(0, 500));

  // ------------------------------------------------------------------ 5. save it where the user said, original untouched
  r = await tool('move_file', { sourcePath: saved, destinationFolder: saveTo });
  const moved = join(saveTo, 'shrunk-Ikigai-e2e.pdf');
  check('6. move_file puts the small file where asked; the original is untouched', r.ok === true && existsSync(moved) && statSync(moved).size === 6000 && statSync(pdf).size > 60_000 && !existsSync(saved), JSON.stringify(r).slice(0, 400));
  check('   and what it holds is the page\'s copy of the file we gave it', readFileSync(moved).subarray(0, 8).toString() === '%PDF-1.4');

  // ------------------------------------------------------------------ 6. refused things are refused in the real app too
  r = await tool('upload_file_to_page', { path: join(homedir(), 'AppData', 'Roaming', 'secret.txt') });
  check('7. a protected path is refused', r.ok === false && /not allowed|not found/.test(String(r.summary)), JSON.stringify(r).slice(0, 300));
  const logText = readFileSync(logFile, 'utf8');
  check('8. nothing in the app log says an error about the upload or the cursor', !/"level":"error"[^\n]*(upload|cursor|attach)/i.test(logText));
} catch (e) {
  failures++;
  console.log('FAIL  harness error: ' + (e instanceof Error ? (e.stack ?? e.message) : String(e)));
} finally {
  stopApp();
  site.server.close();
  await sleep(1500);
  for (const d of [userData, work]) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {
      // still in use
    }
  }
}
console.log(failures === 0 ? 'ALL PASSED' : `${failures} FAILED`);
console.log('pictures: ' + OUT);
process.exit(failures === 0 ? 0 : 1);
