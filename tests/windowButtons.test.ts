import { describe, it, expect } from 'vitest';
import { createLedWindowActions } from '../src/main/screen/windowButtons';
import type { Hands, ElementInfo, HandsResult } from '../src/main/screen/inputDriver';
import type { WindowControl, WindowInfo } from '../src/main/windowsApi/windowControl';
import { createWindowTools } from '../src/main/tools/impl/windowTools';
import type { LedWindowActions, LedWindowResult } from '../src/main/screen/windowButtons';

const OK: HandsResult = { ok: true, value: 'OK' };
const noSleep = async (): Promise<void> => undefined;
const win = (over: Partial<WindowInfo> & { handle: number }): WindowInfo => ({ pid: over.handle, process: 'notepad', state: 'normal', foreground: true, width: 800, height: 600, title: 'Untitled - Notepad', ...over });

interface Rig {
  calls: string[];
  /** The title-bar buttons box Windows draws, when it draws one. */
  caption: { left: number; top: number; right: number; bottom: number } | null;
  box: { left: number; top: number; right: number; bottom: number; kind: string; name: string } | null;
  under: ElementInfo | null;
  move: HandsResult;
  click: HandsResult;
  window: WindowInfo | null;
}

function rig(over: Partial<Rig> = {}): { r: Rig; hands: Hands; control: WindowControl } {
  const r: Rig = {
    calls: [],
    caption: null,
    box: { left: 1000, top: 10, right: 1046, bottom: 40, kind: 'Button', name: 'Close' },
    under: { window: 7, pid: 7, type: 'Button', name: 'Close', password: false },
    move: OK,
    click: OK,
    window: win({ handle: 7 }),
    ...over,
  };
  const hands = {
    move: async (x: number, y: number) => (r.calls.push(`move ${x},${y}`), r.move),
    click: async (x: number, y: number) => (r.calls.push(`click ${x},${y}`), r.click),
    under: async () => r.under,
    virtualScreen: async () => ({ left: 0, top: 0, width: 2560, height: 1080 }),
    windowRect: async () => ({ left: 910, top: 258, right: 2342, bottom: 1006 }),
    captionButtons: async () => r.caption,
    findControl: async (_h: number, names: readonly string[], kind?: string) => (r.calls.push(`find ${names.join('|')} ${kind ?? ''}`), r.box),
  } as unknown as Hands;
  const control: WindowControl = {
    list: async () => (r.window === null ? [] : [r.window]),
    info: async () => r.window,
    act: async (_h, action) => (r.calls.push(`api ${action}`), { after: r.window, sent: true }),
  };
  return { r, hands, control };
}

