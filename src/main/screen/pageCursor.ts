import type { AddressResult, AddressWish, LeadResult, PageAsk, PageCursor, TypeResult } from '@main/browser/pageCursor';
import type { WindowControl } from '@main/windowsApi/windowControl';
import { rootLogger } from '@main/logging/logger';

const log = rootLogger.child('screen.cursor');
import type { Hands } from './inputDriver';
import { looksLikeCardNumber } from '@main/tools/impl/desktopTools';

/**
 * Leads the person's real cursor over a web page. The page is asked where the thing is (in the page's own pixels) and where it last felt the real mouse;
 * the mouse is moved; the page is asked again, and the difference tells where the page really sits on the screen. That is checked on every move (a page
 * moved, resized or zoomed since the last time is simply learnt again), so no guess about the browser's tool bars, borders or zoom has to be right.
 */

export interface ScreenBox {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface PageCursorDeps {
  readonly hands: Hands;
  /** The box on the screen where this browser's pages are drawn (its window), or null when that cannot be told. Its middle is where the first move goes. */
  readonly pageArea: () => Promise<ScreenBox | null>;
  /** For finding the person's browser window and bringing it to the front (needed only to type into the address bar). */
  readonly control?: WindowControl;
  /**
   * Opens the browser the way a person does (the Start menu, its name, Enter) when none of its windows is open: a browser can be running with no window at all
   * (closed with its X, kept alive in the background), and then there is no address bar to type into. true: it was started.
   */
  readonly openBrowser?: (browser: 'chrome' | 'edge') => Promise<boolean>;
  readonly sleep?: (ms: number) => Promise<void>;
}

const REAL_SLEEP = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** How near, in the page's pixels, the mouse has to be to count as "on it". */
const NEAR = 3;
/** The longest a text typed with the real keyboard may be: a longer one is put in by the page itself. */
const MAX_TYPED = 300;
/** Boxes the real keyboard may type into (what a page's text fields and editable areas are called by Windows). */
const TYPEABLE = new Set(['Edit', 'Document', 'ComboBox']);

interface Mapping {
  /** Where the page's top-left corner is on the screen. */
  readonly ox: number;
  readonly oy: number;
}

export function createPageCursor(deps: PageCursorDeps): PageCursor {
  const { hands } = deps;
  const sleep = deps.sleep ?? REAL_SLEEP;
  const known = new Map<string, Mapping>();
  let at: { x: number; y: number } | null = null;

  const keyOf = (f: { sx: number; sy: number; ow: number; oh: number; iw: number; ih: number; dpr: number }): string => `${f.sx},${f.sy},${f.ow},${f.oh},${f.iw},${f.ih},${f.dpr}`;

  /** Moves; 'interrupted' when the person took the mouse, null when it could not be done. */
  async function moveTo(x: number, y: number): Promise<'ok' | 'interrupted' | null> {
    const px = Math.round(x);
    const py = Math.round(y);
    if (at !== null && Math.abs(at.x - px) <= 1 && Math.abs(at.y - py) <= 1) return 'ok';
    const r = await hands.move(px, py);
    if (r.ok) {
      at = { x: px, y: py };
      return 'ok';
    }
    at = null;
    return r.why === 'interrupted' ? 'interrupted' : null;
  }

  async function lead(ask: PageAsk): Promise<LeadResult> {
    try {
      let spot = await ask.locate();
      if (spot === null) return 'skipped';
      if (!spot.focused && ask.front !== undefined) {
        await ask.front();
        await sleep(220);
        spot = (await ask.locate()) ?? spot;
      }
      const key = keyOf(spot.frame);
      const dpr = spot.frame.dpr > 0 ? spot.frame.dpr : 1;
      let map = known.get(key) ?? null;

      // The first time for this page: put the mouse in the middle of its window and see where the page feels it.
      if (map === null) {
        const area = await deps.pageArea();
        if (area === null) return 'skipped';
        let mx = (area.left + area.right) / 2;
        let my = area.top + (area.bottom - area.top) * 0.55;
        // (a page feels only a mouse that MOVES: if the mouse is already where this would put it, it goes to a place a little way off instead)
        const here = await hands.where();
        if (here !== null && Math.hypot(here.x - mx, here.y - my) < 14) {
          mx += 24;
          my += 16;
        }
        const first = await moveTo(mx, my);
        if (first === 'interrupted') return 'interrupted';
        if (first === null) return 'skipped';
        await sleep(60);
        const felt = await ask.pointer();
        if (felt === null || felt.ageMs > 2500) return 'skipped';
        map = { ox: Math.round(mx) - felt.cx * dpr, oy: Math.round(my) - felt.cy * dpr };
        known.set(key, map);
      }

      for (let attempt = 0; attempt < 3; attempt++) {
        const moved = await moveTo(map.ox + spot.x * dpr, map.oy + spot.y * dpr);
        if (moved === 'interrupted') return 'interrupted';
        if (moved === null) return 'skipped';
        await sleep(40);
        const felt = await ask.pointer();
        if (felt === null) {
          known.delete(key);
          return 'skipped';
        }
        const dx = spot.x - felt.cx;
        const dy = spot.y - felt.cy;
        if (Math.abs(dx) <= NEAR && Math.abs(dy) <= NEAR) return 'ok';
        // off by a little (a tool bar changed height, a zoom): learn it and go again
        map = { ox: map.ox + dx * dpr, oy: map.oy + dy * dpr };
        known.set(key, map);
      }
      return 'skipped';
    } catch {
      return 'skipped';
    }
  }

  async function press(): Promise<boolean> {
    if (at === null) return false;
    const r = await hands.click(at.x, at.y);
    return r.ok;
  }

  /**
   * What has the keyboard. A browser builds the tree a screen reader reads only after the first question about it (the first answer can be just "a pane"),
   * so a box that is not yet seen as one is asked about again a moment later.
   */
  async function focusSettled(accept: (f: { type: string; window: number; pid: number }) => boolean): Promise<Awaited<ReturnType<Hands['focused']>>> {
    let last = await hands.focused();
    for (let i = 0; i < 3 && last !== null && !last.password && !accept(last); i++) {
      await sleep(250);
      last = await hands.focused();
    }
    return last;
  }

  async function typeText(text: string): Promise<TypeResult> {
    try {
      if (text === '' || text.length > MAX_TYPED || looksLikeCardNumber(text)) return 'refused';
      const focus = await focusSettled((f) => TYPEABLE.has(f.type));
      if (focus === null) return 'failed';
      if (focus.password) return 'refused';
      if (!TYPEABLE.has(focus.type)) return 'failed';
      const all = await hands.key('ctrl+a');
      if (!all.ok) return 'failed';
      const typed = await hands.type(text, 8);
      return typed.ok ? 'typed' : typed.why === 'interrupted' ? 'interrupted' : 'failed';
    } catch {
      return 'failed';
    }
  }

  /**
   * The address bar, the way a person uses it: the browser's window comes to the front, a new tab is opened (Ctrl+T, as people do), the cursor glides to the
   * address bar and clicks it, the address or the search is typed, and Enter is pressed. Nothing is typed until the bar is seen to have the keyboard.
   */
  async function address(text: string, wish: AddressWish): Promise<AddressResult> {
    const control = deps.control;
    if (control === undefined) return 'skipped';
    const t = text.trim();
    if (t === '' || t.length > MAX_TYPED || looksLikeCardNumber(t)) return 'skipped';
    const names = wish.browser === 'edge' ? ['msedge'] : wish.browser === 'chrome' ? ['chrome'] : ['chrome', 'msedge'];
    try {
      const browserWindows = async () => {
        const found = (await control.list()).filter((w) => names.includes(w.process.toLowerCase().replace(/\.exe$/, '')) && w.title.trim() !== '');
        // (the one that has the keyboard first, then the ones on show, then a shrunk one)
        return found.sort((a, b) => Number(b.foreground) - Number(a.foreground) || Number(a.state === 'minimized') - Number(b.state === 'minimized'));
      };
      let windows = await browserWindows();
      // No window of it at all: it is opened the way a person opens it, and its first window (which already shows an empty tab) is the one used.
      let launched = false;
      if (windows.length === 0 && deps.openBrowser !== undefined) {
        const started = await deps.openBrowser(wish.browser === 'edge' ? 'edge' : 'chrome');
        for (let i = 0; started && i < 16 && windows.length === 0; i++) {
          await sleep(500);
          windows = await browserWindows();
        }
        launched = windows.length > 0;
        if (launched) await sleep(600);
      }
      for (const w of windows.slice(0, 3)) {
        if (!w.foreground || w.state === 'minimized') {
          await control.act(w.handle, 'focus');
          await sleep(300);
        }
        const bar = await findBar(w.handle);
        if (bar === null) continue; // (a window of one web app, with no address bar: not this one)
        if (wish.tab === 'new' && !launched) {
          // A new tab, the way a person opens one: the cursor goes to the "+" after the last tab and presses it (Ctrl+T only where that button cannot be found).
          const plus = await hands.findControl(w.handle, ['New Tab', 'New tab'], 'Button');
          let pressedPlus = false;
          if (plus !== null) {
            const px = Math.round((plus.left + plus.right) / 2);
            const py = Math.round((plus.top + plus.bottom) / 2);
            const there = await moveTo(px, py);
            if (there === 'interrupted') return 'interrupted';
            if (there === 'ok') {
              const under = await hands.under(px, py);
              if (under !== null && under.pid === w.pid && /new tab/i.test(under.name)) {
                const pressed = await hands.click(px, py);
                if (!pressed.ok) return pressed.why === 'interrupted' ? 'interrupted' : stop('the new tab button could not be pressed');
                pressedPlus = true;
              }
            }
          }
          log.info('address bar: new tab', { how: pressedPlus ? 'the + button, pressed by the cursor' : 'Ctrl+T (the + button was not found)' });
          if (!pressedPlus) {
            const opened = await hands.key('ctrl+t');
            if (!opened.ok) return opened.why === 'interrupted' ? 'interrupted' : 'failed';
          }
          await sleep(550);
        }
        // the cursor goes to the bar and clicks it, as a person would; what is typed goes in only when the bar is what has the keyboard
        const x = Math.round(Math.min(bar.left + 140, (bar.left + bar.right) / 2));
        const y = Math.round((bar.top + bar.bottom) / 2);
        const moved = await moveTo(x, y);
        if (moved === 'interrupted') return 'interrupted';
        if (moved === null) return stop('the cursor could not move to the address bar');
        const clicked = await hands.click(x, y);
        if (!clicked.ok) return clicked.why === 'interrupted' ? 'interrupted' : 'failed';
        await sleep(120);
        // (the box is told apart by what it is, and by which program it belongs to: for a browser the window number it reports is 0)
        const isBar = (f: { type: string; window: number; pid: number }): boolean => f.type === 'Edit' && (f.window === w.handle || f.pid === w.pid);
        const focus = await focusSettled(isBar);
        if (focus === null || !isBar(focus) || focus.password || !/address/i.test(focus.name)) return stop('the address bar did not have the keyboard', { focus, window: w.handle, bar });
        const all = await hands.key('ctrl+a');
        if (!all.ok) return 'failed';
        const typed = await hands.type(t, 10);
        if (!typed.ok) return typed.why === 'interrupted' ? 'interrupted' : 'failed';
        await sleep(80);
        // (what the bar adds to the end by itself, from the browser's history, is not what was meant: it is taken off before Enter)
        await hands.key('delete');
        const sent = await hands.key('enter');
        if (!sent.ok) return sent.why === 'interrupted' ? 'interrupted' : 'failed';
        return 'typed';
      }
      return 'skipped';
    } catch {
      return 'failed';
    }
  }

  function stop(why: string, extra?: Record<string, unknown>): 'failed' {
    log.warn('address bar not typed', { why, ...(extra ?? {}) });
    return 'failed';
  }

  /** The browser's address bar. (A browser builds the tree a screen reader reads the first time something asks for it, so the first asks may find nothing.) */
  async function findBar(handle: number): Promise<{ left: number; top: number; right: number; bottom: number } | null> {
    for (let i = 0; i < 4; i++) {
      const found = await hands.findControl(handle, ['Address and search bar'], 'Edit');
      if (found !== null) return found;
      await sleep(350);
    }
    return null;
  }

  return { address, lead, press, typeText };
}
