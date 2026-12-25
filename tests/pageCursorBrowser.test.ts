import { describe, it, expect, beforeEach } from 'vitest';
import { ChromeBrowserService } from '../src/main/chrome/ChromeBrowserService';
import type { BridgeLike } from '../src/main/chrome/ChromeBrowserService';
import { BridgeError } from '../src/main/chrome/ChromeBridge';
import type { AddressResult, AddressWish, LeadResult, PageAsk, PageCursor, TypeResult } from '../src/main/browser/pageCursor';
import { runInTab } from '../src/main/browser/tabScope';

/** The browser service with a cursor: where the real cursor is asked to go, and what the page is then told. */

type RawEl = Record<string, unknown>;

function rawState(elements: RawEl[] = [], over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    url: 'https://shop.example/',
    title: 'Shop',
    epoch: 1,
    headings: ['Shop'],
    elements: elements.map((e, i) => ({ id: `e1.${i}`, inViewport: true, ...e })),
    dialogs: [],
    visibleText: 'Shop',
    tables: [],
    focused: null,
    scroll: { y: 0, max: 900, atBottom: false },
    challenge: null,
    loading: false,
    notes: [],
    ...over,
  };
}

class Bridge implements BridgeLike {
  calls: Array<{ op: string; args: Record<string, unknown> }> = [];
  private readonly replies = new Map<string, unknown>();
  on(op: string, reply: unknown): this {
    this.replies.set(op, reply);
    return this;
  }
  isConnected(): boolean {
    return true;
  }
  async request<T = unknown>(op: string, args: Readonly<Record<string, unknown>> = {}): Promise<T> {
    this.calls.push({ op, args: { ...args } });
    if (!this.replies.has(op)) throw new BridgeError('extension_error', `unknown request: ${op}`);
    return this.replies.get(op) as T;
  }
  ops(): string[] {
    return this.calls.map((c) => c.op);
  }
}

class Cursor implements PageCursor {
  led: PageAsk[] = [];
  addressed: Array<{ text: string; wish: AddressWish }> = [];
  addressing: AddressResult = 'skipped';
  async address(text: string, wish: AddressWish): Promise<AddressResult> {
    this.addressed.push({ text, wish });
    return this.addressing;
  }
  pressed = 0;
  typed: string[] = [];
  next: LeadResult = 'ok';
  typing: TypeResult = 'typed';
  pressing = true;
  async lead(ask: PageAsk): Promise<LeadResult> {
    this.led.push(ask);
    return this.next;
  }
  async press(): Promise<boolean> {
    this.pressed += 1;
    return this.pressing;
  }
  async typeText(text: string): Promise<TypeResult> {
    this.typed.push(text);
    return this.typing;
  }
}

const acted = (state: Record<string, unknown>) => ({ performed: { ok: true }, tabId: 7, state, settled: true });

let bridge: Bridge;
let cursor: Cursor;
let svc: ChromeBrowserService;

beforeEach(() => {
  bridge = new Bridge();
  cursor = new Cursor();
  svc = new ChromeBrowserService(bridge, { cursor });
});

describe('a click on a page, led by the real cursor', () => {
  const page = () => rawState([{ role: 'button', name: 'Add to cart' }]);

  it('goes to the button first, then presses it with the page\'s own small cursor left off (one cursor only)', async () => {
    bridge.on('observe', { tabId: 7, state: page() }).on('click', acted(page()));
    const r = await svc.clickOnPage('Add to cart');
    expect(r.ok).toBe(true);
    expect(cursor.led).toHaveLength(1);
    expect(bridge.calls.find((c) => c.op === 'click')?.args).toMatchObject({ id: 'e1.0', name: 'Add to cart', cursor: false });
  });

  it('asks the page where the button is and where the real mouse is, for the button it picked', async () => {
    bridge.on('observe', { tabId: 7, state: page() }).on('click', acted(page()));
    bridge.on('locate', { tabId: 7, located: { ok: true, x: 300, y: 200, frame: { sx: 0, sy: 0, ow: 1500, oh: 900, iw: 1480, ih: 760, dpr: 1.25, scrW: 1536 }, focused: true } });
    bridge.on('pointer', { tabId: 7, pointer: { ok: true, pointer: { cx: 300, cy: 200, ageMs: 10, onTarget: true } } });
    await svc.clickOnPage('Add to cart');
    const ask = cursor.led[0] as PageAsk;
    const spot = await ask.locate();
    expect(spot).toMatchObject({ x: 300, y: 200, focused: true });
    expect(spot?.frame.dpr).toBe(1.25);
    expect(await ask.pointer()).toEqual({ cx: 300, cy: 200, ageMs: 10, onTarget: true });
    expect(bridge.calls.find((c) => c.op === 'locate')?.args).toMatchObject({ id: 'e1.0', name: 'Add to cart', tabId: 7 });
  });

  it('keeps the page\'s own cursor when the real one could not go (an older extension, a hidden tab)', async () => {
    cursor.next = 'skipped';
    bridge.on('observe', { tabId: 7, state: page() }).on('click', acted(page()));
    await svc.clickOnPage('Add to cart');
    expect(bridge.calls.find((c) => c.op === 'click')?.args).not.toHaveProperty('cursor');
  });

  it('presses nothing when the person took the mouse, and says why', async () => {
    cursor.next = 'interrupted';
    bridge.on('observe', { tabId: 7, state: page() }).on('click', acted(page()));
    const r = await svc.clickOnPage('Add to cart');
    expect(r).toMatchObject({ ok: false, reason: 'could_not' });
    expect(bridge.ops()).not.toContain('click');
  });

  it('does not move the cursor for a button that needs the person\'s yes first', async () => {
    bridge.on('observe', { tabId: 7, state: page() }).on('click', acted(page()));
    const r = await svc.clickOnPage('Add to cart', () => 'this buys something');
    expect(r).toMatchObject({ ok: false, reason: 'needs_confirmation' });
    expect(cursor.led).toHaveLength(0);
  });

  it('does not take the person\'s mouse during a live chat (work pinned to one tab)', async () => {
    bridge.on('observe', { tabId: 7, state: page() }).on('click', acted(page()));
    await runInTab(7, () => svc.clickOnPage('Add to cart'));
    expect(cursor.led).toHaveLength(0);
  });

  it('an answer the page cannot give (no locate in an old extension) means carry on, never an error', async () => {
    bridge.on('observe', { tabId: 7, state: page() }).on('click', acted(page()));
    const real = new ChromeBrowserService(bridge, {
      cursor: { address: async () => 'skipped', lead: async (ask) => ((await ask.locate()) === null ? 'skipped' : 'ok'), press: async () => false, typeText: async () => 'failed' },
    });
    const r = await real.clickOnPage('Add to cart');
    expect(r.ok).toBe(true);
    expect(bridge.calls.find((c) => c.op === 'click')?.args).not.toHaveProperty('cursor');
  });
});

