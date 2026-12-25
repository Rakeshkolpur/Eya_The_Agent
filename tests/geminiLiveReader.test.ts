import { afterEach, describe, expect, it, vi } from 'vitest';
import { GeminiLiveReader, GeminiSpeech } from '../src/main/providers/tts/GeminiLiveReader';
import type { LiveSocket } from '../src/main/providers/tts/GeminiLiveReader';

/** A pretended live voice: `script` says what the server does after the setup, per model. */
type Behaviour = 'speak' | 'silent' | 'refuse' | 'cut' | 'empty';
function server(behaviours: Readonly<Record<string, Behaviour>>) {
  const sent: Array<Record<string, any>> = [];
  const asked: string[] = [];
  const connect = (): LiveSocket => {
    const listeners = new Map<string, (...args: any[]) => void>();
    const emit = (event: string, ...args: any[]) => listeners.get(event)?.(...args);
    const say = (message: unknown) => emit('message', { toString: () => JSON.stringify(message) });
    let model = '';
    const audio = (byte: number) => say({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: Buffer.from([byte, byte]).toString('base64') } }] } } });
    queueMicrotask(() => emit('open'));
    return {
      on: ((event: string, listener: (...args: any[]) => void) => listeners.set(event, listener)) as LiveSocket['on'],
      close: () => emit('close', 1000, ''),
      send: (data) => {
        const message = JSON.parse(data) as Record<string, any>;
        sent.push(message);
        if (message['setup'] !== undefined) {
          model = String(message['setup'].model).replace('models/', '');
          asked.push(model);
          if (behaviours[model] === 'refuse') return void queueMicrotask(() => emit('close', 1008, 'quota exceeded for key SECRET'));
          return void queueMicrotask(() => say({ setupComplete: {} }));
        }
        const what = behaviours[model] ?? 'speak';
        queueMicrotask(() => {
          if (what === 'silent') return;
          if (what === 'empty') return say({ serverContent: { turnComplete: true } });
          audio(1);
          if (what === 'cut') return emit('close', 1006, '');
          audio(2);
          say({ serverContent: { turnComplete: true } });
        });
      },
    };
  };
  return { connect, sent, asked };
}

const got: number[] = [];
const hear = (pcm: Uint8Array) => got.push(...pcm);
const never = new AbortController().signal;
const reader = (s: ReturnType<typeof server>, models = ['gemini-3.8-live', 'gemini-3.1-flash-live-preview'], wait = 40) => new GeminiLiveReader('SECRET', s.connect, models, wait);
afterEach(() => {
  got.length = 0;
  vi.restoreAllMocks();
});

describe('Gemini’s live voice reading a reply aloud', () => {
  it('is given the words as a script, in the chosen voice, and streams the sound', async () => {
    const s = server({});
    const result = await reader(s).stream('Which file,\n the resume?', 'Achird', hear, never);
    expect(s.sent[0]?.['setup'].generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName).toBe('Achird');
    expect(s.sent[0]?.['setup'].systemInstruction.parts[0].text).toContain('Never answer it');
    expect(s.sent[1]?.['clientContent'].turns[0].parts[0].text).toBe('Which file, the resume?');
    expect(got).toEqual([1, 1, 2, 2]);
    expect(result).toMatchObject({ bytes: 4, model: 'gemini-3.8-live Achird' });
  });

  it('gives the 3.1 model its words the way it takes them', async () => {
    const s = server({});
    await reader(s, ['gemini-3.1-flash-live-preview']).stream('hello', 'Sulafat', hear, never);
    expect(s.sent[1]).toEqual({ realtimeInput: { text: 'hello' } });
  });

  it('moves to the next model when one refuses, and leaves that one alone for a while', async () => {
    const s = server({ 'gemini-3.8-live': 'refuse' });
    const voice = reader(s);
    await voice.stream('one', 'Sulafat', hear, never);
    await voice.stream('two', 'Sulafat', hear, never);
    expect(s.asked).toEqual(['gemini-3.8-live', 'gemini-3.1-flash-live-preview', 'gemini-3.1-flash-live-preview']);
  });

  it('gives up on a silent model and on a turn with no sound', async () => {
    await expect(reader(server({ a: 'silent' }), ['a']).stream('x', 'Sulafat', hear, never)).rejects.toThrow(/no sound in time/);
    await expect(reader(server({ a: 'empty' }), ['a']).stream('x', 'Sulafat', hear, never)).rejects.toThrow(/no sound/);
  });

  it('never starts a sentence again once half of it was heard', async () => {
    const s = server({ 'gemini-3.8-live': 'cut' });
    await expect(reader(s).stream('x', 'Sulafat', hear, never)).rejects.toThrow(/closed/);
    expect(s.asked).toEqual(['gemini-3.8-live']);
    expect(got).toEqual([1, 1]);
  });

  it('never puts the key in an error, and stops when told', async () => {
    await expect(reader(server({ a: 'refuse' }), ['a']).stream('x', 'Sulafat', hear, never)).rejects.not.toThrow(/SECRET/);
    const stop = new AbortController();
    const speaking = reader(server({ a: 'silent' }), ['a'], 5000).stream('x', 'Sulafat', hear, stop.signal);
    stop.abort();
    await expect(speaking).rejects.toThrow(/cancelled/);
  });
});

describe('one key’s Gemini speech', () => {
  const tts = () => ({ hasKey: () => true, stream: vi.fn(async (_t: string, _v: string, chunk: (p: Uint8Array) => void) => (chunk(new Uint8Array([9])), { model: 'tts', ms: 1, bytes: 1 })) });

  it('uses the live voice first and the text-to-speech models only when it cannot', async () => {
    const fine = tts();
    await new GeminiSpeech(reader(server({})), fine).stream('hi', 'Sulafat', hear, never);
    expect(fine.stream).not.toHaveBeenCalled();
    const backup = tts();
    const result = await new GeminiSpeech(reader(server({ a: 'refuse' }), ['a']), backup).stream('hi', 'Sulafat', hear, never);
    expect(result.model).toBe('tts');
  });

  it('does not say a sentence twice when the live voice stops halfway', async () => {
    const backup = tts();
    await expect(new GeminiSpeech(reader(server({ a: 'cut' }), ['a']), backup).stream('hi', 'Sulafat', hear, never)).rejects.toThrow();
    expect(backup.stream).not.toHaveBeenCalled();
  });
});
