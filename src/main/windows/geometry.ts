/**
 * Where Eya's window goes. Pure arithmetic over rectangles (no Electron), so every placement rule can be tested:
 *
 *  - the BUBBLE: a small round window the user drags anywhere; on release it settles against the nearer side edge;
 *  - the ASSISTANT: the quick panel, which grows out of the bubble — the bubble stays exactly where it was, in the window's corner
 *    nearest the screen edge, and the panel opens away from the edge (above a low bubble, below a high one);
 *  - the APP: the full window, centred.
 */

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface Size {
  readonly width: number;
  readonly height: number;
}

export interface Point {
  readonly x: number;
  readonly y: number;
}

/** Which corner of the expanded window the bubble sits in. */
export type Anchor = 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left';

/** The window around the bubble: the 64px circle plus room for its glow and badge. */
export const BUBBLE_WINDOW: Size = { width: 80, height: 80 };
/** Space kept between a settled bubble and the screen edge. */
export const EDGE_MARGIN = 6;
/** The quick assistant panel's window. */
export const ASSISTANT_WINDOW: Size = { width: 380, height: 600 };
/** The full app window at its largest; on a small screen it shrinks to fit. */
export const APP_WINDOW: Size = { width: 1360, height: 860 };
const APP_SCREEN_MARGIN = 24;

const clamp = (n: number, lo: number, hi: number): number => Math.min(Math.max(n, lo), Math.max(lo, hi));

/** The same rectangle, moved (and if need be shrunk) so it lies fully inside `area`. */
export function clampRect(r: Rect, area: Rect): Rect {
  const width = Math.min(r.width, area.width);
  const height = Math.min(r.height, area.height);
  return { x: clamp(r.x, area.x, area.x + area.width - width), y: clamp(r.y, area.y, area.y + area.height - height), width, height };
}

/** Is any part of `r` on `area`? (Used to notice a remembered position that is now off every screen.) */
export function overlaps(r: Rect, area: Rect): boolean {
  return r.x < area.x + area.width && r.x + r.width > area.x && r.y < area.y + area.height && r.y + r.height > area.y;
}

/** Where a released bubble settles: against the nearer side edge, at the height it was let go, always fully on screen. */
export function snapToEdge(bubble: Rect, area: Rect, margin: number = EDGE_MARGIN): Rect {
  const leftSide = bubble.x + bubble.width / 2 < area.x + area.width / 2;
  const x = leftSide ? area.x + margin : area.x + area.width - bubble.width - margin;
  const y = clamp(bubble.y, area.y + margin, area.y + area.height - bubble.height - margin);
  return { ...bubble, x, y };
}

/** The bubble's first home: against the right edge, a little above the bottom. */
export function defaultBubble(area: Rect, size: Size = BUBBLE_WINDOW): Rect {
  return snapToEdge({ x: area.x + area.width, y: area.y + area.height - size.height - 96, ...size }, area);
}

/** Which corner of the expanded window the bubble belongs in: the one nearest its own corner of the screen. */
export function anchorOf(bubble: Rect, area: Rect): Anchor {
  const vertical = bubble.y + bubble.height / 2 > area.y + area.height / 2 ? 'bottom' : 'top';
  const horizontal = bubble.x + bubble.width / 2 > area.x + area.width / 2 ? 'right' : 'left';
  return `${vertical}-${horizontal}`;
}

/**
 * The expanded window: the bubble keeps EXACTLY its place, in the corner given by `anchor`, and the rest of the window opens away from
 * it. If there is not room for the whole panel on that side of the screen, the panel is made shorter (it scrolls) — the window is
 * never slid along to make it fit, because that would move the bubble every time it is opened.
 */
export function expandedBounds(bubble: Rect, size: Size, area: Rect, anchor: Anchor = anchorOf(bubble, area)): Rect {
  const right = anchor.endsWith('right');
  const below = anchor.startsWith('top'); // the bubble is at the top of the window, so the panel is below it
  const roomX = right ? bubble.x + bubble.width - area.x : area.x + area.width - bubble.x;
  const roomY = below ? area.y + area.height - bubble.y : bubble.y + bubble.height - area.y;
  const width = Math.max(bubble.width, Math.min(size.width, roomX));
  const height = Math.max(bubble.height, Math.min(size.height, roomY));
  return { x: right ? bubble.x + bubble.width - width : bubble.x, y: below ? bubble.y : bubble.y + bubble.height - height, width, height };
}

/** The bubble's own rectangle recovered from an expanded window, so closing the panel puts it back exactly where it was. */
export function bubbleWithin(expanded: Rect, anchor: Anchor, size: Size = BUBBLE_WINDOW): Rect {
  const x = anchor.endsWith('right') ? expanded.x + expanded.width - size.width : expanded.x;
  const y = anchor.startsWith('bottom') ? expanded.y + expanded.height - size.height : expanded.y;
  return { x, y, ...size };
}

/** The full app window: as large as fits (never beyond APP_WINDOW), centred on the screen. */
export function appBounds(area: Rect, size: Size = APP_WINDOW): Rect {
  const width = Math.min(size.width, area.width - APP_SCREEN_MARGIN * 2);
  const height = Math.min(size.height, area.height - APP_SCREEN_MARGIN * 2);
  return { x: Math.round(area.x + (area.width - width) / 2), y: Math.round(area.y + (area.height - height) / 2), width, height };
}

export interface MaximizeState {
  readonly maximized: boolean;
  /** Where the window was before it was maximized, to go back to. */
  readonly restore: Rect | null;
}

/**
 * What the maximize button does: fill the whole work area of the screen the window is on (everything but the taskbar), remembering where it was;
 * pressed again, go back to that place (kept on the screen if the screen has changed since), or to the usual place if nothing was remembered.
 */
