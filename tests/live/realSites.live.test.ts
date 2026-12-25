/**
 * The real cursor on REAL sites (real internet, a real Chrome window, the real mouse; it takes the mouse, so it only runs when asked):
 *   EYA_LIVE_BROWSER=1 EYA_LIVE_DESKTOP=1 EYA_LIVE_REALSITES=1 npx vitest run tests/live/realSites.live.test.ts
 * No made-up pages: what is opened is what a person asks for (Google, a High Court site, an address that does not exist), and what is counted is what a person
 * would see: how many tabs open and close, how long it takes, where it ends up.
 */
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ReaderProcess } from '../../src/main/writing/ReaderProcess';
import { ChromeBridge } from '../../src/main/chrome/ChromeBridge';
import type { SecretStore } from '../../src/main/chrome/ChromeBridge';
import { ChromeBrowserService } from '../../src/main/chrome/ChromeBrowserService';
import type { BrowserName } from '../../src/main/chrome/protocol';
import { createHands } from '../../src/main/screen/inputDriver';
import { INPUT_HELPER } from '../../src/main/screen/inputScript';
import { createPageCursor } from '../../src/main/screen/pageCursor';
import { createBrowserTools } from '../../src/main/tools/impl/browserTools';
import { createFileOpsTools } from '../../src/main/tools/impl/fileOpsTools';
import { createWebFileTools } from '../../src/main/tools/impl/webFileTools';
import { ToolRegistry } from '../../src/main/tools/ToolRegistry';
import type { KnownFolders } from '../../src/main/security/pathPolicy';
import { makePdf } from './makePdf';
import { createSiteTools } from '../../src/main/tools/impl/siteTools';
import { createWindowControl } from '../../src/main/windowsApi/windowControl';
import { snapCursor } from './cursorSnap';
import { findBrowserExe, prepareExtensionCopy, sleep, startTestBrowser, userEval, userScreenshot, waitFor } from './liveSupport';
import type { TestBrowser } from './liveSupport';

const live = process.env['EYA_LIVE_BROWSER'] === '1' && process.env['EYA_LIVE_DESKTOP'] === '1' && process.env['EYA_LIVE_REALSITES'] === '1';
const BRIDGE_PORT = 47885;
const DEBUG_PORT = 9385;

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

