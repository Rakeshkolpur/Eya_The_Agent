import { contentTokens, isTypoOf, looksSensitive, normalizeUtterance } from './normalize';
import type { NewStep } from './types';

/**
 * Routines with blanks. A routine saved from "search flipkart for wireless headphones" can be saved as "search flipkart for {item}":
 * the words said in the blank are typed into the same field (or put in the same search address) each time it runs, so the strong
 * AI is needed once, and "search flipkart for shoes" afterwards is done with no AI at all.
 *
 * In what the user says (the wording that runs a routine) a blank is written {item}. In a step it is {{blank:item}}, or
 * {{blank:item:url}} inside a web address, where the words are made safe for an address.
 *
 * What a blank can never be: part of a web address before its "?" (never which SITE is opened), an application, a button to click,
 * a check, or anything that looks like a password, a code or a card number. A phrase may only have a blank if enough of the
 * phrase is fixed to tell it apart from everything else the user says (see MIN_FIXED_WORDS).
 */

export const MAX_BLANKS = 3;
export const MAX_BLANK_WORDS = 8;
export const MAX_BLANK_CHARS = 120;
/** A phrase needs this many words that mean something besides its blanks, or "go to {x}" would run on almost any request. */
export const MIN_FIXED_WORDS = 2;

const NAME = '[a-z][a-z0-9_]{0,23}';
const phraseBlank = (): RegExp => new RegExp(`\\{(${NAME})\\}`, 'gi');
const stepBlank = (): RegExp => new RegExp(`\\{\\{\\s*blank:(${NAME})(?::(url))?\\s*\\}\\}`, 'gi');
const ARTICLES = new Set(['the', 'a', 'an']);

const unique = (names: readonly string[]): string[] => [...new Set(names)];

export const isPhrasePattern = (text: string): boolean => phraseBlank().test(text);
export const blankNamesInPhrase = (text: string): string[] => unique([...text.matchAll(phraseBlank())].map((m) => (m[1] as string).toLowerCase()));
export const blankNamesInStepText = (text: string): string[] => unique([...text.matchAll(stepBlank())].map((m) => (m[1] as string).toLowerCase()));

export function blankNamesInSteps(steps: ReadonlyArray<Pick<NewStep, 'target' | 'value' | 'verifyText'>>): string[] {
  return unique(steps.flatMap((s) => [...blankNamesInStepText(s.target), ...blankNamesInStepText(s.value), ...blankNamesInStepText(s.verifyText)]));
}

/** A step's text as a person reads it: {{blank:item}} shows as [item]. */
export const showBlanks = (text: string): string => text.replace(stepBlank(), (_m, name: string) => `[${name.toLowerCase()}]`);

/** A wording as it is spoken back: {item} becomes "something". */
export const speakPattern = (text: string): string => text.replace(phraseBlank(), 'something');

// ------------------------------------------------------------------------------------------------ the plain form of a wording

/**
 * The plain form of a wording that may hold blanks: the same reduction as for any wording (lower case, no politeness, no articles),
 * with each {name} kept as it is. This is what is stored and compared, so two wordings that differ only in politeness are one.
 */
export function triggerNorm(text: string): string {
  const names: string[] = [];
  const swapped = text.replace(phraseBlank(), (_m, name: string) => {
    names.push(name.toLowerCase());
    return ` qzb${names.length - 1}x `;
  });
  const norm = normalizeUtterance(swapped);
  return names.length === 0 ? norm : norm.replace(/\bqzb(\d+)x\b/g, (_m, i: string) => `{${names[Number(i)] as string}}`);
}

export type Segment = { readonly kind: 'lit'; readonly tokens: readonly string[] } | { readonly kind: 'blank'; readonly name: string };

export interface Pattern {
  readonly norm: string;
  readonly segments: readonly Segment[];
  readonly names: readonly string[];
  /** How many fixed words the wording has: the more, the more exactly it says what is meant. */
  readonly fixedWords: number;
}

/** Why a wording cannot be used as one with blanks, in words for the person; null when it is fine. */
export function patternProblem(text: string): string | null {
  const names = blankNamesInPhrase(text);
  if (names.length === 0) return null;
  const all = [...text.matchAll(phraseBlank())].length;
  if (names.length !== all) return 'Each blank in a phrase needs its own name.';
  if (names.length > MAX_BLANKS) return `A phrase can have at most ${MAX_BLANKS} blanks.`;
  const tokens = triggerNorm(text).split(' ').filter((w) => w !== '');
  for (let i = 1; i < tokens.length; i += 1) {
    if (/^\{.+\}$/.test(tokens[i] as string) && /^\{.+\}$/.test(tokens[i - 1] as string)) return 'Two blanks cannot sit next to each other: put a word between them.';
  }
  const fixed = contentTokens(tokens.filter((w) => !/^\{.+\}$/.test(w)).join(' ')).length;
  if (fixed < MIN_FIXED_WORDS) return `A phrase with a blank needs at least ${MIN_FIXED_WORDS} fixed words besides the blank, or it would run on almost anything you say.`;
  return null;
}

