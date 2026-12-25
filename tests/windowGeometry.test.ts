import { describe, it, expect } from 'vitest';
import {
  anchorOf,
  appBounds,
  ASSISTANT_WINDOW,
  BAR_ONLY,
  BAR_WINDOW,
  barBox,
  barDropped,
  barHome,
  barLay,
  barOnScreen,
  barPlaceOf,
  barRoom,
  barWindow,
  between,
  BUBBLE_WINDOW,
  bubbleWithin,
  clampRect,
  defaultBubble,
  dragged,
  EDGE_MARGIN,
  expandedBounds,
  overlaps,
  snapToEdge,
  toggledMaximize,
} from '../src/main/windows/geometry';
import type { Rect } from '../src/main/windows/geometry';

// A 1366x768 laptop with the taskbar taking the bottom 40px.
const LAPTOP: Rect = { x: 0, y: 0, width: 1366, height: 728 };
// A second screen to the right of it.
const SECOND: Rect = { x: 1366, y: 0, width: 1920, height: 1040 };

const bubbleAt = (x: number, y: number): Rect => ({ x, y, ...BUBBLE_WINDOW });

describe('settling the bubble against an edge', () => {
  it('goes to the nearer side edge at the height it was let go', () => {
    expect(snapToEdge(bubbleAt(300, 200), LAPTOP)).toEqual({ x: EDGE_MARGIN, y: 200, ...BUBBLE_WINDOW });
    expect(snapToEdge(bubbleAt(900, 200), LAPTOP)).toEqual({ x: 1366 - 80 - EDGE_MARGIN, y: 200, ...BUBBLE_WINDOW });
  });

  it('the exact middle goes right, and either way it never leaves the screen', () => {
    expect(snapToEdge(bubbleAt(1366 / 2 - 40, 100), LAPTOP).x).toBe(1366 - 80 - EDGE_MARGIN);
    expect(snapToEdge(bubbleAt(-50, -80), LAPTOP)).toEqual({ x: EDGE_MARGIN, y: EDGE_MARGIN, ...BUBBLE_WINDOW });
    expect(snapToEdge(bubbleAt(5000, 5000), LAPTOP)).toEqual({ x: 1366 - 80 - EDGE_MARGIN, y: 728 - 80 - EDGE_MARGIN, ...BUBBLE_WINDOW });
  });

  it('works on a second screen with its own origin', () => {
    expect(snapToEdge(bubbleAt(1500, 300), SECOND).x).toBe(1366 + EDGE_MARGIN);
    expect(snapToEdge(bubbleAt(3000, 300), SECOND).x).toBe(1366 + 1920 - 80 - EDGE_MARGIN);
  });

  it('starts at the right edge, low on the screen but above the taskbar', () => {
    const home = defaultBubble(LAPTOP);
    expect(home.x).toBe(1366 - 80 - EDGE_MARGIN);
    expect(home.y).toBeGreaterThan(728 / 2);
    expect(home.y + home.height).toBeLessThan(728);
  });
});

