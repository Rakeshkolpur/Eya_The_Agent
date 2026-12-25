import { describe, it, expect } from 'vitest';
import { createPageCursor } from '../src/main/screen/pageCursor';
import type { Hands, ElementInfo, HandsResult } from '../src/main/screen/inputDriver';
import type { PageAsk, PageSpot, PagePointer } from '../src/main/browser/pageCursor';

/**
 * The cursor is tested against a pretend page: it sits at a place on the screen that Eya does not know (ORIGIN), the page reports where the mouse is in its
 * own pixels, and a mouse moved by the fake hands lands where it was told. What is checked is what a person watching would see: where the mouse ended up.
 */

const OK: HandsResult = { ok: true, value: 'OK' };
const DPR = 1.25;
const FRAME = { sx: 100, sy: 50, ow: 1500, oh: 900, iw: 1480, ih: 760, dpr: DPR, scrW: 1536 };

interface World {
  /** Where the page's top-left corner really is on the screen (the cursor does not know). */
  origin: { x: number; y: number };
  mouse: { x: number; y: number } | null;
  /** The mouse moved but the page got no event (another window is over it). */
  deaf: boolean;
  moves: string[];
  clicks: string[];
  typed: string[];
  keys: string[];
  focused: ElementInfo | null;
  moveResult: HandsResult;
  typeResult: HandsResult;
  focusedWindow: boolean;
  fronted: number;
  located: PageSpot | null;
}

function world(over: Partial<World> = {}): World {
  return {
    origin: { x: 210, y: 180 },
    mouse: null,
    deaf: false,
    moves: [],
    clicks: [],
    typed: [],
    keys: [],
    focused: { window: 1, pid: 9, type: 'Edit', name: 'Search', password: false },
    moveResult: OK,
    typeResult: OK,
    focusedWindow: true,
    fronted: 0,
    located: null,
    ...over,
  };
}

function hands(w: World): Hands {
  return {
    move: async (x, y) => {
      w.moves.push(`${x},${y}`);
      if (!w.moveResult.ok) return w.moveResult;
      w.mouse = { x, y };
      return OK;
    },
    click: async (x, y) => (w.clicks.push(`${x},${y}`), OK),
    drag: async () => OK,
    scroll: async () => OK,
    type: async (text) => (w.typed.push(text), w.typeResult),
    key: async (combo) => (w.keys.push(combo), OK),
    where: async () => w.mouse,
    screenSize: async () => ({ width: 1920, height: 1080 }),
    under: async () => null,
    focused: async () => w.focused,
    foreground: async () => ({ window: 1, pid: 9 }),
    taskbar: async () => null,
    windowRect: async () => null,
    virtualScreen: async () => ({ left: 0, top: 0, width: 1920, height: 1080 }),
    captionButtons: async () => null,
    findControl: async () => null,
    close: () => undefined,
  };
}

function ask(w: World, point: { x: number; y: number }): PageAsk {
  return {
    locate: async () => w.located ?? { x: point.x, y: point.y, frame: FRAME, focused: w.focusedWindow },
    pointer: async (): Promise<PagePointer | null> => {
      if (w.mouse === null || w.deaf) return null;
      return { cx: Math.round((w.mouse.x - w.origin.x) / DPR), cy: Math.round((w.mouse.y - w.origin.y) / DPR), ageMs: 15, onTarget: true };
    },
    front: async () => {
      w.fronted += 1;
      w.focusedWindow = true;
    },
  };
}

const area = { left: 100, top: 50, right: 1700, bottom: 950 };
const noSleep = async (): Promise<void> => undefined;

function cursorFor(w: World) {
  return createPageCursor({ hands: hands(w), pageArea: async () => area, sleep: noSleep });
}

/** Where the mouse ought to be for a point of the page (in page pixels) given where the page really is. */
const screenOf = (w: World, p: { x: number; y: number }): { x: number; y: number } => ({ x: w.origin.x + p.x * DPR, y: w.origin.y + p.y * DPR });

