import { describe, expect, it } from 'vitest';
import { createHands } from '../src/main/screen/inputDriver';
import type { ElementInfo, Hands, HandsResult, Point } from '../src/main/screen/inputDriver';
import { CommunicationPolicy } from '../src/main/privacy/communicationAccess';
import { clickReason, createDesktopTools, looksLikeCardNumber } from '../src/main/tools/impl/desktopTools';
import type { DesktopToolDeps } from '../src/main/tools/impl/desktopTools';
import type { Tool, ToolResult } from '../src/main/tools/types';
import type { WindowControl, WindowInfo } from '../src/main/windowsApi/windowControl';

/**
 * Eya's hands, with a stand-in for the real mouse and keyboard: what she asks them to do, in what order, and what she refuses to do at all.
 */

const OK: HandsResult = { ok: true, value: 'OK' };
const win = (over: Partial<WindowInfo> & { handle: number }): WindowInfo => ({ pid: over.handle, process: 'notepad', state: 'normal', foreground: false, width: 800, height: 600, title: 'Untitled - Notepad', ...over });
const element = (over: Partial<ElementInfo> = {}): ElementInfo => ({ window: 100, pid: 100, type: 'Button', name: 'OK', password: false, ...over });

interface Stand extends Hands {
  readonly calls: string[];
  under: Hands['under'];
  focused: Hands['focused'];
  result: HandsResult;
  taskbarRect: { left: number; top: number; right: number; bottom: number } | null;
  focusQueue: Array<ElementInfo | null>;
  frontQueue: Array<{ window: number; pid: number } | null>;
  front: { window: number; pid: number } | null;
}

function stand(over: Partial<Stand> = {}): Stand {
  const calls: string[] = [];
  const s: Stand = {
    calls,
    result: OK,
    taskbarRect: { left: 0, top: 1030, right: 1920, bottom: 1080 },
    focusQueue: [],
    frontQueue: [],
    front: { window: 1, pid: 50 },
    under: async () => element(),
    focused: async () => (s.focusQueue.length > 0 ? (s.focusQueue.shift() as ElementInfo | null) : element({ type: 'Edit', name: 'Text editor', pid: 100 })),
    move: async (x, y) => (calls.push(`move ${x},${y}`), s.result),
    click: async (x, y, how) => (calls.push(`click ${x},${y} ${how?.button ?? 'left'} x${how?.count ?? 1}`), s.result),
    drag: async (a: Point, b: Point) => (calls.push(`drag ${a.x},${a.y}->${b.x},${b.y}`), s.result),
    scroll: async (x, y, n) => (calls.push(`scroll ${x},${y} ${n}`), s.result),
    type: async (text) => (calls.push(`type ${text}`), s.result),
    key: async (combo) => (calls.push(`key ${combo}`), s.result),
    foreground: async () => (s.frontQueue.length > 0 ? (s.frontQueue.shift() as { window: number; pid: number } | null) : s.front),
    where: async () => ({ x: 1, y: 1 }),
    screenSize: async () => ({ width: 1920, height: 1080 }),
    taskbar: async () => s.taskbarRect,
    windowRect: async () => null,
    virtualScreen: async () => ({ left: 0, top: 0, width: 1920, height: 1080 }),
    captionButtons: async () => null,
    findControl: async () => null,
    close: () => undefined,
    ...over,
  };
  return s;
}

const chatsOff = new CommunicationPolicy(() => ({ enabled: false, apps: {} }));

function build(hands: Stand, windows: WindowInfo[], extra: Partial<DesktopToolDeps> = {}): { tools: Record<string, Tool>; windows: WindowInfo[] } {
  const control: WindowControl = { list: async () => windows, info: async (h) => windows.find((w) => w.handle === h) ?? null, act: async () => ({ after: null, sent: false }) };
  let t = 0;
  const made = createDesktopTools({
    hands,
    control,
    policy: chatsOff,
    ownPids: () => [4242],
    appLookup: async (name) => (name.toLowerCase() === 'notepad' ? 'Notepad' : null),
    sleep: async (ms) => {
      t += ms;
    },
    now: () => t,
    ...extra,
  });
  return { tools: Object.fromEntries(made.map((x) => [x.schema.name, x])), windows };
}

const text = (r: ToolResult): string => JSON.stringify(r);

