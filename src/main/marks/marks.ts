import type { ScreenElement } from '@main/agent/computer/elements';
import { GRID_H, GRID_W } from '@main/agent/computer/screenWatch';
import type { Eyes } from '@main/agent/computer/screenWatch';

/**
 * Showing the person where something is: what "where is the search box" asks for, which thing on the screen that is, where the mark and its label go,
 * and when the thing under a mark has gone. Plain logic only: the window that draws is MarkWindow.
 */

/** A place in real screen pixels. */
export interface Rect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface PointWish {
  /** The words that have to be in its name ("search"). */
  readonly words: string;
  readonly kind: 'button' | 'link' | 'box' | 'tab' | 'menu' | 'icon' | null;
  /** "show me", "on this page": certainly about the screen, so plain text counts as well as buttons and boxes. */
  readonly onScreen: boolean;
}

const PLACE = /(?:\s+(?:on|in) (?:this|the|my|that) (?:screen|page|window|site|web ?site|app)|\s+(?:on screen|in here|over here|here))+$/;
const WHERE = /^(?:where(?: is|'s|s| are)|where (?:do|should|can) i (?:click|press|tap|find)(?: for| on)?) (.+?)$/;
const SHOW = /^(?:show me|point(?: me)? (?:at|to|out)) (where )?(.+?)(?: is| are)?$/;
const CIRCLE = /^(?:highlight|mark|circle|underline) (.+)$/;
const FIND = /^find (?:me )?(.+)$/;
const KIND = /(?:^|\s+)(button|link|box|field|bar|icon|tab|menu|option)$/;
const ARTICLE = /^(?:(?:the|a|an|my|this|that|your) )+/;
/** Not the name of a thing that could be written on the screen. */
const NOT_A_NAME = /^(?:it|this|that|them|these|those|there|here|you|i|me|we|he|she|they|one|everything|something|anything)$|\b(?:how|why|what|when|who|as|then)\b/;
/** Not in the window in front, which is where a thing is looked for by name. */
const ELSEWHERE = /\b(?:task ?bar|desktop)\b/;

const KINDS: Readonly<Record<string, NonNullable<PointWish['kind']>>> = { button: 'button', link: 'link', box: 'box', field: 'box', bar: 'box', icon: 'icon', tab: 'tab', menu: 'menu', option: 'menu' };

/** `text` is lower case and without punctuation. Null: not a question about where a thing on the screen is. */
export function parsePoint(text: string): PointWish | null {
  const place = PLACE.exec(text);
  const t = place === null ? text : text.slice(0, place.index);
  let onScreen = place !== null;
  let what: string;
  const where = WHERE.exec(t);
  const show = SHOW.exec(t);
  const other = CIRCLE.exec(t) ?? FIND.exec(t);
  if (where !== null) what = where[1]!;
  else if (show !== null) {
    what = show[2]!;
    // ("show me cat videos" wants videos; "show me where settings is" and "show me the login button" point at the screen)
    if (show[1] === undefined && !onScreen && !KIND.test(what)) return null;
    onScreen = true;
  } else if (other !== null) {
    what = other[1]!;
    // ("find flights to Delhi" is a search, "highlight this paragraph" is editing: only a named control, or "on this page", is pointing)
    if (!onScreen && !KIND.test(what)) return null;
    onScreen = true;
  } else return null;

  what = what.replace(ARTICLE, '');
  if (ELSEWHERE.test(what)) return null;
  const kind = KIND.exec(what);
  const words = normalName(what.replace(KIND, '').replace(ARTICLE, ''));
  if (words.length < 2 || words.length > 50 || words.split(' ').length > 5 || NOT_A_NAME.test(words)) return null;
  return { words, kind: kind === null ? null : (KINDS[kind[1]!] ?? null), onScreen };
}

/** Different words for the same button: the first of each group stands for all of them. */
const SAME: readonly (readonly string[])[] = [
  ['login', 'log in', 'sign in', 'signin', 'log on'],
  ['signup', 'sign up', 'register'],
  ['logout', 'log out', 'sign out'],
  ['settings', 'preferences'],
  ['cart', 'basket'],
];

export function normalName(name: string): string {
  let n = ` ${name.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim()} `;
  for (const [first, ...others] of SAME) for (const other of others) n = n.split(` ${other} `).join(` ${first} `);
  return n.trim();
}

/** What the screen is searched for: the words, and their other forms ("login|log in|sign in"). */
export function searchFor(words: string): string {
  const all = new Set([words]);
  for (const group of SAME) {
    const found = group[0]!;
    if (` ${words} `.includes(` ${found} `)) for (const form of group) all.add(` ${words} `.replace(` ${found} `, ` ${form} `).trim());
  }
  return [...all].join('|');
}

const CONTROL = /^(?:Button|SplitButton|Hyperlink|Edit|ComboBox|CheckBox|RadioButton|MenuItem|TabItem|ListItem)$/;
const OF_KIND: Readonly<Record<NonNullable<PointWish['kind']>, readonly [RegExp, number]>> = {
  button: [/^(?:Button|SplitButton)$/, 25],
  link: [/^Hyperlink$/, 25],
  box: [/^(?:Edit|ComboBox)$/, 40],
  tab: [/^TabItem$/, 25],
  menu: [/^(?:MenuItem|ListItem)$/, 20],
  icon: [/^Button$/, 10],
};
/** How many of the same name are all marked ("Delete" in every row). */
const MOST = 5;

const area = (r: Rect): number => Math.max(0, r.right - r.left) * Math.max(0, r.bottom - r.top);

/** Mostly the same place: a button and the words written on it. */
function sameSpot(a: Rect, b: Rect): boolean {
  const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return w > 0 && h > 0 && w * h > 0.6 * Math.min(area(a), area(b));
}

/** The thing or things that were asked about, best first; none when nothing on the screen is clearly it (then the AI looks). */
export function pickTargets(wish: PointWish, items: readonly ScreenElement[]): ScreenElement[] {
  const w = wish.words;
  const scored = items.flatMap((item) => {
    const n = normalName(item.name);
    const match = n === w ? 100 : n.startsWith(`${w} `) ? 75 : ` ${n} `.includes(` ${w} `) ? 60 : w.length >= 4 && n.includes(w) ? 35 : 0;
    // (a paragraph that merely mentions the word is not the thing)
    if (match === 0 || n.length > Math.max(40, w.length * 3 + 20)) return [];
    const control = CONTROL.test(item.type);
    if (!control && !wish.onScreen && wish.kind === null) return [];
    const bonus = wish.kind === null ? 0 : OF_KIND[wish.kind][0].test(item.type) ? OF_KIND[wish.kind][1] : 0;
    return [{ item, score: match + bonus + (control ? 8 : 0) - Math.min(25, (n.length - w.length) / 3) }];
  });
  scored.sort((a, b) => b.score - a.score || area(a.item) - area(b.item));
  const best = scored[0]?.score;
  if (best === undefined) return [];
  const chosen: ScreenElement[] = [];
  for (const { item, score } of scored) {
    if (score < best - 4 || chosen.length >= MOST) break;
    if (!chosen.some((other) => sameSpot(other, item))) chosen.push(item);
  }
  return chosen.sort((a, b) => a.top - b.top || a.left - b.left);
}

/** Where the arrow's tip goes: near the bottom right of the thing, so the arrow does not cover what is written on it. */
export const cursorTip = (r: Rect): { x: number; y: number } => ({
  x: Math.round(r.right - Math.min(14, (r.right - r.left) / 3)),
  y: Math.round(r.bottom - Math.min(8, (r.bottom - r.top) / 3)),
});

/** The cells of the small grey picture (which shows `shown`) that a place covers. */
export function cellsUnder(r: Rect, shown: Rect): number[] {
  const column = (x: number): number => Math.floor(((x - shown.left) / (shown.right - shown.left)) * GRID_W);
  const row = (y: number): number => Math.floor(((y - shown.top) / (shown.bottom - shown.top)) * GRID_H);
  const cells: number[] = [];
  for (let y = Math.max(0, row(r.top)); y <= Math.min(GRID_H - 1, row(r.bottom - 1)); y += 1) {
    for (let x = Math.max(0, column(r.left)); x <= Math.min(GRID_W - 1, column(r.right - 1)); x += 1) cells.push(y * GRID_W + x);
  }
  return cells;
}

/** What was under the mark is no longer there: another window in front, or the place scrolled or changed. */
export function movedAway(before: Eyes, now: Eyes, cells: readonly number[]): boolean {
  if (before.front !== now.front) return true;
  let changed = 0;
  for (const i of cells) if (Math.abs((before.grey[i] ?? 0) - (now.grey[i] ?? 0)) > 10) changed += 1;
  return changed >= Math.max(3, Math.ceil(cells.length * 0.3));
}

/** A place in window units (the screen's scaled ones). */
export interface Shape {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface Placed {
  readonly id: number;
  readonly label: string;
  /** The ring, inside the window. */
  readonly box: Shape;
  /** The label's left (or right) edge and top; null without a label. */
  readonly tag: { readonly x: number; readonly y: number; readonly right: boolean } | null;
}

const RING = 5;
const TAG_HEIGHT = 26;
const TAG_MOST = 280;
const EDGE = 14;

/** The window just large enough for the rings and labels, and where each is inside it. */
export function arrange(marks: readonly { readonly id: number; readonly label: string; readonly box: Shape }[], display: Shape): { window: Shape; marks: Placed[] } {
  const places = marks.map((m) => {
    const box = { x: m.box.x - RING, y: m.box.y - RING, width: Math.max(14, m.box.width) + 2 * RING, height: Math.max(14, m.box.height) + 2 * RING };
    if (m.label === '') return { id: m.id, label: m.label, box, tag: null };
    const wide = Math.min(TAG_MOST, 20 + m.label.length * 8);
    const right = box.x + wide > display.x + display.width;
    const above = box.y - TAG_HEIGHT - 4;
    const y = above >= display.y ? above : box.y + box.height + 4;
    return { id: m.id, label: m.label, box, tag: { x: right ? box.x + box.width - wide : box.x, y, right, wide } };
  });
  const all = places.flatMap((p) => [p.box, ...(p.tag === null ? [] : [{ x: p.tag.x, y: p.tag.y, width: p.tag.wide, height: TAG_HEIGHT }])]);
  const left = Math.max(display.x, Math.floor(Math.min(...all.map((s) => s.x)) - EDGE));
  const top = Math.max(display.y, Math.floor(Math.min(...all.map((s) => s.y)) - EDGE));
  const right = Math.min(display.x + display.width, Math.ceil(Math.max(...all.map((s) => s.x + s.width)) + EDGE));
  const bottom = Math.min(display.y + display.height, Math.ceil(Math.max(...all.map((s) => s.y + s.height)) + EDGE));
  return {
    window: { x: left, y: top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) },
    marks: places.map((p) => ({
      id: p.id,
      label: p.label,
      box: { ...p.box, x: p.box.x - left, y: p.box.y - top },
      // (a label on the right side is held by its right edge, so its true width does not matter)
      tag: p.tag === null ? null : { x: (p.tag.right ? p.tag.x + p.tag.wide : p.tag.x) - left, y: p.tag.y - top, right: p.tag.right },
    })),
  };
}
