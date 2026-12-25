import { rootLogger } from '@main/logging/logger';
import { breathAfter, speechPieces } from './pieces';

const log = rootLogger.child('tts.own');

export interface VoiceRequest {
  readonly id: number;
  readonly text: string;
  readonly voice: string;
  readonly breathMs: number;
}

export interface VoiceReply {
  readonly id: number;
  /** 24 kHz mono 16-bit, like the cloud voices, so the same player plays it. */
  readonly pcm?: Uint8Array;
  readonly error?: string;
  readonly ms: number;
}

/** The process that makes the sound (Electron's utility process; pretended in tests). */
export interface VoiceWorker {
  postMessage(message: VoiceRequest): void;
  on(event: 'message', listener: (reply: VoiceReply) => void): unknown;
  on(event: 'exit', listener: (code: number) => void): unknown;
}

/** A process that keeps dying is left alone after this many times. */
const MOST_DEATHS = 3;
/** The first piece can wait for the model to be fetched; anything longer than this is stuck. */
const PIECE_PATIENCE_MS = 5 * 60_000;
const MAX_TEXT_CHARS = 1200;
/** However long the reply, she starts speaking once this has passed (and may then pause between sentences). */
const MOST_HELD_BACK_MS = 6000;
const BYTES_PER_SECOND = 48_000;

/**
 * Eya's own voice, made on this PC: the same every time, with no daily limit, and nothing she says leaves the computer to be spoken. It
 * answers like the cloud voices do (pieces of sound as they are ready), a sentence or part of one at a time.
 */
export class LocalVoice {
  private worker: VoiceWorker | null = null;
  private deaths = 0;
  private nextId = 0;
  private readonly waiting = new Map<number, (reply: VoiceReply) => void>();

  constructor(private readonly start: () => VoiceWorker) {}

  available(): boolean {
    return this.deaths < MOST_DEATHS;
  }

  async stream(text: string, voice: string, onChunk: (pcm: Uint8Array) => void, signal: AbortSignal): Promise<{ model: string; ms: number; bytes: number }> {
    const started = Date.now();
    const pieces = speechPieces(text.slice(0, MAX_TEXT_CHARS));
    let held: Uint8Array[] | null = [];
    let bytes = 0;
    let makingMs = 0;
    let madeChars = 0;
    for (const [index, piece] of pieces.entries()) {
      if (signal.aborted) throw new Error('cancelled');
      const reply = await this.make(piece, voice, signal);
      if (reply.pcm === undefined) throw new Error(reply.error ?? 'the voice gave no sound');
      bytes += reply.pcm.length;
      makingMs += reply.ms;
      madeChars += piece.length;
      if (held === null) {
        onChunk(reply.pcm);
        continue;
      }
      held.push(reply.pcm);
      // Start once the rest can be made while she is saying what is ready: she ends at the same moment, without stopping in the middle.
      const rest = pieces.slice(index + 1);
      const restChars = rest.reduce((n, p) => n + p.length, 0);
      const toMake = (restChars * makingMs) / madeChars / 1000;
      const toSayBeforeTheLast = (bytes + ((restChars - (rest.at(-1)?.length ?? 0)) * bytes) / madeChars) / BYTES_PER_SECOND;
      if (rest.length > 0 && toMake > toSayBeforeTheLast && Date.now() - started < MOST_HELD_BACK_MS) continue;
      for (const chunk of held) onChunk(chunk);
      held = null;
    }
    return { model: `on-device ${voice}`, ms: Date.now() - started, bytes };
  }

  private make(text: string, voice: string, signal: AbortSignal): Promise<VoiceReply> {
    const worker = this.ensure();
    const id = (this.nextId += 1);
    return new Promise((resolve, reject) => {
      const finish = (): void => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        this.waiting.delete(id);
      };
      const onAbort = (): void => {
        finish();
        reject(new Error('cancelled'));
      };
      const timer = setTimeout(() => {
        finish();
        reject(new Error('the voice on this PC did not answer'));
      }, PIECE_PATIENCE_MS);
      timer.unref?.();
      this.waiting.set(id, (reply) => {
        finish();
        resolve(reply);
      });
      signal.addEventListener('abort', onAbort, { once: true });
      worker.postMessage({ id, text, voice, breathMs: breathAfter(text) });
    });
  }

  private ensure(): VoiceWorker {
    if (this.worker !== null) return this.worker;
    const worker = this.start();
    this.worker = worker;
    worker.on('message', (reply) => this.waiting.get(reply.id)?.(reply));
    worker.on('exit', (code) => {
      if (this.worker !== worker) return;
      this.worker = null;
      this.deaths += 1;
      log.warn('the voice process stopped', { code });
      for (const [id, answer] of [...this.waiting]) answer({ id, error: 'the voice process stopped', ms: 0 });
    });
    return worker;
  }
}