describe('desktop_mouse', () => {
  it('glides to the place and clicks it (right and double too), and says what was under the cursor', async () => {
    const h = stand();
    const { tools } = build(h, [win({ handle: 100 })]);
    const mouse = tools['desktop_mouse'] as Tool;
    expect(await mouse.execute({ x: 300, y: 400 })).toMatchObject({ ok: true, summary: 'clicked', data: { at: { x: 300, y: 400 }, over: 'Button "OK"' } });
    await mouse.execute({ x: 5, y: 6, action: 'right_click' });
    await mouse.execute({ x: 7, y: 8, action: 'double_click' });
    expect(h.calls).toEqual(['click 300,400 left x1', 'click 5,6 right x1', 'click 7,8 left x2']);
  });

  it('asks where when it is not said, and refuses a place off the screen before anything moves', async () => {
    const h = stand();
    const { tools } = build(h, []);
    const mouse = tools['desktop_mouse'] as Tool;
    expect(await mouse.execute({})).toMatchObject({ ok: false, summary: 'where?' });
    expect(await mouse.execute({ x: 5000, y: 10 })).toMatchObject({ ok: false, summary: 'off the screen' });
    expect(h.calls).toEqual([]);
  });

  it("never clicks in Eya's own window, nor in a chat app", async () => {
    const own = stand({ under: async () => element({ window: 7, pid: 4242 }) });
    expect(await ((build(own, []).tools['desktop_mouse'] as Tool).execute({ x: 10, y: 10 }))).toMatchObject({ ok: false, summary: 'not allowed' });
    expect(own.calls).toEqual([]);

    const chat = stand({ under: async () => element({ window: 9, pid: 9 }) });
    const r = await (build(chat, [win({ handle: 9, process: 'WhatsApp', title: 'WhatsApp' })]).tools['desktop_mouse'] as Tool).execute({ x: 10, y: 10 });
    expect(r).toMatchObject({ ok: false, summary: 'a chat app' });
    expect(chat.calls).toEqual([]);
  });

  it('asks before a click that sends, buys, deletes or installs, and clicks once the person said yes', async () => {
    const h = stand({ under: async () => element({ name: 'Delete' }) });
    const mouse = build(h, [win({ handle: 100 })]).tools['desktop_mouse'] as Tool;
    const first = await mouse.execute({ x: 50, y: 60 });
    expect(first).toMatchObject({ ok: false, summary: 'needs confirmation' });
    expect(h.calls).toEqual([]);
    expect((await mouse.execute({ x: 50, y: 60, confirm: true })).ok).toBe(true);
    expect(h.calls).toEqual(['click 50,60 left x1']);
  });

  it('judges what a click would do from the control\'s words and from what was asked for, trimmed to a name', async () => {
    expect(clickReason('Send')).not.toBeNull();
    expect(clickReason('the Send button')).not.toBeNull();
    expect(clickReason('Install')).not.toBeNull();
    expect(clickReason('Buy now')).not.toBeNull();
    expect(clickReason('the blue Download link')).toBeNull();
    expect(clickReason('Compress PDF')).toBeNull();
    expect(clickReason('Start')).toBeNull();
  });

  it('scrolls down for a positive amount, drags with a place to let go, and stops when the person takes the mouse', async () => {
    const h = stand();
    const mouse = build(h, [win({ handle: 100 })]).tools['desktop_mouse'] as Tool;
    await mouse.execute({ x: 100, y: 100, action: 'scroll', amount: 4 });
    await mouse.execute({ x: 100, y: 100, action: 'scroll', amount: -2 });
    expect(await mouse.execute({ x: 1, y: 1, action: 'drag' })).toMatchObject({ ok: false, summary: 'where to?' });
    await mouse.execute({ x: 1, y: 2, action: 'drag', toX: 30, toY: 40 });
    expect(h.calls).toEqual(['scroll 100,100 -4', 'scroll 100,100 2', 'drag 1,2->30,40']);

    h.result = { ok: false, why: 'interrupted', detail: 'interrupted' };
    const r = await mouse.execute({ x: 10, y: 10 });
    expect(r).toMatchObject({ ok: false, summary: 'you took over', data: { interrupted: true } });
    expect(text(r)).toMatch(/ask whether to continue/);
  });

  it('says plainly when the helper is not there', async () => {
    const h = stand();
    h.result = { ok: false, why: 'not_available', detail: 'x' };
    expect(await ((build(h, [win({ handle: 100 })]).tools['desktop_mouse'] as Tool).execute({ x: 10, y: 10 }))).toMatchObject({ ok: false, summary: 'hands not ready' });
  });

  describe('pointing at a thing described in words', () => {
    const brain = (answer: string): NonNullable<DesktopToolDeps['brain']> => ({ analyzeFile: async () => answer });
    const screen = { screen: async () => ({ bytes: Buffer.from([1]), mime: 'image/png' as const, width: 1920, height: 1080, kind: 'screen' as const, label: 'screen' }) } as unknown as NonNullable<DesktopToolDeps['screen']>;

    it('finds it on a picture of the screen (a 0–1000 grid) and clicks the right pixel', async () => {
      const h = stand();
      const mouse = build(h, [win({ handle: 100 })], { screen, brain: brain('```json\n{"found":true,"point":[500,250],"label":"Compress PDF button"}\n```') }).tools['desktop_mouse'] as Tool;
      const r = await mouse.execute({ target: 'the Compress PDF button' });
      expect(r).toMatchObject({ ok: true, data: { at: { x: 480, y: 540 }, found: 'Compress PDF button' } });
      expect(h.calls).toEqual(['click 480,540 left x1']);
    });

    it('asks first when what was pointed at is a Send, Buy or Install control (judged by the words asked for, when the control has no name)', async () => {
      const h = stand({ under: async () => element({ name: '' }) });
      const mouse = build(h, [win({ handle: 100 })], { screen, brain: brain('{"found":true,"point":[100,100],"label":"green button"}') }).tools['desktop_mouse'] as Tool;
      expect(await mouse.execute({ target: 'the Send button' })).toMatchObject({ ok: false, summary: 'needs confirmation' });
      expect(h.calls).toEqual([]);
      expect((await mouse.execute({ target: 'the Send button', confirm: true })).ok).toBe(true);
    });

    it('says so when it is not there, and when the answer makes no sense, and when it has no eyes', async () => {
      const h = stand();
      const lost = build(h, [], { screen, brain: brain('{"found":false,"why":"only a desktop"}') }).tools['desktop_mouse'] as Tool;
      expect(await lost.execute({ target: 'the thing' })).toMatchObject({ ok: false, summary: 'not on the screen' });
      const junk = build(h, [], { screen, brain: brain('sorry, no idea') }).tools['desktop_mouse'] as Tool;
      expect(await junk.execute({ target: 'the thing' })).toMatchObject({ ok: false, summary: 'not on the screen' });
      const blind = build(h, []).tools['desktop_mouse'] as Tool;
      expect(await blind.execute({ target: 'the thing' })).toMatchObject({ ok: false, summary: 'cannot look' });
      expect(h.calls).toEqual([]);
    });

    it('will not point on a picture that is not the main screen (a point would land in the wrong place)', async () => {
      const h = stand({ screenSize: async () => ({ width: 1366, height: 768 }) });
      const mouse = build(h, [], { screen, brain: brain('{"found":true,"point":[1,1],"label":"x"}') }).tools['desktop_mouse'] as Tool;
      expect(await mouse.execute({ target: 'a thing' })).toMatchObject({ ok: false, summary: 'cannot point here' });
    });
  });
});

