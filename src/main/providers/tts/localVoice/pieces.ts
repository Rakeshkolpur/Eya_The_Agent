// Her own voice is made on this PC, a little slower than it is spoken. So a reply is made in short pieces: she starts on the first while the
// next is being made. Pieces are cut where a person would breathe, and kept about the same size so the pauses between them stay short.

const LONGEST = 70;
const SHORTEST = 18;
/** Where a long clause can be cut without sounding odd: just before one of these. */
const JOINING = /\s(?=(?:and|but|so|because|which|that|then|when|while|with|for|or|if|to)\s)/g;

function cutLong(part: string): string[] {
  const out: string[] = [];
  let rest = part;
  while (rest.length > LONGEST) {
    const head = rest.slice(0, LONGEST);
    const joins = [...head.matchAll(JOINING)].map((m) => m.index).filter((i) => i >= SHORTEST);
    const at = joins.at(-1) ?? head.lastIndexOf(' ');
    if (at <= 0) break; // one enormous word: left whole
    // (the comma keeps her voice going on, instead of ending a sentence in the middle of one)
    out.push(`${rest.slice(0, at)},`);
    rest = rest.slice(at + 1);
  }
  out.push(rest);
  return out;
}

export function speechPieces(text: string): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean === '') return [];
  const out: string[] = [];
  let held = '';
  for (const part of clean.split(/(?<=[.!?;:,])\s+/).flatMap(cutLong)) {
    held = held === '' ? part : `${held} ${part}`;
    if (held.length < SHORTEST) continue; // "Okay," and "Rs." go with what follows
    out.push(held);
    held = '';
  }
  if (held !== '') {
    const last = out.pop();
    out.push(last === undefined ? held : `${last} ${held}`);
  }
  return out;
}

/** 16-bit sound without the long silence the model leaves at both ends; a short breath is kept after a piece. */
export function trimSilence(samples: Float32Array, rate: number, tailMs: number): Int16Array {
  const quiet = 0.008;
  let from = 0;
  let to = samples.length;
  while (from < to && Math.abs(samples[from] ?? 0) < quiet) from += 1;
  while (to > from && Math.abs(samples[to - 1] ?? 0) < quiet) to -= 1;
  from = Math.max(0, from - Math.round(rate * 0.02));
  to = Math.min(samples.length, to + Math.round((rate * tailMs) / 1000));
  const out = new Int16Array(to - from);
  for (let i = from; i < to; i += 1) out[i - from] = Math.round(Math.max(-1, Math.min(1, samples[i] ?? 0)) * 32767);
  return out;
}

/** How long to breathe after a piece: longer at the end of a sentence. */
export function breathAfter(piece: string): number {
  return /[.!?]$/.test(piece) ? 260 : 110;
}
