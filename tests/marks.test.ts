import { describe, expect, it } from 'vitest';
import type { ScreenElement } from '../src/main/agent/computer/elements';
import { parseInstant } from '../src/main/agent/computer/instant';
import { GRID_H, GRID_W } from '../src/main/agent/computer/screenWatch';
import type { Eyes } from '../src/main/agent/computer/screenWatch';
import { arrange, cellsUnder, cursorTip, movedAway, parsePoint, pickTargets, searchFor } from '../src/main/marks/marks';
import type { PointWish } from '../src/main/marks/marks';

const wishOf = (said: string): PointWish | null => {
  const command = parseInstant(said);
  return command?.kind === 'point' ? command.wish : null;
};

const thing = (type: string, name: string, left = 0, top = 0, width = 100, height = 30): ScreenElement => ({ type, name, left, top, right: left + width, bottom: top + height, focused: false });

describe('asking where something is', () => {
  it('knows the ways of asking', () => {
    expect(wishOf('Where is the search box?')).toEqual({ words: 'search', kind: 'box', onScreen: false });
    expect(wishOf('eya, where’s the send button')).toEqual({ words: 'send', kind: 'button', onScreen: false });
    expect(wishOf('can you show me the login button')).toEqual({ words: 'login', kind: 'button', onScreen: true });
    expect(wishOf('show me where the settings is on this page')).toEqual({ words: 'settings', kind: null, onScreen: true });
    expect(wishOf('where do I click to download')).toEqual({ words: 'to download', kind: null, onScreen: false });
    expect(wishOf('point at the sign in link')).toEqual({ words: 'login', kind: 'link', onScreen: true });
    expect(wishOf('highlight the total on this page')).toEqual({ words: 'total', kind: null, onScreen: true });
    expect(wishOf('find the refresh icon')).toEqual({ words: 'refresh', kind: 'icon', onScreen: true });
  });

  it('leaves alone what is not about a thing on the screen', () => {
    for (const said of [
      'show me cat videos',
      'show me the desktop',
      'show me my downloads',
      'find flights to Delhi',
      'find the latest resume',
      'highlight this paragraph',
      'mark it as read',
      'where is it',
      'where are you',
      'where is how to cook rice',
      'where is the start button on the task bar',
      'where is the button',
    ]) expect([said, wishOf(said)]).toEqual([said, null]);
  });

  it('searches the screen for the other words a button may carry', () => {
    expect(searchFor('login').split('|')).toEqual(['login', 'log in', 'sign in', 'signin', 'log on']);
    expect(searchFor('search')).toBe('search');
  });
});

describe('choosing the thing', () => {
  const wish = (said: string): PointWish => wishOf(said) as PointWish;

  it('takes the box of the page, not the address bar or the button beside it', () => {
    const items = [thing('Edit', 'Address and search bar', 100, 50, 900), thing('ComboBox', 'Search', 400, 200, 500), thing('Button', 'Search', 910, 200, 60)];
    expect(pickTargets(wish('where is the search box'), items)).toEqual([items[1]]);
    expect(pickTargets(wish('where is the search button'), items)).toEqual([items[2]]);
  });

  it('knows "sign in" is the login button, and a button and its words are one thing', () => {
    const items = [thing('Button', 'Sign in', 800, 90, 90, 36), thing('Text', 'Sign in', 815, 98, 60, 18)];
    expect(pickTargets(wish('where is the login button'), items)).toEqual([items[0]]);
  });

  it('marks every one of several the same, top to bottom, five at most', () => {
    const rows = [6, 1, 3, 2, 5, 4, 7].map((n) => thing('Button', 'Delete', 500, n * 100));
    expect(pickTargets(wish('where is the delete button'), rows).map((e) => e.top)).toHaveLength(5);
    expect(pickTargets(wish('where is the delete button'), rows.slice(0, 3)).map((e) => e.top)).toEqual([100, 300, 600]);
  });

  it('does not take a paragraph that only mentions the word, nor plain text unless it was asked to be shown', () => {
    const paragraph = thing('Text', 'You can change your settings at any time from the menu at the top of the page');
    const heading = thing('Text', 'Settings', 20, 300);
    expect(pickTargets(wish('where is settings'), [paragraph])).toEqual([]);
    expect(pickTargets(wish('where is settings'), [heading])).toEqual([]);
    expect(pickTargets(wish('show me where settings is'), [paragraph, heading])).toEqual([heading]);
  });

  it('finds nothing rather than guessing', () => {
    expect(pickTargets(wish('where is the submit button'), [thing('Button', 'Cancel')])).toEqual([]);
  });
});

