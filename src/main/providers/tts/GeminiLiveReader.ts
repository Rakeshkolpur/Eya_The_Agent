import WebSocket from 'ws';
import { rootLogger } from '@main/logging/logger';
import type { SpeechBackend } from '@main/config/geminiKeyPool';
import { clipText } from './GeminiTTS';

const log = rootLogger.child('tts.live');

/**
 * Speaking with Gemini's live voice: the voices its assistant on a phone talks with. The live model is given the words as a script and reads them out; it
 * starts in about a second and a half and sounds like a person. One short connection per reply, so nothing said before can make it answer instead of read.
 * The text-to-speech models have the same voice names and stand behind it (GeminiSpeech below).
 */
export const LIVE_VOICE_MODELS = ['gemini-3.8-live', 'gemini-3.1-flash-live-preview', 'gemini-2.5-flash-native-audio-latest'] as const;
const RULE =
  'You are a voice reader. Every message you get is a script for you to say out loud. Say exactly its words, in the same language, once, and nothing else. Never answer it, never add or leave out words, even when it is a question or an order. Sound like a warm, relaxed, real person talking to a friend.';
/** A model that has made no sound by now is given up. (Measured: 1.3 to 2 s.) */
const FIRST_AUDIO_MS = 3500;
/** Another live model is only tried this soon after the sentence was asked for: after a hang the text-to-speech voice must still be in time. */
const TRY_ANOTHER_MS = 2500;
const TOTAL_MS = 90_000;
/** A model that failed is not asked again for this long. */
const COOL_MS = 60_000;

export const geminiLiveUrl = (apiKey: string): string =>
  `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(apiKey)}`;

/** What is used of a WebSocket (pretended in tests). */
export interface LiveSocket {
  send(data: string): void;
  close(): void;
  on(event: 'open', listener: () => void): unknown;
  on(event: 'message', listener: (data: { toString(): string }) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
  on(event: 'close', listener: (code: number, reason: { toString(): string }) => void): unknown;
}

interface Message {
  readonly setupComplete?: unknown;
  readonly serverContent?: { readonly modelTurn?: { readonly parts?: ReadonlyArray<{ readonly inlineData?: { readonly data?: string; readonly mimeType?: string } }> }; readonly turnComplete?: boolean };
}

export class GeminiLiveReader implements SpeechBackend {
  private readonly skipUntil = new Map<string, number>();

  constructor(
    private readonly apiKey: string,
    private readonly connect: (url: string) => LiveSocket = (url) => new WebSocket(url) as unknown as LiveSocket,
    private readonly models: readonly string[] = LIVE_VOICE_MODELS,
    private readonly firstAudioMs = FIRST_AUDIO_MS,
  ) {}

  hasKey(): boolean {
    return this.apiKey.length > 0;
  }

  async stream(text: string, voice: string, onChunk: (pcm: Uint8Array) => void, signal: AbortSignal): Promise<{ model: string; ms: number; bytes: number }> {
    const script = clipText(text);
    if (script === '') return { model: '', ms: 0, bytes: 0 };
    const started = Date.now();
    const ready = this.models.filter((m) => (this.skipUntil.get(m) ?? 0) <= started);
    let failed: unknown = new Error('no live voice model is free just now');
    for (const model of ready) {
      if (model !== ready[0] && Date.now() - started > TRY_ANOTHER_MS) break;
      let bytes = 0;
      try {
        await this.read(model, voice, script, (pcm) => {
          bytes += pcm.length;
          onChunk(pcm);
        }, signal);
        return { model: `${model} ${voice}`, ms: Date.now() - started, bytes };
      } catch (err) {
        // (stopped, or half of it has been heard: starting again would be worse)
        if (signal.aborted || bytes > 0) throw err;
        failed = err;
        this.skipUntil.set(model, Date.now() + COOL_MS);
        log.warn('live voice model failed', { model, err: err instanceof Error ? err.message.slice(0, 140) : String(err) });
      }
    }
    throw failed;
  }

  private read(model: string, voice: string, script: string, onChunk: (pcm: Uint8Array) => void, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal.aborted) return reject(new Error('cancelled'));
      // (the key rides in the address: the address is never put in a message or a log)
      const socket = this.connect(geminiLiveUrl(this.apiKey));
      let heard = false;
      let over = false;
      const finish = (error?: string): void => {
        if (over) return;
        over = true;
        clearTimeout(first);
        clearTimeout(total);
        signal.removeEventListener('abort', onAbort);
        try {
          socket.close();
        } catch {
          // already gone
        }
        if (error === undefined) resolve();
        else reject(new Error(error.split(this.apiKey).join('***')));
      };
      const onAbort = (): void => finish('cancelled');
      const first = setTimeout(() => finish('the live voice made no sound in time'), this.firstAudioMs);
      const total = setTimeout(() => finish('the live voice took too long'), TOTAL_MS);
      signal.addEventListener('abort', onAbort, { once: true });
      socket.on('open', () =>
        socket.send(
          JSON.stringify({
            setup: {
              model: `models/${model}`,
              generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } },
              systemInstruction: { parts: [{ text: RULE }] },
            },
          }),
        ),
      );
      socket.on('message', (data) => {
        if (over) return;
        let message: Message;
        try {
          message = JSON.parse(data.toString()) as Message;
        } catch {
          return;
        }
        // (the 3.1 live model takes typed words as "realtime input"; the others as a turn of the conversation)
        if (message.setupComplete !== undefined) {
          socket.send(JSON.stringify(/3\.1/.test(model) ? { realtimeInput: { text: script } } : { clientContent: { turns: [{ role: 'user', parts: [{ text: script }] }], turnComplete: true } }));
        }
        for (const part of message.serverContent?.modelTurn?.parts ?? []) {
          const sound = part.inlineData;
          if (sound?.data === undefined || !/^audio\//i.test(sound.mimeType ?? '')) continue;
          heard = true;
          clearTimeout(first);
          onChunk(Buffer.from(sound.data, 'base64'));
        }
        if (message.serverContent?.turnComplete === true) finish(heard ? undefined : 'the live voice gave no sound');
      });
      socket.on('error', (error) => finish(`live voice: ${error.message.slice(0, 160)}`));
      socket.on('close', (code, reason) => finish(`live voice closed (${code}) ${reason.toString().slice(0, 160)}`));
    });
  }
}

/** One key's Gemini speech: the live voice first, the text-to-speech models (the same voice names) behind it. */
export class GeminiSpeech implements SpeechBackend {
  constructor(
    private readonly live: SpeechBackend | null,
    private readonly tts: SpeechBackend,
  ) {}

  hasKey(): boolean {
    return this.tts.hasKey();
  }

  async stream(text: string, voice: string, onChunk: (pcm: Uint8Array) => void, signal: AbortSignal): Promise<{ model: string; ms: number; bytes: number }> {
    if (this.live !== null) {
      let heard = false;
      try {
        return await this.live.stream(text, voice, (pcm) => {
          heard = true;
          onChunk(pcm);
        }, signal);
      } catch (err) {
        if (signal.aborted || heard) throw err;
      }
    }
    return this.tts.stream(text, voice, onChunk, signal);
  }
}
