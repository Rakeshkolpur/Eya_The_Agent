import { INPUT_HELPER } from './inputScript';

/**
 * Eya's hands: the real mouse and keyboard, worked the way a person works them. The cursor on the screen is the one the person sees; it glides to a
 * place, then presses. Everything is real screen pixels.
 *
 * The program that does it (inputScript.ts) stays running. This file only says what to ask it and reads what it answers, so it can be tested
 * with a stand-in for the program.
 */

/** What the helper program answers (see inputScript.ts). */
export interface HelperAnswer {
  readonly ok?: boolean;
  readonly r?: string;
  readonly why?: string;
}

/** Asks the helper something. null = it did not answer in time or is not there. ReaderProcess.ask has this shape. */
export type HelperAsk = (cmd: Record<string, unknown>, timeoutMs?: number) => Promise<HelperAnswer | null>;

export type HandsResult = { readonly ok: true; readonly value: string } | { readonly ok: false; readonly why: 'interrupted' | 'not_available' | 'failed'; readonly detail: string };

export interface Point {
  readonly x: number;
  readonly y: number;
}

/** What is under a point of the screen, or has the keyboard. `password` fields have no name here. */
export interface ElementInfo {
  /** The top window it is in (0 when unknown). */
  readonly window: number;
  readonly pid: number;
  readonly type: string;
  readonly name: string;
  readonly password: boolean;
}

export interface Hands {
  move(x: number, y: number): Promise<HandsResult>;
  click(x: number, y: number, how?: { readonly button?: 'left' | 'right' | 'middle'; readonly count?: 1 | 2 }): Promise<HandsResult>;
  drag(from: Point, to: Point): Promise<HandsResult>;
  /** Positive = up, negative = down, in wheel notches. */
  scroll(x: number, y: number, notches: number): Promise<HandsResult>;
  type(text: string, delayMs?: number): Promise<HandsResult>;
  /** A key or a combination: "enter", "win", "ctrl+l", "alt+tab". */
  key(combo: string): Promise<HandsResult>;
  where(): Promise<Point | null>;
  screenSize(): Promise<{ readonly width: number; readonly height: number } | null>;
  under(x: number, y: number): Promise<ElementInfo | null>;
  focused(): Promise<ElementInfo | null>;
  /** A window's box on the screen (as drawn, in mouse pixels). */
  windowRect(handle: number): Promise<{ readonly left: number; readonly top: number; readonly right: number; readonly bottom: number } | null>;
  /** The whole desktop, all monitors together (left, top, width, height). */
  virtualScreen(): Promise<{ readonly left: number; readonly top: number; readonly width: number; readonly height: number } | null>;
  /** The box of a window's three title-bar buttons, when Windows draws them. */
  captionButtons(handle: number): Promise<{ readonly left: number; readonly top: number; readonly right: number; readonly bottom: number } | null>;
  /** A named control inside a window: a title-bar button, the address bar. `names` are accepted alternatives; `kind` narrows it (Button, Edit, TabItem). */
  findControl(handle: number, names: readonly string[], kind?: string): Promise<{ readonly left: number; readonly top: number; readonly right: number; readonly bottom: number; readonly kind: string; readonly name: string } | null>;
  /** The window that is in front (quick: no UI Automation). */
  foreground(): Promise<{ readonly window: number; readonly pid: number } | null>;
  /** Eya's own arrow while she works the mouse (the setting "Eya's own cursor"). false: the laptop's own arrow is left as it is. */
  ownCursor?(on: boolean): Promise<void>;
  /** Whether the system's arrow is Eya's right now (for tests and the log). */
  cursorShown?(): Promise<boolean>;
  /** The task bar's rectangle. */
  taskbar(): Promise<{ readonly left: number; readonly top: number; readonly right: number; readonly bottom: number } | null>;
  close(): void;
}

const INT = /^-?\d+(\.\d+)?$/;

function parsePair(text: string): Point | null {
  const [a, b] = text.trim().split(/\s+/);
  return a !== undefined && b !== undefined && INT.test(a) && INT.test(b) ? { x: Number(a), y: Number(b) } : null;
}

function parseElement(text: string, withWindow: boolean): ElementInfo | null {
  const f = text.split('\t');
  const offset = withWindow ? 2 : 0;
  if (f.length < 4 + offset) return null;
  const pid = Number(f[offset]);
  if (!Number.isFinite(pid)) return null;
  return {
    window: withWindow ? Number(f[0]) || 0 : 0,
    pid: withWindow ? Number(f[1]) || 0 : pid,
    type: f[offset + 1] ?? '',
    name: f[offset + 2] ?? '',
    password: f[offset + 3]?.trim() === '1',
  };
}

/**
 * `elementPid` below is the pid of the element's own process (UI Automation), `pid` of an `under` answer is the pid of the top window's process: they
 * are the same for nearly everything, and the top window is the one that matters (an application's window decides what it is).
 */
