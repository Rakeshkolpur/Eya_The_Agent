import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The spoken voice in the renderer, with the cloud, the speakers and the Windows voice pretended.
vi.mock('../src/renderer/phraseStore', () => ({ loadAudio: async () => null, saveAudio: async () => undefined }));
const sound = vi.hoisted(() => ({ pieces: 0 }));
vi.mock('../src/renderer/pcmPlayer', () => ({
  createPcmPlayback: () => ({ push: () => void (sound.pieces += 1), end: () => undefined, stop: () => undefined, finished: Promise.resolve() }),
}));

type Ended = { streamId: string; ok: boolean; error?: string };

let requests: Array<{ engine: string; voice: string; text: string }>;
let windowsVoice: string[];
/** What the pretend cloud does with a request: audio, or the error it ends with. */
let cloud: (engine: string) => string | null;
/** How long the pretend voice takes to start. */
let takes: number;

async function load() {
  vi.resetModules();
  let chunk: (m: { streamId: string; pcm: Uint8Array }) => void = () => undefined;
  let end: (m: Ended) => void = () => undefined;
  let speak: (m: { text: string; utteranceId: string }) => Promise<void> = async () => undefined;
  let done: () => void = () => undefined;
  let n = 0;
  vi.stubGlobal('window', {
    eya: {
      startTTSStream: async (req: { engine: string; voice: string; text: string }) => {
        requests.push(req);
        const streamId = `s${(n += 1)}`;
        const error = cloud(req.engine);
        setTimeout(() => {
          if (error === null) chunk({ streamId, pcm: new Uint8Array(8) });
          end({ streamId, ok: error === null, ...(error !== null ? { error } : {}) });
        }, takes);
        return { ok: true, streamId };
      },
      cancelTTSStream: () => undefined,
      onTTSChunk: (cb: typeof chunk) => void (chunk = cb),
      onTTSStreamEnd: (cb: typeof end) => void (end = cb),
      onTTSStop: () => undefined,
      onTTSPrefetch: () => undefined,
      onTTSSpeak: (cb: typeof speak) => void (speak = cb),
      ttsDone: () => done(),
      ttsReady: () => undefined,
    },
    speechSynthesis: {
      cancel: () => undefined,
      getVoices: () => [],
      speak: (u: { text: string; onend: () => void }) => {
        windowsVoice.push(u.text);
        setTimeout(u.onend, 1);
      },
    },
  });
  vi.stubGlobal('SpeechSynthesisUtterance', class {
    onend: () => void = () => undefined;
    onerror: () => void = () => undefined;
    constructor(readonly text: string) {}
  });
  const tts = await import('../src/renderer/tts');
  tts.setOfflineVoiceAllowed(false);
  tts.initRendererTTS(() => undefined, () => undefined);
  const say = (text: string) =>
    new Promise<void>((resolve) => {
      done = resolve;
      void speak({ text, utteranceId: text });
    });
  return { tts, say };
}

const EXPIRED = 'openai tts http 401: { "error": { "message": "Your API key has expired." } }';

