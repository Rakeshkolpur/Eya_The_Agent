/**
 * Watching the screen without asking any AI: a tiny grey picture taken by the running mouse helper every tenth of a second or so while there is a task.
 * From it Eya knows when the screen changed, when it has stopped changing, and when the person has done the part that was theirs.
 */

export const GRID_W = 128;
export const GRID_H = 72;

export interface Eyes {
  /** How long mouse and keyboard have been left alone. Input made by programs counts too, so it is only the person's while Eya is not acting. */
  readonly idleMs: number;
  /** Windows shows its "busy" pointer. */
  readonly busy: boolean;
  /** The window in front. */
  readonly front: number;
  readonly grey: Uint8Array;
}

/** The helper's answer: "idle busy window<TAB>base64 of the grey grid". */
export function parseEyes(reply: string): Eyes | null {
  const [head = '', data = ''] = reply.split('\t');
  const [idle, busy, front] = head.trim().split(/\s+/);
  const idleMs = Number(idle);
  const grey = Buffer.from(data.trim(), 'base64');
  if (idle === undefined || !Number.isFinite(idleMs) || grey.length !== GRID_W * GRID_H) return null;
  return { idleMs, busy: busy === '1', front: Number(front) || 0, grey };
}

/** How many of the grid's cells differ by more than a shade or two. */
export function changedCells(a: Eyes, b: Eyes, tolerance = 10): number {
  let n = 0;
  for (let i = 0; i < a.grey.length; i += 1) if (Math.abs((a.grey[i] ?? 0) - (b.grey[i] ?? 0)) > tolerance) n += 1;
  return n;
}

/** At least this many cells: something on the screen is really different (a blinking caret is not). */
export const CHANGED = 3;
/** Fewer than this many cells between two looks: the screen is still (a small spinner or a ticking clock does not hold her up). */
const STILL = 24;
/** A change this large without the person touching anything (a new page, a dialog) is worth another look. */
export const BIG = GRID_W * GRID_H * 0.08;

export const differs = (a: Eyes, b: Eyes): boolean => a.front !== b.front || changedCells(a, b) >= CHANGED;

/** Is a picture taken `agoMs` ago still safe to press on? No: another window came to the front, or the person used the laptop and much of the screen is different. */
export const movedOn = (seen: Eyes, now: Eyes, agoMs: number): boolean => seen.front !== now.front || (now.idleMs < agoMs && changedCells(seen, now) >= BIG);

export interface WatchDeps {
  readonly read: () => Promise<Eyes | null>;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => number;
}

export interface SettleWish {
  /** The screen before the step, to know whether it did anything. */
  readonly from?: Eyes | null;
  /** The step should change something: wait for that, for this long at most. */
  readonly changeMs: number;
  /** How long the screen has to stay still. */
  readonly quietMs: number;
  readonly maxMs: number;
  readonly signal?: AbortSignal | undefined;
}

export interface Settled {
  readonly eyes: Eyes | null;
  /** The screen is different from `from`. */
  readonly changed: boolean;
  readonly ms: number;
}

/** Waits until the screen has done what it was going to do: as short as the program or page allows, instead of a fixed pause. */
export async function settle(deps: WatchDeps, wish: SettleWish): Promise<Settled> {
  const started = deps.now();
  const from = wish.from ?? null;
  let previous = await deps.read();
  if (previous === null) {
    await deps.sleep(Math.min(400, wish.maxMs));
    return { eyes: null, changed: false, ms: deps.now() - started };
  }
  let changed = from !== null && differs(from, previous);
  let quietSince = deps.now();
  for (;;) {
    wish.signal?.throwIfAborted();
    await deps.sleep(70);
    const current = await deps.read();
    const at = deps.now();
    if (current === null) return { eyes: previous, changed, ms: at - started };
    if (from !== null && differs(from, current)) changed = true;
    if (current.busy || current.front !== previous.front || changedCells(previous, current) >= STILL) quietSince = at;
    previous = current;
    const elapsed = at - started;
    const still = at - quietSince >= wish.quietMs;
    if ((still && (changed || from === null || elapsed >= wish.changeMs)) || elapsed >= wish.maxMs) return { eyes: current, changed, ms: elapsed };
  }
}

export interface WaitWish {
  readonly signal?: AbortSignal | undefined;
  readonly checkpoint?: (() => Promise<void>) | undefined;
  /** How long the person may leave mouse and keyboard alone before their part counts as done. */
  readonly restMs?: number;
  readonly maxMs: number;
  /** The person told her something: the waiting ends at once. */
  readonly until?: () => boolean;
}

/**
 * Waits for the person to do their part. True: they used the mouse or keyboard, the screen is different and they have stopped (or something large
 * changed on its own). False: nothing happened in all the time given.
 */
export async function waitForPerson(deps: WatchDeps, wish: WaitWish): Promise<boolean> {
  const started = deps.now();
  const rest = wish.restMs ?? 1600;
  const first = await deps.read();
  if (first === null) return false;
  let previous = first;
  let used = false;
  /** When anything last moved: the screen, the mouse or the keyboard. */
  let lively = started;
  for (;;) {
    wish.signal?.throwIfAborted();
    await wish.checkpoint?.();
    if (wish.until?.() === true) return true;
    // (looked at often while things happen, and less and less often while nothing does: a person can take minutes)
    const quietFor = deps.now() - lively;
    await deps.sleep(quietFor > 60_000 ? 1000 : quietFor > 15_000 ? 500 : 250);
    const current = await deps.read();
    const at = deps.now();
    if (at - started >= wish.maxMs) return false;
    if (current === null) continue;
    // (input newer than the start of the wait is the person's: she is doing nothing)
    if (current.idleMs < at - started - 150) used = true;
    const still = !current.busy && changedCells(previous, current) < STILL;
    if (!still || current.idleMs < 1000) lively = at;
    previous = current;
    if (!still || current.idleMs < rest) continue;
    if (used && differs(first, current)) return true;
    if (!used && at - started >= 1500 && changedCells(first, current) >= BIG) return true;
  }
}
