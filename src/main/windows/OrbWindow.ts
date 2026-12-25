import { BrowserWindow, screen } from 'electron';
import type { NativeImage } from 'electron';
import { join } from 'node:path';
import { IpcChannels } from '@shared/ipcContract';
import type { WindowAnchor, WindowMode, WindowModeState } from '@shared/ipcContract';
import type { OrbState } from '@shared/types';
import type { AppSettingsStore, WindowStateStore } from '@main/settings/appSettings';
import { APP_URL } from './appProtocol';
import { rootLogger } from '@main/logging/logger';
import {
  anchorOf,
  appBounds,
  ASSISTANT_WINDOW,
  BAR_WINDOW,
  barBox,
  barDropped,
  barHome,
  barLay,
  barOnScreen,
  barPlaceOf,
  barRoom,
  barWindow,
  barWithRoom,
  between,
  BUBBLE_WINDOW,
  bubbleWithin,
  clampRect,
  defaultBubble,
  dragged,
  expandedBounds,
  overlaps,
  snapToEdge,
  toggledMaximize,
} from './geometry';
import type { BarLay, BarPlace, MaximizeState, Point, Rect } from './geometry';

const log = rootLogger.child('orbwindow');

const SETTLE_MS = 160;
const SETTLE_STEP_MS = 16;

export interface OrbWindowDeps {
  readonly settings: AppSettingsStore;
  readonly state: WindowStateStore;
  /** Shown in the taskbar while the full app is open. */
  readonly icon?: NativeImage;
  /** Eya is the bar at the top of the screen; the older screens open only when asked for by name (openClassic). */
  readonly barOnly?: boolean;
}

/** A drag whose end never arrived is let go after this long. */
const LONGEST_DRAG_MS = 30_000;

const BAR_TOP = 4;
/** How often it is looked whether the pointer is over something drawn in the bar's window. */
const PASS_STEP_MS = 30;

/**
 * Eya's one window, in several shapes (all the same page, so the microphone, wake word and live conversation never have to move):
 *
 *  - bar: the normal way. A small bar at the top of the screen (or wherever the person drags it). Its window is one size, and the mouse goes through
 *    all of it that shows nothing;
 *  - bubble: a small round window, always on top, that the user drags anywhere and that settles against the nearer side edge;
 *  - assistant: the quick panel, which grows out of the bubble — the bubble stays where it was and the panel opens away from the edge;
 *  - app: the full window, centred, an ordinary window in the taskbar. Closing it goes back to the bubble; it never quits Eya.
 */
export class OrbWindow {
  private win: BrowserWindow | null = null;
  private mode: WindowMode = 'bubble';
  /** Where the bubble rests (its own rectangle), whatever shape the window is in. */
  private bubble: Rect = { x: 0, y: 0, ...BUBBLE_WINDOW };
  private anchor: WindowAnchor = 'bottom-right';
  private quitting = false;
  /** The full app filling the screen (and where it was before). Kept while Eya is a bubble, so the app comes back the way it was left. */
  private maximize: MaximizeState = { maximized: false, restore: null };
  private dragging: { readonly cursor: Point; readonly start: Rect; readonly timer: ReturnType<typeof setInterval> } | null = null;
  private settling: ReturnType<typeof setInterval> | null = null;
  private readonly modeListeners = new Set<(state: WindowModeState) => void>();
  /** What is drawn in the bar's window, as the page last said (window coordinates); null before it has said. */
  private barShape: readonly Rect[] | null = null;
  /** The window is letting the mouse through just now. */
  private passing = false;
  /** Clicks of hers on their way through the window. */
  private wayMade = 0;
  private passTimer: ReturnType<typeof setInterval> | null = null;
  /** Where the person dragged the bar; null is its first home, the middle of the top. */
  private barPlace: BarPlace | null = null;
  /** Which way it opens there (kept as it is while it is being dragged). */
  private barWay: BarLay = { up: false, side: 'center' };
  private barDragging: { readonly timer: ReturnType<typeof setInterval>; readonly started: number } | null = null;
  private readonly barListeners = new Set<() => void>();
  /** An older screen was asked for by name, so it may stay until it is closed. */
  private classic = false;
  /** She is working the screen (between beginWork and endWork). */
  private working = false;
  /** The person put the keyboard in the box themselves (a press on it, or the shortcut). */
  private personIn = false;