export function compilePattern(text: string): Pattern | null {
  if (!isPhrasePattern(text) || patternProblem(text) !== null) return null;
  const norm = triggerNorm(text);
  const segments: Segment[] = [];
  let run: string[] = [];
  for (const token of norm.split(' ').filter((w) => w !== '')) {
    const blank = /^\{(.+)\}$/.exec(token);
    if (blank === null) {
      run.push(token);
      continue;
    }
    if (run.length > 0) segments.push({ kind: 'lit', tokens: run });
    run = [];
    segments.push({ kind: 'blank', name: blank[1] as string });
  }
  if (run.length > 0) segments.push({ kind: 'lit', tokens: run });
  const names = segments.flatMap((s) => (s.kind === 'blank' ? [s.name] : []));
  const fixedWords = contentTokens(segments.flatMap((s) => (s.kind === 'lit' ? [...s.tokens] : [])).join(' ')).length;
  return { norm, segments, names, fixedWords };
}

// ------------------------------------------------------------------------------------------------ what was said, word by word

export interface Aligned {
  /** The whitespace-separated pieces of what was said, as typed. */
  readonly chunks: readonly string[];
  /** The words that count (after politeness and articles are dropped), each pointing to the piece it came from. */
  readonly tokens: ReadonlyArray<{ readonly plain: string; readonly chunk: number }>;
}

function plainParts(chunk: string): string[] {
  return chunk
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/(\p{L})'(\p{L})/gu, '$1$2')
    .replace(/[^\p{L}\p{M}\p{N}\s]+/gu, ' ')
    .split(' ')
    .filter((w) => w !== '');
}

/**
 * Lines up what was said with its plain form (the one every comparison uses), so that a blank can be filled with the words as the
 * person typed them: "Men's Shoes", not "mens shoes". Null when the two cannot be lined up (then nothing is matched).
 */
export function alignTokens(text: string): Aligned | null {
  const chunks = text.normalize('NFKC').trim().split(/\s+/).filter((c) => c !== '');
  const all: Array<{ plain: string; chunk: number }> = [];
  chunks.forEach((c, i) => {
    for (const plain of plainParts(c)) all.push({ plain, chunk: i });
  });
  const want = normalizeUtterance(text).split(' ').filter((w) => w !== '');
  if (want.length === 0) return null;
  const tokens: Array<{ plain: string; chunk: number }> = [];
  let j = 0;
  for (const t of all) {
    if (j < want.length && t.plain === want[j]) {
      tokens.push(t);
      j += 1;
    }
  }
  return j === want.length ? { chunks, tokens } : null;
}

