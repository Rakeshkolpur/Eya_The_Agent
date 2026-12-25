/**
 * Takes what the speakers are playing out of what the microphone hears (acoustic echo cancellation), so music, a video or Eya's own voice
 * is not taken for the person talking. The reference is the PC's own sound output (Windows loopback).
 *
 * A partitioned-block frequency-domain adaptive filter with two copies (one keeps learning, the other is only replaced when the learner is
 * clearly better, so talking over the music does not spoil it), then a gentle filter for what is left over and for steady noise.
 * 16 kHz mono, blocks of 256 samples (16 ms).
 */

export const BLOCK = 256;
const FFT = BLOCK * 2;
const BINS = BLOCK + 1;
/** Below this mean square the speakers count as silent (about -55 dB). */
export const REF_SILENT = 3e-6;

/** What one block looked like, as mean squares: the microphone, after cancelling, the speakers, and the echo the filter predicted. */
export interface BlockStats {
  readonly mic: number;
  readonly out: number;
  readonly ref: number;
  readonly echo: number;
  /** The filter has learnt the room (it has taken nearly all of the speakers away for a while). */
  readonly learned: boolean;
}

export interface EchoOptions {
  /** Echo tail covered, in blocks (20 = 320 ms: the speaker and microphone buffers plus the room). */
  readonly partitions?: number;
  /** The microphone is held back this long, so the reference is never late. */
  readonly delaySamples?: number;
  readonly step?: number;
}

// -------------------------------------------------------------------------------------------------- transform
const COS = new Float64Array(FFT / 2);
const SIN = new Float64Array(FFT / 2);
for (let i = 0; i < FFT / 2; i += 1) {
  COS[i] = Math.cos((2 * Math.PI * i) / FFT);
  SIN[i] = Math.sin((2 * Math.PI * i) / FFT);
}

function transform(re: Float64Array, im: Float64Array, inverse: boolean): void {
  for (let i = 1, j = 0; i < FFT; i += 1) {
    let bit = FFT >> 1;
    for (; (j & bit) !== 0; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i]!;
      re[i] = re[j]!;
      re[j] = tr;
      const ti = im[i]!;
      im[i] = im[j]!;
      im[j] = ti;
    }
  }
  for (let size = 2; size <= FFT; size <<= 1) {
    const half = size >> 1;
    const stride = FFT / size;
    for (let start = 0; start < FFT; start += size) {
      for (let k = 0; k < half; k += 1) {
        const wr = COS[k * stride]!;
        const wi = inverse ? SIN[k * stride]! : -SIN[k * stride]!;
        const a = start + k;
        const b = a + half;
        const xr = re[b]! * wr - im[b]! * wi;
        const xi = re[b]! * wi + im[b]! * wr;
        re[b] = re[a]! - xr;
        im[b] = im[a]! - xi;
        re[a] = re[a]! + xr;
        im[a] = im[a]! + xi;
      }
    }
  }
  if (inverse) {
    for (let i = 0; i < FFT; i += 1) {
      re[i] = re[i]! / FFT;
      im[i] = im[i]! / FFT;
    }
  }
}

const meanSquare = (a: ArrayLike<number>): number => {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += a[i]! * a[i]!;
  return a.length === 0 ? 0 : sum / a.length;
};

interface Spectrum {
  readonly re: Float64Array;
  readonly im: Float64Array;
}
const spectrum = (): Spectrum => ({ re: new Float64Array(FFT), im: new Float64Array(FFT) });

export class EchoCanceller {
  private readonly partitions: number;
  private readonly delay: number;
  private readonly step: number;
  private readonly x: Spectrum[];
  private readonly learning: Spectrum[];
  private readonly fixed: Spectrum[];
  private readonly power = new Float64Array(FFT);
  private head = 0;
  private constrainAt = 0;
  private readonly previousRef = new Float64Array(BLOCK);
  private held: number[] = [];
  private learnEnergy = 0;
  private fixedEnergy = 0;
  private micEnergy = 0;
  private better = 0;
  // the leftover filter
  private readonly window = new Float64Array(FFT);
  private readonly lastOut = new Float64Array(BLOCK);
  private readonly lastEcho = new Float64Array(BLOCK);
  private readonly overlap = new Float64Array(BLOCK);
  private readonly noise = new Float64Array(BINS).fill(Number.POSITIVE_INFINITY);
  private readonly gain = new Float64Array(BINS).fill(1);
  private blocks = 0;
  private cancelling = 0;

