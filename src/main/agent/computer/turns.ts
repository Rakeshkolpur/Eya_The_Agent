/**
 * She has one mouse and one keyboard, but the person may speak or type while she works. Nothing is turned away: a question is answered at once, a
 * correction goes into the job in hand, "instead" swaps jobs, and another job waits its turn, in the order given.
 */
import type { Aside } from './aside';
import type { ComputerOutcome, ComputerRequest } from './computerAgent';

export interface TurnAgent {
  run(req: ComputerRequest): Promise<ComputerOutcome>;
  hasQuestion(): boolean;
  /** Something said that belongs to the job in hand. */
  add(text: string): void;
  /** Stops waiting for the reply to the last question, so that the next job is not taken for that reply. */
  setAside(): void;
  note(asked: string, answered: string): void;
}

export interface TurnsDeps {
  readonly agent: TurnAgent;
  readonly decide: (said: ComputerRequest, task: string) => Promise<Aside>;
  /** Around each job: the bar leaves the screen to her, and comes back after. */
  readonly around: (job: () => Promise<ComputerOutcome>) => Promise<ComputerOutcome>;
  /** The person's keyboard is in Eya's box. */
  readonly typing: () => boolean;
  /** Hands the keyboard back to the program she works in. */
  readonly release: () => Promise<void>;
  /** The jobs waiting, to be shown under the bar. */
  readonly waiting: (jobs: readonly string[]) => void;
  readonly sleep?: (ms: number) => Promise<void>;
}

interface Waiting {
  readonly text: string;
  dropped: boolean;
}

/** How long a waiting job lets the last one's question stand before going on without an answer. */
export const QUESTION_HOLD_MS = 2 * 60_000;
export const MOST_WAITING = 10;
const STEP_MS = 200;
const NOTHING: ComputerOutcome = { ok: true, spoken: '', quiet: true };

export class Turns {
  private current: { readonly task: string; readonly stop: AbortController } | null = null;
  private queue: Waiting[] = [];

  constructor(private readonly deps: TurnsDeps) {}

  busy(): boolean {
    return this.current !== null;
  }

  /** Stop: nothing that was waiting is started. */
  stop(): void {
    this.drop();
  }

  async run(req: ComputerRequest): Promise<ComputerOutcome> {
    // (an open question is answered at once, ahead of anything waiting for it)
    if (this.current === null && (this.queue.length === 0 || this.deps.agent.hasQuestion())) return this.start(req);
    // (they pressed Enter in the box: the keyboard goes back to the program she is working in)
    if (this.deps.typing()) await this.deps.release();
    const job = this.current;
    // (a job that has just been stopped is only finishing up: the new one follows it, with nothing to decide)
    if (job === null || job.stop.signal.aborted || job.task === '') return this.inTurn(req, false);
    const aside = await this.deps.decide(req, job.task).catch((): Aside => ({ do: 'next' }));
    if (req.signal?.aborted === true) return NOTHING;
    if (aside.do === 'answer') {
      this.deps.agent.note(req.text, aside.words);
      return { ok: true, spoken: aside.words };
    }
    if (aside.do === 'ignore') return NOTHING;
    // (the job may have ended while this was being decided: then it is simply the next one)
    const stillOn = this.current === job;
    if (aside.do === 'add' && stillOn) {
      this.deps.agent.add(req.text);
      return { ok: true, spoken: 'Okay.' };
    }
    if (aside.do === 'instead' && stillOn) {
      job.stop.abort();
      return this.inTurn(req, true);
    }
    return this.inTurn(req, false);
  }

  private async inTurn(req: ComputerRequest, first: boolean): Promise<ComputerOutcome> {
    if (this.queue.length >= MOST_WAITING) return { ok: false, spoken: 'That is a lot at once. Say that one again when I have done some of these.' };
    const mine: Waiting = { text: req.text, dropped: false };
    if (first) this.queue.unshift(mine);
    else this.queue.push(mine);
    this.show();
    const sleep = this.deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    let held = 0;
    try {
      for (;;) {
        if (mine.dropped || req.signal?.aborted === true) return NOTHING;
        if (this.queue[0] === mine && this.current === null && !this.deps.typing()) {
          if (first || !this.deps.agent.hasQuestion()) break;
          if (held >= QUESTION_HOLD_MS) break;
          held += STEP_MS;
        }
        await sleep(STEP_MS);
      }
    } finally {
      this.queue = this.queue.filter((w) => w !== mine);
      this.show();
    }
    if (this.deps.agent.hasQuestion()) this.deps.agent.setAside();
    return this.start(req);
  }

  private async start(req: ComputerRequest): Promise<ComputerOutcome> {
    const stop = new AbortController();
    const job = { task: req.text, stop };
    this.current = job;
    const signal = req.signal === undefined ? stop.signal : AbortSignal.any([req.signal, stop.signal]);
    try {
      const outcome = await this.deps.around(() => this.deps.agent.run({ ...req, signal }));
      // (they pressed Esc: that is "stop", so what was waiting does not start on top of them)
      if (outcome.takenOver !== true || this.queue.length === 0) return outcome;
      const left = this.drop();
      return { ...outcome, spoken: `${outcome.spoken} I have left out what was waiting: ${left.map((t) => `"${t}"`).join(', ')}.` };
    } catch (err) {
      // (dropped for another job: that is not a failure)
      if (stop.signal.aborted && req.signal?.aborted !== true) return NOTHING;
      throw err;
    } finally {
      if (this.current === job) this.current = null;
    }
  }

  private drop(): readonly string[] {
    const left = this.queue.map((w) => w.text);
    for (const w of this.queue) w.dropped = true;
    this.queue = [];
    this.show();
    return left;
  }

  private show(): void {
    this.deps.waiting(this.queue.map((w) => w.text));
  }
}