function spanText(a: Aligned, from: number, to: number): string {
  const first = (a.tokens[from] as { chunk: number }).chunk;
  const last = (a.tokens[to - 1] as { chunk: number }).chunk;
  return a.chunks
    .slice(first, last + 1)
    .join(' ')
    .replace(/^[\s"“'(]+|[\s"”'),.!?;:]+$/g, '')
    .trim();
}

/** The words for a blank, made safe: one line, a sensible length, nothing that looks like a secret. Null when they cannot be used. */
export function cleanBlankValue(value: string): string | null {
  const v = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\{\{|\}\}/g, '').replace(/\s+/g, ' ').trim();
  if (v === '' || v.length > MAX_BLANK_CHARS || looksSensitive(v)) return null;
  return v;
}

// ------------------------------------------------------------------------------------------------ recognising a wording with blanks

export interface PatternMatch {
  readonly values: Readonly<Record<string, string>>;
  /** True when every fixed word was exactly as saved (none only close, like a slip of the fingers). */
  readonly exact: boolean;
  readonly fixedWords: number;
}

/** Does what was said fit this wording? If so, what was said in each blank. */
export function matchPattern(pattern: Pattern, said: Aligned): PatternMatch | null {
  const T = said.tokens;
  const segs = pattern.segments;

  const word = (want: string, got: string): 0 | 1 | null => (want === got ? 0 : isTypoOf(want, got) ? 1 : null);

  const go = (si: number, ti: number): { spans: Array<[number, number]>; slips: number } | null => {
    if (si === segs.length) return ti === T.length ? { spans: [], slips: 0 } : null;
    const seg = segs[si] as Segment;
    if (seg.kind === 'lit') {
      if (ti + seg.tokens.length > T.length) return null;
      let slips = 0;
      for (let k = 0; k < seg.tokens.length; k += 1) {
        const r = word(seg.tokens[k] as string, (T[ti + k] as { plain: string }).plain);
        if (r === null) return null;
        slips += r;
      }
      const rest = go(si + 1, ti + seg.tokens.length);
      return rest === null ? null : { spans: rest.spans, slips: rest.slips + slips };
    }
    const most = Math.min(T.length, ti + MAX_BLANK_WORDS);
    for (let end = ti + 1; end <= most; end += 1) {
      const rest = go(si + 1, end);
      if (rest !== null) return { spans: [[ti, end], ...rest.spans], slips: rest.slips };
    }
    return null;
  };

  const found = go(0, 0);
  if (found === null) return null;
  const values: Record<string, string> = {};
  let n = 0;
  for (const seg of segs) {
    if (seg.kind !== 'blank') continue;
    const span = found.spans[n] as [number, number];
    n += 1;
    const v = cleanBlankValue(spanText(said, span[0], span[1]));
    if (v === null) return null;
    values[seg.name] = v;
  }
  return { values, exact: found.slips === 0, fixedWords: pattern.fixedWords };
}

// ------------------------------------------------------------------------------------------------ finding the blanks in something that just worked

export interface BlankInfo {
  readonly name: string;
  /** What was said in it this time. */
  readonly example: string;
}

export interface Generalized {
  readonly steps: NewStep[];
  /** The wording with its blanks: "search flipkart for {item}". */
  readonly pattern: string;
  readonly blanks: readonly BlankInfo[];
}

const NAME_STOP = new Set(['for', 'your', 'the', 'enter', 'type', 'here', 'what', 'are', 'you', 'looking', 'to', 'in', 'on', 'of', 'a', 'an', 'and']);

/** A short name for a blank, from the field's label or the address's parameter. */
function nameFrom(hint: string, taken: ReadonlySet<string>): string {
  const lowered = hint.toLowerCase();
  let base: string;
  if (/search|query|keyword|find|^q$|^s$|^k$|^text$/.test(lowered.trim())) base = 'item';
  else {
    const words = plainParts(hint).filter((w) => !NAME_STOP.has(w) && /^[a-z0-9]+$/.test(w));
    base = words.slice(-2).join('_');
  }
  base = base.replace(/[^a-z0-9_]/g, '').slice(0, 20);
  if (base === '') base = 'text';
  if (!/^[a-z]/.test(base)) base = `x${base}`;
  let name = base;
  for (let n = 2; taken.has(name); n += 1) name = `${base}_${n}`;
  return name;
}

/** The words of a value, as they would appear in a request (no punctuation, no articles). */
function plainWords(value: string): string[] {
  return value
    .normalize('NFKC')
    .trim()
    .split(/\s+/)
    .flatMap(plainParts)
    .filter((w) => !ARTICLES.has(w));
}

function findSpan(haystack: readonly string[], needle: readonly string[]): number {
  if (needle.length === 0 || needle.length > MAX_BLANK_WORDS) return -1;
  if (needle.length === 1 && (needle[0] as string).length < 3) return -1;
  for (let i = 0; i + needle.length <= haystack.length; i += 1) {
    if (needle.every((w, k) => haystack[i + k] === w)) return i;
  }
  return -1;
}

const safeDecode = (s: string): string => {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return s;
  }
};

/** The address with one query value swapped for a placeholder (kept as written everywhere else), or null if that value is not there. */
function replaceQueryValue(url: string, key: string, decoded: string, placeholder: string): string | null {
  const q = url.indexOf('?');
  if (q < 0) return null;
  const hash = url.indexOf('#', q);
  const parts = url.slice(q + 1, hash < 0 ? undefined : hash).split('&');
  let done = false;
  const next = parts.map((p) => {
    const eq = p.indexOf('=');
    if (done || eq < 0 || safeDecode(p.slice(0, eq)) !== key || safeDecode(p.slice(eq + 1)) !== decoded) return p;
    done = true;
    return `${p.slice(0, eq + 1)}${placeholder}`;
  });
  return done ? `${url.slice(0, q + 1)}${next.join('&')}${hash < 0 ? '' : url.slice(hash)}` : null;
}

interface Spot {
  readonly index: number;
  readonly kind: 'value' | 'query';
  readonly hint: string;
  readonly words: readonly string[];
  readonly key?: string;
  readonly decoded?: string;
}

/**
 * Looks for the words the user said inside what the steps typed (a search box, a field) or put in a search address, and turns them
 * into blanks. The request becomes a wording with the same blanks. `known` are blanks already named (a saved routine being run again
 * keeps its own names). Null when nothing in the steps came from the request, or when too little of the request would stay fixed.
 */
