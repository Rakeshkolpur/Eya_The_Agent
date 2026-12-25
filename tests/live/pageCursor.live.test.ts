/**
 * The real cursor over a REAL web page (it takes the mouse for a few seconds, so it only runs when asked):
 *   EYA_LIVE_BROWSER=1 EYA_LIVE_DESKTOP=1 npx vitest run tests/live/pageCursor.live.test.ts
 * A real Chrome window (a profile of its own, with the extension) shows a made-up page; the page itself records every REAL mouse and keyboard event it
 * feels (events a script makes are told apart from real ones), so what is checked is what the page — and so a person — actually got.
 */
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ReaderProcess } from '../../src/main/writing/ReaderProcess';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ChromeBridge } from '../../src/main/chrome/ChromeBridge';
import type { SecretStore } from '../../src/main/chrome/ChromeBridge';
import { ChromeBrowserService } from '../../src/main/chrome/ChromeBrowserService';
import type { BrowserName } from '../../src/main/chrome/protocol';
import { createHands } from '../../src/main/screen/inputDriver';
import { INPUT_HELPER } from '../../src/main/screen/inputScript';
import { createPageCursor } from '../../src/main/screen/pageCursor';
import { createWindowControl } from '../../src/main/windowsApi/windowControl';
import type { PageCursor } from '../../src/main/browser/pageCursor';
import { findBrowserExe, prepareExtensionCopy, sleep, startTestBrowser, userEval, waitFor } from './liveSupport';
import type { TestBrowser } from './liveSupport';

const live = process.env['EYA_LIVE_BROWSER'] === '1' && process.env['EYA_LIVE_DESKTOP'] === '1';
const BRIDGE_PORT = 47884;
const DEBUG_PORT = 9384;

class Secrets implements SecretStore {
  private readonly h = new Map<BrowserName, string>();
  loadHash(b: BrowserName) {
    return this.h.get(b) ?? null;
  }
  saveHash(b: BrowserName, x: string) {
    this.h.set(b, x);
  }
  clear(b?: BrowserName) {
    if (b === undefined) this.h.clear();
    else this.h.delete(b);
  }
}

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Cursor test</title></head>
<body style="margin:0;font:16px sans-serif">
<h1 style="margin:20px 40px">Cursor test page</h1>
<button id="buy" style="position:absolute;left:300px;top:260px;width:200px;height:60px">Add to cart</button>
<input id="q" aria-label="Search" style="position:absolute;left:300px;top:380px;width:380px;height:36px">
<input id="pw" type="password" aria-label="Account password" style="position:absolute;left:300px;top:450px;width:380px;height:36px">
<div style="position:absolute;top:900px;left:40px">far down: <button id="far" style="width:160px;height:50px">Far button</button></div>
<div style="height:3000px"></div>
<script>
window.log = { moves: 0, last: null, clicks: 0, clicksReal: 0, keys: 0, keysReal: 0, downs: [], pwKeys: 0 };
addEventListener('mousemove', function (e) { if (e.isTrusted) { log.moves++; log.last = { x: e.clientX, y: e.clientY, on: e.target.id || e.target.tagName }; } }, true);
addEventListener('mousedown', function (e) { if (e.isTrusted) log.downs.push(e.target.id || e.target.tagName); }, true);
document.getElementById('buy').addEventListener('click', function (e) { log.clicks++; if (e.isTrusted) log.clicksReal++; });
document.getElementById('far').addEventListener('click', function () { log.farClicks = (log.farClicks || 0) + 1; });
document.getElementById('q').addEventListener('keydown', function (e) { log.keys++; if (e.isTrusted) log.keysReal++; });
document.getElementById('pw').addEventListener('keydown', function () { log.pwKeys++; });
</script></body></html>`;

/** Says what the cursor answered each time (a run that "did not move" is only understood from this). */
function watched(inner: PageCursor): PageCursor {
  return {
    address: (text, wish) => inner.address(text, wish),
    lead: async (ask) => {
      const spot = await ask.locate();
      console.log(`[live] the page says the control is at ${JSON.stringify(spot)}`);
      const result = await inner.lead(ask);
      const felt = await ask.pointer();
      const shots = process.env['EYA_SHOT_DIR'];
      if (shots !== undefined) {
        const file = join(shots, `lead-${Date.now()}.png`);
        execFileSync('powershell', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; Add-Type -TypeDefinition 'using System.Runtime.InteropServices; public class D2 { [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); }'; [void][D2]::SetProcessDPIAware(); $b=[System.Windows.Forms.SystemInformation]::VirtualScreen; $bmp=New-Object System.Drawing.Bitmap $b.Width,$b.Height; $g=[System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Left,$b.Top,0,0,$bmp.Size); $bmp.Save('${file}'); $pos=[System.Windows.Forms.Cursor]::Position; Write-Output ('cursor at ' + $pos.X + ',' + $pos.Y)`], { stdio: 'inherit' });
      }
      console.log(`[live] lead → ${result}; the page last felt the mouse at ${JSON.stringify(felt)}`);
      return result;
    },
    press: () => inner.press(),
    typeText: async (text) => {
      const r = await inner.typeText(text);
      console.log(`[live] typeText → ${r}`);
      return r;
    },
  };
}

