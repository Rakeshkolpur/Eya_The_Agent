// Run from the project folder:   E2E_MODE=preview node tests/live/livescreen-e2e.mjs
// The REAL app, the REAL screen: opening the Live Screen page starts sharing by itself (no Start button), a picture of the real screen arrives, and what is typed there goes to the whole of Eya
// (a task: the page is opened in Eya Browser and the steps show on the right), not only to the reader of the picture. The setting "Share my screen when I open Live Screen" switches it off.
// The AI behind the app is a made-up key, so the task ends at what the application does by itself (opening the page).
// NOT covered: a real model deciding what to do with the picture, the microphone, a live chat.
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, createWriteStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
process.env.EYA_CLASSIC_UI = '1'; // (this test drives the older bubble and window, not the bar at the top)

const PROJECT = process.cwd().split('\\').join('/');
const SP = join(tmpdir(), 'eya-e2e-out');
mkdirSync(SP, { recursive: true });
const CDP = 9338;
let failures = 0;
const check = (name, cond, extra) => {
  if (!cond) failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + JSON.stringify(extra ?? '').slice(0, 900)}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const { startTestSite } = await import(pathToFileURL(`${PROJECT}/tests/fixtures/chrome-test-site/server.mjs`).href);
const site = await startTestSite(0);
const base = `http://127.0.0.1:${site.port}`;

const userData = mkdtempSync(join(tmpdir(), 'eya-livescreen-'));
const logFile = join(SP, `livescreen-app-${Date.now()}.log`);
const log = createWriteStream(logFile);
const env = {
  ...process.env,
  EYA_GEMINI_API_KEY: 'AIzaSyBPBPBPBPBPBPBPBPBPBPBPBPBPBPBPBP1',
  EYA_OLLAMA_URL: 'http://127.0.0.1:1',
  EYA_BRIDGE_PORT: '47840',
  EYA_BROWSER_NAV_TIMEOUT_MS: '4000',
  EYA_NO_BROWSER_LAUNCH: '1',
  EYA_NO_MIC: '1', EYA_ACCESS: 'all',
  EYA_LOG_LEVEL: 'debug',
};
delete env.EYA_BACKUP_AI_KEY;
delete env.EYA_BROWSER_HEADLESS;
const app = spawn('cmd.exe', ['/c', 'npx', 'electron-vite', process.env.E2E_MODE === 'preview' ? 'preview' : 'dev', '--', `--remote-debugging-port=${CDP}`, `--user-data-dir=${userData}`], { cwd: PROJECT, env });
app.stdout.pipe(log);
app.stderr.pipe(log);
const stopApp = () => { try { execFileSync('taskkill', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } };
process.on('exit', stopApp);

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
  return { send, evalIn, close: () => ws.close() };
}

async function connectMain() {
  for (let i = 0; i < 120; i++) {
    try {
      const targets = await fetch(`http://127.0.0.1:${CDP}/json`).then((r) => r.json());
      for (const t of targets.filter((x) => x.type === 'page')) {
        const c = await attach(t.webSocketDebuggerUrl);
        if (await c.evalIn('typeof window.eya !== "undefined" && typeof window.eya.getBrowserPanel === "function"').catch(() => false)) return c;
        c.close();
      }
    } catch { /* not up yet */ }
    await sleep(2000);
  }
  throw new Error('the app window never appeared');
}