export function generalize(request: string, steps: readonly NewStep[], known: Readonly<Record<string, string>> = {}): Generalized | null {
  const said = alignTokens(request);
  if (said === null || said.tokens.length < MIN_FIXED_WORDS + 1) return null;
  const plain = said.tokens.map((t) => t.plain);

  const spots: Spot[] = [];
  steps.forEach((s, index) => {
    if ((s.action === 'type_text' || s.action === 'select_option') && !s.value.includes('{{')) {
      spots.push({ index, kind: 'value', hint: s.target, words: plainWords(s.value) });
    }
    if (s.action === 'open_url' && !s.target.includes('{{')) {
      let u: URL | null = null;
      try {
        u = new URL(s.target);
      } catch {
        u = null;
      }
      if (u !== null) for (const [key, decoded] of u.searchParams) spots.push({ index, kind: 'query', hint: key, words: plainWords(decoded), key, decoded });
    }
  });

  const claims: Array<{ start: number; end: number; name: string }> = [];
  const taken = new Set<string>(Object.keys(known));
  const claim = (words: readonly string[], hint: string, forced?: string): string | null => {
    const start = findSpan(plain, words);
    if (start < 0) return null;
    const end = start + words.length;
    const same = claims.find((c) => c.start === start && c.end === end);
    if (same !== undefined) return same.name;
    if (claims.some((c) => start < c.end && end > c.start) || claims.length >= MAX_BLANKS) return null;
    const name = forced ?? nameFrom(hint, taken);
    taken.add(name);
    claims.push({ start, end, name });
    return name;
  };
  for (const [name, value] of Object.entries(known)) claim(plainWords(value), name, name);

  const out = steps.map((s) => ({ ...s }));
  const used = new Set<string>();
  for (const spot of spots) {
    const name = claim(spot.words, spot.hint);
    if (name === null) continue;
    const step = out[spot.index] as NewStep;
    if (spot.kind === 'value') out[spot.index] = { ...step, value: `{{blank:${name}}}` };
    else {
      const swapped = replaceQueryValue(step.target, spot.key as string, spot.decoded as string, `{{blank:${name}:url}}`);
      if (swapped === null) continue;
      out[spot.index] = { ...step, target: swapped };
    }
    used.add(name);
  }
  if (used.size === 0) return null;

  const live = claims.filter((c) => used.has(c.name)).sort((a, b) => a.start - b.start);
  const words: string[] = [];
  for (let i = 0; i < plain.length; ) {
    const c = live.find((x) => x.start === i);
    if (c !== undefined) {
      words.push(`{${c.name}}`);
      i = c.end;
    } else {
      words.push(plain[i] as string);
      i += 1;
    }
  }
  const pattern = words.join(' ');
  if (patternProblem(pattern) !== null) return null;
  const blanks = live.map((c): BlankInfo => ({ name: c.name, example: spanText(said, c.start, c.end) }));
  return { steps: out, pattern, blanks };
}

// ------------------------------------------------------------------------------------------------ keeping routines honest

/**
 * Whether a routine's wordings and steps fit together, in words for the person; null when they do. Blanks may only be filled
 * where nothing dangerous can change, and a routine with blanks must be asked for in a way that supplies every one of them
 * (or it would run with a hole in it).
 */
export function blankProblem(triggers: readonly string[], steps: readonly NewStep[]): string | null {
  for (const [i, s] of steps.entries()) {
    const where = `Step ${i + 1}`;
    if (blankNamesInStepText(s.verifyText).length > 0) return `${where}: a check cannot have a blank in it.`;
    if (blankNamesInStepText(s.target).length > 0) {
      if (s.action !== 'open_url') return `${where}: a blank can only go in the text typed into a field, or in a search address.`;
      const q = s.target.indexOf('?');
      if (q < 0 || blankNamesInStepText(s.target.slice(0, q)).length > 0) return `${where}: a blank can only go after the "?" of a web address, never in which site is opened.`;
    }
    if (blankNamesInStepText(s.value).length > 0 && s.action !== 'type_text' && s.action !== 'select_option') {
      return `${where}: a blank can only go in the text typed into a field, or in a search address.`;
    }
  }
  const inSteps = blankNamesInSteps(steps);
  if (inSteps.length > MAX_BLANKS) return `A routine can have at most ${MAX_BLANKS} blanks.`;
  for (const t of triggers) {
    const problem = patternProblem(t);
    if (problem !== null) return problem;
    const names = blankNamesInPhrase(t);
    for (const n of inSteps) if (!names.includes(n)) return `The phrase "${t}" must contain {${n}}, because the steps use it.`;
    for (const n of names) if (!inSteps.includes(n)) return `{${n}} in "${t}" is not used by any step.`;
  }
  return null;
}

/** "item=shoes; city=Pune" (as a model writes it) into values by name. */
export function parseValues(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of text.split(/[;\n]+/)) {
    const m = /^\s*\{?([a-z][a-z0-9_]{0,23})\}?\s*[=:]\s*(.+?)\s*$/i.exec(part);
    if (m !== null) out[(m[1] as string).toLowerCase()] = m[2] as string;
  }
  return out;
}
