import { alignTokens, compilePattern, isPhrasePattern, matchPattern } from './blanks';
import type { Pattern } from './blanks';
import { contentTokens, distinguishingTokens, editDistance, isTypoOf, normalizeUtterance } from './normalize';
import type { SkillStore } from './SkillStore';
import type { Skill } from './types';

export interface SkillMatch {
  readonly skill: Skill;
  /** The saved wording that matched. */
  readonly trigger: string;
  /** 1 for an exact match; below 1 for a close one. */
  readonly score: number;
  readonly via: 'exact' | 'fuzzy' | 'pattern';
  /** For a routine with blanks: what was said in each one (already checked and made safe). */
  readonly values?: Readonly<Record<string, string>>;
  /** Sure enough to run without asking a model (exact, or a very close wording). */
  readonly strong: boolean;
}

/** A close wording must be at least this similar to run on its own... */
export const STRONG_FUZZY = 0.9;
/** ...and this similar to be worth mentioning to the model as a possibility. */
export const HINT_FUZZY = 0.72;
/** The best close match must beat the next-best (a different routine) by this much, or it is not clear which was meant. */
const MARGIN = 0.06;

interface Entry {
  readonly skillId: number;
  readonly text: string;
  readonly norm: string;
  readonly tokens: readonly string[];
  readonly content: readonly string[];
  readonly distinct: string;
}

function similarity(a: Entry, norm: string, tokens: readonly string[], content: readonly string[]): number {
  const longest = Math.max(a.norm.length, norm.length);
  if (longest === 0) return 0;
  const limit = Math.ceil(longest * 0.3);
  const chars = 1 - Math.min(editDistance(a.norm, norm, limit), limit + 1) / longest;
  // Words: how much of each side the other covers, allowing a slip of the fingers ("cuase" for "cause") but not a different word.
  const mine = new Set(a.content);
  const theirs = new Set(content);
  let shared = 0;
  for (const w of mine) {
    if (theirs.has(w) || [...theirs].some((t) => isTypoOf(w, t))) shared += 1;
  }
  const union = mine.size + theirs.size - shared;
  const words = union === 0 ? 0 : shared / union;
  void tokens;
  return Math.max(0, 0.5 * chars + 0.5 * words);
}

/**
 * Finds which saved routine, if any, a command means — locally, with no model. An exact match on the plain form of the wording is a
 * single lookup in a table already in memory. A close wording is accepted only when it is very close AND clearly the best AND doesn't
 * differ in a date, day or number from what was saved (so "tomorrow's" never matches a routine saved as "today's").
 *
 * The lookup table is built from SQLite and rebuilt whenever the routines change, so a match never costs a database query.
 */
export class SkillMatcher {
  private exact = new Map<string, Entry>();
  private entries: Entry[] = [];
  private patterns: Array<{ readonly skillId: number; readonly text: string; readonly pattern: Pattern }> = [];
  private skills = new Map<number, Skill>();
  private loaded = false;
  private readonly off: () => void;

  constructor(private readonly store: SkillStore) {
    this.off = store.onChange(() => {
      this.loaded = false;
    });
  }

  dispose(): void {
    this.off();
  }

  /** (Re)builds the in-memory lookup from the database. */
  refresh(): void {
    const entries: Entry[] = [];
    const patterns: Array<{ skillId: number; text: string; pattern: Pattern }> = [];
    for (const t of this.store.enabledTriggers()) {
      if (isPhrasePattern(t.text)) {
        const pattern = compilePattern(t.text);
        if (pattern !== null) patterns.push({ skillId: t.skillId, text: t.text, pattern });
        continue; // a wording with blanks is never compared as plain words
      }
      const tokens = t.norm.split(' ').filter((w) => w !== '');
      entries.push({ skillId: t.skillId, text: t.text, norm: t.norm, tokens, content: contentTokens(t.norm), distinct: distinguishingTokens(t.norm).join(' ') });
    }
    this.entries = entries;
    this.patterns = patterns;
    this.exact = new Map(entries.map((e) => [e.norm, e]));
    this.skills = new Map(this.store.list().filter((s) => s.enabled).map((s) => [s.id, s]));
    this.loaded = true;
  }

  match(utterance: string): SkillMatch | null {
    if (!this.loaded) this.refresh();
    const norm = normalizeUtterance(utterance);
    if (norm === '' || (this.entries.length === 0 && this.patterns.length === 0)) return null;

    const hit = this.exact.get(norm);
    if (hit !== undefined) {
      const skill = this.skills.get(hit.skillId);
      if (skill !== undefined) return { skill, trigger: hit.text, score: 1, via: 'exact', strong: true };
    }

    const viaPattern = this.matchPatterns(utterance);
    if (viaPattern !== undefined) return viaPattern;

    const tokens = norm.split(' ');
    const content = contentTokens(norm);
    if (content.length === 0) return null;
    const distinct = distinguishingTokens(norm).join(' ');

    const best = new Map<number, { entry: Entry; score: number }>();
    for (const e of this.entries) {
      if (e.distinct !== distinct) continue; // a different date, day or number is a different request
      const score = similarity(e, norm, tokens, content);
      const have = best.get(e.skillId);
      if (have === undefined || score > have.score) best.set(e.skillId, { entry: e, score });
    }
    const ranked = [...best.values()].sort((a, b) => b.score - a.score);
    const top = ranked[0];
    if (top === undefined || top.score < HINT_FUZZY) return null;
    const second = ranked[1];
    const clear = second === undefined || top.score - second.score >= MARGIN;
    const skill = this.skills.get(top.entry.skillId);
    if (skill === undefined || !clear) return null;
    return { skill, trigger: top.entry.text, score: top.score, via: 'fuzzy', strong: top.score >= STRONG_FUZZY };
  }

  /**
   * A wording with blanks ("search flipkart for {item}"): the fixed words must all be there, in order, and what is left over goes in
   * the blanks. The one with the most fixed words wins; two routines equally good for the same words means it is not clear which was
   * meant, so none runs. A fixed word that is only a slip of the fingers still matches, but is not sure enough to run alone.
   * Returns undefined when no such wording fits (the plain matching goes on).
   */
  private matchPatterns(utterance: string): SkillMatch | undefined {
    if (this.patterns.length === 0) return undefined;
    const said = alignTokens(utterance);
    if (said === null) return undefined;
    const hits: Array<{ skill: Skill; text: string; values: Readonly<Record<string, string>>; exact: boolean; fixed: number }> = [];
    for (const p of this.patterns) {
      const skill = this.skills.get(p.skillId);
      if (skill === undefined) continue;
      const m = matchPattern(p.pattern, said);
      if (m !== null) hits.push({ skill, text: p.text, values: m.values, exact: m.exact, fixed: m.fixedWords });
    }
    if (hits.length === 0) return undefined;
    hits.sort((a, b) => b.fixed - a.fixed || Number(b.exact) - Number(a.exact));
    const top = hits[0] as (typeof hits)[number];
    const rival = hits.find((h) => h.skill.id !== top.skill.id && h.fixed === top.fixed && h.exact === top.exact);
    if (rival !== undefined) return undefined;
    return { skill: top.skill, trigger: top.text, score: top.exact ? 1 : 0.8, via: 'pattern', strong: top.exact, values: top.values };
  }
}