  constructor(options: EchoOptions = {}) {
    this.partitions = options.partitions ?? 20;
    this.delay = options.delaySamples ?? 1024;
    this.step = options.step ?? 0.6;
    this.x = Array.from({ length: this.partitions }, spectrum);
    this.learning = Array.from({ length: this.partitions }, spectrum);
    this.fixed = Array.from({ length: this.partitions }, spectrum);
    for (let i = 0; i < FFT; i += 1) this.window[i] = Math.sqrt(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FFT));
    this.held = new Array<number>(this.delay).fill(0);
  }

  /** The echo the given filter predicts for the newest block. */
  private predict(filter: readonly Spectrum[]): Float64Array {
    const sum = spectrum();
    for (let p = 0; p < this.partitions; p += 1) {
      const x = this.x[(this.head - p + this.partitions) % this.partitions]!;
      const w = filter[p]!;
      for (let k = 0; k < FFT; k += 1) {
        sum.re[k] = sum.re[k]! + w.re[k]! * x.re[k]! - w.im[k]! * x.im[k]!;
        sum.im[k] = sum.im[k]! + w.re[k]! * x.im[k]! + w.im[k]! * x.re[k]!;
      }
    }
    transform(sum.re, sum.im, true);
    return sum.re.slice(BLOCK);
  }

  /** One block of each (BLOCK samples). The answer is one block (and the microphone delay) behind what went in. */
  process(mic: Float32Array, ref: Float32Array): { readonly out: Float32Array; readonly stats: BlockStats } {
    for (let i = 0; i < BLOCK; i += 1) this.held.push(mic[i] ?? 0);
    const d = this.held.splice(0, BLOCK);

    // the newest reference spectrum, over the previous and this block
    this.head = (this.head + 1) % this.partitions;
    const slot = this.x[this.head]!;
    for (let k = 0; k < FFT; k += 1) this.power[k] = this.power[k]! - (slot.re[k]! * slot.re[k]! + slot.im[k]! * slot.im[k]!);
    for (let i = 0; i < BLOCK; i += 1) {
      slot.re[i] = this.previousRef[i]!;
      slot.re[BLOCK + i] = ref[i] ?? 0;
      this.previousRef[i] = ref[i] ?? 0;
    }
    slot.im.fill(0);
    transform(slot.re, slot.im, false);
    for (let k = 0; k < FFT; k += 1) this.power[k] = Math.max(0, this.power[k]! + slot.re[k]! * slot.re[k]! + slot.im[k]! * slot.im[k]!);

    const refEnergy = meanSquare(ref);
    const learned = this.predict(this.learning);
    const kept = this.predict(this.fixed);
    const errorLearning = new Float64Array(BLOCK);
    const out = new Float64Array(BLOCK);
    for (let i = 0; i < BLOCK; i += 1) {
      errorLearning[i] = d[i]! - learned[i]!;
      out[i] = d[i]! - kept[i]!;
    }

    // the learner learns only while something is playing
    let active = false;
    for (let p = 0; p < this.partitions && !active; p += 1) active = this.power[(p * 7 + 3) % BINS]! > REF_SILENT * FFT * 0.2;
    if (active) {
      const e = spectrum();
      for (let i = 0; i < BLOCK; i += 1) e.re[BLOCK + i] = errorLearning[i]!;
      transform(e.re, e.im, false);
      for (let p = 0; p < this.partitions; p += 1) {
        const x = this.x[(this.head - p + this.partitions) % this.partitions]!;
        const w = this.learning[p]!;
        for (let k = 0; k < FFT; k += 1) {
          const norm = this.step / (this.power[k]! + FFT * 1e-4);
          w.re[k] = w.re[k]! + norm * (x.re[k]! * e.re[k]! + x.im[k]! * e.im[k]!);
          w.im[k] = w.im[k]! + norm * (x.re[k]! * e.im[k]! - x.im[k]! * e.re[k]!);
        }
      }
      // (keeping each part to its own 256 samples: two parts a block is enough)
      for (let n = 0; n < 2; n += 1) {
        const w = this.learning[this.constrainAt]!;
        this.constrainAt = (this.constrainAt + 1) % this.partitions;
        transform(w.re, w.im, true);
        w.re.fill(0, BLOCK);
        w.im.fill(0);
        transform(w.re, w.im, false);
      }
    }

    // which copy is better
    const micEnergy = meanSquare(d);
    this.micEnergy = 0.8 * this.micEnergy + 0.2 * micEnergy;
    this.learnEnergy = 0.8 * this.learnEnergy + 0.2 * meanSquare(errorLearning);
    this.fixedEnergy = 0.8 * this.fixedEnergy + 0.2 * meanSquare(out);
    if (active && this.learnEnergy < 0.8 * this.fixedEnergy && this.learnEnergy < this.micEnergy) this.better += 1;
    else this.better = 0;
    if (this.better >= 3) {
      this.copy(this.learning, this.fixed);
      this.fixedEnergy = this.learnEnergy;
      this.better = 0;
    } else if (this.learnEnergy > 2 * this.fixedEnergy && this.learnEnergy > this.micEnergy) {
      this.copy(this.fixed, this.learning);
      this.learnEnergy = this.fixedEnergy;
    }

    const echoEnergy = meanSquare(kept);
    if (refEnergy > REF_SILENT && this.fixedEnergy < 0.06 * this.micEnergy) this.cancelling += 1;
    return { out: this.clean(out, kept), stats: { mic: micEnergy, out: meanSquare(out), ref: refEnergy, echo: echoEnergy, learned: this.cancelling >= 60 } };
  }

  private copy(from: readonly Spectrum[], to: readonly Spectrum[]): void {
    for (let p = 0; p < this.partitions; p += 1) {
      to[p]!.re.set(from[p]!.re);
      to[p]!.im.set(from[p]!.im);
    }
  }

  /** Turns down, pitch by pitch, what is left of the echo and any steady noise. */
  private clean(out: Float64Array, echo: Float64Array): Float32Array {
    const e = spectrum();
    const y = spectrum();
    for (let i = 0; i < BLOCK; i += 1) {
      e.re[i] = this.lastOut[i]! * this.window[i]!;
      e.re[BLOCK + i] = out[i]! * this.window[BLOCK + i]!;
      y.re[i] = this.lastEcho[i]! * this.window[i]!;
      y.re[BLOCK + i] = echo[i]! * this.window[BLOCK + i]!;
    }
    this.lastOut.set(out);
    this.lastEcho.set(echo);
    transform(e.re, e.im, false);
    transform(y.re, y.im, false);
    this.blocks += 1;
    for (let k = 0; k < BINS; k += 1) {
      const have = e.re[k]! * e.re[k]! + e.im[k]! * e.im[k]! + 1e-12;
      const predicted = y.re[k]! * y.re[k]! + y.im[k]! * y.im[k]!;
      // (the quietest this pitch has been lately is taken for the room's noise; it may creep up slowly)
      this.noise[k] = Math.min(have, this.noise[k]! * 1.01);
      const noise = this.blocks < 8 ? 0 : this.noise[k]!;
      const wanted = Math.max(predicted > 1e-7 ? 0.08 : 0.3, Math.min(1, 1 - (1.5 * predicted) / have - noise / have));
      this.gain[k] = 0.5 * this.gain[k]! + 0.5 * wanted;
      e.re[k] = e.re[k]! * this.gain[k]!;
      e.im[k] = e.im[k]! * this.gain[k]!;
      if (k > 0 && k < BLOCK) {
        e.re[FFT - k] = e.re[k]!;
        e.im[FFT - k] = -e.im[k]!;
      }
    }
    transform(e.re, e.im, true);
    const result = new Float32Array(BLOCK);
    for (let i = 0; i < BLOCK; i += 1) {
      result[i] = this.overlap[i]! + e.re[i]! * this.window[i]!;
      this.overlap[i] = e.re[BLOCK + i]! * this.window[BLOCK + i]!;
    }
    return result;
  }
}