describe('the real cursor over a page', () => {
  it('lands on the spot it was asked for, although it did not know where the page sits on the screen', async () => {
    const w = world();
    const c = cursorFor(w);
    expect(await c.lead(ask(w, { x: 400, y: 300 }))).toBe('ok');
    const want = screenOf(w, { x: 400, y: 300 });
    expect(Math.abs((w.mouse?.x ?? 0) - want.x)).toBeLessThanOrEqual(3);
    expect(Math.abs((w.mouse?.y ?? 0) - want.y)).toBeLessThanOrEqual(3);
  });

  it('learns the page once: the next control is one move away, with no second tour of the window', async () => {
    const w = world();
    const c = cursorFor(w);
    await c.lead(ask(w, { x: 400, y: 300 }));
    const movesAfterFirst = w.moves.length;
    expect(await c.lead(ask(w, { x: 700, y: 120 }))).toBe('ok');
    expect(w.moves.length - movesAfterFirst).toBe(1);
    const want = screenOf(w, { x: 700, y: 120 });
    expect(Math.abs((w.mouse?.x ?? 0) - want.x)).toBeLessThanOrEqual(3);
  });

  it('learns a page again when it moved or was zoomed (a different frame is a different page position)', async () => {
    const w = world();
    const c = cursorFor(w);
    await c.lead(ask(w, { x: 400, y: 300 }));
    w.origin = { x: 330, y: 240 }; // the person dragged the window
    const moved = ask(w, { x: 400, y: 300 });
    const base = moved.locate;
    moved.locate = async () => {
      const s = await base();
      return s === null ? null : { ...s, frame: { ...s.frame, sx: 220, sy: 110 } };
    };
    expect(await c.lead(moved)).toBe('ok');
    const want = screenOf(w, { x: 400, y: 300 });
    expect(Math.abs((w.mouse?.x ?? 0) - want.x)).toBeLessThanOrEqual(3);
  });

  it('fixes a small error by itself (a tool bar that grew) and still lands', async () => {
    const w = world();
    const c = cursorFor(w);
    await c.lead(ask(w, { x: 400, y: 300 }));
    w.origin = { x: w.origin.x, y: w.origin.y + 40 }; // same frame as before, but the page is lower on the screen now
    expect(await c.lead(ask(w, { x: 600, y: 200 }))).toBe('ok');
    const want = screenOf(w, { x: 600, y: 200 });
    expect(Math.abs((w.mouse?.y ?? 0) - want.y)).toBeLessThanOrEqual(3);
  });

  it('carries on without it when the page does not feel the mouse (another window is over the page)', async () => {
    const w = world({ deaf: true });
    const c = cursorFor(w);
    expect(await c.lead(ask(w, { x: 400, y: 300 }))).toBe('skipped');
  });

  it('carries on without it when the page cannot say where the control is (an older extension, hidden, in a frame)', async () => {
    const w = world();
    const c = cursorFor(w);
    const a = ask(w, { x: 1, y: 1 });
    a.locate = async () => null;
    expect(await c.lead(a)).toBe('skipped');
    expect(w.moves).toEqual([]);
  });

  it('stops at once when the person takes the mouse, and says so', async () => {
    const w = world({ moveResult: { ok: false, why: 'interrupted', detail: 'moved by hand' } });
    const c = cursorFor(w);
    expect(await c.lead(ask(w, { x: 400, y: 300 }))).toBe('interrupted');
  });

  it('brings a window that is behind forward before going to it', async () => {
    const w = world({ focusedWindow: false });
    const c = cursorFor(w);
    expect(await c.lead(ask(w, { x: 400, y: 300 }))).toBe('ok');
    expect(w.fronted).toBe(1);
  });

  it('does not move at all when it cannot tell where the page is on the screen at the start', async () => {
    const w = world();
    const c = createPageCursor({ hands: hands(w), pageArea: async () => null, sleep: noSleep });
    expect(await c.lead(ask(w, { x: 400, y: 300 }))).toBe('skipped');
    expect(w.moves).toEqual([]);
  });
});