export function toggledMaximize(state: MaximizeState, current: Rect, area: Rect): { readonly state: MaximizeState; readonly bounds: Rect } {
  if (state.maximized) {
    const back = state.restore !== null ? clampRect(state.restore, area) : appBounds(area);
    return { state: { maximized: false, restore: null }, bounds: back };
  }
  return { state: { maximized: true, restore: current }, bounds: { ...area } };
}

/** One step of the settling animation: how far along (0..1) eased out, from one rectangle's position to another's. */
export function between(from: Rect, to: Rect, t: number): Rect {
  const e = 1 - (1 - clamp(t, 0, 1)) ** 3;
  return { x: Math.round(from.x + (to.x - from.x) * e), y: Math.round(from.y + (to.y - from.y) * e), width: to.width, height: to.height };
}

/** Moves a rectangle by how far the pointer has travelled since the drag began. */
export function dragged(start: Rect, from: Point, now: Point): Rect {
  return { ...start, x: start.x + (now.x - from.x), y: start.y + (now.y - from.y) };
}

// ------------------------------------------------------------------------------------------------- the bar
// The bar's window is one size all the time: a window that is resized or moved while something opens in it shakes on Windows. So it is as big as the
// most she shows, and what is not drawn in it lets the mouse through. Where the bar "is" is kept as the middle of its own row and that row's top, not
// as the window's corner.

/** The bar's own row and the room for its shadow. */
export const BAR_ONLY = { width: 244, height: 68 } as const;
/** The window: the bar, and the room that the wide box, the popups and the drop-down open into. */
export const BAR_WINDOW = { width: 500, height: 660 } as const;
/** The small box itself, and where its row sits in the window. */
const BAR_BOX = { width: 220, height: 46, edge: 12, top: 4, bottom: 18 } as const;
/** Dropped this near its first home, it goes back there exactly. */
const BAR_SNAP = 24;

export interface BarPlace {
  readonly cx: number;
  readonly top: number;
}

export interface BarLay {
  /** In the lower part of the screen: what she shows opens above the bar. */
  readonly up: boolean;
  /** Against a side of the screen: what is wider than the bar grows the other way. */
  readonly side: 'left' | 'center' | 'right';
}

export function barHome(area: Rect, gap: number): BarPlace {
  return { cx: area.x + area.width / 2, top: area.y + gap };
}

/** The place with the bar kept whole on the screen (its window may reach past it: that part is empty). */
export function barOnScreen(place: BarPlace, area: Rect): BarPlace {
  const half = BAR_ONLY.width / 2;
  return { cx: clamp(place.cx, area.x + half, area.x + area.width - half), top: clamp(place.top, area.y, area.y + area.height - BAR_ONLY.height) };
}

export function barLay(place: BarPlace, area: Rect): BarLay {
  const half = BAR_WINDOW.width / 2;
  return {
    up: place.top + BAR_ONLY.height / 2 > area.y + area.height * 0.55,
    side: place.cx - half < area.x ? 'left' : place.cx + half > area.x + area.width ? 'right' : 'center',
  };
}

/** How tall a drop-down can be there without leaving the screen. */
export function barRoom(place: BarPlace, area: Rect, lay: BarLay): number {
  const screen = lay.up ? place.top - area.y : area.y + area.height - (place.top + BAR_ONLY.height);
  return Math.round(Math.min(screen, BAR_WINDOW.height - BAR_ONLY.height));
}

export function barWindow(place: BarPlace, lay: BarLay): Rect {
  const half = BAR_ONLY.width / 2;
  const { width, height } = BAR_WINDOW;
  const x = lay.side === 'left' ? place.cx - half : lay.side === 'right' ? place.cx + half - width : place.cx - width / 2;
  const y = lay.up ? place.top + BAR_ONLY.height - height : place.top;
  return { x: Math.round(x), y: Math.round(y), width, height };
}

/** What is shown with the room for its shadow round it: what notes and cards place themselves by. */
export function barWithRoom(shown: Rect): Rect {
  return { x: shown.x - BAR_BOX.edge, y: shown.y - BAR_BOX.top, width: shown.width + 2 * BAR_BOX.edge, height: shown.height + BAR_BOX.top + BAR_BOX.bottom };
}

/** Where the box itself is inside its window (all that takes the mouse until the page says what else it shows). */
export function barBox(lay: BarLay): Rect {
  const x = lay.side === 'left' ? BAR_BOX.edge : lay.side === 'right' ? BAR_WINDOW.width - BAR_BOX.edge - BAR_BOX.width : (BAR_WINDOW.width - BAR_BOX.width) / 2;
  const y = lay.up ? BAR_WINDOW.height - BAR_BOX.bottom - BAR_BOX.height : BAR_BOX.top;
  return { x, y, width: BAR_BOX.width, height: BAR_BOX.height };
}

/** Where the bar is, read back from its window as it is on the screen. */
export function barPlaceOf(win: Rect, lay: BarLay): BarPlace {
  const half = BAR_ONLY.width / 2;
  return {
    cx: lay.side === 'left' ? win.x + half : lay.side === 'right' ? win.x + win.width - half : win.x + win.width / 2,
    top: lay.up ? win.y + win.height - BAR_ONLY.height : win.y,
  };
}

/** Where a dropped bar stays: null (its first home) when it was let go close to it. */
export function barDropped(place: BarPlace, home: BarPlace): BarPlace | null {
  return Math.abs(place.cx - home.cx) <= BAR_SNAP && Math.abs(place.top - home.top) <= BAR_SNAP ? null : place;
}