describe('desktop_keys', () => {
  it('types the text, then presses the keys, and says where it went', async () => {
    const h = stand();
    const keys = build(h, [win({ handle: 100 })]).tools['desktop_keys'] as Tool;
    const r = await keys.execute({ text: 'hello', keys: 'Ctrl + L' });
    expect(r).toMatchObject({ ok: true, summary: 'typed and pressed ctrl+l', data: { typedCharacters: 5, pressed: 'ctrl+l', into: 'Edit "Text editor"' } });
    expect(h.calls).toEqual(['type hello', 'key ctrl+l']);
  });

  it('refuses a password field, a card number, a combination that opens the lock or the Run box, and a very long text', async () => {
    const pwd = stand({ focused: async () => element({ type: 'Edit', name: '', password: true }) });
    expect(await ((build(pwd, [win({ handle: 100 })]).tools['desktop_keys'] as Tool).execute({ text: 'hunter2' }))).toMatchObject({ ok: false, summary: 'not allowed' });
    expect(pwd.calls).toEqual([]);

    const h = stand();
    const keys = build(h, [win({ handle: 100 })]).tools['desktop_keys'] as Tool;
    expect(await keys.execute({ text: '4111 1111 1111 1111' })).toMatchObject({ ok: false, summary: 'not allowed' });
    for (const combo of ['ctrl+alt+delete', 'win+r', 'win+l', 'ctrl+shift+esc', 'Win + X']) expect(await keys.execute({ keys: combo }), combo).toMatchObject({ ok: false, summary: 'not allowed' });
    expect(await keys.execute({ text: 'a'.repeat(4001) })).toMatchObject({ ok: false, summary: 'too long' });
    expect(await keys.execute({})).toMatchObject({ ok: false, summary: 'nothing to type' });
    expect(h.calls).toEqual([]);
    expect(looksLikeCardNumber('4111111111111111')).toBe(true);
    expect(looksLikeCardNumber('order 12345 on 2026-12-22')).toBe(false);
  });

  it("does not type in Eya's own window, in a chat app, or where text runs as a command", async () => {
    const own = stand({ focused: async () => element({ pid: 4242 }) });
    expect(await ((build(own, []).tools['desktop_keys'] as Tool).execute({ text: 'x' }))).toMatchObject({ ok: false, summary: 'not allowed' });

    const chat = stand({ focused: async () => element({ pid: 9 }) });
    expect(await ((build(chat, [win({ handle: 9, process: 'Telegram', title: 'Telegram' })]).tools['desktop_keys'] as Tool).execute({ keys: 'enter' }))).toMatchObject({ ok: false, summary: 'a chat app' });

    const shell = stand({ focused: async () => element({ pid: 11 }) });
    const r = await (build(shell, [win({ handle: 11, process: 'powershell', title: 'Windows PowerShell' })]).tools['desktop_keys'] as Tool).execute({ text: 'del *.*', keys: 'enter' });
    expect(r).toMatchObject({ ok: false, summary: 'not allowed' });
    expect(text(r)).toMatch(/run_windows_command/);
    expect(own.calls.concat(chat.calls, shell.calls)).toEqual([]);
  });

  it('stops when the person takes over', async () => {
    const h = stand();
    h.result = { ok: false, why: 'interrupted', detail: 'interrupted' };
    expect(await ((build(h, [win({ handle: 100 })]).tools['desktop_keys'] as Tool).execute({ text: 'abc' }))).toMatchObject({ ok: false, summary: 'you took over' });
  });
});