describe('clicking in a box and typing in it with the real keyboard', () => {
  it('a real click where the cursor is, then the old words are selected and the new ones typed', async () => {
    const w = world();
    const c = cursorFor(w);
    await c.lead(ask(w, { x: 400, y: 300 }));
    expect(await c.press()).toBe(true);
    expect(w.clicks).toHaveLength(1);
    expect(w.clicks[0]).toBe(`${Math.round(w.mouse?.x ?? 0)},${Math.round(w.mouse?.y ?? 0)}`);
    expect(await c.typeText('best laptops under 50000')).toBe('typed');
    expect(w.keys).toEqual(['ctrl+a']);
    expect(w.typed).toEqual(['best laptops under 50000']);
  });

  it('there is nothing to click before the cursor has been anywhere', async () => {
    const w = world();
    expect(await cursorFor(w).press()).toBe(false);
  });

  it('never types into a password box, a card number, something that is not a text box, or a very long text', async () => {
    const w = world({ focused: { window: 1, pid: 9, type: 'Edit', name: '', password: true } });
    const c = cursorFor(w);
    expect(await c.typeText('hunter2')).toBe('refused');
    w.focused = { window: 1, pid: 9, type: 'Edit', name: 'Card', password: false };
    expect(await c.typeText('4111 1111 1111 1111')).toBe('refused');
    expect(await c.typeText('x'.repeat(400))).toBe('refused');
    expect(await c.typeText('')).toBe('refused');
    w.focused = { window: 1, pid: 9, type: 'Button', name: 'Buy now', password: false };
    expect(await c.typeText('hello')).toBe('failed');
    expect(w.typed).toEqual([]);
    expect(w.keys).toEqual([]);
  });

  it('says so when the person stops the typing by pressing Esc', async () => {
    const w = world({ typeResult: { ok: false, why: 'interrupted', detail: 'Esc' } });
    expect(await cursorFor(w).typeText('hello')).toBe('interrupted');
  });
});