describe('typing in a box, led by the real cursor', () => {
  const box = (extra: RawEl = {}) => rawState([{ role: 'input', name: 'Search', type: 'text', ...extra }]);

  it('goes to the box, clicks in it, types the words with the real keyboard, and then the page puts them in all the same', async () => {
    bridge.on('observe', { tabId: 7, state: box() }).on('fill', acted(box()));
    const r = await svc.fillOnPage('Search', 'running shoes');
    expect(r.ok).toBe(true);
    expect(cursor.led).toHaveLength(1);
    expect(cursor.pressed).toBe(1);
    expect(cursor.typed).toEqual(['running shoes']);
    expect(bridge.calls.find((c) => c.op === 'fill')?.args).toMatchObject({ value: 'running shoes', cursor: false });
  });

  it('never goes to or types into a password or card box', async () => {
    bridge.on('observe', { tabId: 7, state: box({ sensitive: true, type: 'password', name: 'Account password' }) }).on('fill', acted(box()));
    const r = await svc.fillOnPage('Account password', 'hunter2');
    expect(r).toMatchObject({ ok: false, reason: 'needs_user' });
    expect(cursor.led).toHaveLength(0);
    expect(cursor.typed).toEqual([]);
    expect(bridge.ops()).not.toContain('fill');
  });

  it('does not type for the person when a code was dictated into a code field (that goes through the page\'s own safe path)', async () => {
    bridge.on('observe', { tabId: 7, state: box({ sensitive: true, oneTimeCode: true }) }).on('fill', acted(box()));
    const r = await svc.fillOnPage('Search', '482913', { allowCode: true });
    expect(r.ok).toBe(true);
    expect(cursor.typed).toEqual([]);
    expect(cursor.pressed).toBe(0);
  });

  it('puts the words in through the page even when the real keyboard would not take them (not a text box, too long)', async () => {
    cursor.typing = 'failed';
    bridge.on('observe', { tabId: 7, state: box() }).on('fill', acted(box()));
    const r = await svc.fillOnPage('Search', 'x');
    expect(r.ok).toBe(true);
    expect(bridge.ops()).toContain('fill');
  });

  it('stops when the person pressed Esc during the typing, and fills nothing', async () => {
    cursor.typing = 'interrupted';
    bridge.on('observe', { tabId: 7, state: box() }).on('fill', acted(box()));
    const r = await svc.fillOnPage('Search', 'running shoes');
    expect(r).toMatchObject({ ok: false, reason: 'could_not' });
    expect(bridge.ops()).not.toContain('fill');
  });

  it('does not click or type when the cursor could not go (the page does it all, as before)', async () => {
    cursor.next = 'skipped';
    bridge.on('observe', { tabId: 7, state: box() }).on('fill', acted(box()));
    await svc.fillOnPage('Search', 'running shoes');
    expect(cursor.pressed).toBe(0);
    expect(cursor.typed).toEqual([]);
    expect(bridge.calls.find((c) => c.op === 'fill')?.args).not.toHaveProperty('cursor');
  });
});

describe('scrolling, led by the real cursor', () => {
  it('rests the cursor on the page first, as a hand does before turning the wheel', async () => {
    bridge.on('observe', { tabId: 7, state: rawState() }).on('scroll', { ...acted(rawState()), performed: { ok: true, moved: true } });
    const r = await svc.scroll('down');
    expect(r.ok).toBe(true);
    expect(cursor.led).toHaveLength(1);
    expect(bridge.ops()).toContain('scroll');
  });

  it('does not scroll when the person took the mouse', async () => {
    cursor.next = 'interrupted';
    bridge.on('observe', { tabId: 7, state: rawState() }).on('scroll', acted(rawState()));
    const r = await svc.scroll('down');
    expect(r.ok).toBe(false);
    expect(bridge.ops()).not.toContain('scroll');
  });
});
