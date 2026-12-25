/**
 * The person's REAL mouse cursor, led over a web page the way a person's hand does it: it glides to the thing about to be pressed, filled or scrolled, and only
 * then does the step happen. The page work itself (the click, the fill, with their checks and their record of what changed) stays where it was; this is what
 * the person sees, and — for a text box — the real click and the real typing that put the words in.
 *
 * The browser service only knows this shape. The implementation that owns the mouse is src/main/screen/pageCursor.ts; without one (a test, a PC where the
 * hands are off, an older extension) every call answers 'skipped' and the page's own small cursor is drawn instead, exactly as before.
 */

/** How the page's window sits on the screen, read from the page itself (all in the page's own units). */
export interface PageFrame {
  readonly sx: number;
  readonly sy: number;
  readonly ow: number;
  readonly oh: number;
  readonly iw: number;
  readonly ih: number;
  /** Real screen pixels per page pixel (the screen's scale times the page's zoom). */
  readonly dpr: number;
  /** The screen's width in the page's units (with the real width this gives the screen's scale). */
  readonly scrW: number;
}

/** Where to put the cursor on the page: a point in the page's own pixels (from the page's top-left corner of what is showing). */
export interface PageSpot {
  readonly x: number;
  readonly y: number;
  readonly frame: PageFrame;
  /** Whether the page's window has the keyboard (a window behind another is brought forward first). */
  readonly focused: boolean;
}

/** What the page felt of the real mouse last. */
export interface PagePointer {
  readonly cx: number;
  readonly cy: number;
  /** How long ago that was. */
  readonly ageMs: number;
  /** Whether what is under it is the thing being aimed at (null: nothing was being aimed at). */
  readonly onTarget: boolean | null;
}

/** The questions the cursor asks of the page it is leading over. */
export interface PageAsk {
  /** Scrolls the thing into view and says where to put the cursor. null: it cannot be found on the page's top level (hidden, inside a frame, an older extension). */
  locate(): Promise<PageSpot | null>;
  /** Where the page last felt the real mouse. null: never (the mouse is not over this page). */
  pointer(): Promise<PagePointer | null>;
  /** Brings the page's own window to the front. */
  front?(): Promise<void>;
}

/** ok: the cursor is on it. skipped: it could not be done here, carry on without (the page draws its own small cursor). interrupted: the person took the mouse. */
export type LeadResult = 'ok' | 'skipped' | 'interrupted';

/** typed: the words went in. refused: not into this (a password, a card number, something that is not a text box). failed: it could not. interrupted: the person took over. */
export type TypeResult = 'typed' | 'refused' | 'failed' | 'interrupted';

/**
 * typed: the address (or the search) was typed into the browser's address bar and Enter was pressed. skipped: nothing was done (no such window, no address bar
 * found, no hands): carry on the ordinary way. failed: it was started and could not be finished. interrupted: the person took the mouse.
 */
export type AddressResult = 'typed' | 'skipped' | 'failed' | 'interrupted';

export interface AddressWish {
  /** Which of the person's browsers. */
  readonly browser?: 'chrome' | 'edge';
  /** new: a new tab first (Ctrl+T). here: the tab in front is used again (Ctrl+L), because it is one Eya opened this way herself. */
  readonly tab: 'new' | 'here';
}

export interface PageCursor {
  /** Types an address or a search into the person's browser's address bar the way a hand does it: the cursor goes to the bar, clicks, types, presses Enter. */
  address(text: string, wish: AddressWish): Promise<AddressResult>;
  /** Moves the real cursor onto the spot. Never throws. */
  lead(ask: PageAsk): Promise<LeadResult>;
  /** A real left click where the cursor is now: this is what puts the caret in a text box, the way a person does. */
  press(): Promise<boolean>;
  /** Types with the real keyboard into the box that has it (replacing what was there). Never into a password box or a card number. */
  typeText(text: string): Promise<TypeResult>;
}

/** No hands: every question is answered "carry on without". */
export const NO_PAGE_CURSOR: PageCursor = {
  address: async () => 'skipped',
  lead: async () => 'skipped',
  press: async () => false,
  typeText: async () => 'failed',
};

/** A cursor that is given its real implementation later (the browser is built before the hands are). */
export class LatePageCursor implements PageCursor {
  private real: PageCursor = NO_PAGE_CURSOR;

  bind(real: PageCursor): void {
    this.real = real;
  }
  /** Whether there are real hands behind it yet. */
  get bound(): boolean {
    return this.real !== NO_PAGE_CURSOR;
  }
  address(text: string, wish: AddressWish): Promise<AddressResult> {
    return this.real.address(text, wish);
  }
  lead(ask: PageAsk): Promise<LeadResult> {
    return this.real.lead(ask);
  }
  press(): Promise<boolean> {
    return this.real.press();
  }
  typeText(text: string): Promise<TypeResult> {
    return this.real.typeText(text);
  }
}

/** Whether a cursor has real hands behind it (without them there is nothing to ask of the browser first). */
export function hasHands(cursor: PageCursor): boolean {
  if (cursor === NO_PAGE_CURSOR) return false;
  return cursor instanceof LatePageCursor ? cursor.bound : true;
}
