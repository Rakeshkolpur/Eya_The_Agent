/** Small rules used both by the bar (the page) and by the main process: which popup an answer shows in, which buttons a question gets, and what must never be typed to Eya. */

/** A question that "yes" or "no" answers. ("Which one, A or B?" is not one.) */
const YES_NO = /^(?:shall|should|do|does|did|can|could|may|is|are|am|was|were|will|would|want|ready|ok|okay|all right|send|go|have|has)\b[^]*\?["'”’)\]]*$/i;

/** The buttons under something she said: the choices she offered; after "say continue", Continue; for a yes-or-no question, Yes and No. */
export function choicesFor(text: string, offered?: readonly string[]): readonly string[] {
  if (offered !== undefined && offered.length > 0) return offered;
  const said = text.trim();
  if (/\bsay continue\b/i.test(said)) return ['Continue'];
  if (/\bsay yes\b/i.test(said)) return ['Yes', 'No'];
  const last = said.split(/(?<=[.!?:])\s+/).pop() ?? '';
  return YES_NO.test(last) && !/\bor\b/i.test(last) ? ['Yes', 'No'] : [];
}

/** How long what she said stays under the bar, if the person does not close it first. (A question waiting for an answer stays.) */
export const NOTE_STAYS_MS = 90_000;

/** What she was asked for when the answer is something to read. */
const TO_READ = /\b(?:summar(?:y|ise|ize)\w*|explain\w*|explanation|describe\w*|translat\w+|notes?|read (?:me |out )?(?:this|that|it)|tell me (?:about|what|why|how)|what (?:is|does) .+ (?:about|mean|say))\b/i;
/** Longer than this is something to read, whatever was asked. */
const LINE_HOLDS = 200;
/** A few words back ("Noted.", "There is no page open.") are not something to read, whatever was asked. */
const WORTH_A_BOX = 60;

/**
 * Where an answer shows. Something to read (a summary, an explanation, a note, anything long) goes in the black box; everything else (opened,
 * closed, done, a question, asking permission) in the small popup under the bar. Never both.
 */
export function isReading(asked: string, reply: string): boolean {
  const said = reply.trim();
  return said.length > LINE_HOLDS || said.includes('\n') || (said.length > WORTH_A_BOX && TO_READ.test(asked));
}

/** A wait for something only the person may type, and only on the page itself. */
export const SECRET_WAIT = /captcha|verification code|security code|one[- ]?time|\botp\b|password|passcode|\bpin\b(?!\s*code)|cvv|card number/i;

const PLAIN_REPLY = /^(?:done|ok|okay|yes|no|continue|finished|ready|skip|stop|cancel|next|wait|help|why)[.!?]?$/i;

/** True when what was typed while she waits looks like the secret itself: it is not sent, kept or shown. */
export function looksSecret(waitingFor: string, typed: string): boolean {
  if (!SECRET_WAIT.test(waitingFor)) return false;
  const t = typed.trim();
  if (/\b(?:password|passcode|otp|pin|code|cvv)\b\s*(?:is\b|:|=)/i.test(t)) return true;
  return t !== '' && !/\s/.test(t) && !PLAIN_REPLY.test(t);
}