describe('typing into the browser\'s address bar', () => {
  const bar = { left: 300, top: 60, right: 1500, bottom: 100, kind: 'Edit', name: 'Address and search bar' };
  const chrome = { handle: 11, pid: 9, process: 'chrome', state: 'normal' as const, foreground: true, width: 1900, height: 1000, title: 'Inbox - Google Chrome' };

  function setup(over: { windows?: Array<typeof chrome>; bar?: typeof bar | null; focused?: ElementInfo | null } = {}) {
    const w = world({ focused: over.focused === undefined ? { window: 11, pid: 9, type: 'Edit', name: 'Address and search bar', password: false } : over.focused });
    const h = hands(w);
    const log: string[] = [];
    // (what happens, in order: Ctrl+T, the mouse to the bar, the click, Ctrl+A, the words, Delete, Enter)
    const spy: Hands = {
      ...h,
      move: async (x, y) => (log.push(`move ${x},${y}`), h.move(x, y)),
      click: async (x, y) => (log.push(`click ${x},${y}`), h.click(x, y)),
      key: async (c) => (log.push(`key ${c}`), h.key(c)),
      type: async (t) => (log.push(`type ${t}`), h.type(t)),
      findControl: async () => (over.bar === undefined ? bar : over.bar),
    };
    const acts: string[] = [];
    const control = {
      list: async () => over.windows ?? [chrome],
      info: async () => chrome,
      act: async (handle: number, action: string) => (acts.push(`${action} ${handle}`), { after: chrome, sent: true }),
    };
    const cursor = createPageCursor({ hands: spy, control: control as never, pageArea: async () => area, sleep: noSleep });
    return { w, log, acts, cursor };
  }

  it('opens a new tab, goes to the address bar, clicks it, types, and presses Enter — in that order', async () => {
    const { log, cursor } = setup();
    expect(await cursor.address('https://shop.example/', { browser: 'chrome', tab: 'new' })).toBe('typed');
    const order = log.map((l) => l.split(' ')[0] + (l.startsWith('key') ? ` ${l.split(' ')[1]}` : ''));
    expect(order).toEqual(['move', 'key ctrl+t', 'move', 'click', 'key ctrl+a', 'type', 'key delete', 'key enter']); // (the cursor went to where the + button was, found nothing it could press there, and Ctrl+T opened the tab)
    expect(log.find((l) => l.startsWith('type'))).toBe('type https://shop.example/');
    // the cursor goes inside the address bar
    const [mx, my] = (log.find((l) => l.startsWith('click')) as string).slice(6).split(',').map(Number) as [number, number];
    expect(mx >= 300 && mx <= 1500 && my >= 60 && my <= 100).toBe(true);
  });

  it('opens the new tab by pressing the + button with the cursor (Ctrl+T only when that button cannot be found)', async () => {
    const plus = { left: 800, top: 14, right: 830, bottom: 44, kind: 'Button', name: 'New Tab' };
    const w = world({ focused: { window: 0, pid: 9, type: 'Edit', name: 'Address and search bar', password: false } });
    const h = hands(w);
    const log: string[] = [];
    const cursor = createPageCursor({
      hands: {
        ...h,
        move: async (x, y) => (log.push(`move ${x},${y}`), h.move(x, y)),
        click: async (x, y) => (log.push(`click ${x},${y}`), h.click(x, y)),
        key: async (c) => (log.push(`key ${c}`), h.key(c)),
        under: async () => ({ window: 0, pid: 9, type: 'Button', name: 'New Tab', password: false }),
        findControl: async (_h, names) => (names.includes('New Tab') ? plus : bar),
      },
      control: { list: async () => [chrome], info: async () => chrome, act: async () => ({ after: chrome, sent: true }) } as never,
      pageArea: async () => area,
      sleep: noSleep,
    });
    expect(await cursor.address('https://shop.example/', { browser: 'chrome', tab: 'new' })).toBe('typed');
    expect(log).not.toContain('key ctrl+t');
    // the + button first, then the address bar
    const clicks = log.filter((l) => l.startsWith('click'));
    expect(clicks[0]).toBe('click 815,29');
    expect(clicks).toHaveLength(2);
  });

  it('does not press what is under the cursor when the cursor never got to the + button (Ctrl+T opens the tab instead)', async () => {
    const plus = { left: 800, top: 14, right: 830, bottom: 44, kind: 'Button', name: 'New Tab' };
    const w = world({ focused: { window: 0, pid: 9, type: 'Edit', name: 'Address and search bar', password: false } });
    const h = hands(w);
    const log: string[] = [];
    const cursor = createPageCursor({
      hands: {
        ...h,
        move: async (x, y) => (x === 815 ? { ok: false, why: 'failed' as const, detail: 'no' } : (log.push(`move ${x},${y}`), h.move(x, y))),
        click: async (x, y) => (log.push(`click ${x},${y}`), h.click(x, y)),
        key: async (c) => (log.push(`key ${c}`), h.key(c)),
        under: async () => ({ window: 0, pid: 9, type: 'Button', name: 'New Tab', password: false }),
        findControl: async (_h, names) => (names.includes('New Tab') ? plus : bar),
      },
      control: { list: async () => [chrome], info: async () => chrome, act: async () => ({ after: chrome, sent: true }) } as never,
      pageArea: async () => area,
      sleep: noSleep,
    });
    expect(await cursor.address('https://shop.example/', { browser: 'chrome', tab: 'new' })).toBe('typed');
    expect(log.filter((l) => l.startsWith('click 815'))).toHaveLength(0);
    expect(log).toContain('key ctrl+t');
  });

  it('does not take a box of ANOTHER program for the address bar, even one with a bar-like name', async () => {
    const { cursor, log } = setup({ focused: { window: 0, pid: 777, type: 'Edit', name: 'Address and search bar', password: false } });
    expect(await cursor.address('x.example', { tab: 'here' })).toBe('failed');
    expect(log.some((l) => l.startsWith('type'))).toBe(false);
  });

  it('accepts the address bar as the one with the keyboard although a browser reports no window number for it (it is told apart by its program)', async () => {
    const { cursor } = setup({ focused: { window: 0, pid: 9, type: 'Edit', name: 'Address and search bar', password: false } });
    expect(await cursor.address('x.example', { tab: 'here' })).toBe('typed');
  });

  it('does not type into some other box of the same program', async () => {
    const { cursor, log } = setup({ focused: { window: 0, pid: 9, type: 'Edit', name: 'Search tabs', password: false } });
    expect(await cursor.address('x.example', { tab: 'here' })).toBe('failed');
    expect(log.some((l) => l.startsWith('type'))).toBe(false);
  });

  it('uses the tab in front when asked to (no new tab)', async () => {
    const { log, cursor } = setup();
    expect(await cursor.address('second.example', { tab: 'here' })).toBe('typed');
    expect(log).not.toContain('key ctrl+t');
  });

  it('brings a window that is behind or shrunk to the front first', async () => {
    const { acts, cursor } = setup({ windows: [{ ...chrome, foreground: false, state: 'minimized' as never }] });
    await cursor.address('x.example', { browser: 'chrome', tab: 'new' });
    expect(acts).toEqual(['focus 11']);
  });

  it('types nothing when the address bar is not what has the keyboard afterwards', async () => {
    const { log, cursor } = setup({ focused: { window: 11, pid: 9, type: 'Document', name: 'Page', password: false } });
    expect(await cursor.address('x.example', { tab: 'here' })).toBe('failed');
    expect(log.some((l) => l.startsWith('type'))).toBe(false);
  });

  it('does nothing at all when there is no browser window, or one with no address bar (a web app\'s own window)', async () => {
    const none = setup({ windows: [] });
    expect(await none.cursor.address('x.example', { tab: 'new' })).toBe('skipped');
    expect(none.log).toEqual([]);
    const app = setup({ bar: null });
    expect(await app.cursor.address('x.example', { tab: 'new' })).toBe('skipped');
    expect(app.log).not.toContain('key ctrl+t'); // (the bar is looked for before anything is pressed)
  });

  it('only the browser that was named: an Edge is not used for "in Chrome"', async () => {
    const { cursor, log } = setup({ windows: [{ ...chrome, process: 'msedge' }] });
    expect(await cursor.address('x.example', { browser: 'chrome', tab: 'new' })).toBe('skipped');
    expect(log).toEqual([]);
  });

  it('never types something that looks like a card number, or is very long', async () => {
    const { cursor, log } = setup();
    expect(await cursor.address('4111 1111 1111 1111', { tab: 'new' })).toBe('skipped');
    expect(await cursor.address('a'.repeat(400), { tab: 'new' })).toBe('skipped');
    expect(log).toEqual([]);
  });

  it('stops when the person takes the mouse, without pressing Enter', async () => {
    const w = world({ moveResult: { ok: false, why: 'interrupted', detail: 'moved' } });
    const log: string[] = [];
    const h = hands(w);
    const cursor = createPageCursor({
      hands: { ...h, key: async (c) => (log.push(c), OK), findControl: async () => bar },
      control: { list: async () => [chrome], info: async () => chrome, act: async () => ({ after: chrome, sent: true }) } as never,
      pageArea: async () => area,
      sleep: noSleep,
    });
    expect(await cursor.address('x.example', { tab: 'new' })).toBe('interrupted');
    expect(log).not.toContain('enter');
  });
});

