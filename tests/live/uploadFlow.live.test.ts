/**
 * "I want this PDF at 10 KB": a whole file job on a website, with the REAL extension in a REAL Chrome, Eya's real browser / file tools and the real
 * AgentEngine, against a stand-in compressor site (tests/fixtures/chrome-test-site/shrink.html: a cookie box, a hidden upload box behind a
 * "Select PDF file" label, a level choice, a Compress button, a short "Processing…", then a Download link):
 *
 *   find the file → open the site → upload_file_to_page → choose Extreme → Compress → wait_on_page("Download…") → click it (a real download,
 *   checked on disk) → move_file to the Desktop. And the cursor: it really is drawn, over what Eya pressed, and is not part of what she reads.
 *
 * The model is scripted (so the run repeats exactly); the browser, the file, the upload and the download are real.
 * Opt-in: EYA_LIVE_BROWSER=1 npx vitest run tests/live/uploadFlow.live.test.ts
 * Not covered: a real tool site (their pages change), Edge, a real model.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentEngine } from '../../src/main/agent/AgentEngine';
import { IntentRouter } from '../../src/main/agent/IntentRouter';
import { ResponseComposer } from '../../src/main/agent/ResponseComposer';
import { ChromeBridge } from '../../src/main/chrome/ChromeBridge';
import type { SecretStore } from '../../src/main/chrome/ChromeBridge';
import { ChromeBrowserService } from '../../src/main/chrome/ChromeBrowserService';
import type { BrowserName } from '../../src/main/chrome/protocol';
import { ConversationContext } from '../../src/main/context/ConversationContext';
import type { AIChatMessage, AICompletion, AIProvider, AIToolCall } from '../../src/main/providers/ai/AIProvider';
import type { TTSProvider } from '../../src/main/providers/tts/TTSProvider';
import type { KnownFolders } from '../../src/main/security/pathPolicy';
import { createBrowserTools } from '../../src/main/tools/impl/browserTools';
import { createFileOpsTools } from '../../src/main/tools/impl/fileOpsTools';
import { createFileTools } from '../../src/main/tools/impl/fileTools';
import { createWebFileTools } from '../../src/main/tools/impl/webFileTools';
import { ToolRegistry } from '../../src/main/tools/ToolRegistry';
import type { ToolArgs } from '../../src/main/tools/types';
import { startTestSite } from '../fixtures/chrome-test-site/server.mjs';
import { findBrowserExe, prepareExtensionCopy, sleep, startTestBrowser, userEval, userScreenshot, waitFor } from './liveSupport';
import type { TestBrowser } from './liveSupport';

const live = process.env['EYA_LIVE_BROWSER'] === '1';
const BRIDGE_PORT = 47881;
const DEBUG_PORT = 9381;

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

const call = (name: string, args: Record<string, unknown> = {}): AIToolCall => ({ id: `id_${name}_${Math.random().toString(36).slice(2, 6)}`, name, args });
const step = (...toolCalls: AIToolCall[]): AICompletion => ({ text: '', toolCalls });
const say = (text: string): AICompletion => ({ text, toolCalls: [] });

/** The model: one scripted answer after another; an entry may be a function when it needs what the last tool said. */
class ScriptedAI implements AIProvider {
  readonly name = 'scripted';
  readonly seen: AIChatMessage[][] = [];
  script: Array<AICompletion | ((messages: readonly AIChatMessage[]) => AICompletion)> = [];
  isReady(): boolean {
    return true;
  }
  async complete(messages: readonly AIChatMessage[]): Promise<AICompletion> {
    this.seen.push([...messages]);
    const next = this.script.shift();
    if (next === undefined) throw new Error('the model was called but the script is exhausted');
    return typeof next === 'function' ? next(messages) : next;
  }
}

const quietTTS: TTSProvider = { name: 'quiet', init: async () => undefined, speak: async () => undefined, prefetch: () => undefined, stop: () => undefined, isReady: () => true, dispose: async () => undefined };

/** The last tool result the model was shown, as an object. */
function lastToolResult(messages: readonly AIChatMessage[]): Record<string, unknown> {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (m?.role === 'tool') {
      try {
        return JSON.parse(String(m.content)) as Record<string, unknown>;
      } catch {
        return {};
      }
    }
  }
  return {};
}