describe('the quick assistant growing out of the bubble', () => {
  it('a low bubble on the right: the panel opens up and to the left, with the bubble still in the bottom-right corner', () => {
    const bubble = snapToEdge(bubbleAt(1280, 600), LAPTOP);
    expect(anchorOf(bubble, LAPTOP)).toBe('bottom-right');
    const win = expandedBounds(bubble, ASSISTANT_WINDOW, LAPTOP);
    expect(win.width).toBe(380);
    expect(win.x + win.width).toBe(bubble.x + bubble.width);
    expect(win.y + win.height).toBe(bubble.y + bubble.height);
    expect(bubbleWithin(win, 'bottom-right')).toEqual(bubble); // closing the panel puts the bubble exactly back
  });

  it('a high bubble on the left: the panel opens down and to the right', () => {
    const bubble = snapToEdge(bubbleAt(20, 40), LAPTOP);
    expect(anchorOf(bubble, LAPTOP)).toBe('top-left');
    const win = expandedBounds(bubble, ASSISTANT_WINDOW, LAPTOP);
    expect(win).toMatchObject({ x: bubble.x, y: bubble.y });
    expect(bubbleWithin(win, 'top-left')).toEqual(bubble);
  });

  it('all four corners keep the bubble where it was', () => {
    for (const [x, y] of [[10, 10], [1300, 10], [10, 640], [1300, 640]] as const) {
      const bubble = snapToEdge(bubbleAt(x, y), LAPTOP);
      const anchor = anchorOf(bubble, LAPTOP);
      const win = expandedBounds(bubble, ASSISTANT_WINDOW, LAPTOP, anchor);
      expect(bubbleWithin(win, anchor), anchor).toEqual(bubble);
      expect(win.x).toBeGreaterThanOrEqual(0);
      expect(win.y).toBeGreaterThanOrEqual(0);
      expect(win.x + win.width).toBeLessThanOrEqual(1366);
      expect(win.y + win.height).toBeLessThanOrEqual(728);
    }
  });

  it('on a short screen the panel gets shorter rather than running off it — and the bubble does not move', () => {
    const short: Rect = { x: 0, y: 0, width: 1280, height: 520 };
    const bubble = snapToEdge(bubbleAt(1200, 420), short);
    const win = expandedBounds(bubble, ASSISTANT_WINDOW, short);
    expect(win.height).toBeLessThanOrEqual(520);
    expect(win.y).toBeGreaterThanOrEqual(0);
    expect(bubbleWithin(win, anchorOf(bubble, short))).toEqual(bubble);
  });

  it('a bubble high on the screen with a tall panel: the panel is trimmed to the room below, and the bubble stays put (the bug: it used to slide up each time)', () => {
    // 824px of screen, bubble at y=348: only 476px below it, but the panel wants 600.
    const area: Rect = { x: 0, y: 0, width: 1536, height: 824 };
    const bubble = snapToEdge(bubbleAt(300, 348), area);
    const anchor = anchorOf(bubble, area);
    expect(anchor).toBe('top-left');
    const win = expandedBounds(bubble, ASSISTANT_WINDOW, area, anchor);
    expect(win.y).toBe(348);
    expect(win.height).toBe(824 - 348);
    expect(bubbleWithin(win, anchor)).toEqual(bubble);
    // Open and close it a dozen times: the bubble never drifts.
    let b = bubble;
    for (let i = 0; i < 12; i += 1) b = bubbleWithin(expandedBounds(b, ASSISTANT_WINDOW, area, anchorOf(b, area)), anchorOf(b, area));
    expect(b).toEqual(bubble);
  });

  it('wherever the bubble is left, opening and closing it returns it to exactly the same place', () => {
    for (const area of [LAPTOP, SECOND, { x: 0, y: 0, width: 1024, height: 600 }, { x: -1920, y: 0, width: 1920, height: 1040 }]) {
      for (let fx = 0; fx <= 1; fx += 0.25) {
        for (let fy = 0; fy <= 1; fy += 0.125) {
          const bubble = snapToEdge(bubbleAt(area.x + fx * area.width, area.y + fy * area.height), area);
          const anchor = anchorOf(bubble, area);
          const win = expandedBounds(bubble, ASSISTANT_WINDOW, area, anchor);
          expect(bubbleWithin(win, anchor)).toEqual(bubble);
          expect(win.x).toBeGreaterThanOrEqual(area.x);
          expect(win.y).toBeGreaterThanOrEqual(area.y);
          expect(win.x + win.width).toBeLessThanOrEqual(area.x + area.width);
          expect(win.y + win.height).toBeLessThanOrEqual(area.y + area.height);
        }
      }
    }
  });
});

describe('the full app window', () => {
  it('is centred and as large as fits', () => {
    expect(appBounds(SECOND)).toEqual({ x: 1366 + (1920 - 1360) / 2, y: (1040 - 860) / 2, width: 1360, height: 860 });
  });

  it('still fits a 1366x768 laptop with room to spare', () => {
    expect(appBounds(LAPTOP)).toEqual({ x: 24, y: 24, width: 1318, height: 680 });
  });

  it('shrinks on a small screen but keeps a margin all round', () => {
    const small: Rect = { x: 0, y: 0, width: 1024, height: 600 };
    expect(appBounds(small)).toEqual({ x: 24, y: 24, width: 976, height: 552 });
  });
});

describe('clamping, overlap, dragging and the settling animation', () => {
  it('clamps a rectangle into an area', () => {
    expect(clampRect({ x: -30, y: 900, width: 100, height: 100 }, LAPTOP)).toEqual({ x: 0, y: 628, width: 100, height: 100 });
    expect(clampRect({ x: 0, y: 0, width: 5000, height: 5000 }, LAPTOP)).toEqual({ x: 0, y: 0, width: 1366, height: 728 });
  });

  it('knows a remembered position that is now off every screen (a monitor was unplugged)', () => {
    expect(overlaps(bubbleAt(3000, 100), LAPTOP)).toBe(false);
    expect(overlaps(bubbleAt(1300, 100), LAPTOP)).toBe(true);
    expect(overlaps(bubbleAt(3000, 100), SECOND)).toBe(true);
  });

  it('moves with the pointer by how far it has travelled, not to where it is', () => {
    expect(dragged(bubbleAt(100, 100), { x: 500, y: 500 }, { x: 520, y: 470 })).toEqual(bubbleAt(120, 70));
  });

  it('eases from one place to another, ending exactly there and never overshooting', () => {
    const from = bubbleAt(400, 100);
    const to = bubbleAt(1280, 160);
    expect(between(from, to, 0)).toEqual(from);
    expect(between(from, to, 1)).toEqual(to);
    expect(between(from, to, 5)).toEqual(to);
    const half = between(from, to, 0.5);
    expect(half.x).toBeGreaterThan(from.x + (to.x - from.x) / 2); // eased out: past the halfway point already
    expect(half.x).toBeLessThan(to.x);
  });
});

