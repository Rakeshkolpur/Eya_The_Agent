import { sensitiveActionReason } from '@main/browser/sensitiveActions';
import { permissionRequest } from '@main/permissions/PermissionManager';
import type { CommunicationApp, CommunicationPolicy } from '@main/privacy/communicationAccess';
import type { ElementInfo, Hands, HandsResult, Point } from '@main/screen/inputDriver';
import type { ScreenCapture } from '@main/screen/screenCapture';
import { ScreenCaptureError } from '@main/screen/screenCapture';
import { appLabel, matchWindows } from '@main/windowsApi/windowMatch';
import type { WindowControl, WindowInfo } from '@main/windowsApi/windowControl';
import type { Tool, ToolArgs, ToolResult } from '../types';
import { scrubSecrets } from './screenTools';
import type { VisionBrain } from './screenTools';

/**
 * Eya works the computer the way a person does: one cursor that she can be seen moving, to the Start button, to a button in a window, to a field, then
 * the keys. Three tools:
 *
 *   open_application  (it replaces the plain launcher, which stays as its fallback) open an application through the Start menu (cursor to Start, type its name, Enter) and check that its window really came up;
 *   desktop_mouse  glide the cursor to a place (given as pixels, or described in words and found on a picture of the screen) and click, double click, right click, drag or scroll;
 *   desktop_keys   type text or press keys (Enter, Ctrl+L, Alt+Tab …) in whatever has the keyboard.
 *
 * What stays true however it is asked: Eya's own windows are never clicked or typed into; a chat app is touched only while the person has switched it on, and
 * whatever would go out to somebody (Enter in a message box, Send, a call, Forward, Share) comes back as "needs confirmation" (the screen agent answers that
 * itself when the person's own request was to send or call); text never goes into a password field, a card number is never typed, and a terminal or the Run box is not typed into
 * (run_windows_command has the safety checks for commands); a click on something that sends, buys, deletes or installs asks first; and the person can
 * take over at any moment — a move of the real mouse, or Esc, stops her.
 */

export interface DesktopToolDeps {
  readonly hands: Hands;
  readonly control: WindowControl;
  readonly policy: CommunicationPolicy;
  readonly ownPids: () => readonly number[];
  readonly screen?: ScreenCapture;
  readonly brain?: VisionBrain;
  readonly prepareImage?: (png: Buffer) => { readonly bytes: Buffer; readonly mime: 'image/jpeg' | 'image/png' };
  /** The name the Start menu knows an installed application by ("chrome" → "Google Chrome"); null when it is not installed. */
  readonly appLookup: (name: string) => Promise<string | null>;
  /** What to do when the Start menu way did not work (the ordinary open_application). */
  readonly openFallback?: (name: string) => Promise<ToolResult>;
  /** Windows 11 keeps its Start button in the middle of the task bar: there the Windows key is pressed instead. */
  readonly startByKeyOnly?: boolean;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => number;
}

const fail = (summary: string, error: string, data?: Record<string, unknown>): ToolResult => ({ ok: false, summary, error, ...(data !== undefined ? { data } : {}) });
const stringArg = (args: ToolArgs, key: string): string | undefined => {
  const v = args[key];
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined;
};
const numberArg = (args: ToolArgs, key: string): number | undefined => {
  const v = args[key];
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
};

/** Programs where typed text is run as a command: not for typing into (run_windows_command has the safety checks). */
const SHELLS = new Set(['cmd', 'powershell', 'powershell_ise', 'pwsh', 'windowsterminal', 'wt', 'conhost', 'openconsole', 'regedit', 'wsl', 'bash', 'mintty']);
const BLOCKED_COMBOS = [/^ctrl\+alt\+(del|delete)$/, /^ctrl\+shift\+esc$/, /^win\+r$/, /^win\+x$/, /^win\+l$/];

