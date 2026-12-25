import { describe, expect, it } from 'vitest';
import { asksThePerson, ComputerAgent, needlessQuestion } from '../src/main/agent/computer/computerAgent';
import type { ComputerDeps, ScreenShot } from '../src/main/agent/computer/computerAgent';
import { parseElements, shortList, snapTo } from '../src/main/agent/computer/elements';
import { quickPlan } from '../src/main/agent/computer/quick';
import { GRID_H, GRID_W, parseEyes, settle, waitForPerson } from '../src/main/agent/computer/screenWatch';
import type { Eyes } from '../src/main/agent/computer/screenWatch';
import type { AIChatMessage, AICompletion } from '../src/main/providers/ai/AIProvider';
import type { ToolResult } from '../src/main/tools/types';

/** A made-up screen: `paint` changes that many cells to a new shade. */
function screen() {
  let now = 0;
  const grey = new Uint8Array(GRID_W * GRID_H).fill(200);
  let lastInput = -100_000;
  let front = 1;
  const at: { t: number; run: () => void }[] = [];
  let painted = 0;
  const paint = (cells: number): void => {
    painted += 1;
    for (let i = 0; i < cells; i += 1) grey[(i + painted * 7) % grey.length] = (painted * 37) % 150;
  };
  const tick = (ms: number): void => {
    now += ms;
    for (const e of at.filter((x) => x.t <= now)) {
      at.splice(at.indexOf(e), 1);
      e.run();
    }
  };
  return {
    now: () => now,
    sleep: async (ms: number) => tick(ms),
    read: async (): Promise<Eyes> => ({ idleMs: now - lastInput, busy: false, front, grey: grey.slice() }),
    later: (t: number, run: () => void) => at.push({ t: now + t, run }),
    paint,
    touch: () => {
      lastInput = now;
    },
    newWindow: () => {
      front += 1;
    },
  };
}

describe('watching the screen', () => {
  it('reads the helper answer, and refuses a broken one', () => {
    const grey = Buffer.alloc(GRID_W * GRID_H, 7).toString('base64');
    expect(parseEyes(`1500 1 42\t${grey}`)).toMatchObject({ idleMs: 1500, busy: true, front: 42 });
    expect(parseEyes('1500 1 42\tAAAA')).toBeNull();
  });

  it('settles as soon as the screen has changed and stopped, not after a fixed time', async () => {
    const s = screen();
    const before = await s.read();
    s.later(300, () => s.paint(500));
    const out = await settle(s, { from: before, changeMs: 2000, quietMs: 150, maxMs: 6000 });
    expect(out.changed).toBe(true);
    expect(out.ms).toBeGreaterThanOrEqual(400);
    expect(out.ms).toBeLessThan(800);
  });

  it('says when nothing changed, after waiting for it only as long as asked', async () => {
    const s = screen();
    const out = await settle(s, { from: await s.read(), changeMs: 700, quietMs: 150, maxMs: 2500 });
    expect(out.changed).toBe(false);
    expect(out.ms).toBeGreaterThanOrEqual(700);
    expect(out.ms).toBeLessThan(900);
  });

  it('waits for the person: input, a changed screen, then a rest', async () => {
    const s = screen();
    for (const t of [2000, 2400, 2800]) s.later(t, () => (s.touch(), s.paint(8)));
    expect(await waitForPerson(s, { maxMs: 60_000 })).toBe(true);
    // (not while they were still typing: about 1.6 s after the last key)
    expect(s.now()).toBeGreaterThanOrEqual(2800 + 1600);
    expect(s.now()).toBeLessThan(2800 + 2400);
  });

  it('is not woken by a small thing moving on its own, and gives up in the end', async () => {
    const s = screen();
    for (let t = 500; t < 5000; t += 500) s.later(t, () => s.paint(6));
    expect(await waitForPerson(s, { maxMs: 8000 })).toBe(false);
  });
});

const box = { left: 0, top: 0, width: 2000, height: 1000 };
const words = (text: string): AICompletion => ({ text, toolCalls: [] });
const call = (args: Record<string, unknown>): AICompletion => ({ text: '', toolCalls: [{ id: 'c', name: 'computer', args }] });
const ok: ToolResult = { ok: true, summary: 'done' };