describe('the maximize button of the full app', () => {
  const START = { maximized: false, restore: null };
  const window1: Rect = { x: 120, y: 60, width: 1360, height: 860 };

  it('fills the whole work area of the screen (all but the taskbar), remembering where the window was', () => {
    const next = toggledMaximize(START, window1, LAPTOP);
    expect(next.bounds).toEqual(LAPTOP);
    expect(next.state).toEqual({ maximized: true, restore: window1 });
    // a copy, not the screen's own rectangle
    expect(next.bounds).not.toBe(LAPTOP);
  });

  it('pressed again, goes back to where it was', () => {
    const maxed = toggledMaximize(START, window1, LAPTOP);
    const back = toggledMaximize(maxed.state, maxed.bounds, LAPTOP);
    expect(back.bounds).toEqual(clampRect(window1, LAPTOP));
    expect(back.state).toEqual({ maximized: false, restore: null });
  });

  it('keeps the restored window on the screen if the screen changed meanwhile, and falls back to the usual place when nothing was remembered', () => {
    const maxed = toggledMaximize(START, { x: 1500, y: 100, width: 1000, height: 700 }, SECOND);
    const onSmall = toggledMaximize(maxed.state, SECOND, LAPTOP);
    expect(onSmall.bounds.x + onSmall.bounds.width).toBeLessThanOrEqual(LAPTOP.x + LAPTOP.width);
    expect(onSmall.bounds.y + onSmall.bounds.height).toBeLessThanOrEqual(LAPTOP.y + LAPTOP.height);
    expect(toggledMaximize({ maximized: true, restore: null }, LAPTOP, LAPTOP).bounds).toEqual(appBounds(LAPTOP));
  });

  it('works on the second screen too (its own work area, not the first one)', () => {
    expect(toggledMaximize(START, { x: 1400, y: 50, width: 1360, height: 860 }, SECOND).bounds).toEqual(SECOND);
  });
});

describe('the bar, wherever the person drags it', () => {
  const area = { x: 0, y: 0, width: 1366, height: 728 };
  const home = barHome(area, 4);
  const lay = (place: typeof home) => barLay(place, area);
  const rect = (place: typeof home) => barWindow(place, lay(place));
  /** Where the box itself is on the screen. */
  const box = (place: typeof home) => {
    const win = rect(place);
    const at = barBox(lay(place));
    return { x: win.x + at.x, y: win.y + at.y, width: at.width, height: at.height };
  };

  it('starts in the middle of the top, as before', () => {
    expect(box(home)).toEqual({ x: 573, y: 8, width: 220, height: 46 });
    expect(lay(home)).toEqual({ up: false, side: 'center' });
    expect(barRoom(home, area, lay(home))).toBe(BAR_WINDOW.height - BAR_ONLY.height);
  });

  it('has a window of one size wherever it is, so that nothing is resized while it is used', () => {
    for (const place of [home, { cx: 122, top: 660 }, { cx: 1244, top: 300 }]) expect(rect(place)).toMatchObject(BAR_WINDOW);
  });

  it('opens upwards when it is low on the screen, its own row staying put', () => {
    const low = { cx: 683, top: 640 };
    expect(lay(low).up).toBe(true);
    expect(rect(low).y + BAR_WINDOW.height).toBe(640 + 68);
    expect(box(low).y).toBe(640 + 4);
    expect(barRoom(low, area, lay(low))).toBe(592);
    expect(barRoom({ cx: 683, top: 420 }, area, lay({ cx: 683, top: 420 }))).toBe(420);
  });

  it('keeps the box at the side it is held against', () => {
    const left = { cx: 122, top: 200 };
    const right = { cx: 1366 - 122, top: 200 };
    expect(lay(left).side).toBe('left');
    expect(lay(right).side).toBe('right');
    expect(rect(left).x).toBe(0);
    expect(box(left).x).toBe(12);
    expect(rect(right).x + BAR_WINDOW.width).toBe(1366);
    expect(box(right).x + 220).toBe(1366 - 12);
  });

  it('reads its place back from the window the same way, whichever way it opens', () => {
    for (const place of [home, { cx: 122, top: 640 }, { cx: 1244, top: 300 }, { cx: 500, top: 640 }, { cx: 500, top: 420 }]) {
      expect(barPlaceOf(rect(place), lay(place)), JSON.stringify(place)).toEqual(place);
    }
  });

  it('keeps the box on the screen', () => {
    expect(barOnScreen({ cx: -400, top: -90 }, area)).toEqual({ cx: 122, top: 0 });
    expect(barOnScreen({ cx: 5000, top: 5000 }, area)).toEqual({ cx: 1244, top: 660 });
    expect(barOnScreen(home, area)).toEqual(home);
  });

  it('goes back to its first home when dropped close to it, and stays where dropped otherwise', () => {
    expect(barDropped({ cx: home.cx + 20, top: home.top + 18 }, home)).toBeNull();
    expect(barDropped({ cx: home.cx + 25, top: home.top }, home)).toEqual({ cx: home.cx + 25, top: home.top });
    expect(barDropped({ cx: home.cx, top: 300 }, home)).toEqual({ cx: home.cx, top: 300 });
  });
});
