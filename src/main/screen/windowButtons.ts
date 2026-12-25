import type { Hands } from './inputDriver';
import type { WindowAction, WindowControl, WindowInfo } from '@main/windowsApi/windowControl';

/**
 * Closing, minimising, maximising and restoring a window the way a person does it: the cursor goes to the window's own button in its title bar and presses
 * it. Where the button is comes from Windows (the box of its three title-bar buttons, or the button found by its name for an app that draws its own).
 * A window it cannot place a button on is simply left to the ordinary way of doing it (the caller falls back on 'skipped').
 */

export type LedWindowResult = 'ok' | 'skipped' | 'interrupted';

export interface LedWindowActions {
  act(handle: number, action: WindowAction): Promise<LedWindowResult>;
}

/** The names Windows and apps give the buttons, and which third of the title-bar buttons box each one is (minimise, maximise or restore, close). */
const BUTTONS: Partial<Record<WindowAction, { readonly names: readonly string[]; readonly slot: 0 | 1 | 2 }>> = {
  minimize: { names: ['Minimize'], slot: 0 },
  maximize: { names: ['Maximize'], slot: 1 },
  restore: { names: ['Restore', 'Restore Down'], slot: 1 },
  close: { names: ['Close'], slot: 2 },
};

export interface LedWindowDeps {
  readonly hands: Hands;
  readonly preserveFocus?: boolean;
  readonly control: WindowControl;
  readonly sleep?: (ms: number) => Promise<void>;
}

const REAL_SLEEP = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export function createLedWindowActions(deps: LedWindowDeps): LedWindowActions {
  const sleep = deps.sleep ?? REAL_SLEEP;
  const { hands } = deps;

  /** Where the button is. null: not found in a way that can be trusted (the caller then lets Windows do it). */
  async function spotFor(handle: number, action: WindowAction): Promise<{ x: number; y: number } | null> {
    const want = BUTTONS[action];
    if (want === undefined) return null;
    const screen = await hands.virtualScreen();
    const onScreen = (x: number, y: number): boolean => screen === null || (x >= screen.left && y >= screen.top && x < screen.left + screen.width && y < screen.top + screen.height);
    // 1. Windows draws the title bar: it says where its three buttons are (one box, one third each; found by running it on a real window, where what the
    //    accessibility tree and the window's own hit test say is a few pixels off for an older app, so those two are NOT used to place the cursor).
    const box = await hands.captionButtons(handle);
    if (box !== null) {
      const x = Math.round(box.left + ((box.right - box.left) * (want.slot + 0.5)) / 3);
      // (a maximised window's buttons reach a few pixels above the top of the screen: the middle of the part that shows is aimed at)
      const rect = await hands.windowRect(handle);
      const edge = Math.max(box.top, rect?.top ?? box.top, screen?.top ?? box.top);
      const y = Math.round((edge + box.bottom) / 2);
      if (!onScreen(x, y)) return null;
      const under = await hands.under(x, y);
      if (under === null || under.window !== handle) return null; // another window is drawn over it
      // The one mistake that would matter: something other than Close wanted, and the tree says Close is right there. (It is a few pixels off for some
      // older apps, but never by a whole button: if it says Close at the middle of another button, the box is not what it seems.)
      if (action !== 'close' && under.type === 'Button' && under.name.trim().toLowerCase() === 'close') return null;
      return { x, y };
    }
    // 2. The app draws its own title bar: the button, found by its name, and what is under that spot checked to be exactly it.
    const found = await hands.findControl(handle, want.names, 'Button');
    if (found === null) return null;
    const x = Math.round((found.left + found.right) / 2);
    const y = Math.round((found.top + found.bottom) / 2);
    if (!onScreen(x, y)) return null;
    const under = await hands.under(x, y);
    if (under !== null && under.window === handle && under.type === 'Button' && want.names.some((n) => n.toLowerCase() === under.name.trim().toLowerCase())) return { x, y };
    return null;
  }

  return {
    async act(handle, action) {
      if (BUTTONS[action] === undefined) return 'skipped';
      try {
        // A window that is behind others, or shrunk to the task bar, has no button to press yet: it is brought forward first, as a person would click it.
        let info: WindowInfo | null = await deps.control.info(handle);
        if (info === null) return 'skipped';
        if (info.state === 'minimized' || !info.foreground) {
          if (deps.preserveFocus) return 'skipped';
          await deps.control.act(handle, 'focus');
          await sleep(250);
          info = await deps.control.info(handle);
          if (info === null) return 'skipped';
        }
        const spot = await spotFor(handle, action);
        if (spot === null) return 'skipped';
        const moved = await hands.move(spot.x, spot.y);
        if (!moved.ok) return moved.why === 'interrupted' ? 'interrupted' : 'skipped';
        const pressed = await hands.click(spot.x, spot.y);
        if (!pressed.ok) return pressed.why === 'interrupted' ? 'interrupted' : 'skipped';
        // (a window slides and grows for a moment after its button: the next thing is done when it has settled, as a person waits for it)
        if (action !== 'close') await sleep(550);
        return 'ok';
      } catch {
        return 'skipped';
      }
    },
  };
}