function agentOn(s: ReturnType<typeof screen>, script: AICompletion[], over: Partial<ComputerDeps> = {}) {
  const asked: (readonly AIChatMessage[])[] = [];
  const ran: { name: string; args: Record<string, unknown> }[] = [];
  const said: string[] = [];
  const spoken: string[] = [];
  const agent = new ComputerAgent({
    ask: async (messages) => {
      asked.push(messages);
      return script.shift() ?? words('done');
    },
    look: async (): Promise<ScreenShot> => ({ image: { mime: 'image/jpeg', base64: 'x' }, box }),
    invoke: async (name, args) => {
      ran.push({ name, args });
      s.later(100, () => s.paint(400));
      return ok;
    },
    eyes: s.read,
    sleep: s.sleep,
    now: s.now,
    ...over,
  });
  const run = (text: string, signal?: AbortSignal) => agent.run({ text, report: (m) => said.push(m), announce: (w) => spoken.push(w), ...(signal ? { signal } : {}) });
  return { agent, asked, ran, said, spoken, run };
}
const userText = (m: readonly AIChatMessage[] | undefined): string => m?.find((x) => x.role === 'user')?.content ?? '';

describe('carrying on after the person has done their part', () => {
  it('waits at a CAPTCHA, notices it was typed, and presses Search herself - no "continue" needed', async () => {
    const s = screen();
    const t = agentOn(s, [
      call({ say: 'Filling the form', steps: [{ do: 'click', x: 400, y: 500, label: 'Captcha box' }], wait_for_user: 'Type the CAPTCHA in the box.' }),
      call({ say: 'Searching', steps: [{ do: 'click', x: 600, y: 700, label: 'Search' }] }),
      words('There are 84 cases.'),
    ]);
    // (the person types a few seconds later)
    for (const at of [6000, 6300, 6600]) s.later(at, () => (s.touch(), s.paint(6)));
    const out = await t.run('how many cases for member code 12345');
    expect(out).toEqual({ ok: true, spoken: 'There are 84 cases.' });
    expect(t.spoken).toEqual(['Type the CAPTCHA in the box.']);
    expect(t.said).toContain('Your turn: Type the CAPTCHA in the box.');
    expect(t.ran.map((r) => r.args['target'])).toEqual(['Captcha box', 'Search']);
    expect(userText(t.asked[1])).toContain('waited for the person');
  });

  it('does the same when the AI only says it in words', async () => {
    const s = screen();
    const t = agentOn(s, [words('Please enter the CAPTCHA and click Search. I will then check the cases.'), words('Done.')]);
    s.later(3000, () => (s.touch(), s.paint(10)));
    expect(await t.run('check the cases')).toEqual({ ok: true, spoken: 'Done.' });
    expect(t.asked).toHaveLength(2);
  });

  it('never types into a CAPTCHA or password box, and never clicks "I am not a robot"', async () => {
    const s = screen();
    const t = agentOn(s, [call({ say: 'Typing', steps: [{ do: 'type', text: 'AB12' }] }), call({ say: 'Ticking', steps: [{ do: 'click', x: 1, y: 1, label: "I'm not a robot" }] }), words('I need you for that.')], {
      focusedLabel: async () => 'Enter Captcha',
    });
    await t.run('submit it');
    expect(t.ran).toEqual([]);
    expect(userText(t.asked[1])).toContain('NOT typed');
    expect(userText(t.asked[2])).toContain('NOT clicked');
  });

  it('answers its own needless question, but not one that sends, pays, chooses or downloads unasked', async () => {
    const s = screen();
    const t = agentOn(s, [call({ say: 'Filling', steps: [{ do: 'click', x: 1, y: 1 }] }), words('I found the form. Should I click Search?'), words('Searched.')]);
    expect((await t.run('search it')).spoken).toBe('Searched.');
    expect(userText(t.asked[2])).toContain('Do it now');
    expect(needlessQuestion('Should I open the next page?', 'find my case')).toBe(true);
    expect(needlessQuestion('Should I download it?', 'download the order')).toBe(true);
    expect(needlessQuestion('Should I download it?', 'find the order')).toBe(false);
    for (const q of ['Should I send it?', 'Do you want me to pay now?', 'Shall I submit the form?', 'Should I click Delete?', 'Which one should I open, the first or the second?', 'Should I choose the 2 pm slot?']) expect(needlessQuestion(q, 'x')).toBe(false);
    // (nothing done yet: it is an answer to a question, left as it is)
    const chat = agentOn(screen(), [words('It is a video page. Want me to open the comments?')]);
    expect((await chat.run('what is on my screen')).spoken).toContain('Want me to');
    const how = agentOn(screen(), [words('To reset it you need to enter your email and click Forgot password.')]);
    expect((await how.run('how do i reset my password')).ok).toBe(true);
    expect(how.asked).toHaveLength(1);
    expect(quickPlan('search 12345', () => null)).toBeNull();
    expect(quickPlan('search cats on youtube', () => null)?.steps[0]?.text).toContain('youtube.com/results');
    expect(asksThePerson('Please enter the CAPTCHA and click Search.')).toBe(true);
    expect(asksThePerson('You are already signed in; here are your 84 cases.')).toBe(false);
  });

  it('picks a stopped task up again with "continue"', async () => {
    const s = screen();
    const stop = new AbortController();
    const t = agentOn(s, [call({ say: 'Opening', steps: [{ do: 'open', app: 'Chrome' }] }), call({ say: 'x', steps: [{ do: 'key', keys: 'esc' }] }), words('Finished.')], {
      invoke: async () => {
        stop.abort();
        return ok;
      },
    });
    await expect(t.run('download the form from the court site', stop.signal)).rejects.toThrow();
    await t.run('continue');
    expect(userText(t.asked.at(-1))).toContain('The person asked: download the form from the court site');
    expect(userText(t.asked.at(-1))).toContain('asked you to carry on');
  });

  it('does a one-way request at once, without any AI', async () => {
    const s = screen();
    const t = agentOn(s, [], { quick: (text) => quickPlan(text, (q) => (/notepad/i.test(q) ? 'Notepad' : null)) });
    expect(await t.run('open notepad')).toEqual({ ok: true, spoken: 'Notepad is open.' });
    expect(t.ran).toEqual([{ name: 'open_application', args: { name: 'Notepad' } }]);
    expect(t.asked).toHaveLength(0);
    expect(quickPlan('open youtube', () => null)?.steps).toEqual([{ do: 'goto', text: 'https://www.youtube.com/' }]);
    expect(quickPlan('open youtube and play a song', () => null)).toBeNull();
    expect(quickPlan('open my latest file', () => null)).toBeNull();
  });

  it('notes a click that changed nothing, and stops after many of them', async () => {
    const s = screen();
    const script = Array.from({ length: 8 }, (_, i) => call({ say: 'Clicking', steps: [{ do: 'click', x: 100 + i * 10, y: 100 }] }));
    const t = agentOn(s, script, { invoke: async () => ok });
    const out = await t.run('click the thing');
    expect(out.ok).toBe(false);
    expect(out.spoken).toContain('changed nothing');
    expect(userText(t.asked[1])).toContain('nothing on the screen changed');
    expect(t.asked.length).toBeLessThanOrEqual(6);
  });

  it('tries once more when the AI does not answer', async () => {
    const s = screen();
    let tries = 0;
    const t = agentOn(s, [], {
      ask: async () => {
        tries += 1;
        if (tries === 1) throw new Error('socket hang up');
        return words('Here.');
      },
    });
    expect((await t.run('what is this')).spoken).toBe('Here.');
    expect(tries).toBe(2);
  });
});