export function createHands(ask: HelperAsk, closeHelper: () => void = () => undefined): Hands {
  async function run(cmd: Record<string, unknown>, timeoutMs: number): Promise<HandsResult> {
    const answer = await ask(cmd, timeoutMs);
    if (answer === null) return { ok: false, why: 'not_available', detail: 'the mouse and keyboard helper did not answer' };
    if (answer.ok === true) return { ok: true, value: answer.r ?? '' };
    const why = answer.why ?? 'the helper failed';
    return { ok: false, why: /interrupted/.test(why) ? 'interrupted' : 'failed', detail: why };
  }
  const value = async (cmd: Record<string, unknown>, timeoutMs = 6000): Promise<string | null> => {
    const r = await run(cmd, timeoutMs);
    return r.ok ? r.value : null;
  };

  return {
    move: (x, y) => run({ cmd: 'move', a: Math.round(x), b: Math.round(y) }, 8000),
    click: (x, y, how) => run({ cmd: 'click', a: Math.round(x), b: Math.round(y), c: how?.button ?? 'left', d: how?.count ?? 1 }, 10_000),
    drag: (from, to) => run({ cmd: 'drag', a: Math.round(from.x), b: Math.round(from.y), c: Math.round(to.x), d: Math.round(to.y) }, 15_000),
    scroll: (x, y, notches) => run({ cmd: 'scroll', a: Math.round(x), b: Math.round(y), c: Math.round(notches) }, 10_000),
    type: (text, delayMs) => run({ cmd: 'type', s: text, a: delayMs ?? 9 }, Math.min(120_000, 8000 + text.length * 60)),
    key: (combo) => run({ cmd: 'key', s: combo }, 6000),
    async where() {
      const v = await value({ cmd: 'where' });
      return v === null ? null : parsePair(v);
    },
    async screenSize() {
      const v = await value({ cmd: 'screen' });
      const p = v === null ? null : parsePair(v);
      return p === null ? null : { width: p.x, height: p.y };
    },
    async under(x, y) {
      const v = await value({ cmd: 'under', a: Math.round(x), b: Math.round(y) }, 9000);
      return v === null ? null : parseElement(v, true);
    },
    async focused() {
      const v = await value({ cmd: 'focused' }, 9000);
      return v === null ? null : parseElement(v, false);
    },
    async windowRect(handle) {
      const v = await value({ cmd: 'winrect', a: handle }, 6000);
      if (v === null || v.trim() === '') return null;
      const n = v.trim().split(/\s+/).map(Number);
      return n.length === 4 && n.every(Number.isFinite) ? { left: n[0] as number, top: n[1] as number, right: n[2] as number, bottom: n[3] as number } : null;
    },
    async virtualScreen() {
      const v = await value({ cmd: 'vscreen' });
      if (v === null || v.trim() === '') return null;
      const n = v.trim().split(/\s+/).map(Number);
      return n.length === 4 && n.every(Number.isFinite) && (n[2] as number) > 0 && (n[3] as number) > 0 ? { left: n[0] as number, top: n[1] as number, width: n[2] as number, height: n[3] as number } : null;
    },
    async captionButtons(handle) {
      const v = await value({ cmd: 'capbtn', a: handle }, 6000);
      if (v === null || v.trim() === '') return null;
      const n = v.trim().split(/\s+/).map(Number);
      return n.length === 4 && n.every(Number.isFinite) ? { left: n[0] as number, top: n[1] as number, right: n[2] as number, bottom: n[3] as number } : null;
    },
    async findControl(handle, names, kind) {
      const v = await value({ cmd: 'findui', a: handle, b: kind ?? '', s: names.join('|') }, 12_000);
      if (v === null || v.trim() === '') return null;
      const [box, type, name] = v.split('\t');
      const n = (box ?? '').trim().split(/\s+/).map(Number);
      if (n.length !== 4 || !n.every(Number.isFinite)) return null;
      return { left: n[0] as number, top: n[1] as number, right: n[2] as number, bottom: n[3] as number, kind: type ?? '', name: name ?? '' };
    },
    async foreground() {
      const v = await value({ cmd: 'foreground' });
      const p = v === null ? null : parsePair(v);
      return p === null ? null : { window: p.x, pid: p.y };
    },
    async taskbar() {
      const v = await value({ cmd: 'taskbar' });
      if (v === null || v.trim() === '') return null;
      const n = v.trim().split(/\s+/).map(Number);
      return n.length === 4 && n.every(Number.isFinite) ? { left: n[0] as number, top: n[1] as number, right: n[2] as number, bottom: n[3] as number } : null;
    },
    async ownCursor(on) {
      await run({ cmd: 'cursorstyle', a: on ? 'on' : 'off' }, 6000);
    },
    async cursorShown() {
      return (await value({ cmd: 'cursorstate' })) === 'on';
    },
    close: closeHelper,
  };
}

export { INPUT_HELPER };
