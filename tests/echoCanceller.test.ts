import { describe, expect, it } from 'vitest';
import { BLOCK, EchoCanceller, onlyEcho } from '../src/renderer/audio/echo';
import type { BlockStats } from '../src/renderer/audio/echo';

const RATE = 16_000;

function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0xffffffff - 0.5;
  };
}

/** Something like talk or music: coloured noise and a moving tone whose loudness comes and goes. */
function sound(seconds: number, seed: number, wobble: number, pitch: number): Float32Array {
  const next = random(seed);
  const out = new Float32Array(Math.round(seconds * RATE));
  let low = 0;
  for (let i = 0; i < out.length; i += 1) {
    low = 0.7 * low + 0.3 * next();
    const loud = 0.15 + 0.85 * Math.max(0, Math.sin((2 * Math.PI * wobble * i) / RATE + seed));
    out[i] = loud * (0.5 * low + 0.08 * Math.sin((2 * Math.PI * pitch * i) / RATE + 3 * Math.sin((2 * Math.PI * 2 * i) / RATE)));
  }
  return out;
}

/** The speakers heard through a room: 40 ms late, with fading reflections. */
function room(played: Float32Array): Float32Array {
  const next = random(7);
  const taps: Array<[number, number]> = [[640, 0.5]];
  for (let i = 0; i < 40; i += 1) taps.push([640 + Math.round((next() + 0.5) * 1600), next() * 0.25 * Math.exp(-i / 14)]);
  const out = new Float32Array(played.length);
  for (const [delay, gain] of taps) for (let i = delay; i < out.length; i += 1) out[i] = out[i]! + gain * played[i - delay]!;
  return out;
}

function run(mic: Float32Array, ref: Float32Array): { out: Float32Array; stats: BlockStats[] } {
  const canceller = new EchoCanceller();
  const out = new Float32Array(mic.length);
  const stats: BlockStats[] = [];
  for (let at = 0; at + BLOCK <= mic.length; at += BLOCK) {
    const r = canceller.process(mic.subarray(at, at + BLOCK), ref.subarray(at, at + BLOCK));
    out.set(r.out, at);
    stats.push(r.stats);
  }
  return { out, stats };
}

const energy = (a: Float32Array, from: number, to: number): number => {
  let sum = 0;
  for (let i = from; i < to; i += 1) sum += a[i]! * a[i]!;
  return sum / (to - from);
};
const blocks = (seconds: number): number => Math.round((seconds * RATE) / BLOCK);

describe('echo cancellation', () => {
  const played = sound(12, 1, 1.3, 330);
  const echo = room(played);

  it('takes what the speakers play out of the microphone by at least 15 dB once it has learnt the room', () => {
    const { out } = run(echo, played);
    const db = 10 * Math.log10(energy(echo, 6 * RATE, 12 * RATE) / energy(out, 6 * RATE, 12 * RATE));
    expect(db).toBeGreaterThan(15);
  });

  it('calls a stretch that is only the speakers an echo', () => {
    const { stats } = run(echo, played);
    expect(onlyEcho(stats.slice(blocks(5), blocks(7)))).toBe(true);
    // (also in the first second, before the room is learnt)
    expect(onlyEcho(stats.slice(blocks(0.3), blocks(1.8)))).toBe(true);
  });

  it('keeps the person who talks over the music, and does not call that an echo', () => {
    const person = sound(2, 99, 2.7, 180);
    const mic = Float32Array.from(echo);
    for (let i = 0; i < person.length; i += 1) mic[8 * RATE + i] = mic[8 * RATE + i]! + person[i]!;
    const { out, stats } = run(mic, played);
    expect(onlyEcho(stats.slice(blocks(8), blocks(10)))).toBe(false);
    // what comes out follows the person, allowing for the canceller's delay
    let best = 0;
    for (let lag = 1100; lag <= 1500; lag += 4) {
      let ab = 0;
      let aa = 0;
      let bb = 0;
      for (let i = 0; i < person.length; i += 1) {
        const a = out[8 * RATE + i + lag]!;
        ab += a * person[i]!;
        aa += a * a;
        bb += person[i]! * person[i]!;
      }
      best = Math.max(best, ab / Math.sqrt(aa * bb));
    }
    expect(best).toBeGreaterThan(0.8);
  });

  it('leaves the person alone when nothing is playing', () => {
    const person = sound(3, 5, 2, 200);
    const silence = new Float32Array(person.length);
    const { out, stats } = run(person, silence);
    expect(onlyEcho(stats)).toBe(false);
    expect(energy(out, RATE, 3 * RATE) / energy(person, RATE, 3 * RATE)).toBeGreaterThan(0.6);
  });
});
