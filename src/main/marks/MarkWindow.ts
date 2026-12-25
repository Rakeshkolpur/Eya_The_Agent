import { BrowserWindow, screen } from 'electron';
import type { Eyes } from '@main/agent/computer/screenWatch';
import { rootLogger } from '@main/logging/logger';
import { arrange, cellsUnder, movedAway } from './marks';
import type { Rect } from './marks';
import { MARKS_HTML } from './marksHtml';

const log = rootLogger.child('marks');

/** A mark left alone is taken away after this long. */
const LIFE_MS = 20_000;
/** The mouse has to have arrived and the page's hover effect to be over before the picture to compare against is taken. */
const SETTLE_MS = 800;
const LOOK_MS = 600;
const PAINT_MOST_MS = 4000;
const MOST = 8;

export interface MarkDeps {
  /** The tiny picture used to see whether what is under a mark is still there. */
  readonly eyes: () => Promise<Eyes | null>;
  /** The part of the screen that picture shows, for a mark at this place (real pixels). */
  readonly shownArea: (place: Rect) => Rect;
  readonly pointer: () => Promise<{ readonly x: number; readonly y: number } | null>;
  /** Keeps Eya's own arrow up a moment longer (true), or gives the laptop's arrow back (false). */
  readonly arrow: (on: boolean) => void;
}

interface Mark {
  readonly id: number;
  readonly label: string;
  readonly place: Rect;
}

/**
 * Marks drawn over whatever is on the screen, to show the person "it is here". The window lets every click through and never takes the keyboard. It is
 * not hidden from screen captures, so the person's screenshots, recordings and screen shares show the mark too. A mark goes when the next thing is
 * asked, when the screen under it changes (scrolled, another page or window) or after a while.
 */
export class MarkWindow {
  private win: BrowserWindow | null = null;
  private loaded = false;
  private marks: Mark[] = [];
  private nextId = 1;
  /** Goes up whenever the marks change: an older watch then ends. */
  private watching = 0;

  constructor(private readonly deps: MarkDeps) {}

  /** Loads the window ahead of time: made only when the first mark was wanted, that mark took seconds to show. */
  prepare(): void {
    this.ensure();
  }

  /** `place` is in real screen pixels. */
  add(place: Rect, label: string): void {
    this.marks = [...this.marks, { id: this.nextId++, label: label.replace(/\s+/g, ' ').trim().slice(0, 40), place }].slice(-MOST);
    this.render();
  }

  clear(): void {
    if (this.marks.length === 0) return;
    this.watching += 1;
    this.marks = [];
    this.render();
  }

  /** `drawn` ends when the marks are on the screen: the picture to compare against must have them in it. */
  private async watch(mine: number, drawn: Promise<unknown>): Promise<void> {
    const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms).unref?.());
    const until = Date.now() + LIFE_MS;
    await Promise.race([drawn, wait(PAINT_MOST_MS)]);
    await wait(SETTLE_MS);
    if (mine !== this.watching) return;
    const [before, left] = await Promise.all([this.deps.eyes(), this.deps.pointer()]);
    let herArrow = true;
    while (mine === this.watching) {
      await wait(LOOK_MS);
      if (mine !== this.watching) return;
      if (herArrow) {
        const at = await this.deps.pointer();
        herArrow = !(left !== null && at !== null && Math.hypot(at.x - left.x, at.y - left.y) > 20);
        if (mine !== this.watching) return;
        this.deps.arrow(herArrow);
      }
      const now = await this.deps.eyes();
      if (mine !== this.watching) return;
      const gone = before !== null && now !== null && this.marks.some((m) => movedAway(before, now, cellsUnder(m.place, this.deps.shownArea(m.place))));
      if (gone || Date.now() >= until) {
        log.info('mark taken away', { why: gone ? 'the screen under it changed' : 'time' });
        this.clear();
      }
    }
  }

  private render(): void {
    if (this.marks.length === 0) {
      if (this.win !== null && !this.win.isDestroyed()) {
        this.win.hide();
        if (this.loaded) void this.win.webContents.executeJavaScript('draw([])').catch(() => undefined);
      }
      return;
    }
    const win = this.ensure();
    if (!this.loaded) return;
    const scaled = this.marks.map((m) => ({
      id: m.id,
      label: m.label,
      box: screen.screenToDipRect(null, { x: m.place.left, y: m.place.top, width: m.place.right - m.place.left, height: m.place.bottom - m.place.top }),
    }));
    const plan = arrange(scaled, screen.getDisplayMatching(scaled[scaled.length - 1]!.box).bounds);
    win.setBounds(plan.window, false);
    // (two animation frames later the rings have really been painted)
    const drawn = win.webContents
      .executeJavaScript(`draw(${JSON.stringify(plan.marks)}); new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))`)
      .catch((err: unknown) => log.warn('the mark could not be drawn', { err: String(err) }));
    if (!win.isVisible()) win.showInactive();
    win.moveTop();
    void this.watch((this.watching += 1), drawn).catch((err: unknown) => log.warn('could not watch the mark', { err: String(err) }));
  }

  private ensure(): BrowserWindow {
    if (this.win !== null && !this.win.isDestroyed()) return this.win;
    this.loaded = false;
    const win = new BrowserWindow({
      width: 10,
      height: 10,
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      title: 'Eya mark',
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: false },
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setIgnoreMouseEvents(true);
    win.setMenu(null);
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.once('did-finish-load', () => {
      this.loaded = true;
      this.render();
    });
    win.on('closed', () => {
      if (this.win === win) this.win = null;
    });
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(MARKS_HTML)}`).catch((err: unknown) => log.warn('the mark window could not load', { err: String(err) }));
    this.win = win;
    return win;
  }

  dispose(): void {
    this.watching += 1;
    this.marks = [];
    if (this.win !== null && !this.win.isDestroyed()) this.win.destroy();
    this.win = null;
  }
}