describe('typing into the address bar of a browser that has no window open', () => {
  const bar = { left: 300, top: 60, right: 1500, bottom: 100, kind: 'Edit', name: 'Address and search bar' };
  const chrome = { handle: 11, pid: 9, process: 'chrome', state: 'normal' as const, foreground: true, width: 1900, height: 1000, title: 'New Tab - Google Chrome' };

  function setup(opens: boolean) {
    const w = world({ focused: { window: 11, pid: 9, type: 'Edit', name: 'Address and search bar', password: false } });
    const h = hands(w);
    const log: string[] = [];
    let windows: Array<typeof chrome> = [];
    const started: string[] = [];
    const cursor = createPageCursor({
      hands: { ...h, key: async (c) => (log.push(`key ${c}`), h.key(c)), findControl: async () => bar },
      control: { list: async () => windows, info: async () => chrome, act: async () => ({ after: chrome, sent: true }) } as never,
      openBrowser: async (b) => {
        started.push(b);
        if (opens) windows = [chrome];
        return opens;
      },
      pageArea: async () => area,
      sleep: noSleep,
    });
    return { cursor, log, started };
  }

  it('opens the browser first, and types the address in its first window without opening another tab', async () => {
    const { cursor, log, started } = setup(true);
    expect(await cursor.address('https://shop.example/', { browser: 'chrome', tab: 'new' })).toBe('typed');
    expect(started).toEqual(['chrome']);
    expect(log).not.toContain('key ctrl+t');
    expect(log).toContain('key enter');
  });

  it('does nothing when the browser could not be opened', async () => {
    const { cursor, log } = setup(false);
    expect(await cursor.address('https://shop.example/', { browser: 'edge', tab: 'new' })).toBe('skipped');
    expect(log).toEqual([]);
  });
});
