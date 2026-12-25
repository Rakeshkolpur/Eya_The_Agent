import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GRID_H, GRID_W } from '../src/main/agent/computer/screenWatch';
import type { Eyes } from '../src/main/agent/computer/screenWatch';

const windows: { shown: boolean; drawn: string[]; loaded: (() => void) | null }[] = [];

vi.mock('electron', () => ({
  screen: {
    screenToDipRect: (_w: unknown, r: unknown) => r,
    getDisplayMatching: () => ({ bounds: { x: 0, y: 0, width: 1920, height: 1080 } }),
  },
  BrowserWindow: class {
    private readonly state = { shown: false, drawn: [] as string[], loaded: null as (() => void) | null };
    readonly webContents = {
      executeJavaScript: async (code: string) => void this.state.drawn.push(code),
      on: () => undefined,
      once: (_name: string, done: () => void) => (this.state.loaded = done),
      setWindowOpenHandler: () => undefined,
    };
    constructor() {
      windows.push(this.state);
    }
    loadURL = async () => undefined;
    setAlwaysOnTop = () => undefined;
    setIgnoreMouseEvents = () => undefined;
    setMenu = () => undefined;
    setBounds = () => undefined;
    moveTop = () => undefined;
    on = () => undefined;
    isDestroyed = () => false;
    isVisible = () => this.state.shown;
    showInactive = () => (this.state.shown = true);
    hide = () => (this.state.shown = false);
    destroy = () => undefined;
  },
}));

const { MarkWindow } = await import('../src/main/marks/MarkWindow');

const place = { left: 100, top: 100, right: 300, bottom: 140 };

function make(pointerMoves = false) {
  const grey = new Uint8Array(GRID_W * GRID_H).fill(200);
  let front = 1;
  let at = 0;
  const arrow: boolean[] = [];
  const marks = new MarkWindow({
    eyes: async (): Promise<Eyes> => ({ idleMs: 0, busy: false, front, grey: grey.slice() }),
    shownArea: () => ({ left: 0, top: 0, right: 1920, bottom: 1040 }),
    pointer: async () => ({ x: pointerMoves ? (at += 100) : 5, y: 5 }),
    arrow: (on) => arrow.push(on),
  });
  return { marks, arrow, anotherWindow: () => (front = 2) };
}

const window_ = () => windows[windows.length - 1]!;
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('how long a ring stays', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    windows.length = 0;
  });
  afterEach(() => vi.useRealTimers());

  it('is loaded ahead of time without showing anything', () => {
    const t = make();
    t.marks.prepare();
    window_().loaded!();
    expect(windows).toHaveLength(1);
    expect(window_().shown).toBe(false);
  });

  it('shows once the window has loaded, stays while nothing changes, and goes after twenty seconds', async () => {
    const t = make();
    t.marks.add(place, 'Sign in');
    expect(window_().shown).toBe(false);
    window_().loaded!();
    expect(window_().shown).toBe(true);
    await pass(18_000);
    expect(window_().shown).toBe(true);
    await pass(4000);
    expect(window_().shown).toBe(false);
    expect(window_().drawn.at(-1)).toBe('draw([])');
  });

  it('goes when another window comes in front', async () => {
    const t = make();
    t.marks.prepare();
    window_().loaded!();
    t.marks.add(place, 'Sign in');
    await pass(3000);
    t.anotherWindow();
    await pass(1500);
    expect(window_().shown).toBe(false);
  });

  it('keeps her arrow up while the mouse is left alone, and gives the laptop arrow back once the person moves it', async () => {
    const still = make();
    still.marks.prepare();
    window_().loaded!();
    still.marks.add(place, '');
    await pass(3000);
    expect(still.arrow.length).toBeGreaterThan(1);
    expect(still.arrow.every(Boolean)).toBe(true);

    const moved = make(true);
    moved.marks.prepare();
    window_().loaded!();
    moved.marks.add(place, '');
    await pass(3000);
    expect(moved.arrow).toEqual([false]);
    expect(window_().shown).toBe(true);
  });
});
