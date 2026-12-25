import { basename } from 'node:path';
import { stat } from 'node:fs/promises';
import { open } from 'node:fs/promises';
import type { BrowserAutomationService, BrowserFileAttach } from '@main/browser/BrowserAutomationService';
import { BrowserUnavailableError } from '@main/browser/errors';
import { isBlockingChallenge } from '@main/browser/challenges';
import type { PageSnapshot } from '@main/browser/pageSnapshot';
import type { KnownFolders } from '@main/security/pathPolicy';
import { checkReadablePath, isExecutablePath } from '@main/security/pathPolicy';
import type { Tool, ToolArgs, ToolResult } from '../types';
import { applyChallenge, currentPageData, failure, unavailable } from './browserTools';
import { mimeFor } from './chatTools';

/**
 * The two steps a person does on a "make my file smaller / convert it / resize it" website that the other browser tools could not:
 *
 *  - `upload_file_to_page`: put a file from this PC into the page's own upload box (the box itself, not the Windows window that "Choose file" would open,
 *    which only a person can use). Chat apps have their own, asking tool (attach_file); this one is for ordinary websites.
 *  - `wait_on_page`: wait, a few seconds at a time, until the page shows something ("Download") or stops showing something ("Processing"), because such
 *    sites work in the background after the file is in.
 *
 * Everything else (finding the site, pressing Compress, pressing Download, the browser saving the file and Eya checking it is on disk, moving it to the
 * Desktop) is done by the tools that already exist.
 */

const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
const POLL_MS = 700;
const DEFAULT_WAIT_SECONDS = 30;
const MAX_WAIT_SECONDS = 90;

export interface WebFileToolDeps {
  readonly service: BrowserAutomationService & Partial<BrowserFileAttach>;
  readonly folders: KnownFolders;
  /** Said to the person while it happens ("Uploading …"). Optional. */
  readonly notify?: (text: string) => void;
  readonly files?: UploadFiles;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => number;
}

export interface UploadFiles {
  stat(path: string): Promise<{ readonly isFile: boolean; readonly isDirectory: boolean; readonly size: number } | null>;
  read(path: string, offset: number, length: number): Promise<Buffer>;
}

const realFiles: UploadFiles = {
  async stat(path) {
    try {
      const s = await stat(path);
      return { isFile: s.isFile(), isDirectory: s.isDirectory(), size: s.size };
    } catch {
      return null;
    }
  },
  async read(path, offset, length) {
    const handle = await open(path, 'r');
    try {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, offset);
      return buffer.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  },
};