describe('drawing the mark', () => {
  const display = { x: 0, y: 0, width: 1536, height: 864 };

  it('puts the arrow tip near the bottom right, off the words', () => {
    expect(cursorTip({ left: 100, top: 100, right: 300, bottom: 140 })).toEqual({ x: 286, y: 132 });
    expect(cursorTip({ left: 0, top: 0, right: 12, bottom: 12 })).toEqual({ x: 8, y: 8 });
  });

  it('makes a window only as large as the ring and its label, the label above', () => {
    const plan = arrange([{ id: 1, label: 'Send', box: { x: 500, y: 400, width: 80, height: 30 } }], display);
    expect(plan.window.width).toBeLessThan(140);
    const mark = plan.marks[0]!;
    expect({ x: plan.window.x + mark.box.x, y: plan.window.y + mark.box.y, width: mark.box.width, height: mark.box.height }).toEqual({ x: 495, y: 395, width: 90, height: 40 });
    expect(mark.tag!.y).toBeLessThan(mark.box.y);
    expect(mark.tag!.right).toBe(false);
  });

  it('keeps the label on the screen at the top and at the right edge', () => {
    const plan = arrange([{ id: 1, label: 'A rather long label here', box: { x: 1490, y: 4, width: 40, height: 20 } }], display);
    const mark = plan.marks[0]!;
    expect(mark.tag!.y).toBeGreaterThan(mark.box.y);
    expect(mark.tag!.right).toBe(true);
    expect(plan.window.x + plan.window.width).toBeLessThanOrEqual(display.width);
    expect(plan.window.y).toBeGreaterThanOrEqual(0);
  });

  it('holds several marks in one window, and no label when there are no words', () => {
    const plan = arrange(
      [
        { id: 1, label: '', box: { x: 100, y: 100, width: 50, height: 20 } },
        { id: 2, label: '', box: { x: 900, y: 600, width: 50, height: 20 } },
      ],
      display,
    );
    expect(plan.marks.map((m) => m.tag)).toEqual([null, null]);
    expect(plan.window.width).toBeGreaterThan(850);
  });
});

describe('taking the mark away', () => {
  const shown = { left: 0, top: 0, right: 1280, bottom: 720 };
  const eyes = (front: number, paint: readonly number[] = []): Eyes => {
    const grey = new Uint8Array(GRID_W * GRID_H).fill(200);
    for (const i of paint) grey[i] = 20;
    return { idleMs: 0, busy: false, front, grey };
  };
  const cells = cellsUnder({ left: 100, top: 100, right: 200, bottom: 140 }, shown);

  it('knows which cells of the small picture the thing covers', () => {
    expect(cells).toHaveLength(10 * 4);
    expect(cellsUnder({ left: -50, top: -50, right: -10, bottom: -10 }, shown)).toEqual([]);
  });

  it('stays while the place is the same, whatever changes elsewhere', () => {
    expect(movedAway(eyes(1), eyes(1, [0, 1, 2, 3, 4, 5]), cells)).toBe(false);
    expect(movedAway(eyes(1), eyes(1, cells.slice(0, 3)), cells)).toBe(false);
  });

  it('goes when the place scrolls or another window comes in front', () => {
    expect(movedAway(eyes(1), eyes(1, cells.slice(0, 20)), cells)).toBe(true);
    expect(movedAway(eyes(1), eyes(2), cells)).toBe(true);
  });
});
