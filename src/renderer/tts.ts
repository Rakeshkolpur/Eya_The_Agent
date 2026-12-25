import type { TTSSpeakMessage } from '../shared/ipcContract';
import { DEFAULT_VOICE_PICK, OWN_VOICE_PATIENCE_MS, voicePick } from '../shared/constants';
import type { VoicePickId } from '../shared/constants';
import { DEFAULT_OPENAI_VOICE } from '../shared/openaiVoice';
import { loadAudio, saveAudio } from './phraseStore';
import type { StoredAudio } from './phraseStore';
import { concatBytes } from './pcm';
import { createPcmPlayback } from './pcmPlayer';

type SpeakFn = (text: string) => Promise<void>;
type Sound = { stop(): void };

const MAX_CACHED_PHRASES = 80;
// Cloud speech normally starts in ~1s. A model that fails fast (rate limit) hands over to the next, which gets a few seconds; beyond this the
// cloud voice is given up for that sentence.
// (long enough for Gemini's live voice to fail over to its text-to-speech one without the sentence being given up)
const CLOUD_FIRST_AUDIO_MS = 9000;
// After a cloud failure, skip the cloud briefly so each phrase doesn't pay the wait.
const CLOUD_COOLDOWN_MS = 30_000;
// An OpenAI key that was refused (expired, no credit) is not asked again for a while.
const OPENAI_REFUSED_MS = 10 * 60_000;
const OPENAI_REFUSED = /http 40[13]\b|no OpenAI key|key missing|no credits|insufficient_quota|expired/i;

let stopRequested = false;
/** Goes up at every stop: what was being made or waited for before it must never start to play after it. */
let generation = 0;
let muted = false;
/** What she has said lately, so that her own words coming back through the microphone are not taken for the person's. */
let spokenLately: { readonly text: string; readonly at: number }[] = [];
/** The voice picked in her menu; `chosen` once the person picked it themselves (then it also outranks ChatGPT's voice). */
let pick: VoicePickId = DEFAULT_VOICE_PICK;
let chosen = false;
/** Gemini turned out to have no key: her voice made on this PC speaks instead. */
let noGeminiKey = false;
/** Whose cloud voice speaks: Gemini's, or OpenAI's while Eya is set to use ChatGPT (then no other cloud voice ever stands in for it). */
type CloudEngine = 'gemini' | 'openai';
/** Every voice that answers with a stream of sound: the two cloud ones, and her own, made on this PC. */
type Engine = CloudEngine | 'local';
interface Voice {
  readonly engine: Engine;
  readonly voice: string;
}
let cloudEngine: CloudEngine = 'gemini';
let openaiVoice: string = DEFAULT_OPENAI_VOICE;
let activePlayback: Sound | null = null;
let activePhrase: PhraseStream | null = null;
/** A voice that just failed is left alone for a moment. */
const restingUntil = new Map<Engine, number>();
const resting = (engine: Engine): boolean => Date.now() < (restingUntil.get(engine) ?? 0);
/** (a cloud voice only: her own is never left alone, it is the same PC a moment later, and there is no other voice to use instead) */
const rest = (engine: Engine): void => {
  if (engine !== 'local') restingUntil.set(engine, Date.now() + CLOUD_COOLDOWN_MS);
};
let speakerFn: SpeakFn | null = null;
let openaiRefusedUntil = 0;
/** True when the person chose ChatGPT first: then no other cloud voice stands in for its voice. */
let openaiOnly = false;
// Whether she has something to say that cannot be heard yet: her voice is being made, or she is between two pieces of a reply. A noise then
// (a cough, a key, a chair) is not the person talking over her.
let waiting = false;
const waitingListeners = new Set<(waiting: boolean) => void>();
function setWaiting(next: boolean): void {
  if (next === waiting) return;
  waiting = next;
  for (const listener of waitingListeners) listener(next);
}
/** Told when she starts and stops being silent with something still to say. */
export function watchWaiting(listener: (waiting: boolean) => void): () => void {
  waitingListeners.add(listener);
  return () => void waitingListeners.delete(listener);
}

// Saved audio is keyed by everything that changes how it sounds.
const cloudKey = (engine: Engine, voice: string, text: string): string => `${engine}|v1|${voice}|${text}`;

/** The same woman or man, made on this PC or by Gemini. */
const onThisPc = (): Voice => ({ engine: 'local', voice: voicePick(`${voicePick(pick).gender === 'male' ? 'man' : 'woman'}-pc`).voice });
const byGemini = (): Voice => ({ engine: 'gemini', voice: voicePick(voicePick(pick).gender === 'male' ? 'man' : 'woman').voice });

