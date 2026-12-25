import { parsePoint } from '@main/marks/marks';
import type { PointWish } from '@main/marks/marks';

/**
 * Things with one obvious way of doing them ("volume up", "pause", "next one", "skip the ad", "scroll down", "play <song>", "where is the search
 * box"): done at once by this program, without a picture of the screen and without asking any AI. It remembers what it just did, so "again",
 * "louder" and "play the next one" mean something. Anything it is not sure of is left for the AI (null).
 */

export type MediaAction = 'pause' | 'resume' | 'next' | 'previous';

export type Instant =
  | { readonly kind: 'volume'; readonly by: number }
  | { readonly kind: 'volume_set'; readonly percent: number }
  | { readonly kind: 'mute'; readonly on: boolean }
  | { readonly kind: 'media'; readonly action: MediaAction }
  | { readonly kind: 'skip_ad' }
  | { readonly kind: 'keys'; readonly keys: string; readonly say: string; readonly where: 'anywhere' | 'browser' }
  | { readonly kind: 'fullscreen'; readonly on: boolean }
  | { readonly kind: 'type'; readonly text: string }
  | { readonly kind: 'play'; readonly query: string }
  | { readonly kind: 'point'; readonly wish: PointWish }
  | { readonly kind: 'again' };

const BEFORE = /^(?:(?:hey|hi|ok|okay|alright|eya|aya)\s+)*(?:(?:please|pls|can you|could you|would you|will you|just|now|also|and|then)\s+)*/;
const AFTER = /(?:\s+(?:please|pls|now|for me|too|eya))+$/;
const SMALL = /\s+(?:a bit|a little(?: bit)?|slightly|little)$/;
const BIG = /\s+(?:a lot|much more|way more|way)$/;

const SOUND = '(?:the |my )?(?:volume|sound|audio)';
const THING = '(?:it|this|that|the (?:video|song|music|movie|player|track))';

const volumeUp = new RegExp(`^(?:(?:increase|raise|boost|turn up|pump up) ${SOUND}(?: up)?|(?:turn|make) (?:${SOUND}|it|this|that) (?:up|louder)|turn up ${SOUND}|turn it up|(?:volume|sound) up|louder|too (?:quiet|low)|i can'?t hear(?: it| anything)?)$`);
const volumeDown = new RegExp(`^(?:(?:decrease|reduce|lower|turn down) ${SOUND}(?: down)?|(?:turn|make) (?:${SOUND}|it|this|that) (?:down|quieter|lower|softer)|turn it down|(?:volume|sound) down|quieter|softer|too loud)$`);
const volumeSet = new RegExp(`^(?:(?:set|change|put|make|turn|keep) ${SOUND}|volume|sound) (?:to |at )?(\\d{1,3}) ?(?:%|percent)?$`);
const muteOn = new RegExp(`^(?:mute(?: (?:it|this|that|${SOUND}|the (?:video|song|music|laptop|computer|pc)))?|silence (?:the )?(?:sound|laptop|computer))$`);
const muteOff = new RegExp(`^(?:un ?mute(?: (?:it|this|that|${SOUND}|the (?:video|song|music|laptop|computer|pc)))?|turn (?:the )?sound back on)$`);

const pause = new RegExp(`^(?:pause(?: ${THING})?|stop (?:the |this )(?:video|song|music|movie)|stop playing)$`);
const resume = new RegExp(`^(?:play|un ?pause(?: ${THING})?|(?:resume|continue|play) ${THING}|start playing(?: again)?)$`);
const next = /^(?:(?:play |skip to |go to )?(?:the )?next(?: (?:one|song|video|track|music))?|(?:play )?(?:another|a different)(?: (?:one|song|video|track))?|change (?:the )?(?:song|video|music)|skip (?:this |the )?(?:song|video|track|one))$/;
const previous = /^(?:(?:play |go (?:back )?to )?(?:the )?(?:previous|last) (?:one|song|video|track)|previous)$/;
const skipAd = /^(?:skip(?: (?:the|this|that))?(?: (?:ad|add|advert|advertisement|commercial)s?)?)$/;

