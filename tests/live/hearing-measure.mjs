// Run from the project folder:  node tests/live/hearing-measure.mjs
// How well Eya hears a command while something else plays, with and without her echo cancellation: the speech is the Windows voice, the "video" another
// Windows voice, the room a delay with reflections, the recognizer the app's own model (files in models/, no internet, no microphone, no sound).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { env, pipeline } from '@huggingface/transformers';
import { speak, RATE } from '../helpers/voiceWav.mjs';

const PROJECT = process.cwd();
const temp = mkdtempSync(join(tmpdir(), 'eya-hear-'));
await build({ entryPoints: [join(PROJECT, 'src/renderer/audio/echo.ts')], outfile: join(temp, 'echo.mjs'), format: 'esm', bundle: true, logLevel: 'error' });
const { EchoCanceller, onlyEcho, BLOCK } = await import(pathToFileURL(join(temp, 'echo.mjs')));

env.allowRemoteModels = false;
env.localModelPath = join(PROJECT, 'models') + '/';
const whisper = await pipeline('automatic-speech-recognition', 'onnx-community/whisper-tiny.en', { dtype: 'q8', device: 'cpu' });
const hear = async (samples) => (await whisper(samples, { return_timestamps: false })).text.trim();

const commands = ['Increase the volume.', 'Play the next song.', 'Open the downloads folder.', 'Pause the video.', 'Scroll down the page.', 'Go back to the previous page.', 'Open a new tab.', 'Skip the advertisement.'];
const video = [
  'Welcome back everyone, today we are going to cook a very tasty vegetable curry with fresh spices from the market and a little coconut milk.',
  'In the morning the streets were quiet and nobody expected that the biggest match of the season would end like this, with one ball remaining.',
];
const asked = speak(commands, { voice: 'Microsoft Zira Desktop' });
const other = speak(video, { voice: 'Microsoft David Desktop' });

const next = (() => { let s = 3; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 0xffffffff - 0.5; }; })();
const taps = [[720, 0.6]];
for (let i = 0; i < 30; i++) taps.push([720 + Math.round((next() + 0.5) * 1500), next() * 0.3 * Math.exp(-i / 12)]);
const room = (x) => { const y = new Float32Array(x.length); for (const [d, g] of taps) for (let i = d; i < x.length; i++) y[i] += g * x[i - d]; return y; };
const rms = (x) => Math.sqrt(x.reduce((a, v) => a + v * v, 0) / x.length);
const words = (s) => s.toLowerCase().replace(/[^a-z ]/g, ' ').split(/\s+/).filter(Boolean);
const right = (said, heard) => { const w = words(said); const h = new Set(words(heard)); return w.filter((x) => h.has(x)).length / w.length; };

// 5 seconds of the video alone (the filter learns the room), then the person speaks while it goes on
const LEAD = 5 * RATE;
let playing = new Float32Array(0);
for (let i = 0; i < 6; i++) { const clip = other[i % other.length]; const grown = new Float32Array(playing.length + clip.length); grown.set(playing); grown.set(clip, playing.length); playing = grown; }

const rows = [];
let cancelMs = 0; let audioMs = 0;
for (const loud of [1, 2]) {
  for (let c = 0; c < commands.length; c++) {
    const total = LEAD + asked[c].length + RATE;
    const ref = playing.slice(0, total);
    const echo = room(ref);
    const voice = asked[c];
    // the video's loudness at the microphone compared with the person's voice: 1 = as loud, 2 = twice as loud
    const scale = (loud * rms(voice)) / rms(echo);
    const mic = Float32Array.from(echo, (v) => v * scale);
    for (let i = 0; i < voice.length; i++) mic[LEAD + i] += voice[i];
    const canceller = new EchoCanceller();
    const out = new Float32Array(total);
    const stats = [];
    const t0 = performance.now();
    for (let at = 0; at + BLOCK <= total; at += BLOCK) { const r = canceller.process(mic.subarray(at, at + BLOCK), ref.subarray(at, at + BLOCK)); out.set(r.out, at); stats.push(r.stats); }
    cancelMs += performance.now() - t0; audioMs += (total / RATE) * 1000;
    const before = await hear(mic.slice(LEAD - 1600, LEAD + voice.length + 3200));
    const after = await hear(out.slice(LEAD - 1600 + 1280, LEAD + voice.length + 3200 + 1280));
    const from = Math.round(LEAD / BLOCK);
    rows.push({ loud, said: commands[c], before, after, b: right(commands[c], before), a: right(commands[c], after), droppedAsEcho: onlyEcho(stats.slice(from, from + Math.round(voice.length / BLOCK))) });
  }
}
// the video alone: would it be taken for a command?
const alone = playing.slice(0, 20 * RATE);
const canceller = new EchoCanceller();
const aloneEcho = room(alone);
const aloneStats = [];
for (let at = 0; at + BLOCK <= alone.length; at += BLOCK) aloneStats.push(canceller.process(aloneEcho.subarray(at, at + BLOCK), alone.subarray(at, at + BLOCK)).stats);
let echoCalls = 0; let windows = 0;
for (let at = 0; at + 125 <= aloneStats.length; at += 125) { windows++; if (onlyEcho(aloneStats.slice(at, at + 125))) echoCalls++; }

for (const r of rows) console.log(`video x${r.loud}  said "${r.said}"\n    without: "${r.before}"\n    with:    "${r.after}"${r.droppedAsEcho ? '   [WRONGLY DROPPED AS ECHO]' : ''}`);
for (const loud of [1, 2]) {
  const of = rows.filter((r) => r.loud === loud);
  const percent = (k) => Math.round((100 * of.reduce((a, r) => a + r[k], 0)) / of.length);
  const whole = (k) => of.filter((r) => r[k] === 1).length;
  console.log(`MEASURED video as loud x${loud}: words heard right ${percent('b')}% without, ${percent('a')}% with; whole command right ${whole('b')}/${of.length} without, ${whole('a')}/${of.length} with`);
}
console.log(`MEASURED the video alone (20 s): ${echoCalls} of ${windows} two-second stretches recognised as the speakers, so dropped`);
console.log(`MEASURED cancelling costs ${((100 * cancelMs) / audioMs).toFixed(1)}% of one processor core`);
rmSync(temp, { recursive: true, force: true });
