import { describe, expect, it, vi } from 'vitest';

vi.mock('@main/logging/logger', () => ({ rootLogger: { child: () => ({ info: () => undefined, warn: () => undefined }) } }));

import { LocalVoice } from '../src/main/providers/tts/localVoice/LocalVoice';
import type { VoiceReply, VoiceRequest, VoiceWorker } from '../src/main/providers/tts/localVoice/LocalVoice';
import { breathAfter, speechPieces, trimSilence } from '../src/main/providers/tts/localVoice/pieces';

describe('cutting a reply into pieces she can make quickly', () => {
  it('keeps a short line whole', () => {
    expect(speechPieces('Okay.')).toEqual(['Okay.']);
    expect(speechPieces('Opened the April report.')).toEqual(['Opened the April report.']);
    expect(speechPieces('   ')).toEqual([]);
  });

  it('cuts where a person would breathe, and loses no word', () => {
    const text = 'You took the mouse, so I stopped. Say continue when you want me to carry on.';
    const pieces = speechPieces(text);
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.join(' ')).toBe(text);
  });

  it('does not leave "Rs." or "Okay," on their own', () => {
    for (const piece of speechPieces('Okay, you pay Rs. 1,499 for it. Done.')) expect(piece.length).toBeGreaterThanOrEqual(18);
  });

  it('cuts a long clause without punctuation before a joining word, keeping her voice going', () => {
    const pieces = speechPieces('I looked at the page you have open and I could not find any place where the total was written down for you');
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.every((p) => p.length <= 90)).toBe(true);
    expect(pieces[0]).toMatch(/,$/);
    expect(pieces.join(' ').replace(/,/g, '')).toBe('I looked at the page you have open and I could not find any place where the total was written down for you');
  });

  it('trims the silence at both ends and keeps a breath', () => {
    const samples = new Float32Array(24_000);
    samples.fill(0.5, 8_000, 12_000);
    const out = trimSilence(samples, 24_000, 100);
    expect(out.length).toBeGreaterThan(4_000);
    expect(out.length).toBeLessThan(7_000);
    expect(breathAfter('Done.')).toBeGreaterThan(breathAfter('Okay,'));
  });
});

/** A pretend voice process. */
function pretend(answer: (request: VoiceRequest) => VoiceReply | null) {
  const made: string[] = [];
  let reply: (r: VoiceReply) => void = () => undefined;
  let exit: (code: number) => void = () => undefined;
  let started = 0;
  const start = (): VoiceWorker => {
    started += 1;
    return {
      postMessage: (request: VoiceRequest) => {
        made.push(request.text);
        const out = answer(request);
        if (out !== null) setTimeout(() => reply(out), 1);
      },
      on: ((event: string, listener: never) => {
        if (event === 'message') reply = listener;
        else exit = listener;
      }) as VoiceWorker['on'],
    };
  };
  return { start, made, die: () => exit(1), started: () => started };
}

const sound = (request: VoiceRequest): VoiceReply => ({ id: request.id, pcm: new Uint8Array(48_000), ms: 1 });
const TWO = 'You took the mouse, so I stopped. Say continue when you want me to carry on.';

describe('her own voice, made on this PC', () => {
  it('holds the first words until she can say the reply without stopping', async () => {
    // (slow to make: 2 s for 4 bytes of sound, so nothing can be said before all of it is ready)
    const worker = pretend((r) => ({ id: r.id, pcm: new Uint8Array(4), ms: 2000 }));
    const madeWhenHeard: number[] = [];
    await new LocalVoice(worker.start).stream(TWO, 'af_heart', () => madeWhenHeard.push(worker.made.length), new AbortController().signal);
    expect(madeWhenHeard.every((n) => n === speechPieces(TWO).length)).toBe(true);
  });

  it('starts at once when she makes it faster than she says it', async () => {
    const worker = pretend((r) => ({ id: r.id, pcm: new Uint8Array(96_000), ms: 300 }));
    const madeWhenHeard: number[] = [];
    await new LocalVoice(worker.start).stream(TWO, 'af_heart', () => madeWhenHeard.push(worker.made.length), new AbortController().signal);
    expect(madeWhenHeard[0]).toBe(1);
  });

  it('hands on each piece and loses none', async () => {
    const worker = pretend(sound);
    const voice = new LocalVoice(worker.start);
    const chunks: number[] = [];
    const result = await voice.stream(TWO, 'af_heart', (pcm) => chunks.push(pcm.length), new AbortController().signal);
    expect(chunks.length).toBe(speechPieces(TWO).length);
    expect(worker.made).toEqual(speechPieces(TWO));
    expect(result.bytes).toBe(chunks.length * 48_000);
    expect(worker.started()).toBe(1);
  });

  it('makes no more once she is told to stop', async () => {
    const worker = pretend(sound);
    const voice = new LocalVoice(worker.start);
    // (quick enough that the first piece is handed on at once)
    const stop = new AbortController();
    await expect(voice.stream(TWO, 'af_heart', () => stop.abort(), stop.signal)).rejects.toThrow('cancelled');
    expect(worker.made).toHaveLength(1);
  });

  it('says so when a piece cannot be made', async () => {
    const worker = pretend((r) => ({ id: r.id, error: 'no model', ms: 1 }));
    await expect(new LocalVoice(worker.start).stream('Hello there.', 'af_heart', () => undefined, new AbortController().signal)).rejects.toThrow('no model');
  });

  it('starts a new process after one dies, and gives up after three', async () => {
    const worker = pretend(() => null);
    const voice = new LocalVoice(worker.start);
    for (let i = 0; i < 3; i += 1) {
      const said = voice.stream('Hello there.', 'af_heart', () => undefined, new AbortController().signal);
      worker.die();
      await expect(said).rejects.toThrow('stopped');
    }
    expect(worker.started()).toBe(3);
    expect(voice.available()).toBe(false);
  });
});
