// Run from the project folder:  E2E_MODE=preview node tests/live/bar-e2e.mjs
// The bar and the box under it in the REAL app, with the REAL mouse and keyboard: it grows as you type, her questions can be answered (button or
// typing), and it takes typing while she waits for you. Hands off for about two minutes. The AI is a pretend OpenAI.
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, createWriteStream, writeFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFakeOpenAi, textAnswer, toolAnswer } from '../helpers/fakeOpenAi.mjs';

const PROJECT = process.cwd().split('\\').join('/');
const OUT = join(tmpdir(), 'eya-e2e-out');
mkdirSync(OUT, { recursive: true });
const CDP = 9345;
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
let failures = 0;
const check = (name, cond, extra) => {
  if (!cond) failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + JSON.stringify(extra ?? '').slice(0, 900)}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ps = (script) => execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8' }).trim();
const frontTitle = () => ps(`Add-Type -Name W -Namespace E -MemberDefinition '[DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow(); [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(System.IntPtr h, System.Text.StringBuilder s, int n);'; $s = New-Object System.Text.StringBuilder 300; [void][E.W]::GetWindowText([E.W]::GetForegroundWindow(), $s, 300); $s.ToString()`);

// A still page to have underneath (a screen that moves by itself would look like the person doing their part).
const site = createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end('<!doctype html><title>Bar test</title><body style="font:22px Segoe UI;margin:240px 80px"><h1>A page under the bar</h1><p>Nothing here moves.</p>');
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));

