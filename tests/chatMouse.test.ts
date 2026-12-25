import { describe, expect, it } from 'vitest';
import { asksToSendAgain, ComputerAgent, requestCovers } from '../src/main/agent/computer/computerAgent';
import { namesIn, needsFiles } from '../src/main/agent/computer/fileJobs';
import { sensitiveActionReason, sensitiveSubmitReason } from '../src/main/browser/sensitiveActions';
import { parseChatIntent } from '../src/main/local/chatIntents';
import { CommunicationPolicy } from '../src/main/privacy/communicationAccess';
import type { ElementInfo, Hands, HandsResult } from '../src/main/screen/inputDriver';
import { createDesktopTools } from '../src/main/tools/impl/desktopTools';
import type { Tool } from '../src/main/tools/types';
import type { WindowControl, WindowInfo } from '../src/main/windowsApi/windowControl';

/** A chat app the person switched on is worked by mouse and keyboard; whatever would reach somebody else asks their yes first. */

const OK: HandsResult = { ok: true, value: 'OK' };
const whatsapp: WindowInfo = { handle: 9, pid: 9, process: 'WhatsApp', title: 'WhatsApp', state: 'normal', foreground: true, width: 800, height: 600 };
const element = (over: Partial<ElementInfo> = {}): ElementInfo => ({ window: 9, pid: 9, type: 'Button', name: 'OK', password: false, ...over });

function build(at: { under?: ElementInfo; focused?: ElementInfo | null }, on = true): { mouse: Tool; keys: Tool; calls: string[] } {
  const calls: string[] = [];
  const hands: Hands = {
    under: async () => at.under ?? element(),
    focused: async () => (at.focused === undefined ? element({ type: 'Edit', name: 'Type a message' }) : at.focused),
    move: async () => OK,
    click: async (x, y) => (calls.push(`click ${x},${y}`), OK),
    drag: async () => OK,
    scroll: async () => OK,
    type: async (text) => (calls.push(`type ${text}`), OK),
    key: async (combo) => (calls.push(`key ${combo}`), OK),
    foreground: async () => ({ window: 9, pid: 9 }),
    where: async () => ({ x: 1, y: 1 }),
    screenSize: async () => ({ width: 1920, height: 1080 }),
    taskbar: async () => null,
    windowRect: async () => null,
    virtualScreen: async () => null,
    captionButtons: async () => null,
    findControl: async () => null,
    close: () => undefined,
  };
  const control: WindowControl = { list: async () => [whatsapp], info: async () => whatsapp, act: async () => ({ after: null, sent: false }) };
  const made = createDesktopTools({ hands, control, policy: new CommunicationPolicy(() => ({ enabled: on, apps: {} })), ownPids: () => [], appLookup: async () => null });
  const tool = (name: string): Tool => made.find((t) => t.schema.name === name) as Tool;
  return { mouse: tool('desktop_mouse'), keys: tool('desktop_keys'), calls };
}

