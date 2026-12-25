import { describe, it, expect } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AttachFileRequest, AttachFileResult, BrowserAutomationService } from '../src/main/browser/BrowserAutomationService';
import { BrowserUnavailableError } from '../src/main/browser/errors';
import type { PageSnapshot } from '../src/main/browser/pageSnapshot';
import { groupOfTool, parseGroups, routeGroups, routeTopics, selectTools } from '../src/main/agent/toolGroups';
import { systemPrompt, liveSystemPrompt } from '../src/main/agent/prompts';
import type { KnownFolders } from '../src/main/security/pathPolicy';
import { createWebFileTools } from '../src/main/tools/impl/webFileTools';
import type { UploadFiles } from '../src/main/tools/impl/webFileTools';
import { TOOL_AREAS } from '../src/main/privacy/accessStore';
import type { ToolResult } from '../src/main/tools/types';

const page = (over: Partial<PageSnapshot> = {}): PageSnapshot => ({
  url: 'https://www.tools.example/compress-pdf',
  title: 'Compress PDF',
  headings: ['Compress PDF'],
  links: [],
  buttons: ['Select PDF file'],
  inputs: [],
  dialogs: [],
  truncated: false,
  ...over,
});

/** A fake browser: a queue of pages for inspectPage and a recorder for attachFile. */
function fakeBrowser(pages: PageSnapshot[], attach?: (req: AttachFileRequest) => AttachFileResult | Promise<AttachFileResult>) {
  const seen: AttachFileRequest[] = [];
  let looked = 0;
  const service = {
    async inspectPage(): Promise<PageSnapshot> {
      const next = pages[Math.min(looked, pages.length - 1)] as PageSnapshot;
      looked += 1;
      return next;
    },
    ...(attach !== undefined
      ? {
          async attachFile(req: AttachFileRequest): Promise<AttachFileResult> {
            seen.push(req);
            return attach(req);
          },
        }
      : {}),
  } as unknown as BrowserAutomationService;
  return { service, seen, looks: () => looked };
}