try {
  const main = await connectMain();
  const evalIn = main.evalIn;
  await sleep(6000);
  await evalIn('window.eya.setWindowMode("app")');
  await main.send('Page.bringToFront');
  await sleep(2500);
  const ensureApp = async () => { const m = await evalIn(`window.eya.getWindowMode().then((w) => (typeof w === "string" ? w : w.mode))`).catch(() => 'app'); if (m !== 'app') { console.log('(the window was put away as ' + m + ': opened again)'); await evalIn('window.eya.setWindowMode("app")'); await sleep(1500); } };
  const clickNavRaw = (label) => evalIn(`(() => { const b = [...document.querySelectorAll('.nav-item')].find((x) => x.textContent.trim().startsWith(${JSON.stringify(label)})); if (!b) return 'no nav ' + ${JSON.stringify(label)}; b.click(); return 'ok'; })()`);
  const clickNav = async (label) => { await ensureApp(); return clickNavRaw(label); };
  const shareOn = () => evalIn('window.eya.getScreenShare().then((s) => s.active)');
  const pageText = () => evalIn('document.body.innerText');

  check('before the page is opened, nothing is shared', (await shareOn()) === false);
  console.log('open Live Screen ->', await clickNav('Live Screen'));
  let on = false;
  for (let i = 0; i < 20 && !on; i++) { await sleep(500); on = (await shareOn()) === true; }
  check('Live Screen opens on your REAL screen and starts sharing by itself (no Start button pressed)', on, await pageText());
  check('the page says the screen is active', /Screen Active/.test(String(await pageText())), String(await pageText()).slice(0, 400));
  let hasPicture = false;
  for (let i = 0; i < 20 && !hasPicture; i++) { await sleep(500); hasPicture = (await evalIn(`!!document.querySelector('.screen-img')`)) === true; }
  check('a picture of the real screen arrives', hasPicture);
  check('the placeholder says tell Eya what to do, and the old disabled "Control Soon" button is gone', /Tell Eya what to do/.test(await evalIn(`document.querySelector('.ask-input')?.placeholder ?? ''`)) && !/Soon/.test(String(await pageText())));

  // a task typed here goes to the whole of Eya (the application opens the page in Eya Browser) — not only to the reader of the picture
  const task = `open ${base}/r/landing and tell me the page title`;
  await evalIn(`(() => { const el = document.querySelector('.ask-input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(task)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(300);
  console.log('send ->', await evalIn(`(() => { const b = document.querySelector('button[aria-label="Send to Eya"]'); if (!b || b.disabled) return 'no send'; b.click(); return 'sent'; })()`));
  let opened = false;
  for (let i = 0; i < 80 && !opened; i++) {
    await sleep(500);
    const p = await evalIn('window.eya.getBrowserPanel()');
    opened = !!p && /landing/i.test(JSON.stringify(p).slice(0, 4000)) && (p.status === 'working' || p.status === 'done' || (p.steps ?? []).length > 0 || /landing/.test(p.url ?? ''));
  }
  check('the task was carried out by the whole of Eya: the page was opened in Eya Browser', opened, await evalIn('JSON.stringify(window.eya.getBrowserPanel ? 1 : 0)'));
  // (the task opened Eya Browser beside Eya, as every browser task does: the split shows the chat and the page)
  check('the browser opened beside Eya with the task (Pause / Stop / Take over are there)', /Take over/.test(String(await pageText())) && /landing/.test(String(await pageText())), String(await pageText()).slice(0, 300));
  // back on Live Screen: the work Eya did is listed on the right, step by step
  for (let i = 0; i < 60; i++) {
    const st = await evalIn('window.eya.getBrowserPanel().then((p) => p.status)');
    if (st === 'done' || st === 'idle' || st === 'problem') break;
    await sleep(500);
  }
  await clickNav('Live Screen');
  await sleep(1500);
  const side = String(await evalIn(`document.querySelector('.screen-side')?.innerText ?? ''`));
  const shotPng = await main.send('Page.captureScreenshot', { format: 'png' });
  if (shotPng.result?.data) (await import('node:fs')).writeFileSync(join(SP, 'livescreen-after-task.png'), Buffer.from(shotPng.result.data, 'base64'));
  console.log('right side:', JSON.stringify(side.slice(0, 500)));
  check('Live Screen shows the work Eya did on the right (the goal), still sharing', /landing/i.test(side) && (await shareOn()) === true, side.slice(0, 500));
  const said = String(await evalIn(`window.eya.getBrowserPanel().then((p) => p.goal + ' | ' + p.status)`));
  console.log('browser panel:', said);

  // the private desktop is behind its own button (it is not started here); coming back shows the real screen again
  const press = (label) => evalIn(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === ${JSON.stringify(label)}); if (!b) return 'no button'; b.click(); return 'ok'; })()`);
  console.log('press Private desktop ->', await press('Private desktop'));
  await sleep(2000);
  const priv = String(await pageText());
  check('the Private desktop button opens it, not started by itself, and your screen is no longer shared', /Start desktop/.test(priv) && /Share Windows screen/.test(priv) && (await shareOn()) === false, priv.slice(0, 400));
  console.log('press Share Windows screen ->', await press('Share Windows screen'));
  let back = false;
  for (let i = 0; i < 20 && !back; i++) { await sleep(500); back = (await shareOn()) === true; }
  check('coming back shows your real screen and shares it again', back && /Screen Active/.test(String(await pageText())), String(await pageText()).slice(0, 300));

  // the setting: off = opening the page does not share by itself
  await evalIn('window.eya.stopScreenShare()');
  await sleep(800);
  check('sharing stopped', (await shareOn()) === false);
  await clickNav('Settings');
  await sleep(1200);
  const stext = String(await pageText());
  check('Settings has the switch "Share my screen when I open Live Screen", with what it does', /Share my screen when I open Live Screen/.test(stext) && /by itself/.test(stext), stext.slice(0, 400));
  check('it is on by default', (await evalIn('window.eya.getSettings().then((s) => s.settings.autoShareScreen)')) === true);
  await evalIn(`(() => { const row = [...document.querySelectorAll('.set-row')].find((r) => /Share my screen when I open Live Screen/.test(r.textContent)); row.querySelector('[role=switch]').click(); })()`);
  await sleep(700);
  check('switching it off is saved', (await evalIn('window.eya.getSettings().then((s) => s.settings.autoShareScreen)')) === false);
  await clickNav('Home');
  await sleep(800);
  await clickNav('Live Screen');
  await sleep(2500);
  check('with the switch off, opening Live Screen does NOT start sharing; the Start sharing button is shown', (await shareOn()) === false && /Start sharing/.test(String(await pageText())), String(await pageText()).slice(0, 300));
  // (and the button still works)
  await evalIn(`(() => { const b = [...document.querySelectorAll('button')].find((x) => /Start sharing/.test(x.textContent)); b && b.click(); })()`);
  await sleep(1200);
  check('the button starts it', (await shareOn()) === true);
  await evalIn('window.eya.stopScreenShare()');

  console.log(failures === 0 ? '\nALL PASSED' : `\n${failures} FAILED`);
  console.log('app log:', logFile);
} catch (e) {
  failures++;
  console.log('ERROR', e instanceof Error ? e.stack : e);
} finally {
  stopApp();
  site.server.close();
  process.exit(failures === 0 ? 0 : 1);
}