describe('the mouse and keyboard in a chat app that is switched on', () => {
  it('opens a chat, types, and clicks into the message box without asking', async () => {
    const row = build({ under: element({ type: 'ListItem', name: 'ABC Akka Meena' }) });
    expect((await row.mouse.execute({ x: 1, y: 2 })).ok).toBe(true);
    const box = build({ under: element({ type: 'Edit', name: 'Send a message' }) });
    expect((await box.mouse.execute({ x: 1, y: 2 })).ok).toBe(true);
    const typed = build({});
    expect((await typed.keys.execute({ text: 'hello' })).ok).toBe(true);
    expect(typed.calls).toEqual(['type hello']);
  });

  it('asks before Send, a call, Forward or a sent file, and clicks after the yes', async () => {
    for (const name of ['Send', 'Voice call', 'Video call', 'Forward', 'Send 1 selected', 'Share', 'wds-ic-send-filled']) {
      const t = build({ under: element({ name }) });
      expect(await t.mouse.execute({ x: 1, y: 2 }), name).toMatchObject({ ok: false, summary: 'needs confirmation' });
      expect(t.calls).toEqual([]);
      expect((await t.mouse.execute({ x: 1, y: 2, confirm: true })).ok).toBe(true);
      expect(t.calls).toEqual(['click 1,2']);
    }
  });

  it('downloads what was sent and opens the attach menu without asking', async () => {
    for (const name of ['Download', 'Attach', 'Document', 'Calls', 'Open']) {
      const t = build({ under: element({ name }) });
      expect((await t.mouse.execute({ x: 1, y: 2 })).ok, name).toBe(true);
    }
  });

  it('asks before a button with no name once something is typed and waiting', async () => {
    const icon = build({ under: element({ type: 'Image', name: '' }) });
    expect((await icon.mouse.execute({ x: 1, y: 2 })).ok).toBe(true);
    await icon.keys.execute({ text: 'hello' });
    expect(await icon.mouse.execute({ x: 1, y: 2 })).toMatchObject({ ok: false, summary: 'needs confirmation' });
    expect((await icon.mouse.execute({ x: 1, y: 2, target: 'message box' })).ok).toBe(true);
  });

  it('asks before Enter in a message box, and before a new line typed into it', async () => {
    const t = build({});
    for (const args of [{ keys: 'enter' }, { keys: 'ctrl+enter' }, { text: 'hi\nthere' }, { text: 'hi', keys: 'enter' }]) {
      expect(await t.keys.execute(args), JSON.stringify(args)).toMatchObject({ ok: false, summary: 'needs confirmation', data: { target: 'Type a message' } });
    }
    expect(t.calls).toEqual([]);
    expect((await t.keys.execute({ keys: 'enter', confirm: true })).ok).toBe(true);
    expect((await t.keys.execute({ keys: 'shift+enter' })).ok).toBe(true);
    expect(t.calls).toEqual(['key enter', 'key shift+enter']);
  });

  it('presses Enter freely where nothing is sent: a search box, the file window, the address bar', async () => {
    for (const name of ['Search or start a new chat', 'File name:', 'Address and search bar']) {
      const t = build({ focused: element({ type: 'Edit', name }) });
      expect((await t.keys.execute({ text: 'x', keys: 'enter' })).ok, name).toBe(true);
    }
  });

  it('asks when the box cannot be told, and stays out of a chat app that is switched off', async () => {
    const unknown = build({ focused: null });
    expect(await unknown.keys.execute({ keys: 'enter' })).toMatchObject({ summary: 'needs confirmation' });
    const off = build({ focused: null }, false);
    expect(await off.keys.execute({ keys: 'enter' })).toMatchObject({ ok: false, summary: 'a chat app' });
    expect(await off.mouse.execute({ x: 1, y: 2 })).toMatchObject({ ok: false, summary: 'a chat app' });
    expect(off.calls).toEqual([]);
  });
});

/** The screen agent with a scripted AI, working the real mouse and keyboard tools. */
function working(steps: ReadonlyArray<Record<string, unknown>>, at: { under?: ElementInfo; focused?: ElementInfo }, last = 'Sent.') {
  const script = [...steps.map((step) => ({ text: '', toolCalls: [{ id: '1', name: 'computer', args: { say: 'Sending', steps: [step] } }] })), { text: last, toolCalls: [] }];
  const t = build(at);
  let looks = 0;
  const agent = new ComputerAgent({
    ask: async () => script.shift() as never,
    look: async () => ({ image: { mime: 'image/jpeg', base64: `${(looks += 1)}` }, box: { left: 0, top: 0, width: 1920, height: 1080 } }),
    invoke: async (name, args) => (name === 'desktop_keys' ? t.keys : t.mouse).execute(args as never),
    focusedLabel: async () => at.focused?.name ?? 'Type a message',
    sleep: async () => undefined,
  });
  return { calls: t.calls, run: (text: string) => agent.run({ text, report: () => undefined }) };
}

