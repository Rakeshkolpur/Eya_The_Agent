import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NotesWindow } from '../src/main/notes/NotesWindow';

// The black notes by the bar, with the window and the screen pretended.
const seen = vi.hoisted(() => ({ handlers: new Map<string, (...args: unknown[]) => void>(), bounds: { x: 0, y: 0, width: 0, height: 0 } }));
vi.mock('electron', () => ({
  ipcMain: { on: (channel: string, handler: (...args: unknown[]) => void) => void seen.handlers.set(channel, handler) },
  screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1366, height: 728 } }), getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1366, height: 728 } }) },
  BrowserWindow: class {
    readonly webContents = { send: () => undefined, on: () => undefined, setWindowOpenHandler: () => undefined };
    isDestroyed = () => false;
    isVisible = () => true;
    setBounds = (b: typeof seen.bounds) => void (seen.bounds = b);
    getBounds = () => seen.bounds;
    setAlwaysOnTop = () => undefined;
    setMenu = () => undefined;
    setContentProtection = () => undefined;
    setOpacity = () => undefined;
    showInactive = () => undefined;
    hide = () => undefined;
    destroy = () => undefined;
    on = () => undefined;
    loadURL = async () => undefined;
  },
}));

let bar = { x: 561, y: 4, width: 244, height: 68 };
function shown(): typeof seen.bounds {
  const notes = new NotesWindow({ preloadPath: 'p', anchor: () => bar, settings: () => ({ enabled: true, opacity: 1 }), answer: () => undefined });
  notes.show('info', 'Something to read.');
  const win = (notes as unknown as { win: { webContents: unknown } }).win;
  seen.handlers.get('eya:notes:ready')?.({ sender: win.webContents });
  return seen.bounds;
}

beforeEach(() => seen.handlers.clear());

describe('where the black notes go', () => {
  it('hang under the bar', () => {
    bar = { x: 561, y: 4, width: 244, height: 68 };
    expect(shown()).toMatchObject({ x: 475, y: 58 });
  });

  it('go above it when it was dragged too low for them', () => {
    bar = { x: 561, y: 650, width: 244, height: 68 };
    const at = shown();
    expect(at.y + at.height).toBe(658);
  });
});
