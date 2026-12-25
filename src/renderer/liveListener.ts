import { BLOCK, EchoCanceller, onlyEcho } from './audio/echo';
import type { BlockStats } from './audio/echo';
import { DEFAULT_DETECTOR_OPTIONS, UtteranceDetector, computeRms } from './vad';
import { TARGET_RATE, resample } from './wav';

/** One spoken utterance, ready for speech recognition (mono, 16kHz). */
export interface LiveAudio {
  readonly samples16k: Float32Array;
  readonly durationMs: number;
  /** It was only what the speakers were playing, not the person. */
  readonly echo?: boolean;
  /** What the speakers were playing over the same stretch (16kHz), when they were on: to check the words are not theirs. */
  readonly speakers16k?: Float32Array;
}

export interface LiveListenerHandlers {
  onSpeechStart(): void;
  onDiscard(): void;
  onUtterance(audio: LiveAudio): void;
  onLevel(level: number): void;
  onError(message: string): void;
  /** The person started talking over Eya's own voice. */
  onBargeIn?(): void;
}

export type FrameSink = (chunk: Float32Array, sampleRate: number) => void;

export interface LiveListener {
  start(handlers: LiveListenerHandlers): Promise<boolean>;
  /** Ends capture at once: the microphone and the speakers' sound are let go, and anything half-heard is dropped. */
  stop(): void;
  /** Pauses utterance detection (raw audio to a frame sink is unaffected). */
  setPaused(paused: boolean): void;
  /**
   * While set, every microphone block goes to the sink and utterance detection
   * is bypassed. This is how a live conversation takes over the microphone.
   */
  setFrameSink(sink: FrameSink | null): void;
  /**
   * Every microphone block also goes here (raw, whatever the actual sample
   * rate is), independent of the frame sink and of pausing, so the wake word
   * can keep listening for her name alongside normal utterance capture. It
   * only stops while a live conversation owns the microphone (the frame sink
   * is set), since calling her name then would not do anything useful.
   */
  setWakeSink(sink: FrameSink | null): void;
  isRunning(): boolean;
  /** Whether Eya is talking now: with echo cancellation the microphone stays open and a person talking over her is reported. */
  setSpeaking(speaking: boolean): void;
  /** Whether the speakers' sound is being taken out of what the microphone hears. */
  cancelsEcho(): boolean;
}

const RESUME_COOLDOWN_MS = 600;
/** This much of the person's own voice (not the speakers') while Eya talks, and she is being talked over: 10 loud blocks out of the last 30. */
const BARGE_BLOCKS = 10;
const BARGE_WINDOW = 30;
/** A pause in her own talking this long, and what was heard before it no longer counts. */
const BARGE_FORGET_BLOCKS = 40;
/** How far back the blocks' measures are kept: longer than the longest utterance. */
const KEPT_STATS = 900;

// Runs on the audio thread; forwards each 128-sample block of the microphone, and of the speakers when there is a second input.
const WORKLET_SRC = `
class EyaTap extends AudioWorkletProcessor {
  process(inputs) {
    const mic = inputs[0] && inputs[0][0];
    if (mic) {
      const speakers = inputs[1] && inputs[1][0];
      this.port.postMessage({ mic: mic.slice(0), ref: speakers ? speakers.slice(0) : null });
    }
    return true;
  }
}
registerProcessor('eya-tap', EyaTap);
`;

