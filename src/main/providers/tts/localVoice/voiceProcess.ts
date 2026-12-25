// Runs as a process of its own (Electron "utility process"): the model blocks whatever thread it runs on, so it must not be the app's. It
// uses the computer's processor directly, which is about twice as fast as the same model inside a web page.
import { cpus } from 'node:os';
import { AutoTokenizer, env, StyleTextToSpeech2Model } from '@huggingface/transformers';
import { KokoroTTS } from 'kokoro-js';
import { trimSilence } from './pieces';
import type { VoiceReply, VoiceRequest } from './LocalVoice';

const MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX';

env.localModelPath = process.env['EYA_VOICE_MODELS'] ?? '';
env.allowLocalModels = true;
// (only used when the model did not come with the app: then it is fetched once and kept here)
env.cacheDir = process.env['EYA_VOICE_CACHE'] ?? env.cacheDir;

let engine: Promise<KokoroTTS> | null = null;

async function load(): Promise<KokoroTTS> {
  const threads = Math.max(1, Math.min(4, Math.floor(cpus().length / 2)));
  const model = await StyleTextToSpeech2Model.from_pretrained(MODEL, { dtype: 'q8', device: 'cpu', session_options: { intraOpNumThreads: threads } });
  return new KokoroTTS(model, await AutoTokenizer.from_pretrained(MODEL));
}

async function make(request: VoiceRequest): Promise<VoiceReply> {
  const started = Date.now();
  try {
    engine ??= load();
    const kokoro = await engine;
    // (test switch: a PC too busy to make her voice quickly)
    const slow = Number(process.env['EYA_VOICE_TEST_DELAY_MS'] ?? 0);
    if (slow > 0) await new Promise((done) => setTimeout(done, slow));
    const audio = await kokoro.generate(request.text, { voice: request.voice as 'af_heart', speed: 1 });
    const pcm = trimSilence(audio.audio as Float32Array, audio.sampling_rate, request.breathMs);
    return { id: request.id, pcm: new Uint8Array(pcm.buffer), ms: Date.now() - started };
  } catch (err) {
    engine = null; // a failed load is tried again next time
    return { id: request.id, error: err instanceof Error ? err.message : String(err), ms: Date.now() - started };
  }
}

// One piece at a time: two at once would only make both slow.
let queue: Promise<unknown> = Promise.resolve();
process.parentPort.on('message', (event) => {
  const request = event.data as VoiceRequest;
  queue = queue.then(async () => process.parentPort.postMessage(await make(request)));
});