  constructor(private readonly deps: OrbWindowDeps) {
    if (deps.barOnly === true) this.mode = 'bar';
  }

  create(): BrowserWindow {
    if (this.win !== null && !this.win.isDestroyed()) return this.win;

    this.bubble = this.restoredBubble();
    this.barPlace = this.deps.state.loadBar();
    this.barWay = barLay(this.barAt(), this.barArea());
    const win = new BrowserWindow({
      ...(this.mode === 'bar' ? this.barRect() : this.bubble),
      frame: false,
      transparent: true,
      resizable: false,
      movable: false, // dragged by Eya's own code, so a click and a drag can be told apart and the bubble can settle on an edge
      alwaysOnTop: true,
      skipTaskbar: true,
      hasShadow: false,
      show: false,
      backgroundColor: '#00000000',
      ...(this.deps.icon !== undefined ? { icon: this.deps.icon } : {}),
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        // Live listening and speech must start without a user click, and keep going while the bubble is hidden or the app minimised.
        autoplayPolicy: 'no-user-gesture-required',
        backgroundThrottling: false,
      },
    });

    win.setAlwaysOnTop(true, 'floating');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

    const rendererUrl = process.env['ELECTRON_RENDERER_URL'];
    if (rendererUrl !== undefined) {
      void win.loadURL(rendererUrl);
    } else {
      // The built page, from the install folder at its own address (module workers will not start from a file:// page).
      void win.loadURL(APP_URL);
    }

    win.once('ready-to-show', () => {
      if (this.mode === 'bar') {
        win.setAlwaysOnTop(true, 'screen-saver');
        win.showInactive();
      } else if (this.mode === 'bubble' && this.deps.settings.get().showBubble) win.showInactive();
      log.info('orb window ready', { mode: this.mode, bounds: win.getBounds() });
    });

    // The close button (or Alt+F4) on the app window puts Eya away as a bubble; only "Quit Eya" ends her.
    win.on('close', (event) => {
      if (this.quitting) return;
      event.preventDefault();
      this.classic = false;
      this.setMode('bubble');
    });
    // (pressing somewhere else takes the keyboard out of the box)
    win.on('blur', () => {
      this.personIn = false;
    });
    win.on('closed', () => {
      this.win = null;
    });

    screen.on('display-metrics-changed', this.onDisplaysChanged);
    screen.on('display-removed', this.onDisplaysChanged);