/** What the PC is playing (Windows "loopback"), to take out of the microphone. It never leaves this process. Null when Windows will not give it. */
async function captureSpeakers(): Promise<MediaStream | null> {
  // (localStorage['eya.echoReference'] = 'off' leaves the browser's own echo cancelling in charge, if the speakers' sound ever causes trouble)
  try {
    if (window.localStorage.getItem('eya.echoReference') === 'off') return null;
  } catch {
    // blocked storage: carry on
  }
  try {
    // (Chromium gives the computer's sound only together with a picture of the screen; the picture is stopped at once)
    const desktop = { mandatory: { chromeMediaSource: 'desktop' } };
    const both = await navigator.mediaDevices.getUserMedia({ audio: desktop, video: desktop } as unknown as MediaStreamConstraints);
    for (const track of both.getVideoTracks()) {
      track.stop();
      both.removeTrack(track);
    }
    return both.getAudioTracks().length > 0 ? both : null;
  } catch (err) {
    console.info(`[eya] the speakers' sound is not available (${err instanceof Error ? err.message : String(err)}); using the browser's echo cancelling only`);
    return null;
  }
}

const joined = (blocks: readonly Float32Array[]): Float32Array => {
  const out = new Float32Array(blocks.length * BLOCK);
  blocks.forEach((b, i) => out.set(b, i * BLOCK));
  return out;
};

/** For the log: how much of what the microphone heard was left after taking the speakers away. */
function describeEcho(blocks: readonly BlockStats[]): string {
  let mic = 0;
  let out = 0;
  let echo = 0;
  let over = 0;
  for (const b of blocks) {
    mic += b.mic;
    out += b.out;
    echo += b.echo;
    if (b.out > 0.1 * b.echo && b.out > 2e-5) over += 1;
  }
  const n = Math.max(1, blocks.length);
  return `left ${(out / (echo + 1e-12)).toFixed(3)} of the echo, ${(out / (mic + 1e-12)).toFixed(3)} of the microphone, own sound in ${Math.round((100 * over) / n)}% of it, speakers on ${Math.round((100 * blocks.filter((b) => b.ref > 3e-6).length) / n)}%, room ${blocks[blocks.length - 1]?.learned === true ? 'learned' : 'not learned'}`;
}

const stopTracks = (stream: MediaStream | null): void => {
  if (stream !== null) for (const t of stream.getTracks()) t.stop();
};

/**
 * Keeps the microphone open and emits one WAV per spoken utterance. Nothing
 * leaves the renderer until the detector decides someone actually spoke, and
 * then only that utterance is sent on.
 */