/** On the desktop there is no page to read: the control's own words (or what was asked for, trimmed to the control's name) say if a click sends, buys, deletes or installs. */
const DESKTOP_SENSITIVE = /^(install|uninstall|format|factory reset|reset this pc|run anyway|shut ?down|restart now|sign out|log out)\b/;
const plainName = (words: string): string =>
  words
    .toLowerCase()
    .replace(/\b(the|a|an|that|this|my|button|link|icon|option|please)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

// In a chat app a send hides behind more than the one word "Send".
const CHAT_SENDS = /^(send\b.{0,30}|forward|share|share now)$/;
/** An icon that reports its own file name instead of a word ("wds-ic-send-filled"). */
const SEND_ICON = /(?:^|[-_])send(?:[-_]|$)/i;
/** Fields where Enter goes somewhere and sends nothing: a search box, the file window's "File name", the address bar. */
const NOT_A_MESSAGE = /search|\bfind\b|file name|address|\burl\b/i;
/** What she says she is clicking when it is a place to type or look, not a button. */
const A_PLACE = /box|field|search|input|caption|chat list|message area/i;
/** How long typed words count as still waiting to be sent. */
const DRAFT_MS = 5 * 60_000;

export function clickReason(words: string): string | null {
  const name = plainName(words);
  const common = sensitiveActionReason(name, 'button');
  if (common !== null) return common;
  return DESKTOP_SENSITIVE.test(name) ? 'installing, removing or changing something on the PC' : null;
}

/** A run of digits that passes the card-number checksum: never typed. */
export function looksLikeCardNumber(text: string): boolean {
  return scrubSecrets(text) !== text;
}

const interrupted = (): ToolResult =>
  fail('you took over', 'The person pressed Esc while I was working, so I stopped at once. Do not carry on by yourself: say what you were doing and ask whether to continue.', { interrupted: true });

function handsFailure(r: Extract<HandsResult, { ok: false }>): ToolResult {
  if (r.why === 'interrupted') return interrupted();
  if (r.why === 'not_available') return fail('hands not ready', 'The mouse and keyboard helper is not running (it could not start on this PC). Say so plainly; do not retry more than once.');
  return fail('could not do it', `The mouse and keyboard could not do that: ${r.detail}`);
}

export function createDesktopTools(deps: DesktopToolDeps): Tool[] {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = deps.now ?? Date.now;
  const hands = deps.hands;
  let seen: { at: number; windows: readonly WindowInfo[] } | null = null;

  /** The open windows, a few seconds old at most (listing them takes a moment, and a click and a key press follow each other fast). */
  async function windows(fresh = false): Promise<readonly WindowInfo[]> {
    if (!fresh && seen !== null && now() - seen.at < 4000) return seen.windows;
    const list = await deps.control.list();
    seen = { at: now(), windows: list };
    return list;
  }

  /** Words typed into a chat and not sent yet: the next button without a name could be the one that sends them. */
  let draft: { readonly app: string; readonly at: number } | null = null;

  /** What stops a click or a key press in the window that has it (Eya's own, a switched-off chat app, a shell); else the chat app it lands in, if it is one. */
  async function refuseWindow(handle: number, pid: number, forKeys: boolean): Promise<{ readonly refused: ToolResult } | { readonly chat: CommunicationApp | null }> {
    if (pid !== 0 && new Set(deps.ownPids()).has(pid)) return { refused: fail('not allowed', "That is Eya's own window; she does not click or type in it.") };
    if (pid === 0 && handle === 0) return { chat: null };
    const list = await windows();
    const win = list.find((w) => (handle !== 0 && w.handle === handle) || (pid !== 0 && w.pid === pid));
    if (win === undefined) return { chat: null };
    const chat = deps.policy.appForWindow(win);
    if (chat !== null && !deps.policy.allowed(chat)) {
      return { refused: fail('a chat app', `${chat.name} is switched off, so Eya does not click or type in it. Tell the person they can turn it on with the Chats switch in Eya's panel; you cannot.`, { chatApp: chat.name }) };
    }
    if (forKeys && SHELLS.has(win.process.toLowerCase())) {
      return { refused: fail('not allowed', `That is ${appLabel(win)}, where typed text runs as a command. Use run_windows_command for a command (it has the safety checks), not the keyboard.`) };
    }
    return { chat };
  }

  /** Why this click in a chat app would send something, beyond what the control's own words already say. */
  function chatClickReason(chat: CommunicationApp, over: ElementInfo, target: string | undefined): string | null {
    if (SEND_ICON.test(over.name.trim()) || [over.name, target ?? ''].some((words) => CHAT_SENDS.test(plainName(words)))) return 'sending or sharing something';
    const waiting = draft !== null && draft.app === chat.id && now() - draft.at < DRAFT_MS;
    if (waiting && over.name.trim() === '' && over.type !== 'Document' && !A_PLACE.test(target ?? '')) return 'sending what was just typed';
    return null;
  }

  // ------------------------------------------------------------------------------------------------ finding a thing on the screen
  async function locate(what: string): Promise<{ readonly point: Point; readonly seen: string } | { readonly fail: ToolResult }> {
    if (deps.screen === undefined || deps.brain === undefined) {
      return { fail: fail('cannot look', 'Finding something by its description needs the screen capture and the Gemini key, and one of them is missing. Use screen_elements for a window\'s controls, or give x and y.') };
    }
    const size = await hands.screenSize();
    try {
      const shot = await deps.screen.screen();
      if (size !== null && (Math.abs(size.width - shot.width) > 3 || Math.abs(size.height - shot.height) > 3)) {
        return { fail: fail('cannot point here', `The picture of the screen (${shot.width}x${shot.height}) is not the main screen (${size.width}x${size.height}), so a point on it would land in the wrong place. Give x and y, or use screen_elements.`) };
      }
      const image = deps.prepareImage !== undefined ? deps.prepareImage(shot.bytes) : { bytes: shot.bytes, mime: 'image/png' as const };
      const prompt =
        `This is a picture of a Windows user's whole screen. Find: "${what}".\n` +
        'Answer with ONLY one line of JSON and nothing else. If it is on the screen: {"found":true,"point":[y,x],"label":"what is there, in a few words"} where point is the CENTRE of that thing as [y, x] on a 0 to 1000 grid ' +
        '(0,0 is the top left corner of the picture, 1000,1000 the bottom right). If it is not there: {"found":false,"why":"what is on the screen instead, briefly"}. ' +
        'Pick the one the user most likely means; never point at a password or card-number field.';
      const text = await deps.brain.analyzeFile(image.bytes.toString('base64'), image.mime, prompt);
      const json = /\{[\s\S]*\}/.exec(text)?.[0];
      let parsed: { found?: unknown; point?: unknown; label?: unknown; why?: unknown } = {};
      try {
        parsed = json === undefined ? {} : (JSON.parse(json) as typeof parsed);
      } catch {
        parsed = {};
      }
      const p = parsed.point;
      if (parsed.found !== true || !Array.isArray(p) || p.length !== 2 || !p.every((n) => typeof n === 'number' && Number.isFinite(n))) {
        const why = typeof parsed.why === 'string' ? parsed.why.slice(0, 200) : 'it could not be made out';
        return { fail: fail('not on the screen', `I could not find "${what}" on the screen (${why}). Look at the screen (describe_screen), scroll or open the right window, then try again.`) };
      }
      const [py, px] = p as [number, number];
      const clamp = (n: number): number => Math.max(0, Math.min(1000, n));
      return {
        point: { x: Math.round((clamp(px) / 1000) * shot.width), y: Math.round((clamp(py) / 1000) * shot.height) },
        seen: typeof parsed.label === 'string' ? parsed.label.slice(0, 80) : what,
      };
    } catch (err) {
      if (err instanceof ScreenCaptureError) return { fail: fail('could not look', err.message) };
      return { fail: fail('could not look', `I could not look at the screen: ${err instanceof Error ? err.message : String(err)}`) };
    }
  }

  // ------------------------------------------------------------------------------------------------------------------ desktop_mouse
  const desktopMouse: Tool = {
    schema: {
      name: 'desktop_mouse',
      status: 'Moving the mouse…',
      description:
        'Move Eya’s independent pointer to a visible Windows control. Supported actions include click, move, scrolling and title bar dragging. Use the browser tools for web pages. Inspect again after acting. A sensitive action requires explicit confirmation.',
      args: {
        action: { type: 'string', enum: ['click', 'double_click', 'right_click', 'move', 'drag', 'scroll'], description: 'What to do. Default click.' },
        target: { type: 'string', description: 'What to point at, in words (found on the screen). Use this or x and y.' },
        x: { type: 'number', description: 'Screen pixels from the left.' },
        y: { type: 'number', description: 'Screen pixels from the top.' },
        toX: { type: 'number', description: 'drag: where to let go (pixels from the left).' },
        toY: { type: 'number', description: 'drag: where to let go (pixels from the top).' },
        amount: { type: 'number', description: 'scroll: wheel notches (default 3), positive = down.' },
        confirm: { type: 'boolean', description: 'true ONLY after the user clearly agreed to this exact click when asked.' },
      },
    },
    async execute(args): Promise<ToolResult> {
      const action = ((): string => {
        const a = stringArg(args, 'action');
        return a !== undefined && ['click', 'double_click', 'right_click', 'move', 'drag', 'scroll'].includes(a) ? a : 'click';
      })();
      const target = stringArg(args, 'target');
      let x = numberArg(args, 'x');
      let y = numberArg(args, 'y');
      let seenAs: string | undefined;
      try {
        if ((x === undefined || y === undefined) && target === undefined) return fail('where?', 'Say where: x and y in screen pixels, or target = what to point at, in words.');
        if (x === undefined || y === undefined) {
          const found = await locate(target as string);
          if ('fail' in found) return found.fail;
          x = found.point.x;
          y = found.point.y;
          seenAs = found.seen;
        }
        const size = await hands.screenSize();
        if (size !== null && (x < 0 || y < 0 || x >= size.width || y >= size.height)) {
          return fail('off the screen', `That point (${Math.round(x)}, ${Math.round(y)}) is outside the screen (${size.width}x${size.height}).`);
        }

        // What is there: Eya's own window, a chat app, a control that sends or buys or deletes.
        const over: ElementInfo | null = action === 'move' ? null : await hands.under(x, y);
        let sent = false;
        if (over !== null) {
          const at = await refuseWindow(over.window, over.pid, false);
          if ('refused' in at) return at.refused;
          // (clicking into a chat's text box sends nothing, whatever the box is called: "Send a message")
          const typingBox = at.chat !== null && over.type === 'Edit';
          if (!typingBox && (action === 'click' || action === 'double_click')) {
            const why = clickReason(over.name) ?? (target !== undefined ? clickReason(target) : null) ?? (at.chat !== null ? chatClickReason(at.chat, over, target) : null);
            sent = why !== null;
            if (why !== null && args['confirm'] !== true) {
              const label = over.name !== '' ? over.name : (target ?? 'that');
              const q = `That would be ${why} ("${label}"). Do you want me to go ahead?`;
              return {
                ok: false,
                summary: 'needs confirmation',
                error: `Nothing was clicked. Ask the user this plainly: "${q}" Only if they clearly say yes, call desktop_mouse again with the same place and confirm: true.`,
                // (the kind says what would happen, so a request that asked for exactly that needs no second yes)
                data: { ...permissionRequest('screen_sensitive_click', label, q), ...(why === 'calling someone' ? { kind: 'call' } : why.startsWith('sending') ? { kind: 'send' } : {}) },
              };
            }
          }
        }

        let result: HandsResult;
        if (action === 'move') result = await hands.move(x, y);
        else if (action === 'drag') {
          const toX = numberArg(args, 'toX');
          const toY = numberArg(args, 'toY');
          if (toX === undefined || toY === undefined) return fail('where to?', 'A drag needs toX and toY: where to let go.');
          result = await hands.drag({ x, y }, { x: toX, y: toY });
        } else if (action === 'scroll') {
          const amount = numberArg(args, 'amount') ?? 3;
          result = await hands.scroll(x, y, -Math.max(-30, Math.min(30, Math.trunc(amount))));
        } else {
          result = await hands.click(x, y, { button: action === 'right_click' ? 'right' : 'left', count: action === 'double_click' ? 2 : 1 });
        }
        if (!result.ok) return handsFailure(result);
        if (sent) draft = null;
        return {
          ok: true,
          summary: action === 'move' ? 'moved the cursor' : action === 'scroll' ? 'scrolled' : action === 'drag' ? 'dragged' : action === 'right_click' ? 'right-clicked' : action === 'double_click' ? 'double-clicked' : 'clicked',
          data: {
            at: { x: Math.round(x), y: Math.round(y) },
            ...(seenAs !== undefined ? { found: seenAs } : {}),
            ...(over !== null && (over.name !== '' || over.type !== '') ? { over: `${over.type}${over.name !== '' ? ` "${over.name}"` : ''}` } : {}),
            next: 'This only says the click was made. Look at the screen again (describe_screen) to see what it did, and say so honestly if nothing changed.',
          },
        };
      } catch (err) {
        return fail('could not do it', `The mouse could not do that: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  };

  // ------------------------------------------------------------------------------------------------------------------- desktop_keys
  const desktopKeys: Tool = {
    schema: {
      name: 'desktop_keys',
      status: 'Typing…',
      description:
        'Send text only to an edit control selected by desktop_mouse. Never type into password fields, shells or payment fields. Unsupported keyboard actions stop. Use page tools for web forms.',
      args: {
        text: { type: 'string', description: 'Text to type, exactly as it should appear (a new line is Enter).' },
        keys: { type: 'string', description: 'A key or a combination to press after the text: "enter", "ctrl+l", "alt+tab".' },
        confirm: { type: 'boolean', description: 'true ONLY after the user clearly agreed to send this, when asked.' },
      },
    },
    async execute(args): Promise<ToolResult> {
      const text = typeof args['text'] === 'string' && args['text'] !== '' ? args['text'] : undefined;
      const keys = stringArg(args, 'keys')?.toLowerCase().replace(/\s+/g, '');
      if (text === undefined && keys === undefined) return fail('nothing to type', 'Give text to type, or keys to press.');
      if (text !== undefined && text.length > 4000) return fail('too long', 'That is too much to type by hand (4000 characters at most). Put it in a file, or use the page tools.');
      if (text !== undefined && looksLikeCardNumber(text)) return fail('not allowed', 'That looks like a card number. Eya never types one; the person enters it themselves.');
      if (keys !== undefined && BLOCKED_COMBOS.some((re) => re.test(keys))) return fail('not allowed', `Eya does not press ${keys} (it opens the lock screen, the Run box, the security screen or a power menu). Use the proper tool for that, or ask the person.`);
      try {
        const focus = await hands.focused();
        if (focus !== null && text !== undefined && focus.password) return fail('not allowed', 'The cursor is in a password field. Eya never types into one: the person types their own password.');
        // (when the box that has the keyboard cannot be told, the window in front is what counts)
        const front = focus === null ? await hands.foreground() : null;
        const at = await refuseWindow(front?.window ?? 0, focus?.pid ?? front?.pid ?? 0, true);
        if ('refused' in at) return at.refused;

        const field = focus?.name ?? '';
        const messageField = at.chat !== null && !NOT_A_MESSAGE.test(field);
        const enter = keys !== undefined && /(^|\+)enter$/.test(keys) && !keys.includes('shift+');
        const onButton = (keys === 'enter' || keys === 'space') && /button/i.test(focus?.type ?? '') && (clickReason(field) !== null || CHAT_SENDS.test(plainName(field)));
        // (a new line typed into a message box is Enter, so it sends too)
        const sends = messageField && (enter || onButton || /\n/.test(text ?? ''));
        if (at.chat !== null && sends && args['confirm'] !== true) {
          const q = `That would send it in ${at.chat.name}${field !== '' ? ` ("${field.slice(0, 60)}")` : ''}. Shall I go ahead?`;
          return {
            ok: false,
            summary: 'needs confirmation',
            error: `Nothing was typed or pressed. Ask the user this plainly: "${q}" Only if they clearly say yes, call desktop_keys again with the same text and keys and confirm: true.`,
            data: { ...permissionRequest('send_message', field, q), kind: 'send' },
          };
        }
        if (text !== undefined) {
          const typed = await hands.type(text);
          if (!typed.ok) return handsFailure(typed);
        }
        if (keys !== undefined) {
          const pressed = await hands.key(keys);
          if (!pressed.ok) return handsFailure(pressed);
        }
        if (sends) draft = null;
        else if (messageField && text !== undefined && at.chat !== null) draft = { app: at.chat.id, at: now() };
        return {
          ok: true,
          summary: text !== undefined && keys !== undefined ? `typed and pressed ${keys}` : text !== undefined ? 'typed' : `pressed ${keys}`,
          data: {
            ...(text !== undefined ? { typedCharacters: text.length } : {}),
            ...(keys !== undefined ? { pressed: keys } : {}),
            ...(focus !== null && focus.type !== '' ? { into: `${focus.type}${focus.name !== '' ? ` "${focus.name}"` : ''}` } : {}),
            next: 'Look at the screen again (describe_screen) before saying it worked.',
          },
        };
      } catch (err) {
        return fail('could not type', `The keyboard could not do that: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  };

  // ------------------------------------------------------------------------------------------------------------------ desktop_open
  const desktopOpen: Tool = {
    schema: {
      name: 'open_application',
      status: 'Opening it from the Start menu…',
      description:
        'Launch a real, installed Windows application the way a person does, in a couple of seconds: the cursor goes to the Start button and clicks it, the name is typed, Enter, and Eya checks that the window really came up. ' +
        'Never treat "open X" as a web search. Any installed Win32 or Microsoft Store app works (Chrome, Notepad, Word, WhatsApp …). If the Start menu way fails it launches the app the plain way by itself; if the app is not ' +
        'installed but has a known official web version, that opens instead; if neither exists it says so (data.reason "not_found"), and then you open its website yourself without asking.',
      args: { name: { type: 'string', required: true, description: 'Application name as the user said it.' } },
    },
    async execute(args): Promise<ToolResult> {
      const said = stringArg(args, 'name');
      if (said === undefined) return fail('which app?', 'Give the application name.');
      const t0 = now();
      const lap: Record<string, number> = {};
      try {
        const startName = await deps.appLookup(said);
        lap['lookup'] = now() - t0;
        if (startName === null) {
          // (not in the Start menu: the plain launcher knows the few web apps that have an official site, and says "not found" in its own way)
          if (deps.openFallback !== undefined) return await deps.openFallback(said);
          return fail('not installed', `I could not find "${said}" installed on this PC. If the user wants it, use its website (web_search or find_and_open_website) without asking whether to.`, { app: said, reason: 'not_found' });
        }
        // (what is open and who has the keyboard are asked while the cursor is already on its way to Start)
        const listing = windows(true);
        void listing.catch(() => undefined); // (awaited below; this only keeps a failure from being reported twice)
        const frontBefore = await hands.foreground();

        // 1. Start: the cursor to the Start button and a click (the Windows key where the button is not at the left end).
        const bar = deps.startByKeyOnly === true ? null : await hands.taskbar();
        if (bar !== null) {
          const w = bar.right - bar.left;
          const h = bar.bottom - bar.top;
          const point = w >= h ? { x: bar.left + h / 2, y: bar.top + h / 2 } : { x: bar.left + w / 2, y: bar.top + w / 2 };
          const clicked = await hands.click(point.x, point.y);
          if (!clicked.ok) return handsFailure(clicked);
        } else {
          const pressed = await hands.key('win');
          if (!pressed.ok) return handsFailure(pressed);
        }
        lap['start'] = now() - t0;
        await sleep(380);

        // 2. The keyboard must be in the Start menu now, not still in the program that had it: typing into the wrong place does harm.
        let front = await hands.foreground();
        if (front !== null && frontBefore !== null && front.pid === frontBefore.pid) {
          const pressed = await hands.key('win');
          if (!pressed.ok) return handsFailure(pressed);
          await sleep(420);
          front = await hands.foreground();
        }
        if (front !== null && frontBefore !== null && front.pid === frontBefore.pid) {
          await hands.key('esc');
          return await fallback(said, 'the Start menu did not open');
        }

        lap['menuReady'] = now() - t0;

        // 3. The name, then Enter.
        const typed = await hands.type(startName, 11);
        if (!typed.ok) return handsFailure(typed);
        lap['typed'] = now() - t0;
        await sleep(520);
        const entered = await hands.key('enter');
        if (!entered.ok) return handsFailure(entered);
        lap['entered'] = now() - t0;

        // 4. Is it really there? The window in front is watched (quick), and the one that comes to the front is looked at once to see it is the app that was asked for.
        // (A program that was already open only comes to the front; one that was already in front shows up in the list at the end.)
        const beforeHandles = new Set((await listing).map((w) => w.handle));
        const startPid = front?.pid ?? 0;
        const started = now();
        let lastLook = -10_000;
        let enterAgain = front !== null;
        const opened = (match: WindowInfo): ToolResult => ({
          ok: true,
          summary: `opened ${appLabel(match)}`,
          data: { app: appLabel(match), title: match.title, how: 'start menu', ms: now() - t0, steps: { ...lap, windowUp: now() - t0 } },
        });
        while (now() - started < 7000) {
          await sleep(160);
          const f = await hands.foreground();
          // (still in the Start menu: Enter was pressed before Windows had its result ready, so it is pressed once more)
          if (enterAgain && f !== null && f.pid === startPid && now() - started > 1800) {
            enterAgain = false;
            const again = await hands.key('enter');
            if (!again.ok) return handsFailure(again);
          }
          if (f === null || f.window === 0 || f.pid === startPid || now() - lastLook < 500) continue;
          lastLook = now();
          const info = await deps.control.info(f.window);
          if (info !== null && matchWindows([info], startName).best !== null) return opened(info);
          if (info !== null && matchWindows([info], said).best !== null) return opened(info);
        }
        const list = await windows(true);
        const late = matchWindows(list, startName).best ?? matchWindows(list, said).best;
        if (late !== null && (!beforeHandles.has(late.handle) || late.foreground)) return opened(late);
        // (the Start menu is not left open over the screen)
        if (front !== null && (await hands.foreground())?.pid === front.pid) await hands.key('esc');
        return await fallback(said, 'its window did not show up');
      } catch (err) {
        return fail('could not open it', `I could not open it from the Start menu: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  };

  async function fallback(name: string, why: string): Promise<ToolResult> {
    if (deps.openFallback === undefined) return fail('not opened', `I tried the Start menu but ${why}.`);
    const r = await deps.openFallback(name);
    return r.ok ? { ...r, data: { ...(r.data ?? {}), how: 'plain launcher', startMenuFailed: why } } : r;
  }

  return [desktopOpen, desktopMouse, desktopKeys];
}