describe('the things in the front window', () => {
  const reply = ['100\t42\tchrome\tHigh Court', 'Edit\tMember code\t100 200 300 240\t1', 'Button\tSearch\t320 200 420 240\t0', 'Hyperlink\tOff the screen\t2100 10 2200 30\t0'].join('\n');

  it('lists them by number, and a click by number lands in the middle of the thing', async () => {
    const list = parseElements(reply);
    expect(list?.process).toBe('chrome');
    expect(shortList(list!, box).map((e) => e.name)).toEqual(['Member code', 'Search']);
    const s = screen();
    const t = agentOn(s, [call({ say: 'x', steps: [{ do: 'click', item: 2 }] }), words('ok')], { elements: async () => list });
    await t.run('search');
    expect(userText(t.asked[0])).toContain('[2] button "Search" (185,220)');
    expect(t.ran[0]).toEqual({ name: 'desktop_mouse', args: { action: 'click', x: 370, y: 220, target: 'Search' } });
  });

  it('pulls a near miss onto the thing that carries those words', () => {
    const items = shortList(parseElements(reply)!, box);
    expect(snapTo(items, { x: 430, y: 250 }, 'Search button')?.name).toBe('Search');
    expect(snapTo(items, { x: 900, y: 900 }, 'Search button')).toBeNull();
    expect(snapTo(items, { x: 430, y: 250 }, undefined)).toBeNull();
  });

  it('goes to an address with the browser in front, opening it first when it is not', async () => {
    const s = screen();
    const t = agentOn(s, [call({ say: 'Going', steps: [{ do: 'goto', text: 'nshc.gov.in' }] }), words('There.')], {
      elements: async () => ({ process: 'notepad', title: 'x', items: [] }),
    });
    await t.run('go to the court');
    expect(t.ran.map((r) => r.args)).toEqual([{ name: 'Google Chrome' }, { keys: 'ctrl+l' }, { text: 'nshc.gov.in' }, { keys: 'enter' }]);
  });
});