/** How much two loudness curves rise and fall together, at the best delay of up to `maxLag` steps of the second behind the first. */
function followsAt(mic: readonly number[], ref: readonly number[], maxLag: number): number {
  let best = 0;
  for (let lag = 0; lag <= maxLag && lag < mic.length - 8; lag += 1) {
    const n = mic.length - lag;
    let ma = 0;
    let mb = 0;
    for (let i = 0; i < n; i += 1) {
      ma += mic[i + lag]!;
      mb += ref[i]!;
    }
    ma /= n;
    mb /= n;
    let ab = 0;
    let aa = 0;
    let bb = 0;
    for (let i = 0; i < n; i += 1) {
      const a = mic[i + lag]! - ma;
      const b = ref[i]! - mb;
      ab += a * b;
      aa += a * a;
      bb += b * b;
    }
    if (aa > 0 && bb > 0) best = Math.max(best, ab / Math.sqrt(aa * bb));
  }
  return best;
}

/**
 * Was a stretch of speech only what the speakers were playing? Yes when the speakers were on and cancelling took nearly all of it away, or
 * (before the filter has learnt the room) when the microphone's loudness simply follows the speakers'.
 */
export function onlyEcho(stats: readonly BlockStats[]): boolean {
  if (stats.length === 0) return false;
  const playing = stats.filter((s) => s.ref > REF_SILENT).length / stats.length;
  if (playing < 0.4) return false;
  let mic = 0;
  let left = 0;
  let echo = 0;
  for (const s of stats) {
    mic += s.mic;
    left += s.out;
    echo += s.echo;
  }
  if (mic <= 0) return false;
  // With the room learnt, a video alone leaves under 2% of its echo behind; a person talking leaves 5% or more even when the video is four times
  // louder than they are. (Better to hear a stray line than to throw away what the person said.)
  if (stats[stats.length - 1]?.learned === true && left < 0.04 * echo) return true;
  // Whatever the canceller has managed (nothing yet, or thrown off by a glitch on a busy PC): a microphone whose loudness rises and falls exactly
  // with the speakers' is hearing the speakers. Measured: a video alone 0.92 to 0.98; a person over it 0.93 at the very most (video four times
  // louder than them), usually far less.
  const loudness = (v: number): number => Math.sqrt(v);
  return followsAt(stats.map((s) => loudness(s.mic)), stats.map((s) => loudness(s.ref)), 30) > 0.935;
}
