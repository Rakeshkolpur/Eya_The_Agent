import { describe, expect, it, vi } from 'vitest';
import { NoteBoard } from '../src/main/notes/NoteBoard';
import { isReading } from '../src/shared/barRules';

describe('the box under the bar', () => {
  it('closes what she said by itself after 90 seconds, not before, and counts again for a newer one', () => {
    vi.useFakeTimers();
    try {
      let left = 0;
      const b = new NoteBoard(() => (left += 1));
      b.add('done', 'The first summary.');
      vi.advanceTimersByTime(60_000);
      b.add('done', 'The second summary.');
      vi.advanceTimersByTime(89_000);
      expect(b.list().map((n) => n.text)).toEqual(['The second summary.']);
      vi.advanceTimersByTime(1_000);
      expect(b.list()).toHaveLength(0);
      expect(left).toBe(1);
      b.add('done', 'A third.');
      b.close(b.list()[0]!.id);
      vi.advanceTimersByTime(200_000);
      expect(left).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps what she said until it is closed, and a newer answer takes its place', () => {
    const b = new NoteBoard();
    b.add('done', 'The file has been downloaded.');
    b.add('done', 'Here is the total.');
    expect(b.list().map((n) => n.text)).toEqual(['Here is the total.']);
    b.close(b.list()[0]!.id);
    expect(b.list()).toHaveLength(0);
    b.add('info', '   ');
    expect(b.list()).toHaveLength(0);
  });

  it('shows what waits on the person beside the last answer, one of each', () => {
    const b = new NoteBoard();
    b.add('done', 'Done.');
    b.add('ask', 'Buy it?');
    expect(b.list().map((n) => n.kind)).toEqual(['done', 'ask']);
    b.add('turn', 'Type the code.');
    expect(b.list().map((n) => n.kind)).toEqual(['done', 'turn']);
    b.drop('turn');
    expect(b.list().map((n) => n.kind)).toEqual(['done']);
  });

  it('gives a question the buttons that answer it', () => {
    const b = new NoteBoard();
    const choices = (text: string, offered?: readonly string[]): readonly string[] => {
      b.add('ask', text, offered);
      return b.list().at(-1)!.choices;
    };
    expect(choices('Which size do you want?', ['Small', 'Large'])).toEqual(['Small', 'Large']);
    expect(choices('That would send it. Shall I go ahead?')).toEqual(['Yes', 'No']);
    expect(choices('Which file do you mean?')).toEqual([]);
    expect(choices('Do you want me to delete it normally, or permanently delete it?')).toEqual([]);
    b.add('turn', 'Sign in, please.');
    expect(b.list().at(-1)!.choices).toEqual([]);
    b.add('done', 'I stopped there. Say continue to go on.');
    expect(b.list().at(-1)!.choices).toEqual(['Continue']);
    expect(choices('Shall I place the order now? Say yes and I will; no and I will stop.')).toEqual(['Yes', 'No']);
  });
});

describe('where an answer shows', () => {
  const long = 'x'.repeat(201);

  it('puts something to read in the black box', () => {
    expect(isReading('summarize this page', 'This page is your electricity bill for April, and it was paid on the fourth.')).toBe(true);
    expect(isReading('explain the delivery charge', 'It is what the company adds for bringing the cylinder to your home.')).toBe(true);
    expect(isReading('tell me about this page', 'Your April bill is paid, and nothing else is due until the first week of May.')).toBe(true);
    expect(isReading('open the report', long)).toBe(true);
    expect(isReading('what is on the list', 'Milk\nBread')).toBe(true);
  });

  it('keeps short results, questions and failures in the small popup', () => {
    expect(isReading('close chrome', 'Chrome is closed.')).toBe(false);
    expect(isReading('open YouTube Studio', 'YouTube Studio is open in Chrome.')).toBe(false);
    expect(isReading('send the message', 'Shall I send it to them?')).toBe(false);
    expect(isReading('open notepad', 'I could not open it, because Windows did not find a program of that name.')).toBe(false);
    expect(isReading('note: buy milk', 'Noted.')).toBe(false);
  });
});
