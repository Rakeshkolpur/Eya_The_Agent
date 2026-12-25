/**
 * A probe, not a regression test: the same upload job against a REAL public compressor site, to see what a real page does (cookie box, upload box, buttons, wait, download)
 * and what the tools answer. Opt-in and only when asked for: EYA_LIVE_REALSITE=https://www.ilovepdf.com/compress_pdf EYA_LIVE_BROWSER=1 npx vitest run tests/live/realSiteProbe.live.test.ts
 * It uploads one made-up PDF (a few pages of "Lorem ipsum", nothing of anybody's) and prints every step's answer. No account, no sign-in, no payment.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChromeBridge } from '../../src/main/chrome/ChromeBridge';
import type { SecretStore } from '../../src/main/chrome/ChromeBridge';
import { ChromeBrowserService } from '../../src/main/chrome/ChromeBrowserService';
import type { BrowserName } from '../../src/main/chrome/protocol';
import type { KnownFolders } from '../../src/main/security/pathPolicy';
import { createBrowserTools } from '../../src/main/tools/impl/browserTools';
import { createFileOpsTools } from '../../src/main/tools/impl/fileOpsTools';
import { createWebFileTools } from '../../src/main/tools/impl/webFileTools';
import { ToolRegistry } from '../../src/main/tools/ToolRegistry';
import type { ToolArgs } from '../../src/main/tools/types';
import { findBrowserExe, prepareExtensionCopy, sleep, startTestBrowser, userScreenshot, waitFor } from './liveSupport';
import type { TestBrowser } from './liveSupport';

const SITE = process.env['EYA_LIVE_REALSITE'] ?? '';
const live = process.env['EYA_LIVE_BROWSER'] === '1' && SITE !== '';
const BRIDGE_PORT = 47883;
const DEBUG_PORT = 9383;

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

/** A small but real PDF: pages of text, with an uncompressed content stream so there is something to squeeze. */
function makePdf(pages: number): Buffer {
  const objs: string[] = [];
  const kids: number[] = [];
  objs.push('<< /Type /Catalog /Pages 2 0 R >>');
  objs.push(''); // pages: filled below
  objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  for (let p = 0; p < pages; p += 1) {
    const lines: string[] = ['BT /F1 11 Tf 14 TL 40 780 Td'];
    for (let i = 0; i < 52; i += 1) lines.push(`(Page ${p + 1} line ${i + 1}: Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt.) Tj T*`);
    lines.push('ET');
    const stream = lines.join('\n');
    const pageNo = objs.length + 1;
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${pageNo + 1} 0 R >>`);
    objs.push(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
    kids.push(pageNo);
  }
  objs[1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${pages} >>`;
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

describe.skipIf(!live || findBrowserExe('chrome') === undefined)('a real compressor site (probe)', () => {
  let bridge: ChromeBridge;
  let svc: ChromeBrowserService;
  let browser: TestBrowser;
  let ext: { dir: string; cleanup: () => void };
  let tools: ToolRegistry;
  let home = '';
  let original = '';
  const shots = process.env['EYA_SHOT_DIR'];
  const run = async (name: string, args: ToolArgs = {}) => {
    const t0 = Date.now();
    const r = await tools.invoke(name, args);
    console.log(`[probe] ${name} ${JSON.stringify(args)} → ${Date.now() - t0} ms ${JSON.stringify(r).slice(0, 1400)}`);
    return r;
  };
  const shot = async (name: string): Promise<void> => {
    if (shots === undefined) return;
    mkdirSync(shots, { recursive: true });
    try {
      writeFileSync(join(shots, name), await userScreenshot(DEBUG_PORT));
    } catch (err) {
      console.log('[probe] no picture: ' + String(err));
    }
  };

  beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), 'eya-realsite-'));
    mkdirSync(join(home, 'Documents'));
    original = join(home, 'Documents', 'Lorem-notes.pdf');
    writeFileSync(original, makePdf(12));
    console.log(`[probe] the made-up PDF is ${statSync(original).size} bytes`);
    ext = prepareExtensionCopy(BRIDGE_PORT);
    bridge = new ChromeBridge({ secrets: new Secrets(), port: BRIDGE_PORT });
    if (!(await bridge.start())) throw new Error(`port ${BRIDGE_PORT} is busy`);
    svc = new ChromeBrowserService(bridge.forBrowser('chrome'), { browserName: 'chrome' });
    bridge.openPairingWindow();
    browser = await startTestBrowser({ kind: 'chrome', extensionDir: ext.dir, debugPort: DEBUG_PORT, headed: process.env['EYA_LIVE_HEADED'] === '1' });
    await waitFor(() => bridge.isConnected('chrome'), 45_000, 'the extension to connect and pair');
    const folders: KnownFolders = { home: tmpdir(), desktop: home, documents: join(home, 'Documents'), downloads: browser.downloads, pictures: home, videos: home, music: home, temp: home };
    tools = new ToolRegistry();
    for (const t of createBrowserTools(svc)) tools.register(t);
    for (const t of createWebFileTools({ service: svc, folders, notify: (text) => console.log(`[probe] says: ${text}`) })) tools.register(t);
    for (const t of createFileOpsTools(folders)) tools.register(t);
  }, 120_000);

  afterAll(async () => {
    browser?.kill();
    await bridge?.stop();
    await sleep(1500);
    for (const cleanup of [() => browser?.cleanup(), () => ext?.cleanup(), () => rmSync(home, { recursive: true, force: true })]) {
      try {
        cleanup();
      } catch {
        // a leftover temp folder is not a failure
      }
    }
  }, 30_000);

  it('opens the site, uploads, presses the job button, waits, downloads', async () => {
    const opened = await run('open_website', { url: SITE });
    expect(opened.ok).toBe(true);
    await sleep(2500);
    await shot('real-1-opened.png');
    const insp = await run('inspect_page', {});
    console.log('[probe] buttons: ' + JSON.stringify((insp.data as { buttons?: unknown })?.buttons ?? '').slice(0, 1500));
    const up = await run('upload_file_to_page', { path: original });
    await sleep(3000);
    await shot('real-2-uploaded.png');
    const after = await run('inspect_page', {});
    console.log('[probe] after the upload, buttons: ' + JSON.stringify((after.data as { buttons?: unknown })?.buttons ?? '').slice(0, 1800));
    console.log('[probe] after the upload, text: ' + JSON.stringify((after.data as { visibleText?: unknown })?.visibleText ?? '').slice(0, 900));
    expect(up.ok, JSON.stringify(up)).toBe(true);

    const press = await run('click_on_page', { text: process.env['EYA_LIVE_BUTTON'] ?? 'Compress PDF' });
    const auto = String((press.data as { path?: unknown } | undefined)?.path ?? '');
    if (auto !== '') console.log(`[probe] THE SITE DOWNLOADED BY ITSELF: ${auto} (${statSync(auto).size} bytes; the original was ${statSync(original).size})`);
    await shot('real-3-pressed.png');
    console.log('[probe] pressed: ' + JSON.stringify(press).slice(0, 600));
    // what the page is doing in the seconds after the press
    for (let i = 0; i < 8; i += 1) {
      await sleep(2500);
      const now = await tools.invoke('inspect_page', {});
      const page = (now.data as { currentPage?: { url?: string; headings?: string[]; buttons?: string[]; links?: string[] } } | undefined)?.currentPage;
      console.log(`[probe] +${(i + 1) * 2.5}s ok=${now.ok} ${page?.url ?? now.summary} headings=${JSON.stringify(page?.headings)} buttons=${JSON.stringify(page?.buttons)} links=${JSON.stringify((page?.links ?? []).slice(0, 6))}`);
      if (!now.ok) break;
    }
    const waited = await run('wait_on_page', { text: 'Download', seconds: 40 });
    await shot('real-4-waited.png');
    console.log('[probe] waited: ' + JSON.stringify(waited).slice(0, 300));
    // (a site that already downloaded by itself needs no second press: the first answer has the file)
    const got = auto !== '' ? press : await run('click_on_page', { text: process.env['EYA_LIVE_DOWNLOAD'] ?? 'Download compressed PDF' });
    const saved = String((got.data as { path?: unknown } | undefined)?.path ?? '');
    console.log(`[probe] DOWNLOAD ok=${got.ok} path=${saved} bytes=${saved !== '' ? statSync(saved).size : 'none'} (the original was ${statSync(original).size} bytes)`);
    expect(got.ok, JSON.stringify(got).slice(0, 600)).toBe(true);
    expect(saved).not.toBe('');
  }, 240_000);
});