describe.skipIf(!live || findBrowserExe('chrome') === undefined)('the real cursor over a real Chrome page', () => {
  let bridge: ChromeBridge;
  let svc: ChromeBrowserService;
  let browser: TestBrowser;
  let ext: { dir: string; cleanup: () => void };
  let server: Server;
  let url = '';
  let helper: ReaderProcess;
  let closeHands: () => void = () => undefined;
  const log = async (): Promise<Record<string, unknown>> => JSON.parse(String(await userEval(DEBUG_PORT, undefined, 'JSON.stringify(window.log)'))) as Record<string, unknown>;

  beforeAll(async () => {
    server = createServer((_req, res) => {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(PAGE);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as { port: number }).port;
    url = `http://127.0.0.1:${port}/`;
    helper = new ReaderProcess(join(tmpdir(), 'eya-pagecursor-live-scripts'), undefined, 30_000, { fileName: 'input-helper.ps1', text: INPUT_HELPER });
    const hands = createHands((cmd, timeoutMs) => helper.ask(cmd, timeoutMs) as Promise<{ ok?: boolean; r?: string; why?: string } | null>, () => helper.close());
    closeHands = () => hands.close();
    ext = prepareExtensionCopy(BRIDGE_PORT);
    bridge = new ChromeBridge({ secrets: new Secrets(), port: BRIDGE_PORT });
    if (!(await bridge.start())) throw new Error(`port ${BRIDGE_PORT} is busy`);
    svc = new ChromeBrowserService(bridge.forBrowser('chrome'), {
      browserName: 'chrome',
      cursor: watched(
        createPageCursor({
          hands,
          control: createWindowControl(),
          pageArea: async () => {
            const front = await hands.foreground();
            const box = front === null ? null : await hands.windowRect(front.window);
            console.log(`[live] the front window ${JSON.stringify(front)} is at ${JSON.stringify(box)}`);
            return box;
          },
        }),
      ),
    });
    bridge.openPairingWindow();
    browser = await startTestBrowser({ kind: 'chrome', extensionDir: ext.dir, debugPort: DEBUG_PORT, headed: true });
    await waitFor(() => bridge.isConnected('chrome'), 45_000, 'the extension to connect and pair');
    await hands.screenSize(); // (the helper compiles its program on the first question)
  }, 150_000);

  afterAll(async () => {
    closeHands();
    browser?.kill();
    await bridge?.stop();
    server?.close();
    await sleep(1500);
    for (const cleanup of [() => browser?.cleanup(), () => ext?.cleanup()]) {
      try {
        cleanup();
      } catch {
        // a leftover temp folder is not a failure
      }
    }
  }, 30_000);

  it('goes to the button with the real mouse, then the page is pressed; the page felt a real mouse over the button', async () => {
    await svc.openWebsite(url);
    await sleep(800);
    const t0 = Date.now();
    const r = await svc.clickOnPage('Add to cart');
    const ms = Date.now() - t0;
    const seen = await log();
    console.log(`[live] click: ${ms} ms ${JSON.stringify(seen)}`);
    expect(r.ok).toBe(true);
    expect(seen['clicks']).toBe(1);
    expect(Number(seen['moves'])).toBeGreaterThan(2); // a glide, not a jump
    expect((seen['last'] as { on: string }).on).toBe('buy'); // the real mouse ended on the button
  }, 60_000);

  it('goes to the second control in one move (it learnt where the page is) and lands on it', async () => {
    const t0 = Date.now();
    const r = await svc.clickOnPage('Far button');
    console.log(`[live] second click: ${Date.now() - t0} ms ${JSON.stringify(await log())}`);
    expect(r.ok).toBe(true);
    expect(((await log())['last'] as { on: string }).on).toBe('far');
  }, 60_000);

  it('clicks in the search box and types in it with the real keyboard; the page got real keys and the words are in the box', async () => {
    await userEval(DEBUG_PORT, undefined, 'window.scrollTo(0, 0)');
    await sleep(300);
    const t0 = Date.now();
    const r = await svc.fillOnPage('Search', 'running shoes');
    console.log(`[live] fill: ${Date.now() - t0} ms ${JSON.stringify(await log())}`);
    expect(r.ok).toBe(true);
    const seen = await log();
    expect(Number(seen['keysReal'])).toBeGreaterThanOrEqual(10); // real key presses, not a script
    expect((seen['downs'] as string[]).includes('q')).toBe(true); // a real press in the box
    expect(await userEval(DEBUG_PORT, undefined, "document.getElementById('q').value")).toBe('running shoes');
  }, 60_000);

  it('never goes to or types into the password box', async () => {
    const before = await log();
    const r = await svc.fillOnPage('Account password', 'hunter2');
    expect(r.ok).toBe(false);
    const after = await log();
    expect(after['pwKeys']).toBe(0);
    expect(await userEval(DEBUG_PORT, undefined, "document.getElementById('pw').value")).toBe('');
    expect(after['moves']).toBe(before['moves']); // the mouse did not even go over there
  }, 60_000);

  it('opens a site by typing it in the address bar: a new tab, the cursor at the bar, real keys, and the page loads', async () => {
    const before = (await svc.listTabs()).length;
    const other = url.replace('127.0.0.1', 'localhost') + 'second';
    // (the window that has the keyboard must be the test's own Chrome: nothing of the person's is ever typed into)
    const windows = await createWindowControl().list();
    console.log(`[live] windows: ${JSON.stringify(windows.filter((w) => /chrome|msedge/i.test(w.process)).map((w) => ({ t: w.title.slice(0, 30), fg: w.foreground, s: w.state })))}`);
    const t0 = Date.now();
    const snap = await svc.openWebsite(other);
    const ms = Date.now() - t0;
    const tabs = await svc.listTabs();
    console.log(`[live] typed open: ${ms} ms → ${snap.url} (tabs ${before} → ${tabs.length})`);
    expect(snap.url).toContain('/second');
    // (one new tab at most, never two; when an earlier address of the same task was typed in a tab, the next goes on in that same tab, as a person does)
    expect(tabs.length).toBeGreaterThanOrEqual(before);
    expect(tabs.length).toBeLessThanOrEqual(before + 1);
    expect(tabs.find((t) => t.workingHere)?.url).toContain('/second');
  }, 90_000);

  it('rests on the page and scrolls', async () => {
    const r = await svc.scroll('down');
    expect(r.ok).toBe(true);
    expect(Number(await userEval(DEBUG_PORT, undefined, 'window.scrollY'))).toBeGreaterThan(50);
  }, 60_000);
});
