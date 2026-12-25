import { describe, it, expect } from 'vitest';
import { ChromeBrowserService } from '../src/main/chrome/ChromeBrowserService';
import type { BridgeLike } from '../src/main/chrome/ChromeBrowserService';
import type { AddressResult, AddressWish, PageAsk, PageCursor } from '../src/main/browser/pageCursor';
import { runInTab } from '../src/main/browser/tabScope';

/**
 * Opening a site and searching in the person's own browser by typing into its address bar with the real cursor and keyboard: when it is done, when it is
 * left to the ordinary way, and that nothing is left lying about when it does not work out.
 */

const state = (url: string, title = 'Page'): Record<string, unknown> => ({
  url,
  title,
  epoch: 1,
  headings: [title],
  elements: [],
  dialogs: [],
  visibleText: title,
  tables: [],
  focused: null,
  scroll: { y: 0, max: 0, atBottom: true },
  challenge: null,
  loading: false,
  notes: [],
});

interface Tab {
  tabId: number;
  title: string;
  url: string;
  active: boolean;
  loading?: boolean;
  workingHere?: boolean;
}

/** A browser that can be asked for its tabs; what the typing does to them is scripted by the test. */
class Browser implements BridgeLike {
  calls: Array<{ op: string; args: Record<string, unknown> }> = [];
  tabs: Tab[] = [{ tabId: 1, title: 'Inbox', url: 'https://mail.example/inbox', active: true, workingHere: false }];
  onList: (() => void) | null = null;
  isConnected(): boolean {
    return true;
  }
  async request<T = unknown>(op: string, args: Readonly<Record<string, unknown>> = {}): Promise<T> {
    this.calls.push({ op, args: { ...args } });
    if (op === 'list_tabs') {
      this.onList?.();
      return { tabs: this.tabs.map((t) => ({ ...t, windowId: 1, openedByEya: false })) } as T;
    }
    if (op === 'focus_tab') {
      const tab = this.tabs.find((t) => t.tabId === args['tabId']);
      for (const t of this.tabs) t.workingHere = t.tabId === args['tabId'];
      return { performed: { ok: true }, tabId: args['tabId'], state: state(tab?.url ?? 'about:blank', tab?.title) } as T;
    }
    if (op === 'close_tab') {
      this.tabs = this.tabs.filter((t) => t.tabId !== args['tabId']);
      return { closed: true } as T;
    }
    if (op === 'open_url') return { performed: { ok: true }, tabId: 9, state: state(String(args['url'])), settled: true, reuse: null } as T;
    if (op === 'search_page') return { hits: [{ title: 'Result', href: 'https://result.example/', snippet: 'a result' }] } as T;
    throw new Error(`unknown request: ${op}`);
  }
  ops(): string[] {
    return this.calls.map((c) => c.op);
  }
}

class Hand implements PageCursor {
  said: Array<{ text: string; wish: AddressWish }> = [];
  result: AddressResult = 'typed';
  /** What the browser does when the address has been typed. */
  then: (text: string, wish: AddressWish) => void = () => undefined;
  async address(text: string, wish: AddressWish): Promise<AddressResult> {
    this.said.push({ text, wish });
    this.then(text, wish);
    return this.result;
  }
  async lead(_ask: PageAsk): Promise<'skipped'> {
    return 'skipped';
  }
  async press(): Promise<boolean> {
    return false;
  }
  async typeText(): Promise<'failed'> {
    return 'failed';
  }
}

const noWait = async (): Promise<void> => undefined;

function rig(): { browser: Browser; hand: Hand; svc: ChromeBrowserService } {
  const browser = new Browser();
  const hand = new Hand();
  // The usual result of typing an address: a new tab that has the page.
  hand.then = (text) => browser.tabs.push({ tabId: 5, title: 'Shop', url: text, active: true, loading: false });
  return { browser, hand, svc: new ChromeBrowserService(browser, { cursor: hand, browserName: 'chrome', sleep: noWait }) };
}