const KEYS: readonly { readonly say: RegExp; readonly keys: string; readonly done: string; readonly where?: 'browser' }[] = [
  { say: /^(?:scroll|go|page|move)(?: (?:the )?page)? down(?: more)?$/, keys: 'pagedown', done: 'Scrolled down.' },
  { say: /^(?:scroll|go|page|move)(?: (?:the )?page)? up(?: more)?$/, keys: 'pageup', done: 'Scrolled up.' },
  { say: /^(?:scroll|go) (?:to )?(?:the )?top(?: of the page)?$/, keys: 'ctrl+home', done: 'At the top.' },
  { say: /^(?:scroll|go) (?:to )?(?:the )?(?:bottom|end)(?: of the page)?$/, keys: 'ctrl+end', done: 'At the bottom.' },
  { say: /^(?:go )?back(?: (?:a|one) page)?$|^previous page$|^go to the previous page$/, keys: 'alt+left', done: 'Went back.', where: 'browser' },
  { say: /^go forward(?: (?:a|one) page)?$/, keys: 'alt+right', done: 'Went forward.', where: 'browser' },
  { say: /^(?:refresh|reload)(?: (?:the|this))?(?: page)?$/, keys: 'f5', done: 'Refreshed.', where: 'browser' },
  { say: /^(?:open )?(?:a )?new tab$/, keys: 'ctrl+t', done: 'New tab.', where: 'browser' },
  { say: /^close (?:this |the )?tab$/, keys: 'ctrl+w', done: 'Closed the tab.', where: 'browser' },
  { say: /^(?:reopen|open) (?:the )?(?:closed|last closed) tab$|^bring back (?:the )?tab$/, keys: 'ctrl+shift+t', done: 'Brought the tab back.', where: 'browser' },
  { say: /^(?:go to (?:the )?)?next tab$/, keys: 'ctrl+tab', done: 'Next tab.', where: 'browser' },
  { say: /^(?:go to (?:the )?)?previous tab$/, keys: 'ctrl+shift+tab', done: 'Previous tab.', where: 'browser' },
  { say: /^zoom in$/, keys: 'ctrl+=', done: 'Zoomed in.' },
  { say: /^zoom out$/, keys: 'ctrl+-', done: 'Zoomed out.' },
  { say: /^(?:switch (?:the )?window|alt[ -]?tab|(?:go|switch) (?:back )?to the (?:other|last|previous) window)$/, keys: 'alt+tab', done: 'Switched.' },
  { say: /^(?:show (?:the |my )?desktop|minimi[sz]e (?:everything|all(?: windows)?))$/, keys: 'win+d', done: 'Desktop.' },
  { say: /^copy(?: (?:it|this|that))?$/, keys: 'ctrl+c', done: 'Copied.' },
  { say: /^paste(?: (?:it|this|that))?(?: here)?$/, keys: 'ctrl+v', done: 'Pasted.' },
  { say: /^cut (?:it|this|that)$/, keys: 'ctrl+x', done: 'Cut.' },
  { say: /^undo(?: (?:it|this|that))?$/, keys: 'ctrl+z', done: 'Undone.' },
  { say: /^redo(?: (?:it|this|that))?$/, keys: 'ctrl+y', done: 'Done again.' },
  { say: /^select all(?: (?:of )?(?:it|this|that))?$/, keys: 'ctrl+a', done: 'Selected all.' },
  { say: /^save (?:it|this|that|the (?:file|document))$/, keys: 'ctrl+s', done: 'Saved.' },
  { say: /^press (?:the )?enter(?: key)?$|^hit enter$/, keys: 'enter', done: 'Pressed Enter.' },
  { say: /^press (?:the )?(?:escape|esc)(?: key)?$/, keys: 'esc', done: 'Pressed Escape.' },
  { say: /^press (?:the )?tab(?: key)?$/, keys: 'tab', done: 'Pressed Tab.' },
  { say: /^press (?:the )?space(?: ?bar)?$/, keys: 'space', done: 'Pressed Space.' },
];