describe('pressing a window button with the cursor, for a window Windows draws the title bar of', () => {
  const caption = { left: 2157, top: 258, right: 2342, bottom: 295 }; // three buttons, about 62 px each
  const titleBar: ElementInfo = { window: 7, pid: 7, type: 'TitleBar', name: 'Untitled - Notepad', password: false };

  it('presses the middle of the right third for each button', async () => {
    for (const [action, x] of [['minimize', 2188], ['maximize', 2250], ['restore', 2250], ['close', 2311]] as const) {
      const { r, hands, control } = rig({ caption, under: titleBar });
      expect(await createLedWindowActions({ hands, control, sleep: noSleep }).act(7, action)).toBe('ok');
      expect(r.calls.find((c) => c.startsWith('click '))).toBe(`click ${x},277`);
    }
  });

  it('aims at the part of a maximised window\'s buttons that shows (they reach above the top of the screen)', async () => {
    const { r, hands, control } = rig({ caption: { left: 1734, top: -9, right: 1919, bottom: 28 }, under: titleBar });
    (hands as unknown as { windowRect: () => Promise<unknown> }).windowRect = async () => ({ left: 0, top: 0, right: 1920, bottom: 1030 });
    await createLedWindowActions({ hands, control, sleep: noSleep }).act(7, 'close');
    expect(r.calls.find((c) => c.startsWith('click'))).toBe('click 1888,14');
  });

  it('does not use the accessibility tree to move the cursor: it can be a button off in an older app, and the box says where Windows drew them', async () => {
    const { r, hands, control } = rig({ caption, under: { ...titleBar, type: 'Button', name: 'Minimize' } });
    expect(await createLedWindowActions({ hands, control, sleep: noSleep }).act(7, 'minimize')).toBe('ok');
    expect(r.calls.some((c) => c.startsWith('find'))).toBe(false);
  });

  it('does not press a button that is off the screen (the mouse would stop at the edge and press something else there)', async () => {
    const { r, hands, control } = rig({ caption: { left: 2700, top: 258, right: 2885, bottom: 295 }, under: titleBar });
    expect(await createLedWindowActions({ hands, control, sleep: noSleep }).act(7, 'close')).toBe('skipped');
    expect(r.calls.some((c) => c.startsWith('click'))).toBe(false);
  });

  it('does not press when another window is drawn over the button', async () => {
    const { r, hands, control } = rig({ caption, under: { window: 99, pid: 99, type: 'Pane', name: '', password: false } });
    expect(await createLedWindowActions({ hands, control, sleep: noSleep }).act(7, 'close')).toBe('skipped');
    expect(r.calls.some((c) => c.startsWith('click'))).toBe(false);
  });

  it('never presses Close for any other button: where the tree says Close, a minimise or maximise is not pressed', async () => {
    for (const action of ['minimize', 'maximize', 'restore'] as const) {
      const { r, hands, control } = rig({ caption, under: { ...titleBar, type: 'Button', name: 'Close' } });
      expect(await createLedWindowActions({ hands, control, sleep: noSleep }).act(7, action)).toBe('skipped');
      expect(r.calls.some((c) => c.startsWith('move') || c.startsWith('click'))).toBe(false);
    }
  });
});

describe('pressing a window button with the cursor, for an app that draws its own', () => {
  it('goes to the Close button in the title bar and presses it', async () => {
    const { r, hands, control } = rig();
    expect(await createLedWindowActions({ hands, control, sleep: noSleep }).act(7, 'close')).toBe('ok');
    expect(r.calls.filter((c) => !c.startsWith('hit'))).toEqual(['find Close Button', 'move 1023,25', 'click 1023,25']);
  });

  it('asks for the right button for each action (Restore is also called Restore Down)', async () => {
    const { r, hands, control } = rig({ box: { left: 900, top: 10, right: 946, bottom: 40, kind: 'Button', name: 'Maximize' }, under: { window: 7, pid: 7, type: 'Button', name: 'Maximize', password: false } });
    const led = createLedWindowActions({ hands, control, sleep: noSleep });
    expect(await led.act(7, 'maximize')).toBe('ok');
    expect(r.calls.filter((c) => !c.startsWith('hit'))[0]).toBe('find Maximize Button');
    r.calls.length = 0;
    expect(await led.act(7, 'restore')).toBe('skipped'); // (the pretend window has no Restore button: under it is "Maximize")
    expect(r.calls.filter((c) => !c.startsWith('hit'))[0]).toBe('find Restore|Restore Down Button');
  });

  it('brings a window that is behind or shrunk to the task bar forward first, so there is a button to press', async () => {
    const { r, hands, control } = rig({ window: win({ handle: 7, foreground: false, state: 'minimized' }) });
    await createLedWindowActions({ hands, control, sleep: noSleep }).act(7, 'close');
    expect(r.calls[0]).toBe('api focus');
  });

  it('presses nothing when what is under the cursor is not that button (another window came over it, a different control)', async () => {
    for (const under of [
      { window: 99, pid: 99, type: 'Button', name: 'Close', password: false },
      { window: 7, pid: 7, type: 'Edit', name: 'Close', password: false },
      { window: 7, pid: 7, type: 'Button', name: 'Delete everything', password: false },
      null,
    ]) {
      const { r, hands, control } = rig({ under });
      expect(await createLedWindowActions({ hands, control, sleep: noSleep }).act(7, 'close')).toBe('skipped');
      expect(r.calls.some((c) => c.startsWith('click'))).toBe(false);
    }
  });

  it('leaves it to the ordinary way when the window has no such button, or is gone', async () => {
    expect(await createLedWindowActions({ ...rig({ box: null }), sleep: noSleep }).act(7, 'close')).toBe('skipped');
    const gone = rig({ window: null });
    expect(await createLedWindowActions({ hands: gone.hands, control: gone.control, sleep: noSleep }).act(7, 'close')).toBe('skipped');
    const b = rig();
    expect(await createLedWindowActions({ hands: b.hands, control: b.control, sleep: noSleep }).act(7, 'focus')).toBe('skipped');
  });

  it('stops when the person takes the mouse', async () => {
    const { hands, control } = rig({ move: { ok: false, why: 'interrupted', detail: 'moved by hand' } });
    expect(await createLedWindowActions({ hands, control, sleep: noSleep }).act(7, 'close')).toBe('interrupted');
  });
});