describe('open_application (through the Start menu)', () => {
  const plain = (calls: string[]) => async (name: string): Promise<ToolResult> => (calls.push(`plain ${name}`), { ok: true, summary: `${name} is running`, data: { app: name } });

  it('clicks the Start button, checks the keyboard moved to the Start menu, types the name, presses Enter, and checks the window is there', async () => {
    const h = stand();
    // the window in front: before, after Start (the Start menu), after Enter (Notepad)
    h.frontQueue = [{ window: 1, pid: 50 }, { window: 5, pid: 77 }, { window: 5, pid: 77 }, { window: 2, pid: 60 }];
    const windows: WindowInfo[] = [win({ handle: 1, process: 'explorer', title: 'Files', pid: 50 })];
    let appeared = false;
    const control: WindowControl = {
      list: async () => (appeared ? [...windows, win({ handle: 2, process: 'notepad', title: 'Untitled - Notepad', pid: 60 })] : windows),
      // (the window that comes to the front after Enter is looked at once)
      info: async (handle) => (handle === 2 ? win({ handle: 2, process: 'notepad', title: 'Untitled - Notepad', pid: 60 }) : null),
      act: async () => ({ after: null, sent: false }),
    };
    let t = 0;
    const tools = createDesktopTools({
      hands: { ...h, key: async (c) => (h.calls.push(`key ${c}`), c === 'enter' && (appeared = true), OK) },
      control,
      policy: chatsOff,
      ownPids: () => [],
      appLookup: async () => 'Notepad',
      sleep: async (ms) => void (t += ms),
      now: () => t,
    });
    const open = tools.find((x) => x.schema.name === 'open_application') as Tool;
    const r = await open.execute({ name: 'notepad' });
    expect(r).toMatchObject({ ok: true, summary: 'opened Notepad', data: { how: 'start menu' } });
    expect(h.calls).toEqual(['click 25,1055 left x1', 'type Notepad', 'key enter']);
  });

  it('presses the Windows key instead where the Start button is not at the left (Windows 11)', async () => {
    const h = stand();
    h.frontQueue = [{ window: 1, pid: 50 }, { window: 5, pid: 77 }];
    const win11 = build(h, [win({ handle: 1, process: 'explorer', pid: 50 })], { startByKeyOnly: true, openFallback: plain([]) });
    await (win11.tools['open_application'] as Tool).execute({ name: 'notepad' });
    expect(h.calls.slice(0, 3)).toEqual(['key win', 'type Notepad', 'key enter']);
  });

  it('does not type a word if the keyboard is still in the program it was in (the Start menu did not open): it falls back to the plain launcher', async () => {
    const h = stand();
    h.front = { window: 1, pid: 50 }; // never changes
    const calls: string[] = [];
    const r = await (build(h, [win({ handle: 1, pid: 50 })], { openFallback: plain(calls) }).tools['open_application'] as Tool).execute({ name: 'notepad' });
    expect(h.calls.some((c) => c.startsWith('type'))).toBe(false);
    expect(h.calls).toContain('key esc');
    expect(r).toMatchObject({ ok: true, data: { how: 'plain launcher', startMenuFailed: 'the Start menu did not open' } });
    expect(calls).toEqual(['plain notepad']);
  });

  it('falls back when the window never shows up, and goes straight to the plain launcher for an app that is not installed (it knows the few web versions)', async () => {
    const h = stand();
    h.frontQueue = [{ window: 1, pid: 50 }, { window: 5, pid: 77 }];
    const calls: string[] = [];
    const slow = await (build(h, [win({ handle: 1, process: 'explorer', pid: 50, title: 'Files' })], { openFallback: plain(calls) }).tools['open_application'] as Tool).execute({ name: 'notepad' });
    expect(slow).toMatchObject({ ok: true, data: { how: 'plain launcher', startMenuFailed: 'its window did not show up' } });

    const h2 = stand();
    const calls2: string[] = [];
    const web = await (build(h2, [], { openFallback: plain(calls2) }).tools['open_application'] as Tool).execute({ name: 'whatsapp' });
    expect(web.ok).toBe(true);
    expect(h2.calls).toEqual([]); // (nothing was clicked or typed)
    expect(calls2).toEqual(['plain whatsapp']);
  });

  it('stops when the person takes over, and does not carry on with the launcher behind their back', async () => {
    const h = stand();
    h.result = { ok: false, why: 'interrupted', detail: 'interrupted' };
    const calls: string[] = [];
    const r = await (build(h, [win({ handle: 1, pid: 50 })], { openFallback: plain(calls) }).tools['open_application'] as Tool).execute({ name: 'notepad' });
    expect(r).toMatchObject({ ok: false, summary: 'you took over' });
    expect(calls).toEqual([]);
  });
});

