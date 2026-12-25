/**
 * Whether something the microphone heard is really the person asking for something: not noise the recognizer turned into words, not Eya's own voice,
 * and not over the top of what they are typing.
 */

/** What the recognizer writes for coughs, clicks and quiet hiss (it was taught on subtitled video). */
const NOISE = /^(?:you|uh+|um+|hm+|mm+|ah+|oh+|eh+|huh|so|the|a|i|and|yeah|bye(?:[ -]bye)?|thank you(?: so much| very much)?(?: for watching)?|thanks(?: for watching)?|please subscribe.*|subscribe.*)$/i;

const plain = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}' ]+/gu, ' ').replace(/\s+/g, ' ').trim();

export function isNoise(text: string): boolean {
  const words = plain(text);
  // (a transcript made only of bracketed sound descriptions, or of one word over and over)
  if (words.length < 2) return true;
  if (/^[\s([{*♪]*(?:music|applause|laughter|silence|noise|inaudible|blank_audio|coughs?|sighs?)[\s)\]}*♪.]*$/i.test(text.trim())) return true;
  const list = words.split(' ');
  if (list.length >= 4 && new Set(list).size === 1) return true;
  return NOISE.test(words);
}

/** "Stop", "Eya stop", "wait, stop it": ends what she is doing and silences her. */
export const isStopWords = (text: string): boolean => /^(?:(?:ok(?:ay)?|no|hey|wait) )*(?:stop|stop it|stop that|stop now|stop please|cancel|cancel that|cancel it|hold on|wait|be quiet|quiet|shut up|never ?mind)(?: please)?$/.test(plain(text));

/** "Hey Eya, open Chrome" is "open Chrome"; just her name is nothing to do. */
export function withoutName(text: string): string {
  return text.replace(/^\s*(?:(?:hey|hi|ok|okay|hello)[\s,]+)?(?:eya|aya|iya|ea|ava)\b[\s,.!?:-]*/i, '').trim();
}

/** Her own words come back through the microphone: most of what was heard is in something she has just said. */
export function isHerOwnVoice(heard: string, saidLately: readonly string[]): boolean {
  const words = plain(heard).split(' ').filter(Boolean);
  if (words.length === 0) return false;
  return saidLately.some((said) => {
    const hers = plain(said);
    // (a couple of words are only hers when they are exactly a stretch of what she said; "stop" said back to "say stop" stays the person's)
    if (words.length < 3) return hers === words.join(' ');
    const list = new Set(hers.split(' '));
    return words.filter((w) => list.has(w)).length / words.length >= 0.7;
  });
}

/**
 * What was heard is what the speakers themselves said over the same stretch: at least half of the heard words are in theirs. Only asked of longer
 * sentences: a short command ("next", "volume up") shares too little with anything to be judged by its words.
 */
export function isFromSpeakers(heard: string, theirs: string): boolean {
  const words = plain(heard).split(' ').filter(Boolean);
  if (words.length <= 4) return false;
  const list = new Set(plain(theirs).split(' '));
  return words.filter((w) => list.has(w)).length / words.length >= 0.5;
}

/** How long after a key is pressed the person still counts as typing. */
export const TYPING_MS = 3000;

export const isTyping = (draft: string, lastKeyAt: number, now: number): boolean => draft.trim() !== '' || now - lastKeyAt < TYPING_MS;
