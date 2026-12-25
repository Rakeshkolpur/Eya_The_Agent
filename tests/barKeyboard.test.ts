import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrbWindow } from '../src/main/windows/OrbWindow';

// The bar's window pretended: who has the keyboard, and when the mouse goes through it.
const win = vi.hoisted(() => ({ focused: false, focusable: true, through: false, bounds: { x: 0, y: 0, width: 0, height: 0 }, resized: 0, pointer: { x: 0, y: 0 } }));
vi.mock('electron', () => ({
  app: { getAppPath: () => '.', isPackaged: false, getPath: () => '.' },
  protocol: {},
  net: {},
  screen: {
    getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1366, height: 728 } }),
    getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1366, height: 728 } }),
    getCursorScreenPoint: () => win.pointer,
    dipToScreenRect: (_w: unknown, r: unknown) => r,
    on: () => undefined,
    off: () => undefined,
  },
  BrowserWindow: class {
    readonly webContents = { send: () => undefined };
    constructor(at: typeof win.bounds) {
      win.bounds = { x: at.x, y: at.y, width: at.width, height: at.height };
    }
    isDestroyed = () => false;
    isVisible = () => true;
    isFocused = () => win.focused;
    isFocusable = () => win.focusable;
    focus = () => void (win.focused = true);
    blur = () => void (win.focused = false);
    getBounds = () => win.bounds;
    setBounds = (next: typeof win.bounds) => {
      win.resized += 1;
      win.bounds = next;
    };
    setIgnoreMouseEvents = (on: boolean) => void (win.through = on);
    setFocusable = (on: boolean) => void (win.focusable = on);
    setContentProtection = () => undefined;
    setSkipTaskbar = () => undefined;
    setAlwaysOnTop = () => undefined;
    setVisibleOnAllWorkspaces = () => undefined;
    loadURL = async () => undefined;
    destroy = () => undefined;
    once = () => undefined;
    on = () => undefined;
  },
}));

let orb: OrbWindow;
beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(win, { focused: false, focusable: true, through: false, resized: 0, pointer: { x: 0, y: 0 } });
  orb = new OrbWindow({ settings: {} as never, state: { load: () => null, loadBar: () => null, saveBar: () => undefined } as never, barOnly: true });
  orb.create();
});
afterEach(() => {
  orb.destroy();
  vi.useRealTimers();
});

describe('who has the keyboard, the box or the drop-down', () => {
  it('counts a press in the box as typing to her', () => {
    orb.takeKeyboard();
    expect(orb.hasKeyboard()).toBe(true);
    expect(orb.personTyping()).toBe(true);
  });

  it('takes the keyboard for the drop-down without making her wait, even while she works', () => {
    orb.beginWork();
    orb.takeKeyboard(false);
    expect(orb.hasKeyboard()).toBe(true);
    expect(orb.personTyping()).toBe(false);
  });
});

describe('the bar’s window, one size all the time', () => {
  /** Move the pointer to a place in the window and let the window notice. */
  const pointAt = (x: number, y: number) => {
    win.pointer = { x: win.bounds.x + x, y: win.bounds.y + y };
    vi.advanceTimersByTime(40);
  };
  const box = { x: 140, y: 4, width: 220, height: 46 };
  const menu = { x: 60, y: 58, width: 380, height: 500 };

  it('lets the mouse through everywhere but what it shows, and is not resized when that changes', () => {
    orb.setBarShape([box]);
    pointAt(250, 25);
    expect(win.through).toBe(false);
    pointAt(250, 300);
    expect(win.through).toBe(true);
    orb.setBarShape([box, menu]);
    expect(win.through).toBe(false);
    pointAt(10, 300);
    expect(win.through).toBe(true);
    expect(win.resized).toBe(0);
  });

  it('can be pressed on its box before the page has said anything', () => {
    pointAt(250, 25);
    expect(win.through).toBe(false);
    pointAt(20, 400);
    expect(win.through).toBe(true);
  });

  it('steps aside for a click of hers, whatever is under the pointer, and comes back', () => {
    orb.setBarShape([box]);
    pointAt(250, 25);
    const back = orb.makeWay({ x: win.bounds.x + 250, y: win.bounds.y + 25 });
    vi.advanceTimersByTime(100);
    expect(win.through).toBe(true);
    back();
    back();
    expect(win.through).toBe(false);
  });

  it('keeps hold of the mouse while it is being dragged', () => {
    orb.setBarShape([box]);
    pointAt(250, 25);
    orb.beginDrag();
    pointAt(250, 600);
    expect(win.through).toBe(false);
    orb.endDrag();
  });

  it('says where what it shows is, for the notes that hang by it', () => {
    orb.setBarShape([box, menu]);
    expect(orb.bubbleBounds()).toEqual({ x: win.bounds.x + 48, y: win.bounds.y, width: 404, height: 576 });
    orb.setBarShape([box]);
    expect(orb.bubbleBounds()).toEqual({ x: win.bounds.x + 128, y: win.bounds.y, width: 244, height: 68 });
  });
});