const fullOn = /^(?:(?:make (?:it|this|the video) |go |put (?:it|this|the video) (?:in |on )?)?full ?screen(?: mode)?)$/;
const fullOff = /^(?:(?:exit|leave|close|stop) (?:the )?full ?screen(?: mode)?)$/;
const again = /^(?:again|(?:do (?:it|that) )again|once (?:more|again)|one more(?: time)?|more|even more|a (?:bit|little) more|keep going)$/;

/** Not a song to look for: something on this PC, another service, or a pointer at what is already there. */
const NOT_A_SONG = /\b(movie|film|episode|web series|file|folder|downloads?|desktop|documents?|game|spotify|netflix|prime|hotstar|my (?:pc|laptop|computer)|whatsapp|recording)\b|^(?:it|this|that|them|with .*|the (?:video|song|music|next|previous|last).*)$/;
const ANY_SONG = /^(?:(?:a|some|any)(?: good| nice| random)? )?(?:song|songs|music)$|^something$/;

export function parseInstant(text: string): Instant | null {
  const typed = /^\s*(?:(?:hey |ok )?eya[\s,]+)?(?:please )?type (?:out )?(?!(?:a|an|the|my|me|some|in|into)\b)([^\n]{1,80}?)\s*$/i.exec(text);
  if (typed !== null) return { kind: 'type', text: typed[1]! };

  let t = text.toLowerCase().replace(/’/g, "'").replace(/[.!?…"]+/g, ' ').replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
  t = t.replace(BEFORE, '').replace(AFTER, '').trim();
  if (t === '' || t.length > 100) return null;
  let size = 10;
  if (SMALL.test(t)) {
    size = 4;
    t = t.replace(SMALL, '');
  } else if (BIG.test(t)) {
    size = 20;
    t = t.replace(BIG, '');
  }

  if (again.test(t)) return { kind: 'again' };
  if (volumeUp.test(t)) return { kind: 'volume', by: size };
  if (volumeDown.test(t)) return { kind: 'volume', by: -size };
  const set = volumeSet.exec(t);
  if (set !== null) return { kind: 'volume_set', percent: Math.min(100, Number(set[1])) };
  if (/^(?:full|max(?:imum)?) volume$|^volume (?:full|max)$/.test(t)) return { kind: 'volume_set', percent: 100 };
  if (/^half volume$|^volume (?:to )?half$/.test(t)) return { kind: 'volume_set', percent: 50 };
  if (muteOn.test(t)) return { kind: 'mute', on: true };
  if (muteOff.test(t)) return { kind: 'mute', on: false };
  if (skipAd.test(t)) return { kind: 'skip_ad' };
  if (pause.test(t)) return { kind: 'media', action: 'pause' };
  if (resume.test(t)) return { kind: 'media', action: 'resume' };
  if (next.test(t)) return { kind: 'media', action: 'next' };
  if (previous.test(t)) return { kind: 'media', action: 'previous' };
  if (fullOn.test(t)) return { kind: 'fullscreen', on: true };
  if (fullOff.test(t)) return { kind: 'fullscreen', on: false };
  for (const k of KEYS) if (k.say.test(t)) return { kind: 'keys', keys: k.keys, say: k.done, where: k.where ?? 'anywhere' };
  const wish = parsePoint(t);
  if (wish !== null) return { kind: 'point', wish };

  const play = /^(?:(?:open|go to) youtube (?:and |then )?)?(?:play|put on) (.+?)(?: (?:on|in|from) youtube)?$/.exec(t);
  if (play !== null) {
    let what = play[1]!.trim();
    if (ANY_SONG.test(what)) return { kind: 'play', query: 'latest hit songs' };
    what = what.replace(/^something (?:by|from) (.+)$/, '$1 songs').replace(/^(?:a|the|some) /, '');
    if (what.length < 2 || what.length > 70 || NOT_A_SONG.test(what) || /\b(?:and|then)\b.*\b(?:send|open|search|download|tell|message)\b/.test(what)) return null;
    return { kind: 'play', query: what };
  }
  return null;
}

export interface InstantDeps {
  /** "get", "set 40", "change -10", "mute", "unmute"; null when the sound device will not answer. */
  readonly volume: (change: string) => Promise<{ readonly level: number; readonly muted: boolean } | null>;
  /** Presses keys in whatever is in front; false when it was refused or did not work. */
  readonly keys: (keys: string) => Promise<boolean>;
  readonly type: (text: string) => Promise<boolean>;
  /** Presses the button with one of these names in the window in front (only if its title has `title`), without the mouse. */
  readonly press: (names: readonly string[], title: string) => Promise<boolean>;
  readonly front: () => Promise<{ readonly process: string; readonly title: string } | null>;
  /** Finds it on YouTube and puts it on the screen; says what was opened. */
  readonly play: (query: string, report: (say: string) => void) => Promise<{ readonly ok: boolean; readonly spoken: string }>;
  /** Rings the thing on the screen and moves the cursor there; null when nothing there is clearly it (the AI then looks). */
  readonly point?: (wish: PointWish) => Promise<{ readonly spoken: string } | null>;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => number;
}

export interface InstantOutcome {
  readonly ok: boolean;
  readonly spoken: string;
  /** Shown, not said: talking over the music to announce that the music got louder helps nobody. */
  readonly quiet: boolean;
}

export const BROWSERS = /^(?:chrome|msedge|firefox|brave|opera|vivaldi|iexplore)$/i;
/** How long "again" still means the last thing. */
const AGAIN_MS = 3 * 60_000;
const SKIP_NAMES = ['skip ad', 'skip ads', 'skip'] as const;
const PAUSE_NAMES = ['pause (k)', 'pause keyboard shortcut k'] as const;
const PLAY_NAMES = ['play (k)', 'play keyboard shortcut k'] as const;
/** After a video starts the advert comes within the first minute: looked for often then, rarely afterwards, and not for ever. */
const AD_OFTEN_MS = 60_000;
const AD_WATCH_MS = 15 * 60_000;

const done = (spoken: string, ok = true): InstantOutcome => ({ ok, spoken, quiet: true });

export class InstantCommands {
  private last: { readonly command: Instant; readonly at: number } | null = null;
  /** Goes up to end the advert watch that is running. */
  private watching = 0;

  constructor(private readonly deps: InstantDeps) {}

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private sleep(ms: number): Promise<void> {
    return (this.deps.sleep ?? ((t) => new Promise<void>((r) => setTimeout(r, t).unref?.())))(ms);
  }

  /** Stop: nothing of hers carries on by itself. */
  stop(): void {
    this.watching += 1;
  }

  /** Does it now, or null when it is not one of these (or cannot be done here). `busy`: a task is working the screen, so only sound and media. */
  async run(command: Instant, options: { readonly report?: (say: string) => void; readonly busy?: boolean } = {}): Promise<InstantOutcome | null> {
    let what = command;
    if (what.kind === 'again') {
      const before = this.last;
      if (before === null || this.now() - before.at > AGAIN_MS) return null;
      what = before.command;
      if (what.kind === 'play') what = { kind: 'media', action: 'next' };
    }
    if (options.busy === true && !['volume', 'volume_set', 'mute', 'media', 'skip_ad'].includes(what.kind)) return null;
    const outcome = await this.act(what, options.report ?? (() => undefined));
    if (outcome !== null && outcome.ok) this.last = { command: what, at: this.now() };
    return outcome;
  }

  private async onYoutube(): Promise<boolean> {
    const front = await this.deps.front();
    return front !== null && BROWSERS.test(front.process) && /youtube/i.test(front.title);
  }

  private async act(command: Instant, report: (say: string) => void): Promise<InstantOutcome | null> {
    switch (command.kind) {
      case 'volume':
      case 'volume_set':
      case 'mute': {
        const change = command.kind === 'volume' ? `change ${command.by}` : command.kind === 'volume_set' ? `set ${command.percent}` : command.on ? 'mute' : 'unmute';
        const now = await this.deps.volume(change);
        if (now === null) return done('I could not change the volume.', false);
        return done(now.muted ? 'Muted.' : `Volume ${now.level}%.`);
      }
      case 'media': {
        const youtube = await this.onYoutube();
        if (command.action === 'pause' || command.action === 'resume') {
          // (on YouTube the button itself says which way it is, so "pause" never starts a paused video)
          if (youtube) {
            const want = command.action === 'pause' ? PAUSE_NAMES : PLAY_NAMES;
            if (await this.deps.press(want, 'YouTube')) return done(command.action === 'pause' ? 'Paused.' : 'Playing.');
          }
          return (await this.deps.keys('mediaplaypause')) ? done(command.action === 'pause' ? 'Paused.' : 'Playing.') : done('I could not reach the player.', false);
        }
        // (YouTube has no "previous" for a single video: going back a page is the one before)
        const keys = command.action === 'next' ? 'medianext' : youtube ? 'alt+left' : 'mediaprev';
        if (!(await this.deps.keys(keys))) return done('I could not reach the player.', false);
        if (youtube) this.watchForAds();
        return done(command.action === 'next' ? 'Next one.' : 'The one before.');
      }
      case 'skip_ad': {
        const youtube = await this.onYoutube();
        if (await this.deps.press(youtube ? SKIP_NAMES : SKIP_NAMES.slice(0, 2), youtube ? 'YouTube' : '')) return done('Skipped the ad.');
        if (!youtube) return null;
        this.watchForAds();
        return done('No skip button yet. I will press it when it shows.');
      }
      case 'fullscreen': {
        const keys = (await this.onYoutube()) ? 'f' : command.on ? 'f11' : 'esc';
        return (await this.deps.keys(keys)) ? done(command.on ? 'Full screen.' : 'Left full screen.') : null;
      }
      case 'keys': {
        if (command.where === 'browser') {
          const front = await this.deps.front();
          if (front === null || !(BROWSERS.test(front.process) || (command.keys.startsWith('alt+') && /^explorer$/i.test(front.process)))) return null;
        }
        return (await this.deps.keys(command.keys)) ? done(command.say) : null;
      }
      case 'type':
        return (await this.deps.type(command.text)) ? done('Typed it.') : null;
      case 'play': {
        const played = await this.deps.play(command.query, report);
        if (played.ok) this.watchForAds();
        return { ok: played.ok, spoken: played.spoken, quiet: played.ok };
      }
      case 'point': {
        const shown = await this.deps.point?.(command.wish);
        // (said aloud: it was a question)
        return shown === null || shown === undefined ? null : { ok: true, spoken: shown.spoken, quiet: false };
      }
      case 'again':
        return null;
    }
  }

  /** Presses "Skip" whenever it shows while YouTube is in front, for a while. */
  watchForAds(): void {
    this.watching += 1;
    const mine = this.watching;
    const started = this.now();
    void (async () => {
      while (mine === this.watching && this.now() - started < AD_WATCH_MS) {
        await this.sleep(this.now() - started < AD_OFTEN_MS ? 2000 : 8000);
        if (mine !== this.watching) return;
        await this.deps.press(SKIP_NAMES, 'YouTube').catch(() => false);
      }
    })();
  }
}