describe.skipIf(!live || findBrowserExe('chrome') === undefined)('the real cursor on real sites', () => {
  let bridge: ChromeBridge;
  let svc: ChromeBrowserService;
  let browser: TestBrowser;
  let ext: { dir: string; cleanup: () => void };
  let closeHands: () => void = () => undefined;
  let hands: ReturnType<typeof createHands>;
  const tabLog: string[] = [];
  const shot = async (name: string): Promise<void> => {
    const dir = process.env['EYA_SHOT_DIR'];
    if (dir === undefined) return;
    try {
      writeFileSync(join(dir, name), await userScreenshot(DEBUG_PORT));
    } catch (err) {
      console.log(`[real] no picture: ${String(err)}`);
    }
  };

  const tabs = async (label: string) => {
    const t = await svc.listTabs();
    const line = `${label}: ${t.length} tabs ${JSON.stringify(t.map((x) => ({ id: x.tabId, url: x.url.slice(0, 60), a: x.active ? 1 : 0, work: x.workingHere ? 1 : 0 })))}`;
    tabLog.push(line);
    console.log(`[real] ${line}`);
    return t;
  };

  beforeAll(async () => {
    const helper = new ReaderProcess(join(tmpdir(), 'eya-realsites-live-scripts'), undefined, 30_000, { fileName: 'input-helper.ps1', text: INPUT_HELPER });
    hands = createHands((cmd, timeoutMs) => helper.ask(cmd, timeoutMs) as Promise<{ ok?: boolean; r?: string; why?: string } | null>, () => helper.close());
    closeHands = () => hands.close();
    ext = prepareExtensionCopy(BRIDGE_PORT);
    bridge = new ChromeBridge({ secrets: new Secrets(), port: BRIDGE_PORT });
    if (!(await bridge.start())) throw new Error(`port ${BRIDGE_PORT} is busy`);
    svc = new ChromeBrowserService(bridge.forBrowser('chrome'), {
      browserName: 'chrome',
      cursor: createPageCursor({
        hands,
        control: createWindowControl(),
        pageArea: async () => {
          const front = await hands.foreground();
          return front === null ? null : hands.windowRect(front.window);
        },
      }),
    });
    bridge.openPairingWindow();
    browser = await startTestBrowser({ kind: 'chrome', extensionDir: ext.dir, debugPort: DEBUG_PORT, headed: true });
    await waitFor(() => bridge.isConnected('chrome'), 45_000, 'the extension to connect and pair');
    await hands.screenSize();
  }, 150_000);

  afterAll(async () => {
    closeHands();
    browser?.kill();
    await bridge?.stop();
    await sleep(1500);
    for (const cleanup of [() => browser?.cleanup(), () => ext?.cleanup()]) {
      try {
        cleanup();
      } catch {
        // a leftover temp folder is not a failure
      }
    }
  }, 30_000);

  it('opens Google, then a search, then a High Court site: one tab at a time, nothing opened and closed again', async () => {
    const start = await tabs('start');
    let t0 = Date.now();
    const google = await svc.openWebsite('https://www.google.com/');
    console.log(`[real] google: ${Date.now() - t0} ms → ${google.url}`);
    await tabs('after google');

    t0 = Date.now();
    const hits = await svc.searchWeb('northland high court official website');
    console.log(`[real] search: ${Date.now() - t0} ms, ${hits.length} hits, first ${hits[0]?.url}`);
    await tabs('after search');

    t0 = Date.now();
    const court = await svc.openWebsite('https://nshc.gov.in/');
    console.log(`[real] nshc.gov.in: ${Date.now() - t0} ms → ${court.url} "${court.title}"`);
    const end = await tabs('after court');
    expect(court.url).toContain('nshc.gov.in');
    expect(end.length).toBeLessThanOrEqual(start.length + 2);
  }, 240_000);

  it('find_and_open_website (the tool the assistant calls for "open the High Court site"): by name, by address and by words, each one visible flow, no tab churn', async () => {
    const tool = createSiteTools({ service: svc, folders: { downloads: tmpdir() } as never, progress: (e) => console.log(`[real] progress: ${e.kind} ${e.message}`.slice(0, 200)) }).find((t) => t.schema.name === 'find_and_open_website');
    expect(tool).toBeDefined();
    const before = await tabs('before find');
    for (const [label, args] of [
      ['by name', { name: 'Northland High Court', expect: 'High Court' }],
      ['by address', { url: 'https://nshc.gov.in/' }],
      ['by words', { keywords: 'Northland High Court official website' }],
    ] as const) {
      const t0 = Date.now();
      const out = await (tool as NonNullable<typeof tool>).execute(args as never);
      console.log(`[real] find ${label}: ${Date.now() - t0} ms ok=${out.ok} ${String(out.summary).slice(0, 100)}`);
      await tabs(`after find ${label}`);
      expect(out.ok, label).toBe(true);
    }
    const after = await tabs('after all finds');
    expect(after.length).toBeLessThanOrEqual(before.length + 1);
  }, 240_000);

  it('a whole job on a REAL site: "make this PDF smaller" — open the compressor by typing, upload, press Compress, wait, press Download, and a real smaller file is saved', async () => {
    const home = mkdtempSync(join(tmpdir(), 'eya-realjob-'));
    mkdirSync(join(home, 'Documents'));
    const original = join(home, 'Documents', 'Lorem-notes.pdf');
    writeFileSync(original, makePdf(12));
    const folders: KnownFolders = { home: tmpdir(), desktop: home, documents: join(home, 'Documents'), downloads: browser.downloads, pictures: home, videos: home, music: home, temp: home };
    const tools = new ToolRegistry();
    for (const t of createBrowserTools(svc)) tools.register(t);
    for (const t of createSiteTools({ service: svc, folders })) tools.register(t);
    for (const t of createWebFileTools({ service: svc, folders, notify: (text) => console.log(`[real] says: ${text}`) })) tools.register(t);
    for (const t of createFileOpsTools(folders)) tools.register(t);
    const run = async (name: string, args: Record<string, unknown> = {}) => {
      const t0 = Date.now();
      const r = await tools.invoke(name, args as never);
      console.log(`[real] job ${name} ${JSON.stringify(args)} → ${Date.now() - t0} ms ok=${r.ok} ${String(r.summary ?? '').slice(0, 140)}`);
      return r;
    };
    try {
      const opened = await run('find_and_open_website', { url: 'https://www.ilovepdf.com/compress_pdf' });
      expect(opened.ok, JSON.stringify(opened).slice(0, 500)).toBe(true);
      await sleep(2500);
      await tabs('job: opened');
      const up = await run('upload_file_to_page', { path: original });
      expect(up.ok, JSON.stringify(up).slice(0, 500)).toBe(true);
      await sleep(3000);
      await shot('job-2-uploaded.png');
      console.log(`[real] job frames on the page: ${JSON.stringify(await userEval(DEBUG_PORT, 'ilovepdf', "JSON.stringify([...document.querySelectorAll('iframe')].map((f) => ({ src: f.src.slice(0, 90), w: f.offsetWidth, h: f.offsetHeight })))"))}`);
      console.log(`[real] job page shadow roots / buttons: ${JSON.stringify(await userEval(DEBUG_PORT, 'ilovepdf', "JSON.stringify({ buttons: [...document.querySelectorAll('button,[role=button],a.btn')].map((b) => (b.innerText || '').trim().slice(0, 30)).filter(Boolean).slice(0, 12), compress: [...document.querySelectorAll('*')].filter((e) => /^compress pdf$/i.test((e.innerText || '').trim()) && e.children.length === 0).map((e) => e.tagName + '.' + String(e.className).slice(0, 30)) })"))}`);
      const press = await run('click_on_page', { text: 'Compress PDF' });
      await sleep(4000);
      await shot('job-3-pressed.png');
      const look = await tools.invoke('inspect_page', {});
      console.log(`[real] job page after the press: ${JSON.stringify(look.data).slice(0, 1500)}`);
      let saved = String((press.data as { path?: unknown } | undefined)?.path ?? '');
      if (saved === '') {
        const waited = await run('wait_on_page', { text: 'Download', seconds: 50 });
        expect(waited.ok, JSON.stringify(waited).slice(0, 400)).toBe(true);
        const got = await run('click_on_page', { text: 'Download compressed PDF' });
        expect(got.ok, JSON.stringify(got).slice(0, 500)).toBe(true);
        saved = String((got.data as { path?: unknown } | undefined)?.path ?? '');
      }
      expect(saved).not.toBe('');
      console.log(`[real] JOB DONE: saved ${saved}: ${statSync(saved).size} bytes (the original was ${statSync(original).size})`);
      expect(statSync(saved).size).toBeLessThan(statSync(original).size);
      await tabs('job: done');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }, 300_000);

  it("Eya's own cursor is what shows over the real Chrome window (Chrome draws the system arrow), and the normal one is back afterwards", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'eya-cursor-real-'));
    const front = await hands.foreground();
    const box = front === null ? null : await hands.windowRect(front.window);
    expect(box).not.toBeNull();
    const b = box as { left: number; top: number; right: number; bottom: number };
    // over the middle of the page, where Chrome draws its ordinary arrow
    await hands.move(Math.round((b.left + b.right) / 2), Math.round(b.top + (b.bottom - b.top) * 0.55));
    await sleep(300);
    const over = snapCursor(dir, 'cursor-over-chrome');
    console.log(`[real] cursor over Chrome: violet ${over.violet}, pink ${over.pink}`);
    await sleep(3400);
    const after = snapCursor(dir, 'cursor-after-chrome');
    console.log(`[real] cursor later: violet ${after.violet}, pink ${after.pink}`);
    expect(over.violet).toBeGreaterThan(100);
    expect(after.violet).toBeLessThan(15);
  }, 60_000);

  it('an address that does not exist: one answer in a few seconds, not a pile of tabs', async () => {
    const before = await tabs('before dead');
    const t0 = Date.now();
    let outcome = 'opened';
    try {
      await svc.openWebsite('https://this-site-does-not-exist-eya-test-7391.gov.in/');
    } catch (err) {
      outcome = `refused: ${String(err).slice(0, 120)}`;
    }
    console.log(`[real] dead address: ${Date.now() - t0} ms ${outcome}`);
    const after = await tabs('after dead');
    expect(outcome).toMatch(/refused/);
    expect(Date.now() - t0).toBeLessThan(20_000);
    expect(after.length).toBeLessThanOrEqual(before.length + 1);
  }, 120_000);
});
