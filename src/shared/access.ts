/**
 * What the person allows Eya to do on this PC. She is asked once, on first start, and it can be changed any time in Settings → Permissions.
 * Until the person has answered, nothing here is allowed.
 *
 * This says which KINDS of things she may do at all. It is not the yes for one action: sending a message, posting, buying and deleting
 * still ask every time, and chat apps have their own switch (Privacy & Chats, off until turned on).
 */

export const ACCESS_AREAS = ['mic', 'screen', 'control', 'files', 'web'] as const;
export type AccessArea = (typeof ACCESS_AREAS)[number];
export type AccessAllow = Readonly<Record<AccessArea, boolean>>;

export interface AccessState {
  /** The person has answered the first-start question. */
  readonly decided: boolean;
  readonly allow: AccessAllow;
}

export const NOTHING_ALLOWED: AccessAllow = { mic: false, screen: false, control: false, files: false, web: false };
export const ALL_ALLOWED: AccessAllow = { mic: true, screen: true, control: true, files: true, web: true };
export const UNDECIDED: AccessState = { decided: false, allow: NOTHING_ALLOWED };

export const ACCESS_TEXT: Readonly<Record<AccessArea, { readonly name: string; readonly what: string }>> = {
  mic: { name: 'Microphone', what: 'Hear you when you talk to her, including “Hey Eya”.' },
  screen: { name: 'See your screen', what: 'Look at the screen and your open windows when a task needs it.' },
  control: { name: 'Control this computer', what: 'Open and close apps, click and type, work in Word, Excel and PowerPoint, and change PC settings.' },
  files: { name: 'Your files', what: 'Find, open, read, move and copy files in your folders. Deleting asks first.' },
  web: { name: 'Websites', what: 'Open websites, search, read pages, click and fill them in for you.' },
};

/** Reads what was saved or sent by the page: anything that is not plainly "yes" is "no". */
export function parseAllow(raw: unknown): AccessAllow {
  const r = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return { mic: r['mic'] === true, screen: r['screen'] === true, control: r['control'] === true, files: r['files'] === true, web: r['web'] === true };
}

export function parseAccessState(raw: unknown): AccessState {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return UNDECIDED;
  const r = raw as Record<string, unknown>;
  return r['decided'] === true ? { decided: true, allow: parseAllow(r['allow']) } : UNDECIDED;
}