export function createLiveListener(): LiveListener {
  let stream: MediaStream | null = null;
  let speakers: MediaStream | null = null;
  let ctx: AudioContext | null = null;
  let node: AudioWorkletNode | null = null;
  let running = false;
  let paused = false;
  let speaking = false;
  let frameSink: FrameSink | null = null;
  let wakeSink: FrameSink | null = null;
  let detector = new UtteranceDetector();
  let canceller: EchoCanceller | null = null;
  // the two sides are gathered into the canceller's blocks
  let micBlock = new Float32Array(BLOCK);
  let refBlock = new Float32Array(BLOCK);
  let filled = 0;
  let stats: BlockStats[] = [];
  /** The speakers' sound, block for block with the measures. */
  let played: Float32Array[] = [];
  /** While she talks: which of the last blocks had the person's voice in them. */
  let ownVoice: boolean[] = [];
  let silentBlocks = 0;
  let barged = false;
  /** Goes up at every stop (and start): a start that was still opening the microphone when it was told to stop lets it go again. */
  let generation = 0;
  let starting: Promise<boolean> | null = null;

  function teardown(): void {
    running = false;
    try { if (node !== null) node.port.onmessage = null; node?.port.close(); } catch { /* already closed */ }
    try { node?.disconnect(); } catch { /* already disconnected */ }
    node = null;
    stopTracks(stream);
    stream = null;
    stopTracks(speakers);
    speakers = null;
    void ctx?.close().catch(() => undefined);
    ctx = null;
    canceller = null;
    filled = 0;
    stats = [];
    played = [];
    ownVoice = [];
    silentBlocks = 0;
    barged = false;
    detector.reset();
  }

  /** One block of clean sound (or raw, without cancelling) through to whoever is listening. */
  function hear(chunk: Float32Array, sampleRate: number, handlers: LiveListenerHandlers, level: { at: number }): void {
    if (frameSink !== null) {
      frameSink(chunk, sampleRate);
      return;
    }
    if (paused) return;
    wakeSink?.(chunk, sampleRate);

    const now = performance.now();
    if (now - level.at > 80) {
      level.at = now;
      handlers.onLevel(Math.min(1, computeRms(chunk) * 6));
    }

    for (const ev of detector.push(chunk, sampleRate)) {
      if (ev.type === 'start') {
        // (while she talks, a sound is only taken for the person once enough of it is clearly not her)
        if (!speaking) handlers.onSpeechStart();
      } else if (ev.type === 'discard') handlers.onDiscard();
      else {
        const blocks = canceller === null ? [] : stats.slice(-Math.ceil((ev.durationMs / 1000) * TARGET_RATE / BLOCK));
        const echo = onlyEcho(blocks);
        if (blocks.some((b) => b.ref > 3e-6)) console.info(`[eya] ${Math.round(ev.durationMs)}ms heard with the speakers on: ${describeEcho(blocks)}${echo ? ', only the speakers' : ''}`);
        const speakersOn = blocks.length > 0 && blocks.filter((b) => b.ref > 3e-6).length > 0.5 * blocks.length;
        handlers.onUtterance({
          samples16k: resample(ev.samples, ev.sampleRate, TARGET_RATE),
          durationMs: ev.durationMs,
          echo,
          // (a little before as well: the microphone runs about a tenth of a second behind the speakers)
          ...(!echo && speakersOn ? { speakers16k: joined(played.slice(-(blocks.length + 12))) } : {}),
        });
      }
    }
  }

  async function open(handlers: LiveListenerHandlers, mine: number): Promise<boolean> {
    if (typeof navigator.mediaDevices?.getUserMedia !== 'function') {
      handlers.onError('Microphone not available in this build.');
      return false;
    }
    let mic: MediaStream | null = null;
    let loop: MediaStream | null = null;
    let audio: AudioContext | null = null;
    const abandon = (): false => {
      stopTracks(mic);
      stopTracks(loop);
      void audio?.close().catch(() => undefined);
      return false;
    };
    try {
      loop = await captureSpeakers();
      if (mine !== generation) return abandon();
      mic = await navigator.mediaDevices.getUserMedia({
        // With the speakers' sound to hand Eya cancels the echo herself, and the browser's own processing would only get in the way of that.
        audio: { echoCancellation: loop === null, noiseSuppression: loop === null, autoGainControl: true, channelCount: 1 },
      });
      if (mine !== generation) return abandon();
      audio = new AudioContext(loop === null ? { latencyHint: 'interactive' } : { latencyHint: 'interactive', sampleRate: TARGET_RATE });
      await audio.resume();
      const moduleUrl = URL.createObjectURL(new Blob([WORKLET_SRC], { type: 'application/javascript' }));
      try {
        await audio.audioWorklet.addModule(moduleUrl);
      } finally {
        URL.revokeObjectURL(moduleUrl);
      }
      if (mine !== generation) return abandon();

      const tap = new AudioWorkletNode(audio, 'eya-tap', { numberOfInputs: 2, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' });
      // The worklet writes no output, so this stays silent; routing it to
      // the destination just guarantees the browser keeps pulling audio.
      const mute = audio.createGain();
      mute.gain.value = 0;
      audio.createMediaStreamSource(mic).connect(tap, 0, 0);
      if (loop !== null) audio.createMediaStreamSource(loop).connect(tap, 0, 1);
      tap.connect(mute);
      mute.connect(audio.destination);

      stream = mic;
      speakers = loop;
      ctx = audio;
      node = tap;
      canceller = loop === null ? null : new EchoCanceller();
      // (cancelled audio is quieter and cleaner, so a lower level already counts as speech)
      detector = new UtteranceDetector(loop === null ? DEFAULT_DETECTOR_OPTIONS : { ...DEFAULT_DETECTOR_OPTIONS, minStartThreshold: 0.012, minContinueThreshold: 0.008 });

      const rate = audio.sampleRate;
      const level = { at: 0 };
      tap.port.onmessage = (e: MessageEvent<{ mic: Float32Array; ref: Float32Array | null }>) => {
        if (mine !== generation) return;
        if (canceller === null) {
          hear(e.data.mic, rate, handlers, level);
          return;
        }
        micBlock.set(e.data.mic, filled);
        if (e.data.ref === null) refBlock.fill(0, filled, filled + e.data.mic.length);
        else refBlock.set(e.data.ref, filled);
        filled += e.data.mic.length;
        if (filled < BLOCK) return;
        filled = 0;
        const cleaned = canceller.process(micBlock, refBlock);
        const lastRef = refBlock;
        micBlock = new Float32Array(BLOCK);
        refBlock = new Float32Array(BLOCK);
        stats.push(cleaned.stats);
        played.push(e.data.ref === null ? new Float32Array(BLOCK) : lastRef);
        if (stats.length > KEPT_STATS) {
          stats.splice(0, KEPT_STATS / 3);
          played.splice(0, KEPT_STATS / 3);
        }
        hear(cleaned.out, rate, handlers, level);
        if (!speaking) {
          silentBlocks += 1;
          if (silentBlocks > BARGE_FORGET_BLOCKS) ownVoice = [];
        } else if (!barged && !paused && frameSink === null) {
          silentBlocks = 0;
          const s = cleaned.stats;
          ownVoice.push(computeRms(cleaned.out) > 0.02 && s.out > 0.15 * s.echo);
          if (ownVoice.length > BARGE_WINDOW) ownVoice.shift();
          if (ownVoice.filter(Boolean).length >= BARGE_BLOCKS) {
            barged = true;
            ownVoice = [];
            handlers.onBargeIn?.();
          }
        }
      };

      const track = mic.getAudioTracks()[0];
      if (track !== undefined) {
        track.onended = () => {
          if (mine !== generation) return;
          handlers.onError('Microphone disconnected.');
          generation += 1;
          teardown();
        };
      }

      running = true;
      console.info(`[eya] live listening started at ${rate} Hz, echo cancelling ${loop === null ? 'by the browser only' : "with the speakers' sound as reference"}`);
      return true;
    } catch (err) {
      abandon();
      if (mine !== generation) return false;
      teardown();
      handlers.onError(err instanceof Error ? err.message : String(err));
      return false;
    }
  }

  return {
    start(handlers: LiveListenerHandlers): Promise<boolean> {
      if (running) return Promise.resolve(true);
      if (starting !== null) return starting;
      generation += 1;
      const opening = open(handlers, generation).finally(() => {
        if (starting === opening) starting = null;
      });
      starting = opening;
      return opening;
    },

    stop(): void {
      const was = running || stream !== null || starting !== null;
      generation += 1;
      starting = null;
      if (!was) return;
      console.info('[eya] live listening stopped');
      teardown();
    },

    setPaused(next: boolean): void {
      if (next === paused) return;
      paused = next;
      // Discard anything half-captured when pausing; when resuming, ignore a
      // short window so the tail of Eya's own voice can't retrigger us.
      detector.reset(next ? 0 : RESUME_COOLDOWN_MS);
    },

    setFrameSink(sink: FrameSink | null): void {
      frameSink = sink;
      // Whatever the detector had half-heard belongs to the old mode.
      detector.reset();
    },

    setWakeSink(sink: FrameSink | null): void {
      wakeSink = sink;
    },

    isRunning(): boolean {
      return running;
    },

    setSpeaking(next: boolean): void {
      // (called again for the same thing, or after a breath between two of her sentences: what was heard so far still counts)
      if (next && !speaking) barged = false;
      speaking = next;
    },

    cancelsEcho(): boolean {
      return running && canceller !== null;
    },
  };
}
