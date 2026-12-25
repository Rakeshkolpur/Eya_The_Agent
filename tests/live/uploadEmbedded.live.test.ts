/**
 * The same file job, inside EYA BROWSER (her own pages, no extension): the page script runs inside the page itself (EmbeddedPageHost), so the upload box, the
 * waiting and the cursor have to work there too. The pages are real (a Chrome started for the test, driven over its debugging port by tests/live/cdpEmbedded.ts in
 * place of Electron's WebContentsView), the site is the stand-in compressor (shrink.html).
 *
 * Opt-in: EYA_LIVE_BROWSER=1 npx vitest run tests/live/uploadEmbedded.live.test.ts
 * NOT covered: Electron's own layer (the WebContentsView, the real download handler), a real tool site.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EmbeddedBrowserService } from '../../src/main/browser/EmbeddedBrowserService';
import type { KnownFolders } from '../../src/main/security/pathPolicy';
import { createBrowserTools } from '../../src/main/tools/impl/browserTools';
import { createWebFileTools } from '../../src/main/tools/impl/webFileTools';
import { ToolRegistry } from '../../src/main/tools/ToolRegistry';
import type { ToolArgs } from '../../src/main/tools/types';
import { startTestSite } from '../fixtures/chrome-test-site/server.mjs';
import { CdpEnv } from './cdpEmbedded';
import { findBrowserExe, prepareExtensionCopy, sleep, startTestBrowser, userEval, userScreenshot } from './liveSupport';
import type { TestBrowser } from './liveSupport';

const live = process.env['EYA_LIVE_BROWSER'] === '1';
const DEBUG_PORT = 9382;

describe.skipIf(!live || findBrowserExe('chrome') === undefined)('a file job inside Eya Browser: upload, wait, cursor (her own pages, no extension)', () => {
  let site: { server: Server; port: number };
  let browser: TestBrowser;
  let ext: { dir: string; cleanup: () => void };
  let eya: EmbeddedBrowserService;
  let tools: ToolRegistry;
  let home = '';
  let pdf = '';
  const notes: string[] = [];

  const base = () => `http://localhost:${site.port}`;
  const run = (name: string, args: ToolArgs = {}) => tools.invoke(name, args);
  const inPage = (expression: string) => userEval(DEBUG_PORT, 'shrink.html', expression);

  beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), 'eya-upload-emb-'));
    pdf = join(home, 'Ikigai.pdf');
    writeFileSync(pdf, Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(60_000, 0x41), Buffer.from('\n%%EOF\n')]));
    site = await startTestSite(0);
    ext = prepareExtensionCopy(47882);
    browser = await startTestBrowser({ kind: 'chrome', extensionDir: ext.dir, debugPort: DEBUG_PORT, extraArgs: ['--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows'] });
    eya = new EmbeddedBrowserService({ env: new CdpEnv(DEBUG_PORT), navTimeoutMs: 10_000, blankWaitMs: 1500 });
    const folders: KnownFolders = { home: tmpdir(), desktop: home, documents: home, downloads: home, pictures: home, videos: home, music: home, temp: home };
    tools = new ToolRegistry();
    for (const t of createBrowserTools(eya)) tools.register(t);
    for (const t of createWebFileTools({ service: eya, folders, notify: (t) => notes.push(t) })) tools.register(t);
  }, 120_000);

  afterAll(async () => {
    await eya?.close().catch(() => undefined);
    browser?.kill();
    site?.server.close();
    await sleep(1000);
    for (const cleanup of [() => browser?.cleanup(), () => ext?.cleanup(), () => rmSync(home, { recursive: true, force: true })]) {
      try {
        cleanup();
      } catch {
        // a leftover temp folder is not a test failure
      }
    }
  }, 30_000);

  it('opens the site in Eya Browser, takes the file into its upload box, and the page has it', async () => {
    const opened = await run('open_website', { url: `${base()}/shrink.html` });
    expect(opened.ok, JSON.stringify(opened)).toBe(true);
    expect(opened.data?.['environment'] ?? (opened.data?.['currentPage'] as { environment?: string } | undefined)?.environment).toBe('eya_browser');
    const r = await run('upload_file_to_page', { path: pdf });
    expect(r.ok, JSON.stringify(r)).toBe(true);
    expect(r.summary).toBe('uploaded Ikigai.pdf to localhost');
    expect(await inPage(`document.getElementById('chosen').textContent`)).toBe(`Selected: Ikigai.pdf (${statSync(pdf).size} bytes)`);
    expect(notes).toEqual([`Uploading “Ikigai.pdf” (${(statSync(pdf).size / 1024).toFixed(0)} KB) to localhost…`]);
  }, 90_000);

  it('presses Compress with the cursor drawn over it, waits for the Download link, and the cursor is there to be seen', async () => {
    expect((await run('fill_on_page', { label: 'Compression level', value: 'Extreme compression' })).ok).toBe(true);
    const click = run('click_on_page', { text: 'Compress PDF' });
    await sleep(900);
    const shot = await userScreenshot(DEBUG_PORT, 'shrink.html');
    const dir = process.env['EYA_SHOT_DIR'];
    if (dir !== undefined && dir !== '') writeFileSync(join(dir, 'cursor-in-eya-browser.png'), shot);
    expect((await click).ok).toBe(true);
    const cursor = (await inPage(`(() => { const c = document.getElementById('__eya_cursor'); return c ? { pointer: getComputedStyle(c).pointerEvents, hidden: c.getAttribute('aria-hidden') } : null; })()`)) as { pointer: string; hidden: string } | null;
    expect(cursor).toEqual({ pointer: 'none', hidden: 'true' });
    const waited = await run('wait_on_page', { text: 'Download compressed PDF', seconds: 15 });
    expect(waited.summary).toBe('the page now shows "Download compressed PDF"');
    expect(String(await inPage(`document.getElementById('result').textContent`))).toContain('is now 6000 bytes');
    expect(JSON.stringify(waited)).not.toContain('__eya_cursor');
  }, 90_000);

  it('a page with no upload box says so here too', async () => {
    await run('open_website', { url: `${base()}/index.html` });
    const r = await run('upload_file_to_page', { path: pdf });
    expect(r).toMatchObject({ ok: false, summary: 'no upload box' });
  }, 60_000);
});
