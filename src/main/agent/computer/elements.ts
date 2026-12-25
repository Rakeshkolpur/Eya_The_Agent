/**
 * The things in the front window that can be clicked or typed into, as Windows itself reports them (the same way a screen reader finds them: this
 * works in desktop programs and in web pages). The AI can then name a thing by its number instead of guessing its place from the picture.
 */

export interface ScreenElement {
  readonly type: string;
  readonly name: string;
  /** Real screen pixels. */
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly focused: boolean;
}

export interface FrontWindow {
  readonly process: string;
  readonly title: string;
  readonly items: readonly ScreenElement[];
}

export interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** The helper's answer: "window pid program title" then one "type name l t r b focused" line each (tab separated). */
export function parseElements(reply: string): FrontWindow | null {
  const [head, ...rows] = reply.split('\n');
  const h = (head ?? '').split('\t');
  if (h.length < 4) return null;
  const items = rows.flatMap((row): ScreenElement[] => {
    const [type = '', name = '', rect = '', focused = ''] = row.split('\t');
    const [left, top, right, bottom] = rect.trim().split(/\s+/).map(Number);
    if (type === '' || ![left, top, right, bottom].every((n) => n !== undefined && Number.isFinite(n))) return [];
    return [{ type, name, left: left as number, top: top as number, right: right as number, bottom: bottom as number, focused: focused.trim() === '1' }];
  });
  return { process: h[2] ?? '', title: h[3] ?? '', items };
}

/** What a person fills or presses first; what is left over is only listed when there is room. */
const RANK: Readonly<Record<string, number>> = { Edit: 0, ComboBox: 0, CheckBox: 1, RadioButton: 1, Button: 2, SplitButton: 2, Hyperlink: 3, MenuItem: 3, TabItem: 3, ListItem: 4 };

export const centre = (e: ScreenElement): { x: number; y: number } => ({ x: Math.round((e.left + e.right) / 2), y: Math.round((e.top + e.bottom) / 2) });

/** Those that are on the pictured screen, the most useful first, at most `max`, then in reading order (top to bottom, left to right). */
export function shortList(window: FrontWindow, box: Box, max = 90): ScreenElement[] {
  const seen = new Set<string>();
  const onPicture = window.items.filter((e) => {
    const c = centre(e);
    if (c.x < box.left || c.y < box.top || c.x >= box.left + box.width || c.y >= box.top + box.height) return false;
    const key = `${e.name}|${c.x}|${c.y}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return onPicture
    .map((e, order) => ({ e, order }))
    .sort((a, b) => (RANK[a.e.type] ?? 5) - (RANK[b.e.type] ?? 5) || a.order - b.order)
    .slice(0, max)
    .map((x) => x.e)
    .sort((a, b) => a.top - b.top || a.left - b.left);
}

/** The lines shown to the AI: number, kind, name, place on the 0-1000 grid. */
export function describeElements(items: readonly ScreenElement[], box: Box): string[] {
  return items.map((e, i) => {
    const c = centre(e);
    const x = Math.round(((c.x - box.left) / box.width) * 1000);
    const y = Math.round(((c.y - box.top) / box.height) * 1000);
    return `[${i + 1}] ${e.type.toLowerCase()} ${JSON.stringify(e.name)} (${x},${y})${e.focused ? ' has the keyboard' : ''}`;
  });
}

/**
 * The AI gave a place and a few words for the thing there: when a listed thing with those words is close by, its exact middle is used (a place read
 * from a shrunk picture is often a few pixels off).
 */
export function snapTo(items: readonly ScreenElement[], at: { readonly x: number; readonly y: number }, label: string | undefined, within = 90): ScreenElement | null {
  const words = (label ?? '').toLowerCase().replace(/\b(the|a|button|link|box|field|icon|tab|menu)\b/g, ' ').replace(/\s+/g, ' ').trim();
  if (words.length < 3) return null;
  let best: ScreenElement | null = null;
  let distance = within;
  for (const e of items) {
    const name = e.name.toLowerCase();
    if (name.length < 3 || (!name.includes(words) && !words.includes(name))) continue;
    // (how far the place is from the thing's edge: nothing when it is inside)
    const d = Math.hypot(Math.max(e.left - at.x, 0, at.x - e.right), Math.max(e.top - at.y, 0, at.y - e.bottom));
    if (d < distance) {
      best = e;
      distance = d;
    }
  }
  return best;
}