describe('opening a site by typing it into the address bar', () => {
  it('types the address in a new tab, follows that tab, and makes it the one Eya works in (no open_url, no second tab)', async () => {
    const { browser, hand, svc } = rig();
    const snap = await svc.openWebsite('https://shop.example/');
    expect(hand.said).toEqual([{ text: 'https://shop.example/', wish: { browser: 'chrome', tab: 'new' } }]);
    expect(browser.ops()).not.toContain('open_url');
    expect(browser.calls.find((c) => c.op === 'focus_tab')?.args).toEqual({ tabId: 5 });
    expect(snap.tabId).toBe(5);
    expect(snap.url).toContain('shop.example');
  });

  it('goes on in the same tab for the next address (a person keeps working in the tab they opened), and never in a tab the person opened', async () => {
    const { browser, hand, svc } = rig();
    await svc.openWebsite('https://shop.example/');
    hand.then = (text) => {
      const t = browser.tabs.find((x) => x.tabId === 5) as Tab;
      t.url = text;
    };
    await svc.openWebsite('https://other.example/page');
    expect(hand.said[1]?.wish.tab).toBe('here');
    // a tab the person has open is never written over: it is named as the place to use, but it is theirs
    hand.said.length = 0;
    await svc.openWebsite('https://third.example/', { tabId: 1 });
    expect(hand.said).toHaveLength(0);
    expect(browser.ops()).toContain('open_url');
  });

  it('is left to the ordinary way for a site that already has a tab (the extension brings that tab to the front)', async () => {
    const { browser, hand, svc } = rig();
    await svc.openWebsite('https://www.mail.example/');
    expect(hand.said).toHaveLength(0);
    expect(browser.ops()).toContain('open_url');
  });

  it('is left to the ordinary way for a file to download, a try again, a chat app, Eya Browser and a live chat', async () => {
    const cases: Array<[string, () => Promise<unknown>]> = [];
    const a = rig();
    cases.push(['file', () => a.svc.openWebsite('https://files.example/report.pdf')]);
    const b = rig();
    cases.push(['fresh', () => b.svc.openWebsite('https://shop.example/', { fresh: true })]);
    const c = rig();
    const chat = new ChromeBrowserService(c.browser, { cursor: c.hand, quickFor: () => true, sleep: noWait });
    cases.push(['chat', () => chat.openWebsite('https://chat.example/')]);
    const d = rig();
    const eya = new ChromeBrowserService(d.browser, { cursor: d.hand, environment: 'eya_browser', sleep: noWait });
    cases.push(['eya', () => eya.openWebsite('https://shop.example/')]);
    const e = rig();
    cases.push(['live', () => runInTab(1, () => e.svc.openWebsite('https://shop.example/'))]);
    const hands = [a.hand, b.hand, c.hand, d.hand, e.hand];
    const browsers = [a.browser, b.browser, c.browser, d.browser, e.browser];
    for (const [i, [name, run]] of cases.entries()) {
      await run();
      expect(hands[i]?.said, name).toHaveLength(0);
      expect(browsers[i]?.ops(), name).toContain('open_url');
    }
  });

  it('is left to the ordinary way when the hands could not do it (no browser window, no address bar, no hands)', async () => {
    const { browser, hand, svc } = rig();
    hand.result = 'skipped';
    await svc.openWebsite('https://shop.example/');
    expect(browser.ops()).toContain('open_url');
    expect(browser.tabs.some((t) => t.tabId === 5)).toBe(true); // (the test's browser did add one: the real one adds none when the hands skip)
  });

  it('shuts the empty new tab again when the address never came (nothing left lying about), and opens it the ordinary way', async () => {
    const { browser, hand, svc } = rig();
    hand.then = () => browser.tabs.push({ tabId: 5, title: 'New Tab', url: 'chrome://newtab/', active: true });
    await svc.openWebsite('https://shop.example/');
    expect(browser.calls.find((c) => c.op === 'close_tab')?.args).toMatchObject({ tabId: 5 });
    expect(browser.ops()).toContain('open_url');
  });

  it('when the person took the mouse, it does not carry on as if it had worked (the ordinary way opens it)', async () => {
    const { browser, hand, svc } = rig();
    hand.result = 'interrupted';
    hand.then = () => undefined;
    await svc.openWebsite('https://shop.example/');
    expect(browser.ops()).toContain('open_url');
  });

  it('a page that came up while the typing was cut short is not taken for the one that was asked for', async () => {
    const { browser, hand, svc } = rig();
    hand.result = 'interrupted'; // (the person took the mouse; a tab of theirs happens to be new and showing a page)
    await svc.openWebsite('https://shop.example/');
    expect(browser.ops()).toContain('open_url');
    expect(browser.calls.find((c) => c.op === 'focus_tab' && c.args['tabId'] === 5)).toBeUndefined();
  });

  it('after typing failed once it is not tried again for a while: one plain open, not a tab opened and shut again for every try', async () => {
    const { browser, hand, svc } = rig();
    hand.result = 'failed';
    hand.then = () => undefined;
    await svc.openWebsite('https://shop.example/');
    expect(hand.said).toHaveLength(1);
    const opens = browser.ops().filter((o) => o === 'open_url').length;
    expect(opens).toBe(1);
    await svc.openWebsite('https://other.example/');
    await svc.openWebsite('https://third.example/');
    expect(hand.said).toHaveLength(1); // (no more tries at the address bar)
    expect(browser.ops().filter((o) => o === 'close_tab')).toHaveLength(0);
    expect(browser.ops().filter((o) => o === 'open_url')).toHaveLength(3);
  });

  it('an address that was typed and entered is never opened a second time in another tab, however slow the site is', async () => {
    const { browser, hand, svc } = rig();
    hand.then = () => browser.tabs.push({ tabId: 5, title: 'Shop', url: 'about:blank', active: true, loading: true }); // (it stays that way: a very slow site)
    const snap = await svc.openWebsite('https://shop.example/');
    expect(browser.ops()).not.toContain('open_url');
    expect(browser.ops()).not.toContain('close_tab');
    expect(snap.tabId).toBe(5);
  });

  it("a site that cannot be reached (the browser's own error page) is one clear answer, with no second tab and no closed tab", async () => {
    const { browser, hand, svc } = rig();
    hand.then = () => browser.tabs.push({ tabId: 5, title: 'shop.example', url: 'chrome-error://chromewebdata/', active: true, loading: false });
    // (the extension cannot read such a page and says so in the state it sends)
    const focus = browser.request.bind(browser);
    browser.request = async <T = unknown>(op: string, args: Readonly<Record<string, unknown>> = {}): Promise<T> => {
      const reply = (await focus<T>(op, args)) as Record<string, unknown>;
      if (op === 'focus_tab') reply['state'] = { ...(reply['state'] as Record<string, unknown>), url: 'chrome-error://chromewebdata/', notes: ['The browser is showing its own error page: the site could not be reached.'] };
      return reply as T;
    };
    await expect(svc.openWebsite('https://shop.example/')).rejects.toThrow(/could not be reached|did not answer|not be reached/i);
    expect(browser.ops()).not.toContain('open_url');
    expect(browser.ops()).not.toContain('close_tab');
  });

  it('says where the page really ended up when the site sent it somewhere else', async () => {
    const { hand, svc, browser } = rig();
    hand.then = () => browser.tabs.push({ tabId: 5, title: 'Sign in', url: 'https://accounts.other.example/login', active: true });
    const snap = await svc.openWebsite('https://shop.example/');
    expect((snap.notes ?? []).join(' ')).toMatch(/other\.example/);
  });
});