const openai = await startFakeOpenAi();
let turns = [];
const seen = [];
openai.state.answer = (body) => {
  const parts = body.input.flatMap((i) => (Array.isArray(i.content) ? i.content : []));
  seen.push(parts.filter((c) => c.type === 'input_text').map((c) => c.text).join('\n'));
  const next = turns.shift();
  return next ? next() : textAnswer('I have nothing more to do.');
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

const userData = mkdtempSync(join(tmpdir(), 'eya-bar-'));
const profile = mkdtempSync(join(tmpdir(), 'eya-bar-chrome-'));
const logPath = join(OUT, `bar-${Date.now()}.log`);
const log = createWriteStream(logPath);
const env = {
  ...process.env,
  EYA_CHATGPT_TEST_BASE: openai.base,
  EYA_GEMINI_API_KEY: 'AIzaSyTESTTESTTESTTESTTESTTESTTEST123',
  EYA_GEMINI_BASE_URL: 'http://127.0.0.1:1/v1beta',
  EYA_BRIDGE_PORT: '47841',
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

/** A second copy of the app's screen helper: the real mouse and keyboard of this test. */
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
      if (await a.evalIn('typeof window.eya !== "undefined" && typeof window.eya.takeKeyboard === "function"').catch(() => false)) { c = a; break; }
    }
    if (c === null) await sleep(2000);
  }
  if (c === null) throw new Error('the window never appeared');
  await sleep(4000);

  const text = () => c.evalIn('document.body.innerText');
  const exists = (selector) => c.evalIn(`document.querySelector(${JSON.stringify(selector)}) !== null`);
  const pageClick = (selector, pattern = '/(.|^)/') => c.evalIn(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((b) => ${pattern}.test(b.textContent)); if (!el) return false; el.click(); return true; })()`);
  const until = async (fn, ms = 30000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (await fn()) return true; await sleep(150); }
    return false;
  };
  const bar = () => c.evalIn(`(() => { const b = document.querySelector('.eb-bar'); if (!b) return null; const r = b.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), bottom: Math.round(screenY + r.bottom), middle: Math.round(screenX + r.x + r.width / 2), win: innerWidth }; })()`);
  const value = () => c.evalIn('document.querySelector(".eb-input")?.value ?? null');
  const shot = async (page, file) => {
    const r = await page.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(OUT, file), Buffer.from(r.result.data, 'base64'));
    console.log(`      picture: ${join(OUT, file)}`);
  };

  check('press Continue with ChatGPT', await pageClick('.eb-primary', '/Continue with ChatGPT/'));
  check('signed in', await until(async () => /person@example\.com/.test(await text())), await text());
  await pageClick('.eb-small', '/Allow all/');
  await sleep(600);
  await pageClick('.eb-icon.is-open');

  chrome = spawn(CHROME, [`--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--start-maximized', '--new-window', `http://127.0.0.1:${site.address().port}`], { stdio: 'ignore' });
  await until(() => /Bar test/.test(frontTitle()), 25000);
  const real = await startHelper();
  await sleep(2000);

  /** The REAL mouse, on an element of one of Eya's pages. */
  const clickOn = async (page, selector, pattern = '/(.|^)/') => {
    const at = await page.evalIn(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((b) => ${pattern}.test(b.textContent)); if (!el) return null; const r = el.getBoundingClientRect(); return { x: (screenX + r.x + r.width / 2) * devicePixelRatio, y: (screenY + r.y + r.height / 2) * devicePixelRatio }; })()`);
    if (at === null) return false;
    await real('click', { a: Math.round(at.x), b: Math.round(at.y), c: 'left', d: 1 });
    await sleep(500);
    return true;
  };
  const hasKeyboard = () => c.evalIn('document.hasFocus() && document.activeElement?.classList.contains("eb-input")');
  /** Clicks the box and types with the REAL keyboard - only if the keyboard really is in the box. */
  const typeInBar = async (name, words, enter = false) => {
    await until(() => exists('.eb-input'), 8000);
    await clickOn(c, '.eb-input');
    const mine = await until(hasKeyboard, 3000);
    check(`${name}: a real click gives the box the keyboard`, mine, { front: frontTitle() });
    if (!mine) return false;
    const before = await value();
    const reply = await real('type', { s: words, a: 12 });
    await sleep(700);
    if ((await value()) !== before + words) console.log('      diag', JSON.stringify({ name, reply, before, got: await value(), front: frontTitle(), focus: await c.evalIn('document.hasFocus()'), active: await c.evalIn('document.activeElement?.className') }));
    if (enter) await real('key', { s: 'enter' });
    return true;
  };
  const empty = async () => {
    await clickOn(c, '.eb-input');
    if (await until(hasKeyboard, 3000)) {
      await real('key', { s: 'ctrl+a' });
      await real('key', { s: 'backspace' });
    }
    await sleep(600);
  };

  // ------------------------------------------------------------------ small, then wide, then taller
  const small = await bar();
  check('the bar starts small (220)', small.w === 220, small);
  await shot(c, 'bar-1-small.png');
  await typeInBar('at rest', 'hi you');
  check('two words: still small', (await bar()).w === 220 && (await value()) === 'hi you', { bar: await bar(), value: await value() });
  await real('type', { s: ' please', a: 12 });
  await sleep(700);
  const wide = await bar();
  check('three words: it grows to 400, one line', wide.w === 400 && wide.h <= 50, wide);
  check('the window grew with it and stayed centred', wide.win >= 424 && Math.abs(wide.middle - small.middle) <= 2, { small, wide });
  await shot(c, 'bar-2-wide.png');
  const long = ' look at this page and tell me what the total is, then check whether the delivery charge is included in it, and write a short note about it for me';
  await real('type', { s: long, a: 6 });
  await sleep(900);
  const tall = await bar();
  const shown = await c.evalIn('(() => { const i = document.querySelector(".eb-input"); return { all: i.scrollHeight <= i.clientHeight + 1, value: i.value }; })()');
  check('a long sentence: taller, and every word can be seen', tall.h > 80 && shown.all && shown.value === 'hi you please' + long, { tall, shown });
  await shot(c, 'bar-3-tall.png');
  await empty();
  check('emptied: back to small', (await bar()).w === 220 && (await bar()).h <= 50, await bar());

  // ------------------------------------------------------------------ the box under the bar
  let note = null;
  const notePage = async () => {
    if (note === null) {
      for (const t of (await targets()).filter((x) => x.type === 'page' && x.url.startsWith('data:'))) {
        const a = await attach(t.webSocketDebuggerUrl);
        if (await a.evalIn('typeof window.eyaNotes !== "undefined"').catch(() => false)) { note = a; break; }
      }
    }
    return note;
  };
  const cards = async () => {
    const p = await notePage();
    if (p === null) return [];
    return p.evalIn(`[...document.querySelectorAll('.card')].map((card) => ({ kind: card.dataset.kind, text: card.querySelector('.text').textContent, buttons: [...card.querySelectorAll('.acts button')].map((b) => b.textContent), back: getComputedStyle(card).backgroundColor, ink: getComputedStyle(card.querySelector('.text')).color, font: getComputedStyle(card.querySelector('.text')).fontFamily }))`);
  };

  // (short answers and questions are in the small popup under the bar; only something to read gets the black box)
  const popup = () => c.evalIn('[...document.querySelectorAll(".eb-heard")].map((e) => e.textContent).join(" | ")');
  const choices = () => c.evalIn('[...document.querySelectorAll(".eb-heard .eb-actions button")].map((b) => b.textContent).join("|")');
  const says = (words) => until(async () => (await popup()).includes(words), 30000);

  const ask = (args) => () => toolAnswer('computer', { say: 'Asking', steps: [], ...args });
  turns = [ask({ question: 'Which one should I open?', options: ['March report', 'April report'] }), () => textAnswer('Opened the April report.')];
  await typeInBar('first request', 'help me with the report on this page', true);
  check('her question is shown under the bar with its choices', (await says('Which one should I open?')) && (await choices()) === 'March report|April report', { small: await popup(), choices: await choices() });
  check('and not in a black box as well', !(await cards()).some((k) => k.text.includes('Which one')), await cards());
  await shot(c, 'bar-4-question.png');
  await clickOn(c, '.eb-heard .eb-actions button', '/April/');
  check('a real click on a choice answers her', await says('Opened the April report.'), await popup());
  check('the same task carried on, with the choice', /The person asked: help me with the report on this page/.test(seen[1] ?? '') && /replied "April report"/.test(seen[1] ?? ''), seen[1]);

  await sleep(9000);
  check('the words stay a while', (await popup()).includes('Opened the April report.'), await popup());

  turns = [() => textAnswer('Which month do you want?'), () => textAnswer('Done for May.')];
  await typeInBar('second request', 'sort out my bill on this page', true);
  check('a question with no choices: no Yes/No on it', (await says('Which month do you want?')) && (await choices()) === '', { small: await popup(), choices: await choices() });
  await typeInBar('answering by typing', 'May', true);
  check('the typed answer reaches the same task', (await says('Done for May.')) && /replied "May"/.test(seen.at(-1) ?? '') && /sort out my bill/.test(seen.at(-1) ?? ''), seen.at(-1));

  // ------------------------------------------------------------------ typing while she waits for you
  turns = [ask({ wait_for_user: 'Type your password on the page.' }), () => textAnswer('You are signed in.')];
  await typeInBar('third request', 'carry on with the portal for me', true);
  check('she waits, and the box is still there', await until(async () => (await exists('.eb-pill.is-yours')) && (await exists('.eb-input')), 30000), await text());
  await sleep(1500);
  await shot(c, 'bar-5-waiting.png');
  const asked = seen.length;
  await typeInBar('while she waits', 'Secret123', true);
  await sleep(1200);
  check('a password typed to her is refused, not sent', seen.length === asked && /page itself/.test(await text()) && (await value()) === '', { asked: seen.length - asked, text: await text() });
  await typeInBar('while she waits, again', 'i have put it in there', true);
  check('what you type while she waits reaches the task', (await says('You are signed in.')) && /the person typed to you: "i have put it in there"/.test(seen.at(-1) ?? ''), { small: await popup(), last: seen.at(-1) });
  check('the password never reached the AI', !seen.some((s) => s.includes('Secret123')));

  // ------------------------------------------------------------------ typing while she works
  turns = [
    () => toolAnswer('computer', { say: 'Looking at the page', steps: [{ do: 'wait', amount: 5000 }, { do: 'wait', amount: 5000 }] }),
    () => toolAnswer('while_working', { do: 'next' }),
    () => textAnswer('Checked.'),
    () => textAnswer('Totals noted.'),
  ];
  await typeInBar('fourth request', 'check the totals on this page', true);
  check('while she works the box is still there', await until(async () => (await exists('.eb-working')) && (await exists('.eb-input')), 30000), await text());
  await typeInBar('while she works', 'then note them down', true);
  check('the second job waits its turn, and is listed', await until(async () => /then note them down/.test(await c.evalIn('document.querySelector(".eb-next")?.textContent ?? ""')), 15000), await text());
  check('reaching for the box did not stop her: the first job finishes', await says('Checked.'), { popup: await popup() });
  check('and then the second one runs', await says('Totals noted.'), { popup: await popup() });
  check('she never said the mouse was taken', !seen.some((m) => /You took the mouse/.test(m)) && !/You took the mouse/.test(await popup()), await popup());

  // ------------------------------------------------------------------ something to read: the black box, and closing it
  const summary = 'This page is your electricity bill for April. The total is 1,240 rupees, it includes a delivery charge of 40 rupees, and it was paid on the fourth.';
  turns = [() => textAnswer(summary)];
  await typeInBar('fifth request', 'summarize this page', true);
  check('a summary is in the black box', await until(async () => (await cards()).some((k) => k.text === summary), 30000), await cards());
  const card = (await cards()).find((k) => k.text === summary);
  check('black card, white Tahoma', card?.back === 'rgb(0, 0, 0)' && card.ink === 'rgb(255, 255, 255)' && /^Tahoma/.test(card.font), card);
  await sleep(1200);
  const place = await (await notePage()).evalIn('({ top: screenY, middle: screenX + innerWidth / 2 })');
  const under = await bar();
  check('it hangs just under the bar, in the middle', place.top >= under.bottom - 12 && place.top <= under.bottom + 12 && Math.abs(place.middle - under.middle) <= 3, { place, under });
  const count = (await cards()).length;
  await clickOn(await notePage(), '.close');
  check('a real click on × closes it', await until(async () => (await cards()).length === count - 1, 5000), await cards());
  await typeInBar('afterwards', 'still works');
  check('the box still takes typing at the end', (await value()) === 'still works', await value());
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