/**
 * Who speaks right now: the voice picked in her menu (or ChatGPT's, while she is set to use ChatGPT and nobody has picked one). A light-performance PC,
 * which should not spend its processor on speech, never makes one itself; with no Gemini key there is only this PC.
 */
function activeVoice(): Voice {
  const standIn = !openaiOnly && Date.now() < openaiRefusedUntil;
  if (!chosen && cloudEngine === 'openai' && !standIn) return { engine: 'openai', voice: openaiVoice };
  if (!offlineVoiceAllowed) return byGemini();
  return voicePick(pick).engine === 'local' || noGeminiKey ? onThisPc() : byGemini();
}

/**
 * Who says a sentence that the voices tried so far could not. After her own voice there is nobody: another voice would not be her, and the
 * Windows machine voice is never used. She stays quiet, and the words are on the screen.
 */
function standInFor(failed: Engine, tried: ReadonlySet<Engine>): Voice | null {
  if (failed === 'local') return null;
  const next = activeVoice(); // (not the same as before when the OpenAI key has just been turned down, or Gemini turned out to have no key)
  if (!tried.has(next.engine)) return next;
  // (a Gemini voice the person is using has no stand-in: another voice would not be the one they picked)
  return failed === 'openai' && offlineVoiceAllowed && !tried.has('local') ? onThisPc() : null;
}

/** OpenAI's voice was turned down for a reason that will not pass in a moment: remembered, and said once. */
function noteCloudError(engine: Engine, error: string | undefined): void {
  if (engine === 'gemini' && error === 'no Gemini key') noGeminiKey = true;
  if (engine !== 'openai' || error === undefined || !OPENAI_REFUSED.test(error)) return;
  if (Date.now() >= openaiRefusedUntil) console.info('[eya] voice: the OpenAI voice key was refused (expired or no credit)');
  openaiRefusedUntil = Date.now() + OPENAI_REFUSED_MS;
}
const toBytes = (stored: StoredAudio): Uint8Array =>
  stored instanceof Uint8Array ? stored : new Uint8Array(stored);

function sleep<T>(ms: number, value: T): Promise<T> {
  return new Promise((resolve) => setTimeout(() => resolve(value), ms));
}