beforeEach(() => {
  requests = [];
  windowsVoice = [];
  cloud = (engine) => (engine === 'openai' ? EXPIRED : null);
  takes = 1;
  sound.pieces = 0;
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('an OpenAI voice key that has expired', () => {
  it('hands the same sentence to Gemini’s voice, and does not ask OpenAI again', async () => {
    const { tts, say } = await load();
    tts.setTTSEngine('openai', 'nova');
    await say('first');
    await say('second');
    expect(requests.map((r) => `${r.engine}:${r.text}`)).toEqual(['openai:first', 'gemini:first', 'gemini:second']);
    expect(requests[1]?.voice).not.toBe('nova');
    expect(windowsVoice).toEqual([]);
  });

  it('stays with the voice on this PC when the person chose ChatGPT only', async () => {
    const { tts, say } = await load();
    tts.setTTSEngine('openai', 'nova', true);
    await say('first');
    expect(requests.map((r) => r.engine)).toEqual(['openai']);
    expect(windowsVoice).toEqual([]);
  });

  it('keeps OpenAI after a passing failure', async () => {
    const { tts, say } = await load();
    cloud = () => 'openai tts first audio timed out';
    tts.setTTSEngine('openai', 'nova');
    await say('first');
    expect(requests.map((r) => r.engine)).toEqual(['openai']);
  });
});

describe('while she has something to say that cannot be heard yet', () => {
  it('never stays that way when no voice can speak, and stays quiet instead of using the Windows one', async () => {
    const { tts, say } = await load();
    cloud = () => 'no sound';
    const told: boolean[] = [];
    tts.watchWaiting((waiting) => told.push(waiting));
    await say('hello');
    expect(told).toEqual([true, false]);
    expect(windowsVoice).toEqual([]);
    expect(sound.pieces).toBe(0);
  });

  it('never stays waiting after a cloud voice either', async () => {
    const { tts, say } = await load();
    cloud = () => null;
    const told: boolean[] = [];
    tts.watchWaiting((waiting) => told.push(waiting));
    await say('one');
    await say('two');
    expect(told).toEqual([true, false, true, false]);
  });
});

describe('her own voice, made on this PC', () => {
  async function withOwnVoice() {
    const loaded = await load();
    loaded.tts.setOfflineVoiceAllowed(true);
    loaded.tts.setTTSPick('woman-pc', true);
    cloud = () => null;
    return loaded;
  }

  it('is who speaks when picked, even while ChatGPT is the main AI', async () => {
    const { tts, say } = await withOwnVoice();
    tts.setTTSEngine('openai', 'nova', true);
    await say('hello');
    expect(requests.map((r) => `${r.engine}:${r.voice}`)).toEqual(['local:af_heart']);
    expect(windowsVoice).toEqual([]);
  });

  it('stays quiet rather than use another voice if it cannot be made, and tries it again the next time', async () => {
    const { say } = await withOwnVoice();
    cloud = (engine) => (engine === 'local' ? 'no model' : null);
    await say('first');
    await say('second');
    expect(requests.map((r) => `${r.engine}:${r.text}`)).toEqual(['local:first', 'local:second']);
    expect(windowsVoice).toEqual([]);
    expect(sound.pieces).toBe(0);
  });

  it('is waited for long past what a cloud voice gets', async () => {
    const { say } = await withOwnVoice();
    vi.useFakeTimers();
    try {
      takes = 30_000;
      const spoken = say('a busy PC');
      await vi.advanceTimersByTimeAsync(31_000);
      await spoken;
    } finally {
      vi.useRealTimers();
    }
    expect(requests.map((r) => r.engine)).toEqual(['local']);
    expect(sound.pieces).toBe(1);
  });

  it('stands in when ChatGPT’s voice fails for a moment', async () => {
    const { tts, say } = await withOwnVoice();
    tts.setTTSPick('woman-pc', false);
    cloud = (engine) => (engine === 'openai' ? 'openai tts first audio timed out' : null);
    tts.setTTSEngine('openai', 'nova', true);
    await say('first');
    expect(requests.map((r) => r.engine)).toEqual(['openai', 'local']);
    expect(windowsVoice).toEqual([]);
  });
});

describe('the voice picked in her menu', () => {
  async function picked(id?: 'woman' | 'man' | 'woman-pc' | 'man-pc') {
    const loaded = await load();
    loaded.tts.setOfflineVoiceAllowed(true);
    if (id !== undefined) loaded.tts.setTTSPick(id, true);
    cloud = () => null;
    return loaded;
  }
  const asked = () => requests.map((r) => `${r.engine}:${r.voice}`);

  it('is Gemini’s woman until someone picks', async () => {
    const { say } = await picked();
    await say('hello');
    expect(asked()).toEqual(['gemini:Sulafat']);
  });

  it.each([
    ['woman', 'gemini:Sulafat'],
    ['man', 'gemini:Achird'],
    ['woman-pc', 'local:af_heart'],
    ['man-pc', 'local:am_michael'],
  ] as const)('%s speaks as %s', async (id, expected) => {
    const { say } = await picked(id);
    await say('hello');
    expect(asked()).toEqual([expected]);
  });

  it('stays quiet when Gemini’s voice cannot answer, rather than use another one', async () => {
    const { say } = await picked('man');
    cloud = () => 'gemini tts daily quota exhausted (429) for every model';
    await say('hello');
    expect(asked()).toEqual(['gemini:Achird']);
    expect(windowsVoice).toEqual([]);
    expect(sound.pieces).toBe(0);
  });

  it('is the one made on this PC, same woman or man, when there is no Gemini key', async () => {
    const { tts, say } = await picked('man');
    const start = window.eya.startTTSStream;
    window.eya.startTTSStream = async (req) => {
      if (req.engine !== 'gemini') return start(req);
      requests.push({ engine: req.engine, voice: req.voice, text: req.text });
      return { ok: false, error: 'no Gemini key' };
    };
    tts.setTTSMuted(false);
    await say('first');
    await say('second');
    expect(requests.map((r) => `${r.engine}:${r.text}`)).toEqual(['gemini:first', 'local:first', 'local:second']);
    expect(requests[1]?.voice).toBe('am_michael');
  });
});