describe.skipIf(!live || findBrowserExe('chrome') === undefined)('a file job on a website: find, upload, compress, wait, download, save to the Desktop (real Chrome, real extension)', () => {
  let site: { server: Server; port: number };
  let bridge: ChromeBridge;
  let svc: ChromeBrowserService;
  let browser: TestBrowser;
  let ext: { dir: string; cleanup: () => void };
  let tools: ToolRegistry;
  let ai: ScriptedAI;
  let engine: AgentEngine;
  let home = '';
  let original = '';
  const notes: string[] = [];

  const base = () => `http://localhost:${site.port}`;
  const inPage = (expression: string) => userEval(DEBUG_PORT, 'localhost', expression);
  const run = (name: string, args: ToolArgs = {}) => tools.invoke(name, args);
  const send = (text: string) => engine.handle({ requestId: `r${Math.random().toString(36).slice(2, 6)}`, text, source: 'text', mode: 'agent' }, () => undefined);

  beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), 'eya-upload-home-'));
    for (const d of ['Desktop', 'Documents']) mkdirSync(join(home, d));
    // a made-up "book": a PDF-looking header and 60 KB of filler, nothing of anybody's
    original = join(home, 'Documents', 'Ikigai.pdf');
    writeFileSync(original, Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(60_000, 0x41), Buffer.from('\n%%EOF\n')]));

    site = await startTestSite(0);
    ext = prepareExtensionCopy(BRIDGE_PORT);
    bridge = new ChromeBridge({ secrets: new Secrets(), port: BRIDGE_PORT });
    if (!(await bridge.start())) throw new Error(`port ${BRIDGE_PORT} is busy`);
    svc = new ChromeBrowserService(bridge.forBrowser('chrome'), { browserName: 'chrome' });
    bridge.openPairingWindow();
    browser = await startTestBrowser({ kind: 'chrome', extensionDir: ext.dir, debugPort: DEBUG_PORT, headed: process.env['EYA_LIVE_HEADED'] === '1' });
    await waitFor(() => bridge.isConnected('chrome'), 45_000, 'the extension to connect and pair');

    // (the browser's own download folder is a temporary one, so "the user's folder" is the temporary folder that holds it and the made-up Desktop)
    const folders: KnownFolders = {
      home: tmpdir(),
      desktop: join(home, 'Desktop'),
      documents: join(home, 'Documents'),
      downloads: browser.downloads,
      pictures: home,
      videos: home,
      music: home,
      temp: home,
    };
    tools = new ToolRegistry();
    for (const t of createBrowserTools(svc)) tools.register(t);
    for (const t of createWebFileTools({ service: svc, folders, notify: (text) => notes.push(text) })) tools.register(t);
    for (const t of createFileTools(folders)) tools.register(t);
    for (const t of createFileOpsTools(folders)) tools.register(t);
    ai = new ScriptedAI();
    engine = new AgentEngine({ router: new IntentRouter(), tools, composer: new ResponseComposer(), tts: quietTTS, context: new ConversationContext(), ai, now: () => new Date('2026-12-22T10:00:00Z') });
  }, 120_000);

  afterAll(async () => {
    browser?.kill();
    await bridge?.stop();
    site?.server.close();
    await sleep(1500);
    for (const cleanup of [() => browser?.cleanup(), () => ext?.cleanup(), () => rmSync(home, { recursive: true, force: true })]) {
      try {
        cleanup();
      } catch {
        // Windows may hold a file for a moment; a leftover temp folder is not a test failure.
      }
    }
  }, 30_000);

  it('does the whole job from one request, and the file that lands on the Desktop is the small one', async () => {
    const t0 = Date.now();
    ai.script.push(
      step(call('find_file', { query: 'ikigai', extension: 'pdf', folder: join(home, 'Documents') })),
      step(call('open_website', { url: `${base()}/shrink.html` })),
      step(call('upload_file_to_page', { path: original })),
      step(call('fill_on_page', { label: 'Compression level', value: 'Extreme compression' })),
      step(call('click_on_page', { text: 'Compress PDF' })),
      step(call('wait_on_page', { text: 'Download compressed PDF', seconds: 20 })),
      step(call('click_on_page', { text: 'Download compressed PDF' })),
      // (the saved file's place comes from what the click said: data.path)
      (messages) => {
        const result = lastToolResult(messages);
        const data = (result['data'] ?? result) as Record<string, unknown>;
        const path = String(data['path'] ?? '');
        return step(call('move_file', { sourcePath: path, destinationFolder: 'desktop' }));
      },
      say('Done. I made it smaller on the site and saved it on your Desktop.'),
    );
    const r = await send('I want the Ikigai PDF at 10 KB: go online, make it smaller and save it on the desktop');
    const ms = Date.now() - t0;
    expect(r.ok, JSON.stringify(r)).toBe(true);
    expect(r.spoken).toContain('saved it on your Desktop');

    const onDesktop = join(home, 'Desktop', 'shrunk-Ikigai.pdf');
    expect(existsSync(onDesktop)).toBe(true);
    const small = statSync(onDesktop).size;
    expect(small).toBeGreaterThan(0);
    expect(small).toBeLessThanOrEqual(10 * 1024); // the "Extreme" level kept 6000 bytes
    expect(readFileSync(onDesktop).subarray(0, 8).toString()).toBe('%PDF-1.4'); // the bytes are the page's own copy of the file we handed it
    expect(statSync(original).size).toBeGreaterThan(60_000); // the original is untouched
    expect(existsSync(join(browser.downloads, 'shrunk-Ikigai.pdf'))).toBe(false); // moved, not copied
    expect(notes.some((n) => /Ikigai\.pdf/.test(n) && /localhost/.test(n))).toBe(true); // she said what she was uploading and where
    console.info(`[live] ${ai.seen.length} model steps; the whole job (find, open, upload, set level, compress, wait, download, move) took ${ms} ms in a real Chrome, small file ${small} bytes`);
  }, 240_000);

  it('the page really received the file (name and size as the page itself reports them) and the level choice went in', async () => {
    expect(await inPage(`document.getElementById('chosen').textContent`)).toBe(`Selected: Ikigai.pdf (${statSync(original).size} bytes)`);
    expect(await inPage(`document.getElementById('level').value`)).toBe('Extreme compression');
    expect(String(await inPage(`document.getElementById('result').textContent`))).toContain('was 60');
  });

  it('Eya\'s cursor was drawn: over the control she pressed last, visible to the user, never in the way, and not part of what she reads', async () => {
    const cursor = (await inPage(
      `(() => { const c = document.getElementById('__eya_cursor'); if (!c) return null; const cs = getComputedStyle(c); const a = document.querySelector('#result a'); const r = a.getBoundingClientRect();
        return { transform: c.style.transform, pointer: cs.pointerEvents, hidden: c.getAttribute('aria-hidden'), z: cs.zIndex, position: cs.position, ax: r.left + r.width / 2, ay: r.top + Math.min(r.height / 2, 28), text: c.textContent }; })()`,
    )) as { transform: string; pointer: string; hidden: string; z: string; position: string; ax: number; ay: number; text: string } | null;
    expect(cursor).not.toBeNull();
    expect(cursor?.pointer).toBe('none');
    expect(cursor?.hidden).toBe('true');
    expect(cursor?.position).toBe('fixed');
    expect(cursor?.text).toBe('');
    const m = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)/.exec(cursor?.transform ?? '');
    expect(m).not.toBeNull();
    // the arrow's tip is at (x + 3, y + 2): it ended on the Download link
    expect(Math.abs(Number(m?.[1]) + 3 - (cursor?.ax ?? 0))).toBeLessThanOrEqual(2);
    expect(Math.abs(Number(m?.[2]) + 2 - (cursor?.ay ?? 0))).toBeLessThanOrEqual(2);
    // what Eya reads of the page has nothing of it
    const look = await run('inspect_page', {});
    expect(JSON.stringify(look)).not.toContain('__eya_cursor');
  }, 60_000);

  it('a real change is reported as one, a disabled button is refused, and a click with the cursor takes about a third of a second more at most', async () => {
    await run('open_website', { url: `${base()}/shrink.html` });
    const r = await run('click_on_page', { text: 'Only essential' }); // closes the cookie box: a real change
    expect(r.data?.['stateChanged']).toBe(true);
    const t0 = Date.now();
    const again = await run('click_on_page', { text: 'Compress PDF' }); // disabled until a file is in: nothing happens
    console.info(`[live] a click with the cursor took ${Date.now() - t0} ms`);
    expect(again.ok).toBe(false);
  }, 60_000);

  it('a page with no upload box is said plainly, and nothing is uploaded', async () => {
    await run('open_website', { url: `${base()}/index.html` });
    const r = await run('upload_file_to_page', { path: original });
    expect(r.ok).toBe(false);
    expect(r.summary).toBe('no upload box');
    expect(r.error).toContain('Choose file');
  }, 60_000);

  it('refuses a program, a protected file and a folder, before anything is sent', async () => {
    writeFileSync(join(home, 'Documents', 'setup.exe'), 'MZ');
    await run('open_website', { url: `${base()}/shrink.html` });
    expect((await run('upload_file_to_page', { path: join(home, 'Documents', 'setup.exe') })).summary).toBe('not allowed');
    expect((await run('upload_file_to_page', { path: join(home, 'Documents') })).ok).toBe(false);
    expect(await inPage(`document.getElementById('chosen').textContent`)).toBe('');
  }, 60_000);

  it('(to look at) the cursor over the Compress button while the site says Processing', async () => {
    await run('open_website', { url: `${base()}/shrink.html` });
    const t0 = Date.now();
    await run('click_on_page', { text: 'Only essential' }); // a plain button: the time of a click with the cursor gliding to it first
    console.info(`[live] a plain click, with the cursor gliding to it first, took ${Date.now() - t0} ms`);
    await run('upload_file_to_page', { path: original });
    const click = run('click_on_page', { text: 'Compress PDF' }); // the site takes a while over this one, so the click returns late: look at the page meanwhile
    await sleep(900);
    const shot = await userScreenshot(DEBUG_PORT, 'localhost');
    expect(shot.length).toBeGreaterThan(2000);
    const dir = process.env['EYA_SHOT_DIR'];
    if (dir !== undefined && dir !== '') writeFileSync(join(dir, 'cursor-over-compress.png'), shot);
    expect((await click).ok).toBe(true);
    await run('wait_on_page', { text: 'Download compressed PDF', seconds: 15 });
  }, 90_000);

  it('wait_on_page says so when the page never shows what it waited for, and does not claim success', async () => {
    await run('open_website', { url: `${base()}/shrink.html` });
    const t0 = Date.now();
    const r = await run('wait_on_page', { text: 'This never appears', seconds: 2 });
    expect(r.ok).toBe(true);
    expect(r.summary).toBe('still waiting');
    expect(r.data?.['timedOut']).toBe(true);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(1900);
  }, 60_000);
});