function trim<K, V>(map: Map<K, V>): void {
  while (map.size > MAX_CACHED_PHRASES) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function stopAllSound(): void {
  stopRequested = true;
  generation += 1;
  activePlayback?.stop();
  activePhrase?.cancel(true);
  setWaiting(false);
}

// ---------------------------------------------------------------- cloud voice

interface CloudHandle {
  /** Resolves true when the whole phrase streamed, false on failure or cancel. */
  readonly done: Promise<boolean>;
  cancel(): void;
}

interface CloudListener {
  onChunk(pcm: Uint8Array): void;
  end(ok: boolean, error?: string): void;
}

const cloudStreams = new Map<string, CloudListener>();

async function startCloud(
  text: string,
  voice: string,
  engine: Engine,
  onChunk: (pcm: Uint8Array) => void,
): Promise<CloudHandle | null> {
  const started = await window.eya.startTTSStream({ text, voice, engine });
  if (!started.ok) {
    console.info(`[eya] cloud voice unavailable: ${started.error}`);
    noteCloudError(engine, started.error);
    return null;
  }
  const { streamId } = started;
  let finish: (ok: boolean) => void = () => undefined;
  const done = new Promise<boolean>((resolve) => {
    finish = resolve;
  });
  cloudStreams.set(streamId, {
    onChunk,
    end: (ok, error) => {
      if (!ok) noteCloudError(engine, error);
      finish(ok);
    },
  });
  void done.finally(() => cloudStreams.delete(streamId));
  return {
    done,
    cancel: () => {
      window.eya.cancelTTSStream(streamId);
      finish(false);
    },
  };
}

/**
 * One phrase being (or already) generated. Speaking and prefetching share it,
 * so the same sentence is never requested twice, and playback can begin on the
 * first chunk even while the rest is still arriving.
 */
class PhraseStream {
  readonly chunks: Uint8Array[] = [];
  status: 'streaming' | 'done' | 'failed' = 'streaming';
  done: Promise<boolean> = Promise.resolve(false);
  private readonly listeners = new Set<(pcm: Uint8Array) => void>();
  private handle: CloudHandle | null = null;
  /** Cut off because the person said so (or she moved on): not a failure of the voice. */
  stoppedOnPurpose = false;

  static completed(pcm: Uint8Array): PhraseStream {
    const stream = new PhraseStream();
    stream.chunks.push(pcm);
    stream.status = 'done';
    stream.done = Promise.resolve(true);
    return stream;
  }

  attach(handle: CloudHandle, onSettled: (ok: boolean) => void): void {
    this.handle = handle;
    this.done = handle.done.then((ok) => {
      const complete = ok && this.chunks.length > 0;
      this.status = complete ? 'done' : 'failed';
      onSettled(complete);
      return complete;
    });
  }

  push(pcm: Uint8Array): void {
    this.chunks.push(pcm);
    for (const listener of this.listeners) listener(pcm);
  }

  /** Delivers everything received so far, then whatever arrives next. */
  subscribe(listener: (pcm: Uint8Array) => void): () => void {
    for (const chunk of this.chunks) listener(chunk);
    if (this.status === 'streaming') this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  cancel(onPurpose = false): void {
    if (this.status !== 'streaming') return;
    this.stoppedOnPurpose ||= onPurpose;
    this.handle?.cancel();
  }
}

const phraseStreams = new Map<string, PhraseStream>();
const acquiring = new Map<string, Promise<PhraseStream | null>>();

/** The saved phrase, one already in flight, or a new cloud request. */
function acquirePhrase(text: string, voice: string, engine: Engine): Promise<PhraseStream | null> {
  const key = cloudKey(engine, voice, text);
  const existing = phraseStreams.get(key);
  if (existing !== undefined) return Promise.resolve(existing);
  const pending = acquiring.get(key);
  if (pending !== undefined) return pending;

  const job = (async (): Promise<PhraseStream | null> => {
    const stored = await loadAudio(key);
    if (stored !== null) {
      const saved = PhraseStream.completed(toBytes(stored));
      phraseStreams.set(key, saved);
      trim(phraseStreams);
      return saved;
    }
    if (resting(engine)) return null;

    const stream = new PhraseStream();
    const handle = await startCloud(text, voice, engine, (pcm) => stream.push(pcm));
    if (handle === null) {
      rest(engine);
      return null;
    }
    stream.attach(handle, (complete) => {
      if (complete) {
        void saveAudio(key, concatBytes(stream.chunks));
      } else {
        phraseStreams.delete(key); // let a later request try again
        if (stream.chunks.length === 0 && !stream.stoppedOnPurpose) rest(engine);
      }
    });
    phraseStreams.set(key, stream);
    trim(phraseStreams);
    return stream;
  })().finally(() => acquiring.delete(key));
  acquiring.set(key, job);
  return job;
}

/** Plays a phrase from the cloud (or the saved copy), starting on the first chunk. */
async function speakCloud(text: string, voice: string, engine: Engine, requestedAt: number): Promise<'played' | 'failed'> {
  const mine = generation;
  const phrase = await acquirePhrase(text, voice, engine);
  if (phrase === null) return 'failed';
  // (stopped while it was being asked for: nothing of it is waited for)
  if (mine !== generation) {
    phrase.cancel(true);
    return 'failed';
  }

  const player = createPcmPlayback((audible) => setWaiting(!audible));
  activePlayback = player;
  activePhrase = phrase;
  let heard = false;
  let bytes = 0;
  let onFirst: () => void = () => undefined;
  const firstAudio = new Promise<void>((resolve) => {
    onFirst = resolve;
  });
  const unsubscribe = phrase.subscribe((pcm) => {
    if (stopRequested || muted || mine !== generation) return;
    bytes += pcm.length;
    player.push(pcm);
    if (!heard) {
      heard = true;
      onFirst();
    }
  });
  const cleanup = (): void => {
    unsubscribe();
    if (activePlayback === player) activePlayback = null;
    if (activePhrase === phrase) activePhrase = null;
  };

  await Promise.race([firstAudio, phrase.done, sleep(engine === 'local' ? OWN_VOICE_PATIENCE_MS : CLOUD_FIRST_AUDIO_MS, null)]);
  if (!heard) {
    phrase.cancel();
    player.stop();
    cleanup();
    return 'failed';
  }
  console.info(`[eya] voice: first audio ${Math.round(performance.now() - requestedAt)}ms after request: "${text}"`);

  await phrase.done;
  player.end();
  await player.finished;
  console.info(`[eya] voice: finished ${(bytes / 48_000).toFixed(1)}s of audio ${Math.round(performance.now() - requestedAt)}ms after request`);
  cleanup();
  return 'played';
}

/** Off on a light-performance laptop: her own voice (a speech model of its own) is never made there, Gemini's voice is used instead. */
let offlineVoiceAllowed = true;
export function setOfflineVoiceAllowed(allowed: boolean): void {
  offlineVoiceAllowed = allowed;
}

// ------------------------------------------------------------------ public

/**
 * Renderer-side TTS:
 *  1. ChatGPT's voice, only while Eya is set to use ChatGPT;
 *  2. her own voice, made on this PC and streamed piece by piece; a phrase said before is saved and replays instantly (on a
 *     light-performance PC, Gemini's voice instead);
 *  3. silence. Never the Windows machine voice, and never a different voice in place of hers.
 */
export function initRendererTTS(
  onSpeakStart: (m: TTSSpeakMessage) => void,
  onSpeakEnd: (m: TTSSpeakMessage) => void,
): void {
  const speaker = createSpeaker();
  speakerFn = speaker;

  window.eya.onTTSChunk((msg) => cloudStreams.get(msg.streamId)?.onChunk(msg.pcm));
  window.eya.onTTSStreamEnd((msg) => cloudStreams.get(msg.streamId)?.end(msg.ok, msg.error));
  window.eya.onTTSStop(() => stopAllSound());
  window.eya.onTTSPrefetch(({ text }) => {
    if (!muted) {
      const { engine, voice } = activeVoice();
      void acquirePhrase(text, voice, engine);
    }
  });
  window.eya.onTTSSpeak(async (msg) => {
    if (muted) {
      window.eya.ttsDone(msg.utteranceId);
      return;
    }
    onSpeakStart(msg);
    stopRequested = false;
    try {
      await speaker(msg.text);
    } catch (err) {
      console.warn('tts speak failed', err);
    } finally {
      onSpeakEnd(msg);
      window.eya.ttsDone(msg.utteranceId);
    }
  });
  window.eya.ttsReady();
}

/** Silences Eya immediately (and drops anything queued) or lets it speak again. */
export function setTTSMuted(next: boolean): void {
  if (muted === next) return;
  muted = next;
  if (next) stopAllSound();
  else stopRequested = false;
}

/** The voice picked in her menu (`byPerson` false: nobody has picked, this is the usual one). */
export function setTTSPick(next: VoicePickId, byPerson: boolean): void {
  if (next === pick && byPerson === chosen) return;
  pick = next;
  chosen = byPerson;
  noGeminiKey = false;
  restingUntil.clear();
}

/**
 * Which cloud voice speaks. OpenAI's is used while Eya is set to use ChatGPT, and only that one: if it cannot play (no key, no credit, no
 * connection), her own voice on this PC speaks, not Gemini's. A change of engine or voice cools nothing down: it is a different voice.
 */
export function setTTSEngine(engine: CloudEngine, openaiVoiceName?: string, only = false): void {
  openaiOnly = only;
  const changed = engine !== cloudEngine || (openaiVoiceName !== undefined && openaiVoiceName !== openaiVoice);
  cloudEngine = engine;
  if (openaiVoiceName !== undefined) openaiVoice = openaiVoiceName;
  if (changed) {
    restingUntil.clear();
    openaiRefusedUntil = 0;
  }
}

/** Plays a sample in one cloud voice (to hear it before choosing it). True when it played; false when that voice could not be played. */
export async function previewCloudVoice(engine: CloudEngine, voice: string, text: string): Promise<boolean> {
  if (muted) return false;
  stopAllSound();
  stopRequested = false;
  restingUntil.delete(engine);
  const outcome = await speakCloud(text, voice, engine, performance.now());
  setWaiting(false);
  return outcome === 'played';
}

/** Plays a sample line in the current voice, e.g. after the user picks one. */
export function speakPreview(text: string): Promise<void> {
  if (muted || speakerFn === null) return Promise.resolve();
  stopAllSound();
  stopRequested = false;
  return speakerFn(text).catch((err: unknown) => console.warn('tts preview failed', err));
}

/** What she said in the last twenty seconds. */
export function recentlySpoken(): readonly string[] {
  return spokenLately.filter((s) => Date.now() - s.at < 20_000).map((s) => s.text);
}

/** Cuts off whatever this module is saying, e.g. a short cue when the real voice takes over. */
export function stopSpeaking(): void {
  stopAllSound();
}

function createSpeaker(): SpeakFn {
  return async (text: string) => {
    if (stopRequested || muted) return;
    const mine = generation;
    const requestedAt = performance.now();
    spokenLately = [...spokenLately.filter((s) => Date.now() - s.at < 60_000), { text, at: Date.now() }].slice(-8);

    setWaiting(true);
    try {
      const tried = new Set<Engine>();
      for (let choice: Voice | null = activeVoice(); choice !== null; choice = standInFor(choice.engine, tried)) {
        tried.add(choice.engine);
        const outcome = await speakCloud(text, choice.voice, choice.engine, requestedAt);
        if (outcome === 'played' || stopRequested || muted || mine !== generation) return;
        console.info(`[eya] voice: no audio from the ${choice.engine} voice for "${text}"`);
      }
      console.info(`[eya] voice: staying quiet for "${text}"`);
    } finally {
      // (a sentence cut off to make way for another must not end the other one's wait)
      if (mine === generation) setWaiting(false);
    }
  };
}
