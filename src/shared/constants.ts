export const APP_NAME = 'Eya';
export const APP_ID = 'app.eya.desktop';

export const GLOBAL_SHORTCUT_TOGGLE = 'Control+Space';

export const GREETING = "Hi, I'm Eya. How can I help?";
export const ACK_WORKING = 'Working on it.';

/**
 * Gemini prebuilt voices that suit an assistant, as named by Google. Gender
 * here is Google's own published classification (Cloud Text-to-Speech's
 * Gemini-TTS voice table), not a guess — the one-word style after each name
 * is Google's own documented characteristic for that voice.
 *
 * The five male voices are a deliberate curation, not the full 16-voice male
 * roster: each is picked to match one requested persona, using Google's own
 * descriptor as the closest fit. Google doesn't document pitch/depth, so
 * "deep" for Schedar is an inference from "even" (steady, measured), not a
 * confirmed acoustic property — said plainly rather than overclaimed. All
 * five were confirmed live against both the streaming voice API and the Live
 * conversation API before being added.
 */
export const VOICE_OPTIONS = [
  { id: 'Aoede', label: 'Aoede - breezy', gender: 'female' },
  { id: 'Zephyr', label: 'Zephyr - bright', gender: 'female' },
  { id: 'Leda', label: 'Leda - youthful', gender: 'female' },
  { id: 'Sulafat', label: 'Sulafat - warm', gender: 'female' },
  { id: 'Laomedeia', label: 'Laomedeia - upbeat', gender: 'female' },
  { id: 'Achernar', label: 'Achernar - soft', gender: 'female' },
  { id: 'Callirrhoe', label: 'Callirrhoe - easy-going', gender: 'female' },
  { id: 'Kore', label: 'Kore - firm', gender: 'female' },
  { id: 'Achird', label: 'Achird - warm, friendly', gender: 'male' },
  { id: 'Schedar', label: 'Schedar - deep, calm', gender: 'male' },
  { id: 'Charon', label: 'Charon - professional', gender: 'male' },
  { id: 'Puck', label: 'Puck - young, energetic', gender: 'male' },
  { id: 'Zubenelgenubi', label: 'Zubenelgenubi - natural, conversational', gender: 'male' },
] as const;
export const DEFAULT_VOICE = 'Sulafat';

/**
 * The voices offered in her menu: a woman and a man from Gemini (the voices its phone assistant speaks with; it needs a Gemini key and has a daily free
 * allowance), and a woman and a man made on this PC (Kokoro: no limit, works without the internet, slower to start).
 */
export const VOICE_PICKS = [
  { id: 'woman', label: 'Woman (most human)', gender: 'female', engine: 'gemini', voice: 'Sulafat' },
  { id: 'man', label: 'Man (most human)', gender: 'male', engine: 'gemini', voice: 'Achird' },
  { id: 'woman-pc', label: 'Woman, made on this PC (no limit)', gender: 'female', engine: 'local', voice: 'af_heart' },
  { id: 'man-pc', label: 'Man, made on this PC (no limit)', gender: 'male', engine: 'local', voice: 'am_michael' },
] as const;
export type VoicePickId = (typeof VOICE_PICKS)[number]['id'];
export const DEFAULT_VOICE_PICK: VoicePickId = 'woman';
export const voicePick = (id: unknown): (typeof VOICE_PICKS)[number] => VOICE_PICKS.find((v) => v.id === id) ?? VOICE_PICKS[0];

/** Her own voice, made on this PC (a Kokoro voice): warm and soft. */
export const OWN_VOICE = 'af_heart';
/** How long her own voice may take to start before a sentence is left unsaid (a busy PC, or the first time, when the model is loaded). */
export const OWN_VOICE_PATIENCE_MS = 45_000;

export const INTENT_CONFIDENCE_THRESHOLD = 0.75;