describe('upload_file_to_page and wait_on_page', () => {
  const home = mkdtempSync(join(tmpdir(), 'eya-webfile-'));
  mkdirSync(join(home, 'Desktop'));
  const folders: KnownFolders = { home, desktop: join(home, 'Desktop'), documents: home, downloads: home, pictures: home, videos: home, music: home, temp: home };
  const pdf = join(home, 'Desktop', 'Ikigai.pdf');
  writeFileSync(pdf, Buffer.from('%PDF-1.4 hello world'));
  const exe = join(home, 'Desktop', 'setup.exe');
  writeFileSync(exe, 'MZ');
  const empty = join(home, 'Desktop', 'empty.pdf');
  writeFileSync(empty, '');

  const tools = (b: ReturnType<typeof fakeBrowser>, extra: { notify?: (t: string) => void; now?: () => number; sleep?: (ms: number) => Promise<void> } = {}) => {
    const list = createWebFileTools({ service: b.service as never, folders, ...extra });
    const get = (name: string) => list.find((t) => t.schema.name === name) as NonNullable<(typeof list)[number]>;
    return { upload: get('upload_file_to_page'), wait: get('wait_on_page') };
  };
  const done = (snapshot: PageSnapshot = page({ buttons: ['Compress PDF'] })): AttachFileResult => ({ ok: true, snapshot });

  describe('upload_file_to_page', () => {
    it('hands the file to the page box with its name, type and size, and reads the file in the parts the browser asks for', async () => {
      const said: string[] = [];
      const b = fakeBrowser([page()], async (req) => {
        expect(await req.read(0, 4)).toEqual(Buffer.from('%PDF'));
        expect(await req.read(5, 3)).toEqual(Buffer.from('1.4'));
        return done();
      });
      const r = await tools(b, { notify: (t) => said.push(t) }).upload.execute({ path: pdf });
      expect(r.ok, JSON.stringify(r)).toBe(true);
      expect(b.seen).toHaveLength(1);
      expect(b.seen[0]).toMatchObject({ name: 'Ikigai.pdf', mime: 'application/pdf', size: 20 });
      expect(r.summary).toBe('uploaded Ikigai.pdf to tools.example');
      expect((r.data?.['currentPage'] as { buttons: string[] }).buttons).toEqual(['Compress PDF']); // the page AFTER the file went in
      expect(String(r.data?.['next'])).toContain('wait_on_page');
      expect(said).toEqual(['Uploading “Ikigai.pdf” (20 bytes) to tools.example…']);
    });

    it('says plainly when the page has no upload box, and tells the model never to press Choose file', async () => {
      const b = fakeBrowser([page()], () => ({ ok: false, reason: 'no_file_input', message: 'none' }));
      const r = await tools(b).upload.execute({ path: pdf });
      expect(r).toMatchObject({ ok: false, summary: 'no upload box' });
      expect(r.error).toContain('Windows window only the user can use');
      expect(r.error).toContain('another site');
    });

    it('says when the box does not take this kind of file', async () => {
      const b = fakeBrowser([page()], () => ({ ok: false, reason: 'type_not_accepted', message: 'It takes .jpg only.' }));
      const r = await tools(b).upload.execute({ path: pdf });
      expect(r).toMatchObject({ ok: false, summary: 'file type not accepted' });
      expect(r.error).toContain('It takes .jpg only.');
    });

    it('reports a failed transfer with the browser\'s own message', async () => {
      const b = fakeBrowser([page()], () => ({ ok: false, reason: 'failed', message: 'The page stopped taking the file part-way.' }));
      const r = await tools(b).upload.execute({ path: pdf });
      expect(r).toMatchObject({ ok: false, summary: 'upload failed', error: 'The page stopped taking the file part-way.' });
    });

    it('refuses a program, an empty file, a folder, a missing file and a protected path — and never touches the browser', async () => {
      const b = fakeBrowser([page()], () => done());
      const t = tools(b).upload;
      expect(await t.execute({ path: exe })).toMatchObject({ ok: false, summary: 'not allowed' });
      expect(await t.execute({ path: empty })).toMatchObject({ ok: false, summary: 'empty file' });
      expect(await t.execute({ path: join(home, 'Desktop') })).toMatchObject({ ok: false, summary: 'that is a folder' });
      expect(await t.execute({ path: join(home, 'Desktop', 'nope.pdf') })).toMatchObject({ ok: false, summary: 'file not found' });
      expect(await t.execute({ path: join(home, '.ssh', 'id_rsa') })).toMatchObject({ ok: false });
      expect(await t.execute({})).toMatchObject({ ok: false, summary: 'no file' });
      expect(b.seen).toHaveLength(0);
      expect(b.looks()).toBe(0);
    });

    it('refuses a file that is too big without reading it', async () => {
      const files: UploadFiles = { stat: async () => ({ isFile: true, isDirectory: false, size: 200 * 1024 * 1024 }), read: async () => Buffer.alloc(0) };
      const b = fakeBrowser([page()], () => done());
      const list = createWebFileTools({ service: b.service as never, folders, files });
      const r = await (list[0] as NonNullable<(typeof list)[number]>).execute({ path: pdf });
      expect(r).toMatchObject({ ok: false, summary: 'too big' });
      expect(b.seen).toHaveLength(0);
    });

    it('says so when this browser cannot take a file at all', async () => {
      const b = fakeBrowser([page()]);
      expect(await tools(b).upload.execute({ path: pdf })).toMatchObject({ ok: false, summary: 'not available' });
    });

    it('a browser that is not connected is reported as that, not as a failed upload', async () => {
      const service = {
        inspectPage: async () => {
          throw new BrowserUnavailableError('The browser is not connected.', { why: 'not_connected' });
        },
        attachFile: async () => done(),
      } as unknown as BrowserAutomationService;
      const list = createWebFileTools({ service: service as never, folders });
      const r = await (list[0] as NonNullable<(typeof list)[number]>).execute({ path: pdf });
      expect(r).toMatchObject({ ok: false, summary: 'browser not connected' });
    });
  });

  describe('wait_on_page', () => {
    const clock = () => {
      let t = 0;
      return { now: () => t, sleep: async (ms: number) => void (t += ms) };
    };

    it('returns as soon as the page shows the text (and says how long it took), polling in between', async () => {
      const b = fakeBrowser([page({ visibleText: 'Processing…' }), page({ visibleText: 'Processing…' }), page({ buttons: ['Download compressed PDF'] })]);
      const c = clock();
      const r = await tools(b, c).wait.execute({ text: 'download compressed' });
      expect(r.ok).toBe(true);
      expect(r.summary).toBe('the page now shows "download compressed"');
      expect(b.looks()).toBe(3);
      expect(r.data?.['waitedMs']).toBe(1400);
    });

    it('waits for text to go away', async () => {
      const b = fakeBrowser([page({ visibleText: 'Processing…' }), page({ visibleText: 'All done' })]);
      const r = await tools(b, clock()).wait.execute({ gone: 'processing' });
      expect(r.summary).toBe('"processing" is gone');
      expect(b.looks()).toBe(2);
    });

    it('on both: shows the text AND the other is gone', async () => {
      const b = fakeBrowser([page({ buttons: ['Download'], visibleText: 'Processing…' }), page({ buttons: ['Download'], visibleText: 'Ready' })]);
      const r = await tools(b, clock()).wait.execute({ text: 'download', gone: 'processing' });
      expect(r.ok).toBe(true);
      expect(b.looks()).toBe(2);
    });

    it('times out honestly: ok, but "still waiting", timedOut, and a note that it must not be called done', async () => {
      const b = fakeBrowser([page({ visibleText: 'Processing…' })]);
      const c = clock();
      const r = await tools(b, c).wait.execute({ text: 'download', seconds: 5 });
      expect(r).toMatchObject({ ok: true, summary: 'still waiting' });
      expect(r.data?.['timedOut']).toBe(true);
      expect(String(r.data?.['note'])).toContain('Do not claim it worked');
      expect(c.now()).toBeGreaterThanOrEqual(5000);
      expect(c.now()).toBeLessThan(6000);
    });

    it('never waits longer than 90 seconds, whatever it is asked', async () => {
      const b = fakeBrowser([page()]);
      const c = clock();
      await tools(b, c).wait.execute({ text: 'never', seconds: 9999 });
      expect(c.now()).toBeGreaterThanOrEqual(90_000);
      expect(c.now()).toBeLessThan(91_000);
    });

    it('stops for a CAPTCHA and hands it to the user, instead of waiting it out', async () => {
      const b = fakeBrowser([page({ challenge: { kind: 'captcha', hint: 'I am not a robot' } })]);
      const c = clock();
      const r = await tools(b, c).wait.execute({ text: 'download', seconds: 60 });
      expect(r.ok).toBe(false);
      expect(r.data?.['needsUser']).toBe(true);
      expect(c.now()).toBe(0);
    });

    it('wants something to wait for', async () => {
      const r = await tools(fakeBrowser([page()])).wait.execute({});
      expect(r).toMatchObject({ ok: false, summary: 'nothing to wait for' });
    });
  });

  it('the files of this suite are cleaned up', () => {
    rmSync(home, { recursive: true, force: true });
    expect(true).toBe(true);
  });
});