describe('a web search shown in the address bar', () => {
  it('types the query in a new tab while the results are read the way they always were', async () => {
    const { browser, hand, svc } = rig();
    hand.then = (text) => browser.tabs.push({ tabId: 5, title: text, url: `https://www.google.com/search?q=${encodeURIComponent(text)}`, active: true });
    const hits = await svc.searchWeb('pdf resizer online');
    expect(hand.said).toEqual([{ text: 'pdf resizer online', wish: { browser: 'chrome', tab: 'new' } }]);
    expect(hits[0]?.url).toBe('https://result.example/');
    expect(browser.ops()).toContain('search_page');
  });

  it('the next address opens in the tab the search was typed in (a person opens the result where they searched, not in a third tab)', async () => {
    const { browser, hand, svc } = rig();
    hand.then = (text) => browser.tabs.push({ tabId: 5, title: text, url: `https://www.google.com/search?q=${encodeURIComponent(text)}`, active: true });
    await svc.searchWeb('shop example');
    hand.then = (text) => {
      const t = browser.tabs.find((x) => x.tabId === 5) as Tab;
      t.url = text;
    };
    await svc.openWebsite('https://shop.example/');
    expect(hand.said.map((x) => x.wish.tab)).toEqual(['new', 'here']);
    expect(browser.tabs.filter((t) => t.tabId !== 1)).toHaveLength(1);
  });

  it('still answers when the typing is not possible', async () => {
    const { hand, svc } = rig();
    hand.result = 'skipped';
    const hits = await svc.searchWeb('anything');
    expect(hits).toHaveLength(1);
  });
});