describe('asked to send, she sends: no "shall I?"', () => {
  it.each(['Type a message', 'Type to ABC Akka'])('presses Enter at once (box "%s")', async (label) => {
    const w = working([{ do: 'key', keys: 'enter' }], { focused: element({ type: 'Edit', name: label }) });
    expect((await w.run('send hello to abc akka')).spoken).toBe('Sent.');
    expect(w.calls).toEqual(['key enter']);
  });

  it.each([
    ['send the photo to abc akka', 'Send 1 selected'],
    ['forward that photo to abc akka', 'Send to ABC Akka Meena'],
    ['open whatsapp and call abc akka', 'Voice call'],
  ])('"%s": clicks "%s" at once', async (said, name) => {
    const w = working([{ do: 'click', x: 1, y: 1 }], { under: element({ name }) });
    expect((await w.run(said)).spoken).toBe('Sent.');
    expect(w.calls).toHaveLength(1);
  });

  it('does not stop to ask in its own words either, but a doubt about who stays a question', async () => {
    expect(asksToSendAgain('Shall I send it?', 'send the photo to akka', [])).toBe(true);
    expect(asksToSendAgain('The photo is attached. Do you want me to send it now?', 'send the photo to akka', [])).toBe(true);
    expect(asksToSendAgain('I only found Akka Rani. Shall I send it to her?', 'send the photo to akka', [])).toBe(false);
    expect(asksToSendAgain('Shall I send it to Akka or to Akka Rani?', 'send the photo to akka', [])).toBe(false);
  });

  it('still asks when nothing was to be sent, when it was held back, and about money', async () => {
    for (const said of ['read the last message from akka', 'type hello to akka but don\'t send it', 'send 500 rupees to akka']) {
      const w = working([{ do: 'key', keys: 'enter' }], {});
      expect((await w.run(said)).spoken, said).toMatch(/\?/);
      expect(w.calls, said).toEqual([]);
    }
    expect(requestCovers('send', 'send it to akka but show it to me first', [])).toBe(false);
    expect(requestCovers('send', 'open whatsapp', ['you asked "What now?" and the person replied "send hi to akka". If that answers you, carry on.'])).toBe(true);
    expect(requestCovers('send', 'send it', [], 'Send payment')).toBe(false);
    expect(requestCovers(undefined, 'delete the message and send hi', [])).toBe(false);
  });
});

describe('what else changed for chats', () => {
  it('knows a call, a send button with its shortcut, and Instagram Share', () => {
    expect(sensitiveActionReason('Voice call', 'button')).toBe('calling someone');
    expect(sensitiveActionReason('Call', 'button')).toBe('calling someone');
    expect(sensitiveActionReason('Calls', 'button')).toBeNull();
    expect(sensitiveActionReason('Send ‪(Ctrl-Enter)‬', 'button')).toBe('sending or publishing something');
    expect(sensitiveActionReason('Share', 'button', { url: 'https://www.instagram.com/', title: 'Instagram', headings: [] })).not.toBeNull();
    expect(sensitiveActionReason('Share', 'button', { url: 'https://www.youtube.com/', title: 'x', headings: [] })).toBeNull();
    expect(sensitiveSubmitReason('Search or start a new chat')).toBeNull();
  });

  it('gets the file paths when a file is to be sent or posted', () => {
    expect(needsFiles('send my resume to abc akka')).toBe(true);
    expect(needsFiles('post this photo on instagram')).toBe(true);
    expect(needsFiles('send hello to abc akka')).toBe(false);
    expect(namesIn('send my resume to abc akka')).toEqual(['resume']);
  });

  it.each([
    'open whatsapp and send hello to abc akka',
    'open whatsapp send hello to abc akka',
    'open whatsup and send hello to abc akka',
    'open whatsapp and send hello msg to abc akka',
  ])('reads "%s"', (said) => {
    expect(parseChatIntent(said)).toMatchObject({ kind: 'message', app: 'whatsapp', name: 'abc akka', text: 'hello' });
  });

  it('keeps a message that ends in "message" after "your"', () => {
    expect(parseChatIntent('send check your message to anna on whatsapp')).toMatchObject({ text: 'check your message' });
  });
});
