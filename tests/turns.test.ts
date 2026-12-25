import { describe, expect, it } from 'vitest';
import { asideMessages, readAside } from '../src/main/agent/computer/aside';
import type { Aside } from '../src/main/agent/computer/aside';
import { MOST_WAITING, Turns } from '../src/main/agent/computer/turns';
import type { ComputerOutcome, ComputerRequest } from '../src/main/agent/computer/computerAgent';
import type { AICompletion } from '../src/main/providers/ai/AIProvider';

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const req = (text: string, signal?: AbortSignal, source: 'voice' | 'text' = 'text'): ComputerRequest => ({ text, source, report: () => undefined, ...(signal ? { signal } : {}) });

/** Jobs that end only when the test says so. */
function make(decide: (text: string) => Aside = () => ({ do: 'next' })) {
  const open = new Map<string, (outcome: ComputerOutcome) => void>();
  const started: string[] = [];
  const added: string[] = [];
  const shown: (readonly string[])[] = [];
  let question = false;
  let typing = false;
  let released = 0;
  let setAside = 0;
  const turns = new Turns({
    agent: {
      run: (r) =>
        new Promise<ComputerOutcome>((resolve, reject) => {
          started.push(r.text);
          open.set(r.text, resolve);
          r.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        }),
      hasQuestion: () => question,
      add: (text) => added.push(text),
      setAside: () => {
        setAside += 1;
        question = false;
      },
      note: () => undefined,
    },
    decide: async (r) => decide(r.text),
    around: (job) => job(),
    typing: () => typing,
    release: async () => {
      released += 1;
      typing = false;
    },
    waiting: (jobs) => shown.push(jobs),
    sleep: tick,
  });
  const end = async (text: string, outcome: ComputerOutcome = { ok: true, spoken: `did ${text}` }): Promise<void> => {
    open.get(text)?.(outcome);
    for (let i = 0; i < 6; i += 1) await tick();
  };
  return { turns, started, added, shown, end, ask: (on: boolean) => (question = on), type: (on: boolean) => (typing = on), released: () => released, setAside: () => setAside };
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) await tick();
};

