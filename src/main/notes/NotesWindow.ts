import { BrowserWindow, ipcMain, screen } from 'electron';
import { rootLogger } from '@main/logging/logger';
import { NoteBoard } from './NoteBoard';
import type { NoteKind } from './NoteBoard';
import { NOTES_HTML } from './notesHtml';

const log = rootLogger.child('notes');

/** The card is as wide as the bar when it is wide, plus room for its shadow. */
const WIDTH = 416;
/** How far the window reaches up into the empty room under the bar. */
const TUCK = 14;
/** The empty room round the cards, inside their window. */
const PADDING = 8;

export interface NotesDeps {
  readonly preloadPath: string;
  /** Where the bar is (null when there is none): what she says hangs under it. */
  readonly anchor: () => { readonly x: number; readonly y: number; readonly width: number; readonly height: number } | null;
  readonly settings: () => { readonly enabled: boolean; readonly opacity: number };
  /** One of the buttons under a note was pressed. */
  readonly answer: (words: string) => void;
}

/**
 * Something of Eya's to read, by her bar: black, and there until closed or 90 seconds old. The window never takes the keyboard, is left out of screen captures (so it is never
 * in her own picture of the screen), can be dragged, and steps aside when she clicks where it is. Closing it never stops anything.
 */
export class NotesWindow {
  private win: BrowserWindow | null = null;
  private loaded = false;
  private height = 90;
  /** Where the person dragged it to; kept until everything is closed. */
  private moved: { x: number; y: number } | null = null;
  private readonly board = new NoteBoard(() => this.render());

  constructor(private readonly deps: NotesDeps) {
    const mine = (event: Electron.IpcMainEvent): boolean => this.win !== null && !this.win.isDestroyed() && event.sender === this.win.webContents;
    ipcMain.on('eya:notes:ready', (e) => {
      if (!mine(e)) return;
      this.loaded = true;
      this.render();
    });
    ipcMain.on('eya:notes:size', (e, height: unknown) => {
      if (!mine(e) || typeof height !== 'number' || !Number.isFinite(height)) return;
      this.height = Math.max(30, Math.min(720, Math.round(height)));
      this.place();
    });
    ipcMain.on('eya:notes:close', (e, id: unknown) => {
      if (!mine(e) || typeof id !== 'number') return;
      this.board.close(id);
      this.render();
    });
    ipcMain.on('eya:notes:answer', (e, id: unknown, words: unknown) => {
      if (!mine(e) || typeof id !== 'number' || typeof words !== 'string' || this.board.get(id)?.choices.includes(words) !== true) return;
      this.board.close(id);
      this.render();
      this.deps.answer(words);
    });
    ipcMain.on('eya:notes:move', (e, dx: unknown, dy: unknown) => {
      if (!mine(e) || typeof dx !== 'number' || typeof dy !== 'number' || !Number.isFinite(dx + dy)) return;
      const bounds = this.win!.getBounds();
      this.moved = { x: bounds.x + Math.round(dx), y: bounds.y + Math.round(dy) };
      this.place();
    });
  }

  show(kind: NoteKind, text: string, choices?: readonly string[]): void {
    if (!this.deps.settings().enabled) return;
    this.board.add(kind, text, choices);
    this.render();
  }

  drop(...kinds: readonly NoteKind[]): void {
    const before = this.board.list().length;
    this.board.drop(...kinds);
    if (this.board.list().length !== before) this.render();
  }

  /** The bar grew, shrank or moved. */
  follow(): void {
    if (this.board.list().length > 0) this.place();
  }

  /** Switched off or the transparency changed. */
  applySettings(): void {
    const settings = this.deps.settings();
    if (!settings.enabled) this.board.drop('info', 'done', 'error', 'ask', 'turn');
    if (this.win !== null && !this.win.isDestroyed()) this.win.setOpacity(settings.opacity);
    this.render();
  }

  /** Steps out of the way of a click of hers there; returns how to come back. */
  clearWay(point: { readonly x: number; readonly y: number }): () => void {
    const win = this.win;
    if (win === null || win.isDestroyed() || !win.isVisible()) return () => undefined;
    const b = screen.dipToScreenRect(win, win.getBounds());
    if (point.x < b.x || point.x > b.x + b.width || point.y < b.y || point.y > b.y + b.height) return () => undefined;
    win.hide();
    return () => {
      if (!win.isDestroyed() && this.board.list().length > 0) win.showInactive();
    };
  }

  private render(): void {
    if (this.board.list().length === 0) {
      this.moved = null;
      // (cleared too, so that nothing old flashes up the next time)
      if (this.loaded) this.win?.webContents.send('eya:notes:show', { notes: [] });
      this.win?.hide();
      return;
    }
    const win = this.ensure();
    if (!this.loaded) return;
    win.webContents.send('eya:notes:show', { notes: this.board.list() });
    this.place();
    if (!win.isVisible()) win.showInactive();
  }

  private place(): void {
    const win = this.win;
    if (win === null || win.isDestroyed()) return;
    const bar = this.deps.anchor();
    const area = (bar === null ? screen.getPrimaryDisplay() : screen.getDisplayNearestPoint({ x: bar.x, y: bar.y })).workArea;
    const height = Math.min(this.height, area.height);
    // (under the bar; above it when the person has dragged the bar so low that there is no room under it)
    const under = bar === null ? area.y : bar.y + bar.height - TUCK;
    const hang = bar === null || under + height <= area.y + area.height ? under : bar.y - height + PADDING;
    const at = this.moved ?? { x: bar === null ? Math.round(area.x + (area.width - WIDTH) / 2) : Math.round(bar.x + bar.width / 2 - WIDTH / 2), y: hang };
    const x = Math.max(area.x, Math.min(at.x, area.x + area.width - WIDTH));
    const y = Math.max(area.y, Math.min(at.y, area.y + area.height - height));
    win.setBounds({ x, y, width: WIDTH, height }, false);
  }

  private ensure(): BrowserWindow {
    if (this.win !== null && !this.win.isDestroyed()) return this.win;
    this.loaded = false;
    const win = new BrowserWindow({
      width: WIDTH,
      height: this.height,
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      focusable: false, // pressing its buttons must not take the keyboard away from what the person is typing
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      title: 'Eya note',
      webPreferences: { preload: this.deps.preloadPath, contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
    });
    win.setAlwaysOnTop(true, 'floating');
    win.setMenu(null);
    win.setContentProtection(true);
    win.setOpacity(this.deps.settings().opacity);
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.on('closed', () => {
      if (this.win === win) this.win = null;
    });
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(NOTES_HTML)}`).catch((err: unknown) => log.warn('the note could not load', { err: String(err) }));
    this.win = win;
    return win;
  }

  dispose(): void {
    this.board.drop('info', 'done', 'error', 'ask', 'turn');
    if (this.win !== null && !this.win.isDestroyed()) this.win.destroy();
    this.win = null;
  }
}