describe('a file job on a website is routed and explained', () => {
  it('belongs to the browser group, and is switched on by the words of such a request', () => {
    expect(groupOfTool('upload_file_to_page')).toBe('browser');
    expect(groupOfTool('wait_on_page')).toBe('browser');
    for (const said of [
      'I want this pdf in 10 kb',
      'resize that photo to under 200 kb',
      'compress the ikigai pdf to 10kb and save it on the desktop',
      'Take that PDF, go to the file quick website, resize that in 10 KBs and download it',
      'convert the pdf to word',
      'make this image 2 mb smaller',
      'reduce the file to 100 KB',
    ]) {
      expect(routeGroups(said).has('browser'), said).toBe(true);
    }
  });

  it('does not switch the browser on for talk that is not about a file job', () => {
    for (const said of ['what is the size of my downloads folder', 'open notepad', 'make the font bigger', 'zip this folder']) {
      expect(routeGroups(said).has('browser'), said).toBe(false);
    }
  });

  it('the guidance and the two tools ride only with a request about such a job (so every other website request stays as small as before)', () => {
    const job = 'make the ikigai pdf 10 kb on a website and save it on the desktop';
    const other = 'open the northland high court website and check the cause list';
    expect(routeTopics(job).has('filejob')).toBe(true);
    expect(routeTopics('upload this photo to that site').has('filejob')).toBe(true);
    expect(routeTopics(other).has('filejob')).toBe(false);
    const withIt = systemPrompt(new Date('2026-12-22T10:00:00Z'), routeGroups(job), routeTopics(job));
    const without = systemPrompt(new Date('2026-12-22T10:00:00Z'), routeGroups(other), routeTopics(other));
    expect(withIt).toContain('upload_file_to_page');
    expect(withIt).toContain('start the download by themselves'); // (iLovePDF does: the click on its job button already brings the file)
    expect(without).not.toContain('Never click the page\'s "Choose file"');
    expect(without).toContain('filejob = making a file smaller or converting it on a website'); // one line says it can be switched on
    const all = [{ name: 'upload_file_to_page' }, { name: 'wait_on_page' }, { name: 'click_on_page' }];
    const names = (topics: ReadonlySet<'filejob'>) => selectTools(all, routeGroups(job), topics as never).map((t) => t.name);
    expect(names(new Set(['filejob']))).toEqual(['upload_file_to_page', 'wait_on_page', 'click_on_page']);
    expect(names(new Set())).toEqual(['click_on_page']);
  });

  it('load_tools can switch the topic on by name, and "upload", "compress", "resize" and "convert" mean it too', () => {
    for (const word of ['filejob', 'upload', 'compress', 'resize', 'convert']) {
      expect(parseGroups(word).topics.has('filejob'), word).toBe(true);
    }
    expect(parseGroups('files').topics.has('filejob')).toBe(false); // (the files group is its own thing)
    expect(parseGroups('files').groups.has('files')).toBe(true);
  });

  it('uploading needs the person\'s files permission (it reads their file) and waiting only the web one', () => {
    expect(TOOL_AREAS['upload_file_to_page']).toBe('files');
    expect(TOOL_AREAS['wait_on_page']).toBe('web');
  });

  it('the model is told how to do the whole job (steps, honest size check, no Choose file, no sign-up), and the voice model never to refuse it', () => {
    const text = systemPrompt(new Date('2026-12-22T10:00:00Z'));
    expect(text).toContain('upload_file_to_page');
    expect(text).toContain('wait_on_page');
    expect(text).toContain('never say the target was reached when it was not'.replace('never', 'Never'));
    expect(text).toContain('Never click the page\'s "Choose file"');
    expect(text).toContain('never sign up, never pay');
    const live = liveSystemPrompt(new Date('2026-12-22T10:00:00Z'));
    expect(live).toContain('Never say you cannot upload a file or use a website');
    expect(text).not.toContain('Never say you cannot upload a file or use a website'); // (that line is the voice model\'s own)
  });
});
