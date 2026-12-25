/**
 * What is in the black box under the bar: something to read, and at most one more with a question about it. Each leaves when the person closes it,
 * when a newer one takes its place, or by itself after 90 seconds.
 */

import { NOTE_STAYS_MS, choicesFor } from '@shared/barRules';

export type NoteKind = 'info' | 'done' | 'error' | 'ask' | 'turn';

export interface Note {
  readonly id: number;
  readonly kind: NoteKind;
  readonly text: string;
  /** The buttons under it. */
  readonly choices: readonly string[];
}

const waits = (kind: NoteKind): boolean => kind === 'ask' || kind === 'turn';

export class NoteBoard {
  private notes: Note[] = [];
  private nextId = 1;
  private readonly clocks = new Map<number, ReturnType<typeof setTimeout>>();

  /** `left` is told when a note has gone by itself. */
  constructor(private readonly left: () => void = () => undefined) {}

  list(): readonly Note[] {
    return this.notes;
  }

  add(kind: NoteKind, raw: string, offered?: readonly string[]): void {
    const text = raw.trim().slice(0, 4000);
    if (text === '') return;
    const same = this.notes.find((n) => n.text === text && n.kind === kind);
    this.remove((n) => waits(n.kind) === waits(kind));
    const note: Note = { id: same?.id ?? this.nextId++, kind, text, choices: kind === 'turn' ? [] : choicesFor(text, offered) };
    this.notes.push(note);
    const clock = setTimeout(() => {
      this.close(note.id);
      this.left();
    }, NOTE_STAYS_MS);
    clock.unref?.();
    this.clocks.set(note.id, clock);
  }

  get(id: number): Note | undefined {
    return this.notes.find((n) => n.id === id);
  }

  close(id: number): void {
    this.remove((n) => n.id === id);
  }

  drop(...kinds: readonly NoteKind[]): void {
    this.remove((n) => kinds.includes(n.kind));
  }

  private remove(which: (note: Note) => boolean): void {
    for (const note of this.notes.filter(which)) {
      clearTimeout(this.clocks.get(note.id));
      this.clocks.delete(note.id);
    }
    this.notes = this.notes.filter((n) => !which(n));
  }
}