describe('something said while she works', () => {
  it('waits its turn, however many there are, and they run in the order given', async () => {
    const t = make();
    const a = t.turns.run(req('convert the pdf'));
    const b = t.turns.run(req('open youtube'));
    const c = t.turns.run(req('open notepad'));
    await settle();
    expect(t.started).toEqual(['convert the pdf']);
    expect(t.shown.at(-1)).toEqual(['open youtube', 'open notepad']);
    expect(t.turns.busy()).toBe(true);
    await t.end('convert the pdf');
    expect(await a).toEqual({ ok: true, spoken: 'did convert the pdf' });
    expect(t.started).toEqual(['convert the pdf', 'open youtube']);
    await t.end('open youtube');
    await t.end('open notepad');
    expect((await b).spoken).toBe('did open youtube');
    expect((await c).spoken).toBe('did open notepad');
    expect(t.shown.at(-1)).toEqual([]);
    expect(t.turns.busy()).toBe(false);
  });

  it('answers a question at once, puts a correction into the job, and ignores a stray word', async () => {
    const t = make((text) => (text.startsWith('what') ? { do: 'answer', words: 'It is the bill.' } : text === 'uh' ? { do: 'ignore' } : { do: 'add' }));
    void t.turns.run(req('convert the pdf'));
    expect(await t.turns.run(req('what file is that'))).toEqual({ ok: true, spoken: 'It is the bill.' });
    expect(await t.turns.run(req('the one in downloads'))).toEqual({ ok: true, spoken: 'Okay.' });
    expect(await t.turns.run(req('uh', undefined, 'voice'))).toEqual({ ok: true, spoken: '', quiet: true });
    expect(t.added).toEqual(['the one in downloads']);
    expect(t.started).toEqual(['convert the pdf']);
  });

  it('drops the job in hand for "instead", ahead of what was already waiting', async () => {
    const t = make((text) => (text.startsWith('no') ? { do: 'instead' } : { do: 'next' }));
    const a = t.turns.run(req('convert the pdf'));
    void t.turns.run(req('open notepad'));
    await settle();
    void t.turns.run(req('no, open chrome instead'));
    expect(await a).toEqual({ ok: true, spoken: '', quiet: true });
    await settle();
    expect(t.started).toEqual(['convert the pdf', 'no, open chrome instead']);
  });

  it('starts nothing that was waiting after Stop', async () => {
    const t = make();
    const stop = new AbortController();
    const a = t.turns.run(req('convert the pdf', stop.signal));
    const b = t.turns.run(req('open youtube', stop.signal));
    await settle();
    stop.abort();
    t.turns.stop();
    await expect(a).rejects.toThrow();
    expect(await b).toEqual({ ok: true, spoken: '', quiet: true });
    expect(t.started).toEqual(['convert the pdf']);
    expect(t.turns.busy()).toBe(false);
  });

  it('treats the mouse being taken like Stop, and says what was left out', async () => {
    const t = make();
    const a = t.turns.run(req('convert the pdf'));
    const b = t.turns.run(req('open youtube'));
    await settle();
    await t.end('convert the pdf', { ok: false, spoken: 'You took the mouse, so I stopped.', takenOver: true });
    expect((await a).spoken).toBe('You took the mouse, so I stopped. I have left out what was waiting: "open youtube".');
    expect(await b).toEqual({ ok: true, spoken: '', quiet: true });
    expect(t.started).toEqual(['convert the pdf']);
  });

  it('lets the answer to a question go first, and does not start the next job over it', async () => {
    const t = make();
    void t.turns.run(req('book a ticket'));
    void t.turns.run(req('open youtube'));
    await settle();
    t.ask(true);
    await t.end('book a ticket', { ok: true, spoken: 'Which date?' });
    expect(t.started).toEqual(['book a ticket']);
    void t.turns.run(req('tomorrow'));
    await settle();
    expect(t.started).toEqual(['book a ticket', 'tomorrow']);
    t.ask(false);
    await t.end('tomorrow');
    expect(t.started).toEqual(['book a ticket', 'tomorrow', 'open youtube']);
  });

  it('gives the keyboard back after they press Enter, and does not start the next job while they type', async () => {
    const t = make();
    void t.turns.run(req('convert the pdf'));
    t.type(true);
    void t.turns.run(req('open youtube'));
    await settle();
    expect(t.released()).toBe(1);
    t.type(true);
    await t.end('convert the pdf');
    expect(t.started).toEqual(['convert the pdf']);
    t.type(false);
    await settle();
    expect(t.started).toEqual(['convert the pdf', 'open youtube']);
  });

  it('keeps a limit', async () => {
    const t = make();
    void t.turns.run(req('first'));
    for (let i = 0; i < MOST_WAITING; i += 1) void t.turns.run(req(`job ${i}`));
    await settle();
    expect((await t.turns.run(req('one more'))).spoken).toContain('Say that one again');
  });
});

describe('what the AI said to do with it', () => {
  const words = (text: string): AICompletion => ({ text, toolCalls: [] });
  const chose = (what: string): AICompletion => ({ text: '', toolCalls: [{ id: 'c', name: 'while_working', args: { do: what } }] });

  it('reads an answer, a choice, or waits when unsure', () => {
    expect(readAside(words('It is 4 pm.'), 'text')).toEqual({ do: 'answer', words: 'It is 4 pm.' });
    expect(readAside(chose('instead'), 'voice')).toEqual({ do: 'instead' });
    expect(readAside(chose('delete everything'), 'text')).toEqual({ do: 'next' });
    expect(readAside(words(''), 'text')).toEqual({ do: 'next' });
  });

  it('never throws away something typed', () => {
    expect(readAside(chose('ignore'), 'voice')).toEqual({ do: 'ignore' });
    expect(readAside(chose('ignore'), 'text')).toEqual({ do: 'next' });
  });

  it('tells the AI the job in hand and what was said', () => {
    const [, user] = asideMessages('make it 50 kb', 'compress the pdf', null);
    expect(user?.content).toBe('The job in hand: compress the pdf\nThe person now says: make it 50 kb');
    expect(user?.images).toBeUndefined();
  });
});