describe('the window tool with the cursor', () => {
  function toolWith(led: LedWindowActions, windows: { current: WindowInfo | null }, api: string[]) {
    const control: WindowControl = {
      list: async () => (windows.current === null ? [] : [windows.current]),
      info: async () => windows.current,
      act: async (_h, action) => (api.push(action), { after: windows.current, sent: true }),
    };
    const tools = createWindowTools({ control, ownPids: () => [], led });
    return tools.find((t) => t.schema.name === 'window_control')!;
  }

  it('closes a window by pressing its button, and says Closed only when Windows shows it gone', async () => {
    const windows = { current: win({ handle: 7 }) as WindowInfo | null };
    const api: string[] = [];
    const tool = toolWith({ act: async () => ((windows.current = null), 'ok' as LedWindowResult) }, windows, api);
    const r = await tool.execute({ action: 'close', window: 'Notepad' });
    expect(r).toMatchObject({ ok: true, summary: 'Closed Notepad' });
    expect(api).toEqual([]); // Windows was not asked as well
  });

  it('a window that stays open after its button was pressed (unsaved work) is reported as such, and the button is not pressed again', async () => {
    const windows = { current: win({ handle: 7 }) as WindowInfo | null };
    const api: string[] = [];
    let pressed = 0;
    const tool = toolWith({ act: async () => (pressed++, 'ok' as LedWindowResult) }, windows, api);
    const r = await tool.execute({ action: 'close', window: 'Notepad' });
    expect(r).toMatchObject({ ok: false, summary: 'still open' });
    expect(pressed).toBe(1);
    expect(api).toEqual([]);
  }, 10_000);

  it('asks Windows when the cursor could not (no button of that name)', async () => {
    const windows = { current: win({ handle: 7 }) as WindowInfo | null };
    const api: string[] = [];
    const tool = toolWith({ act: async () => 'skipped' as LedWindowResult }, windows, api);
    windows.current = win({ handle: 7 });
    const control = (await tool.execute({ action: 'minimize', window: 'Notepad' })) as { ok: boolean };
    expect(api).toEqual(['minimize']);
    expect(control.ok).toBe(false); // (the pretend window never changed state)
  });

  it('says the person took over, and does nothing else', async () => {
    const windows = { current: win({ handle: 7 }) as WindowInfo | null };
    const api: string[] = [];
    const tool = toolWith({ act: async () => 'interrupted' as LedWindowResult }, windows, api);
    const r = await tool.execute({ action: 'close', window: 'Notepad' });
    expect(r).toMatchObject({ ok: false, summary: 'you took over' });
    expect(api).toEqual([]);
  });
});