function stringArg(args: ToolArgs, key: string): string | undefined {
  const value = args[key];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

/** Everything the page shows that a person could be waiting for, in one lowercase string. */
function pageWords(s: PageSnapshot): string {
  return [s.title, ...s.headings, ...s.buttons, ...s.links, ...(s.navigation ?? []), ...s.dialogs, ...s.inputs, s.visibleText ?? ''].join(' \n ').toLowerCase();
}

function kb(bytes: number): string {
  return bytes < 1024 ? `${bytes} bytes` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB` : `${(bytes / 1048576).toFixed(1)} MB`;
}

export function createWebFileTools(deps: WebFileToolDeps): Tool[] {
  const { service, folders } = deps;
  const files = deps.files ?? realFiles;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = deps.now ?? Date.now;

  const uploadFile: Tool = {
    schema: {
      name: 'upload_file_to_page',
      status: 'Uploading the file…',
      description:
        'Put a file from this PC into the upload box of the website that is open in the browser (a PDF into a "compress PDF" site, a photo into a "resize image" site, a document into a converter), ' +
        'the way a person would after pressing "Choose file" — without the Windows window, which only a person can use: NEVER click the site\'s "Select / Choose / Upload file" button yourself, call this instead. ' +
        'The user asking you to work on that file with that site is their go-ahead for this upload; use only the file they named (find it with find_file first) and never another one. ' +
        'It reads the page afterwards: most sites then show a button such as Compress / Convert / Start / Upload — press it with click_on_page, then wait_on_page until "Download" shows. ' +
        'Not for chat apps (use attach_file there). Refuses programs and scripts and protected files.',
      args: {
        path: { type: 'string', required: true, description: 'The full path of the file on this PC (from find_file or the user).' },
      },
    },
    async execute(args): Promise<ToolResult> {
      const raw = stringArg(args, 'path');
      if (raw === undefined) return { ok: false, summary: 'no file', error: 'The path of the file to upload is required (find it with find_file first).' };
      const checked = checkReadablePath(raw, folders);
      if (!checked.ok) return { ok: false, summary: 'not allowed', error: `I won't upload that: ${checked.reason}.` };
      const path = checked.path;
      const name = basename(path);
      if (isExecutablePath(path)) return { ok: false, summary: 'not allowed', error: `"${name}" is a program or script, which I don't upload to websites.` };
      const info = await files.stat(path);
      if (info === null) return { ok: false, summary: 'file not found', error: `There is no file at that path ("${name}"). Find it with find_file.` };
      if (info.isDirectory) return { ok: false, summary: 'that is a folder', error: `"${name}" is a folder. A website takes a file: zip_folder it first, or pick a file inside it.` };
      if (!info.isFile || info.size <= 0) return { ok: false, summary: 'empty file', error: `"${name}" is empty, so there is nothing to upload.` };
      if (info.size > MAX_UPLOAD_BYTES) return { ok: false, summary: 'too big', error: `"${name}" is ${Math.round(info.size / 1048576)} MB; I upload at most about 100 MB this way.` };

      const attacher = service as Partial<BrowserFileAttach>;
      if (typeof attacher.attachFile !== 'function') {
        return { ok: false, summary: 'not available', error: "Uploading a file needs Eya Browser or the user's own browser with the Eya extension." };
      }
      try {
        const before = await service.inspectPage();
        const host = hostOf(before.url);
        deps.notify?.(`Uploading “${name}” (${kb(info.size)}) to ${host}…`);
        const result = await attacher.attachFile({ name, mime: mimeFor(name), size: info.size, read: (o, l) => files.read(path, o, l), prefer: 'auto' });
        if (!result.ok) {
          const base = { page: before.url, file: name };
          if (result.reason === 'no_file_input') {
            return {
              ok: false,
              summary: 'no upload box',
              error:
                `${host} shows no upload box right now. Look at the page (inspect_page) for its own upload area; if the box only appears after pressing a button such as "Compress PDF" or "Upload" ` +
                'in the page itself, press that, then call upload_file_to_page again. Do NOT press "Choose file" or "Select file": that opens a Windows window only the user can use. ' +
                'If this site has no usable upload box, try another site for the same job.',
              data: { ...base, ...(result.snapshot !== undefined ? { currentPage: result.snapshot.title } : {}) },
            };
          }
          if (result.reason === 'type_not_accepted') {
            return { ok: false, summary: 'file type not accepted', error: `${host}'s upload box does not take this kind of file ("${name}"). ${result.message} Look for the right tool on the site, or try another site.`, data: base };
          }
          return { ok: false, summary: 'upload failed', error: result.message, data: base };
        }
        return {
          ok: true,
          summary: `uploaded ${name} to ${host}`,
          data: currentPageData('upload', name, { stateChanged: true, navigated: false }, result.snapshot, {
            file: name,
            sizeBytes: info.size,
            next: 'The file is in the page. Press the page\'s own button for the job (Compress, Convert, Start…) with click_on_page; if a target size or quality is asked for, set it first. Then wait_on_page for "Download".',
          }),
        };
      } catch (err) {
        return failure('upload failed', 'I could not upload the file', err);
      }
    },
  };

  const waitOnPage: Tool = {
    schema: {
      name: 'wait_on_page',
      status: 'Waiting for the page…',
      description:
        'Wait, up to about a minute, until the open page SHOWS some text (`text`, for example "Download") or STOPS showing some (`gone`, for example "Processing"), then return the page as it is. ' +
        'Use it after pressing Compress / Convert / Start / Upload on a site that works in the background, instead of reading the page again and again. ' +
        'If the time runs out it says so and shows the page (the site may have failed: read it before trying again). A CAPTCHA or a sign-in wall stops it and goes to the user; never try to get past one.',
      args: {
        text: { type: 'string', description: 'Wait until the page shows this word or phrase (a button, a link or any text). Optional.' },
        gone: { type: 'string', description: 'Wait until the page no longer shows this word or phrase. Optional.' },
        seconds: { type: 'number', description: `The longest to wait (default ${DEFAULT_WAIT_SECONDS}, at most ${MAX_WAIT_SECONDS}).` },
      },
    },
    async execute(args): Promise<ToolResult> {
      const text = stringArg(args, 'text')?.toLowerCase();
      const gone = stringArg(args, 'gone')?.toLowerCase();
      if (text === undefined && gone === undefined) return { ok: false, summary: 'nothing to wait for', error: 'Say what to wait for: `text` to appear, or `gone` to disappear.' };
      const raw = typeof args['seconds'] === 'number' && Number.isFinite(args['seconds']) && args['seconds'] > 0 ? args['seconds'] : DEFAULT_WAIT_SECONDS;
      const limitMs = Math.min(MAX_WAIT_SECONDS, raw) * 1000;
      const started = now();
      try {
        for (;;) {
          const page = await service.inspectPage();
          if (page.challenge !== undefined && isBlockingChallenge(page.challenge.kind)) {
            return applyChallenge({ ok: true, summary: 'the page needs the user', data: currentPageData('wait', null, { stateChanged: true, navigated: false }, page) }, page);
          }
          const words = pageWords(page);
          const showing = text === undefined || words.includes(text);
          const stillThere = gone !== undefined && words.includes(gone);
          if (showing && !stillThere) {
            return {
              ok: true,
              summary: text !== undefined ? `the page now shows "${stringArg(args, 'text')}"` : `"${stringArg(args, 'gone')}" is gone`,
              data: currentPageData('wait', null, { stateChanged: true, navigated: false }, page, { waitedMs: now() - started }),
            };
          }
          if (now() - started >= limitMs) {
            return {
              ok: true,
              summary: 'still waiting',
              data: currentPageData('wait', null, { stateChanged: false, navigated: false }, page, {
                timedOut: true,
                waitedMs: now() - started,
                note: 'The page did not change in that time. Read it: it may show an error, ask for something, or the site may be stuck. Do not claim it worked; try again once, or use another site.',
              }),
            };
          }
          await sleep(POLL_MS);
        }
      } catch (err) {
        if (err instanceof BrowserUnavailableError) return unavailable(err);
        return failure('could not wait', 'I could not watch the page', err);
      }
    },
  };

  return [uploadFile, waitOnPage];
}