describe('the driver (what it asks the helper, and how it reads the answers)', () => {
  const answering = (reply: (cmd: Record<string, unknown>) => unknown): { hands: Hands; asked: Array<Record<string, unknown>> } => {
    const asked: Array<Record<string, unknown>> = [];
    return { asked, hands: createHands(async (cmd) => (asked.push(cmd), reply(cmd) as never)) };
  };

  it('rounds the places, names the button and the count, and sizes the wait for a long text', async () => {
    const { hands, asked } = answering(() => ({ ok: true, r: 'OK' }));
    await hands.click(10.6, 20.4, { button: 'right', count: 2 });
    await hands.scroll(1, 2, -3);
    await hands.type('hi');
    await hands.key('ctrl+l');
    expect(asked).toEqual([
      { cmd: 'click', a: 11, b: 20, c: 'right', d: 2 },
      { cmd: 'scroll', a: 1, b: 2, c: -3 },
      { cmd: 'type', s: 'hi', a: 9 },
      { cmd: 'key', s: 'ctrl+l' },
    ]);
  });

  it('reads the helper\'s answers: places, sizes, the element under a point (a password field has no name), the task bar', async () => {
    const { hands } = answering((cmd) => {
      const r: Record<string, string> = {
        where: '640 360',
        screen: '1920 1080',
        under: '2491014\t777\t777\tButton\tPress me\t0',
        focused: '55\tEdit\t\t1',
        taskbar: '0 1030 1920 1080',
      };
      return { ok: true, r: r[cmd['cmd'] as string] };
    });
    expect(await hands.where()).toEqual({ x: 640, y: 360 });
    expect(await hands.screenSize()).toEqual({ width: 1920, height: 1080 });
    expect(await hands.under(1, 1)).toEqual({ window: 2491014, pid: 777, type: 'Button', name: 'Press me', password: false });
    expect(await hands.focused()).toEqual({ window: 0, pid: 55, type: 'Edit', name: '', password: true });
    expect(await hands.taskbar()).toEqual({ left: 0, top: 1030, right: 1920, bottom: 1080 });
  });

  it('tells an interruption from other failures, and says "not available" when the helper does not answer', async () => {
    const stopped = answering(() => ({ ok: false, why: 'Exception calling "Do": interrupted' }));
    expect(await stopped.hands.move(1, 1)).toMatchObject({ ok: false, why: 'interrupted' });
    const broken = answering(() => ({ ok: false, why: 'unknown key: foo' }));
    expect(await broken.hands.key('foo')).toMatchObject({ ok: false, why: 'failed' });
    const silent = answering(() => null);
    expect(await silent.hands.key('a')).toMatchObject({ ok: false, why: 'not_available' });
    expect(await silent.hands.where()).toBeNull();
  });
});