    this.win = win;
    this.passing = false;
    if (this.deps.barOnly === true) {
      this.passTimer = setInterval(() => this.passThrough(), PASS_STEP_MS);
      this.passTimer.unref?.();
    }
    return win;
  }

  /** Where the floating bubble (or what the bar shows) is on the screen, null when hidden, so that a note can appear beside it. */
  bubbleBounds(): Rect | null {
    if (this.mode === 'bar') return this.shownRect();
    return this.deps.settings.get().showBubble ? { ...this.bubble } : null;
  }

  // ------------------------------------------------------------------------------------------------- the bar
  /** The page says what it is showing and where in the window: that takes the mouse, the rest lets it through. */
  setBarShape(rects: readonly Rect[]): void {
    this.barShape = rects;
    this.passThrough();
    if (this.live() !== null && this.mode === 'bar') {
      this.placedBar();
      this.sayWay();
    }
  }

  /** What is drawn in the window (window coordinates): just the box until the page has said. */
  private shape(): readonly Rect[] {
    return this.barShape !== null && this.barShape.length > 0 ? this.barShape : [barBox(this.barWay)];
  }

  /** What is drawn, on the screen, with the room for its shadow. */
  private shownRect(): Rect | null {
    const win = this.live();
    if (win === null) return null;
    const at = win.getBounds();
    const shown = this.shape();
    const left = Math.min(...shown.map((r) => r.x));
    const top = Math.min(...shown.map((r) => r.y));
    return barWithRoom({ x: at.x + left, y: at.y + top, width: Math.max(...shown.map((r) => r.x + r.width)) - left, height: Math.max(...shown.map((r) => r.y + r.height)) - top });
  }

  /** Lets the mouse through the window wherever nothing is drawn (and everywhere while a click of hers is on its way through). */
  private passThrough(): void {
    const win = this.live();
    if (win === null) return;
    const through = this.mode === 'bar' && (this.wayMade > 0 || (this.barDragging === null && !this.onShown(win, screen.getCursorScreenPoint())));
    if (through === this.passing) return;
    this.passing = through;
    win.setIgnoreMouseEvents(through);
  }

  private onShown(win: BrowserWindow, point: Point): boolean {
    const at = win.getBounds();
    const x = point.x - at.x;
    const y = point.y - at.y;
    return this.shape().some((r) => x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height);
  }

  private barRect(): Rect {
    return barWindow(this.barAt(), this.barWay);
  }

  private barAt(): BarPlace {
    const area = this.barArea();
    return barOnScreen(this.barPlace ?? barHome(area, BAR_TOP), area);
  }

  /** The screen the bar is on. */
  private barArea(): Rect {
    if (this.barPlace === null) return screen.getPrimaryDisplay().workArea;
    return screen.getDisplayNearestPoint({ x: Math.round(this.barPlace.cx), y: Math.round(this.barPlace.top) }).workArea;
  }

  /** The page lays out what it shows to suit where the bar is. */
  private sayWay(): void {
    this.live()?.webContents.send(IpcChannels.windowBarPlaced, { ...this.barWay, room: barRoom(this.barAt(), this.barArea(), this.barWay) });
  }

  /** The person took hold of the bar: it follows their pointer until they let go. */
  private beginBarDrag(win: BrowserWindow, moved: Point): void {
    if (this.barDragging !== null) return;
    const here = screen.getCursorScreenPoint();
    const cursor = { x: here.x - moved.x, y: here.y - moved.y };
    const from = barPlaceOf(win.getBounds(), this.barWay);
    const timer = setInterval(() => {
      const w = this.live();
      if (w === null || this.barDragging === null) return;
      if (Date.now() - this.barDragging.started > LONGEST_DRAG_MS) return this.endDrag();
      const now = screen.getCursorScreenPoint();
      // (not until the pointer has moved: a window shape that changes meanwhile keeps its own place)
      if (this.barPlace === null && now.x === cursor.x && now.y === cursor.y) return;
      this.barPlace = { cx: from.cx + now.x - cursor.x, top: from.top + now.y - cursor.y };
      w.setBounds(this.barRect(), false);
    }, SETTLE_STEP_MS);
    this.barDragging = { timer, started: Date.now() };
    this.passThrough();
    log.info('bar drag started', { from });
  }

  /** Let go: it stays there (or goes back to its first home when dropped close to it), and the place is remembered. */
  private endBarDrag(win: BrowserWindow | null): void {
    const drag = this.barDragging;
    this.barDragging = null;
    if (drag === null) return;
    clearInterval(drag.timer);
    if (win === null) return;
    // (what is on the screen is the truth: a bar held at an edge of the screen stays at that edge)
    const home = barHome(screen.getPrimaryDisplay().workArea, BAR_TOP);
    this.barPlace = barDropped(barPlaceOf(win.getBounds(), this.barWay), home);
    this.barShape = null;
    this.barWay = barLay(this.barAt(), this.barArea());
    this.deps.state.saveBar(this.barPlace);
    win.setBounds(this.barRect(), false);
    this.placedBar();
    this.sayWay();
    log.info('bar placed', { at: this.barPlace ?? 'home' });
  }

  /** Puts the bar in front with the keyboard in its box. */
  focusBar(): void {
    this.classic = false;
    this.setMode('bar', 'focus');
    this.personIn = true;
  }

  /**
   * She is about to work the screen: the bar is left out of her own pictures of it and gives the keyboard back to the window underneath, and
   * cannot take it again until she is done.
   */
  beginWork(): void {
    const win = this.live();
    if (win === null || this.mode !== 'bar') return;
    this.working = true;
    this.personIn = false;
    win.setContentProtection(true);
    if (win.isFocused()) win.blur();
    win.setFocusable(false);
  }

  endWork(): void {
    this.working = false;
    const win = this.live();
    if (win === null) return;
    win.setContentProtection(false);
    this.letType();
  }

  /** The bar can be typed in again (she is waiting for the person, or has finished). Nothing is brought to the front. */
  letType(): void {
    const win = this.live();
    if (win === null) return;
    win.setFocusable(true);
    win.setSkipTaskbar(this.mode !== 'app');
    if (this.mode === 'bar') win.setAlwaysOnTop(true, 'screen-saver');
  }

  /**
   * The person pressed in the box: the bar takes the keyboard whatever she is doing. Her own clicks pass through the bar (see makeWay), so this is
   * only ever the person. `typing` false: the drop-down took it, only so that a press anywhere else is noticed, and she does not wait for that.
   */
  takeKeyboard(typing = true): void {
    const win = this.live();
    if (win === null || this.mode !== 'bar') return;
    if (typing) this.personIn = true;
    // (only what needs changing: restyling a window that already has the keyboard can lose it)
    if (!win.isFocusable()) this.letType();
    if (!win.isFocused()) win.focus();
  }

  hasKeyboard(): boolean {
    return this.live()?.isFocused() === true;
  }

  /** The person is typing to her: their keyboard is in the box because they put it there. */
  personTyping(): boolean {
    return this.personIn && this.hasKeyboard();
  }

  /** While she works, the box gives the keyboard up again (they finished typing, or left it empty). */
  leaveKeyboard(): void {
    const win = this.live();
    if (win === null || this.mode !== 'bar' || !this.working) return;
    this.personIn = false;
    if (win.isFocused()) win.blur();
    win.setFocusable(false);
  }

  /** Is this point of the screen (real pixels) on the bar's window? */
  isOver(point: { readonly x: number; readonly y: number }): boolean {
    const win = this.live();
    if (win === null || this.mode !== 'bar' || !win.isVisible()) return false;
    const box = screen.dipToScreenRect(win, win.getBounds());
    return point.x >= box.x && point.x < box.x + box.width && point.y >= box.y && point.y < box.y + box.height;
  }

  /** Where the bar is changed: what hangs under it moves too. */
  onBarPlaced(listener: () => void): void {
    this.barListeners.add(listener);
  }

  private placedBar(): void {
    for (const listener of this.barListeners) listener();
  }

  /** A click of hers is about to land where the bar is: the bar lets it through. Returns how to stop doing that. */
  makeWay(point: { readonly x: number; readonly y: number }): () => void {
    if (!this.isOver(point)) return () => undefined;
    this.wayMade += 1;
    this.passThrough();
    let over = false;
    return () => {
      if (over) return;
      over = true;
      this.wayMade -= 1;
      this.passThrough();
    };
  }

  /** One of the older screens (settings and the rest), asked for by name from the tray. Closing it goes back to the bar. */
  openClassic(page?: string): void {
    this.classic = true;
    this.setMode('app', page);
  }

  // ----------------------------------------------------------------------------------------------- modes
  getModeState(): WindowModeState {
    return { mode: this.mode, anchor: this.anchor, maximized: this.maximize.maximized };
  }

  onModeChange(listener: (state: WindowModeState) => void): () => void {
    this.modeListeners.add(listener);
    return () => this.modeListeners.delete(listener);
  }

  /** Changes the window's shape. `page` says which screen of the full app to open on. */
  setMode(wanted: WindowMode, page?: string): void {
    const win = this.live();
    if (win === null) return;
    let mode = wanted;
    // As the bar, every other shape means "back to the bar" — except an older screen the person asked for by name.
    if (this.deps.barOnly === true && !(this.classic && mode === 'app')) {
      mode = 'bar';
      this.classic = false;
    }
    this.cancelSettle();
    if (this.dragging !== null || this.barDragging !== null) this.endDrag();

    // Asked for the app while it is already open and filling the screen (a task opening it, the tray): bring it forward, do not shrink it.
    if (mode === 'app' && this.mode === 'app' && this.maximize.maximized) {
      win.show();
      win.focus();
      this.announce(page);
      return;
    }

    // Coming out of an expanded shape, the bubble is wherever the expanded window says it is.
    if (this.mode === 'assistant') this.bubble = bubbleWithin(win.getBounds(), this.anchor);

    switch (mode) {
      case 'bar': {
        win.setBounds(this.barRect(), false);
        win.setSkipTaskbar(true);
        win.setFocusable(true);
        win.setAlwaysOnTop(true, 'screen-saver');
        if (page === 'focus') {
          win.show();
          win.focus();
        } else win.showInactive();
        break;
      }
      case 'bubble': {
        win.setBounds(this.bubble, false);
        win.setSkipTaskbar(true);
        win.setAlwaysOnTop(true, 'floating');
        if (this.deps.settings.get().showBubble) win.showInactive();
        else win.hide();
        break;
      }
      case 'assistant': {
        const area = this.workAreaOf(this.bubble);
        this.anchor = anchorOf(this.bubble, area);
        win.setBounds(expandedBounds(this.bubble, ASSISTANT_WINDOW, area, this.anchor), false);
        win.setSkipTaskbar(true);
        win.setAlwaysOnTop(true, 'floating');
        win.show();
        win.focus();
        break;
      }
      case 'app': {
        const area = this.workAreaOf(this.mode === 'bubble' ? this.bubble : win.getBounds());
        win.setBounds(this.maximize.maximized ? { ...area } : appBounds(area), false);
        win.setSkipTaskbar(false);
        win.setAlwaysOnTop(false);
        win.show();
        win.focus();
        break;
      }
    }
    this.mode = mode;
    log.info('window mode', { mode, anchor: this.anchor, bounds: win.getBounds() });
    this.announce(page);
  }

  /** The maximize button of the full app: fill the screen's work area, or go back to the usual size and place. */
  toggleMaximize(): void {
    const win = this.live();
    if (win === null || this.mode !== 'app') return;
    const here = win.getBounds();
    const next = toggledMaximize(this.maximize, here, this.workAreaOf(here));
    this.maximize = next.state;
    win.setBounds(next.bounds, false);
    win.focus();
    log.info('app window', { maximized: next.state.maximized, bounds: next.bounds });
    this.announce();
  }

  /** The shortcut: bubble ⇄ quick assistant; from the full app, back to the bubble. */
  toggleAssistant(): void {
    if (this.deps.barOnly === true) return this.focusBar();
    this.setMode(this.mode === 'bubble' ? 'assistant' : 'bubble');
  }

  /** Opens the full app, from anywhere (the tray, a second launch). */
  openApp(page?: string): void {
    if (this.deps.barOnly === true) return this.focusBar();
    this.setMode('app', page);
  }

  // ------------------------------------------------------------------------------------------- dragging
  /** The pointer went down on the bubble or the bar and started to move: follow the pointer until it is let go. */
  beginDrag(moved: Point = { x: 0, y: 0 }): void {
    const win = this.live();
    if (win !== null && this.mode === 'bar') return this.beginBarDrag(win, moved);
    if (win === null || this.mode !== 'bubble' || this.dragging !== null) return;
    this.cancelSettle();
    const cursor = screen.getCursorScreenPoint();
    const start = win.getBounds();
    const timer = setInterval(() => {
      const w = this.live();
      if (w === null || this.dragging === null) return;
      w.setBounds(dragged(this.dragging.start, this.dragging.cursor, screen.getCursorScreenPoint()), false);
    }, SETTLE_STEP_MS);
    this.dragging = { cursor, start, timer };
    log.info('bubble drag started', { from: { x: start.x, y: start.y } });
  }

  /** Let go: settle against the nearer edge of the screen it was dropped on, and remember the place. */
  endDrag(): void {
    const win = this.live();
    if (this.barDragging !== null) return this.endBarDrag(win);
    const drag = this.dragging;
    this.dragging = null;
    if (drag !== null) clearInterval(drag.timer);
    if (win === null || drag === null) return;
    const here = win.getBounds();
    const target = snapToEdge(here, this.workAreaOf(here));
    this.settleTo(here, target);
  }

  private settleTo(from: Rect, to: Rect): void {
    const win = this.live();
    if (win === null) return;
    const started = Date.now();
    this.cancelSettle();
    this.settling = setInterval(() => {
      const w = this.live();
      if (w === null) return this.cancelSettle();
      const t = (Date.now() - started) / SETTLE_MS;
      w.setBounds(between(from, to, t), false);
      if (t >= 1) {
        this.cancelSettle();
        w.setBounds(to, false);
        this.rest(to);
      }
    }, SETTLE_STEP_MS);
  }

  private cancelSettle(): void {
    if (this.settling !== null) clearInterval(this.settling);
    this.settling = null;
  }

  private rest(at: Rect): void {
    this.bubble = { x: at.x, y: at.y, ...BUBBLE_WINDOW };
    this.deps.state.saveBubble(this.bubble);
    log.info('bubble settled', { at: { x: at.x, y: at.y } });
  }

  // --------------------------------------------------------------------------------------------- others
  setState(state: OrbState): void {
    const win = this.live();
    if (win === null) return;
    win.webContents.send(IpcChannels.setOrbState, state);
  }

  /** Applies the "show the bubble" choice right away when the window is in its bubble shape. */
  applySettings(): void {
    const win = this.live();
    if (win === null || this.mode !== 'bubble') return;
    if (this.deps.settings.get().showBubble) win.showInactive();
    else win.hide();
  }

  hide(): void {
    this.win?.hide();
  }

  /** A second launch of Eya (or anything that just wants her up): show the full app. */
  show(): void {
    this.openApp();
  }

  /** The app is really quitting: let the window close for good. */
  prepareToQuit(): void {
    this.quitting = true;
  }

  destroy(): void {
    screen.off('display-metrics-changed', this.onDisplaysChanged);
    screen.off('display-removed', this.onDisplaysChanged);
    this.cancelSettle();
    if (this.passTimer !== null) clearInterval(this.passTimer);
    this.passTimer = null;
    if (this.dragging !== null) clearInterval(this.dragging.timer);
    if (this.barDragging !== null) clearInterval(this.barDragging.timer);
    if (this.win !== null && !this.win.isDestroyed()) this.win.destroy();
    this.win = null;
  }

  // --------------------------------------------------------------------------------------------- helpers
  private live(): BrowserWindow | null {
    return this.win !== null && !this.win.isDestroyed() ? this.win : null;
  }

  private announce(page?: string): void {
    const win = this.live();
    const state: WindowModeState = { ...this.getModeState(), ...(page !== undefined ? { page } : {}) };
    win?.webContents.send(IpcChannels.windowMode, state);
    for (const l of this.modeListeners) l(state);
  }

  private workAreaOf(r: Rect): Rect {
    return screen.getDisplayMatching(r).workArea;
  }

  /** Where the bubble was left last time — or its first home, if that screen is gone. */
  private restoredBubble(): Rect {
    const saved: Point | null = this.deps.state.load();
    if (saved !== null) {
      const rect: Rect = { ...saved, ...BUBBLE_WINDOW };
      if (screen.getAllDisplays().some((d) => overlaps(rect, d.workArea))) return snapToEdge(rect, this.workAreaOf(rect));
    }
    return defaultBubble(screen.getPrimaryDisplay().workArea);
  }

  /** A screen was unplugged or its size changed: keep the bubble reachable. */
  private readonly onDisplaysChanged = (): void => {
    const win = this.live();
    if (win === null || this.dragging !== null) return;
    const onSomeScreen = screen.getAllDisplays().some((d) => overlaps(this.bubble, d.workArea));
    this.bubble = onSomeScreen ? snapToEdge(this.bubble, this.workAreaOf(this.bubble)) : defaultBubble(screen.getPrimaryDisplay().workArea);
    this.deps.state.saveBubble(this.bubble);
    if (this.mode === 'bar') {
      this.barWay = barLay(this.barAt(), this.barArea());
      win.setBounds(this.barRect(), false);
      this.sayWay();
    } else if (this.mode === 'bubble') win.setBounds(this.bubble, false);
    else if (this.mode === 'assistant') this.setMode('assistant');
    else if (this.maximize.maximized) win.setBounds(this.workAreaOf(win.getBounds()), false);
    else win.setBounds(clampRect(win.getBounds(), this.workAreaOf(win.getBounds())), false);
    log.info('screens changed; bubble kept on screen', { bubble: this.bubble });
  };
}
