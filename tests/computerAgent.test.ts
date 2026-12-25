import { describe, expect, it, vi } from 'vitest';
import { COMPUTER_PROMPT, ComputerAgent, readSteps } from '../src/main/agent/computer/computerAgent';
import type { ComputerDeps, ScreenShot } from '../src/main/agent/computer/computerAgent';
import { CannotWork, createEyes, NO_EYES } from '../src/main/agent/computer/eyes';
import type { AIChatMessage, AICompletion, AIProvider } from '../src/main/providers/ai/AIProvider';
import { toResponsesInput } from '../src/main/providers/ai/ChatGptPlanProvider';
import { toGeminiMessages } from '../src/main/providers/ai/GeminiAIProvider';
import { toOpenAIMessages } from '../src/main/providers/ai/OpenAICompatibleProvider';
import type { ToolResult } from '../src/main/tools/types';

const box = { left: 0, top: 0, width: 2000, height: 1000 };

const steps = (list: unknown[], say = 'Working'): AICompletion => ({ text: '', toolCalls: [{ id: 'c', name: 'computer', args: { say, steps: list } }] });
const words = (text: string): AICompletion => ({ text, toolCalls: [] });
const ok: ToolResult = { ok: true, summary: 'done' };

/** An agent whose AI answers from a script; every look gives a new picture unless `still`. */
function make(script: AICompletion[], over: Partial<ComputerDeps> & { still?: boolean; result?: (name: string, args: Record<string, unknown>) => ToolResult } = {}) {
  const asked: (readonly AIChatMessage[])[] = [];
  const ran: { name: string; args: Record<string, unknown> }[] = [];
  let looks = 0;
  const agent = new ComputerAgent({
    ask: async (messages) => {
      asked.push(messages);
      return script.shift() ?? words('done');
    },
    look: async (): Promise<ScreenShot> => ({ image: { mime: 'image/jpeg', base64: over.still === true ? 'same' : `shot${(looks += 1)}` }, box }),
    invoke: async (name, args) => {
      ran.push({ name, args });
      return over.result?.(name, args) ?? ok;
    },
    sleep: async () => undefined,
    ...over,
  });
  const said: string[] = [];
  const run = (text: string, signal?: AbortSignal) => agent.run({ text, report: (m) => said.push(m), ...(signal ? { signal } : {}) });
  return { agent, asked, ran, said, run };
}

const userText = (m: readonly AIChatMessage[]): string => m.find((x) => x.role === 'user')?.content ?? '';

describe('working the screen', () => {
  it('looks before every step, sends that picture, and turns the 0-1000 grid into real screen pixels', async () => {
    const t = make([steps([{ do: 'click', x: 500, y: 250, label: 'Search box' }], 'Clicking search'), steps([{ do: 'type', text: 'high court' }, { do: 'key', keys: 'enter' }]), words('I searched for it.')]);
    const out = await t.run('search high court');
    expect(out).toEqual({ ok: true, spoken: 'I searched for it.' });
    expect(t.ran).toEqual([
      { name: 'desktop_mouse', args: { action: 'click', x: 1000, y: 250, target: 'Search box' } },
      { name: 'desktop_keys', args: { text: 'high court' } },
      { name: 'desktop_keys', args: { keys: 'enter' } },
    ]);
    expect(t.asked.map((m) => m[1]?.images?.[0]?.base64)).toEqual(['shot1', 'shot2', 'shot3']);
    expect(t.asked[0]?.[0]?.content).toBe(COMPUTER_PROMPT);
    expect(userText(t.asked[2] ?? [])).toContain('typed "high court"');
    expect(t.said).toEqual(['Clicking search', 'Working']);
  });

  it('opens apps through the Start menu tool, and answers a plain question without touching the mouse', async () => {
    const open = make([steps([{ do: 'open', app: 'Chrome' }]), words('Chrome is open.')]);
    await open.run('open chrome');
    expect(open.ran).toEqual([{ name: 'open_application', args: { name: 'Chrome' } }]);
    const talk = make([words('It is Thursday.')]);
    expect(await talk.run('what day is it')).toEqual({ ok: true, spoken: 'It is Thursday.' });
    expect(talk.ran).toEqual([]);
  });

  it('stops the batch at a step that failed and tells the AI what failed', async () => {
    const t = make([steps([{ do: 'click', x: 1, y: 1 }, { do: 'type', text: 'x' }]), words('I could not.')], { result: () => ({ ok: false, summary: 'not allowed', error: "That is Eya's own window" }) });
    await t.run('do it');
    expect(t.ran).toHaveLength(1);
    expect(userText(t.asked[1] ?? [])).toContain("FAILED (That is Eya's own window)");
  });

  it('never takes "confirm" from the AI, and drops steps off the screen or without a place', async () => {
    expect(readSteps({ steps: [{ do: 'click', x: 1, y: 2, confirm: true, approved: true }, { do: 'format_disk' }, null] })).toEqual([{ do: 'click', x: 1, y: 2 }]);
    const t = make([steps([{ do: 'click', x: 4000, y: 2 }]), words('ok')]);
    await t.run('click');
    expect(t.ran).toEqual([]);
  });

  it('asks before a Send click, and after a yes looks again and allows that same thing once', async () => {
    const needsYes = (name: string, args: Record<string, unknown>): ToolResult =>
      name === 'desktop_mouse' && args['confirm'] !== true
        ? { ok: false, summary: 'needs confirmation', data: { status: 'permission_required', target: 'Send', reason: 'That would send it. Go ahead?' } }
        : ok;
    const t = make([steps([{ do: 'click', x: 100, y: 100, label: 'Send' }]), steps([{ do: 'click', x: 120, y: 130, label: 'Send' }]), steps([{ do: 'click', x: 120, y: 130, label: 'Send' }]), words('Sent.')], { result: needsYes });
    expect(await t.run('send the mail')).toEqual({ ok: true, spoken: 'That would send it. Go ahead?' });
    expect(t.agent.hasQuestion()).toBe(true);
    expect(t.ran).toHaveLength(1);

    const out = await t.run('yes');
    // the new place from the new look, approved once; a second Send asks again
    expect(t.ran[1]?.args).toMatchObject({ x: 240, y: 130 });
    expect(t.ran[2]?.args).toMatchObject({ x: 240, confirm: true });
    expect(t.ran.filter((r) => r.args['confirm'] === true)).toHaveLength(1);
    expect(out.spoken).toBe('That would send it. Go ahead?');
  });

  it('a no does nothing', async () => {
    const t = make([steps([{ do: 'click', x: 1, y: 1 }])], { result: () => ({ ok: false, summary: 'needs confirmation', data: { status: 'permission_required', target: 'Delete', reason: 'Delete it?' } }) });
    await t.run('delete');
    expect(await t.run('no')).toEqual({ ok: true, spoken: "Okay, I didn't do it." });
    expect(t.ran).toHaveLength(1);
    expect(t.agent.hasQuestion()).toBe(false);
  });

  it('asks before Enter in a message box, not in a search box', async () => {
    const chat = make([steps([{ do: 'key', keys: 'enter' }])], { focusedLabel: async () => 'Write a comment' });
    const out = await chat.run('write a comment about the photo');
    expect(out.spoken).toContain('sending or publishing');
    expect(chat.ran).toEqual([]);
    const search = make([steps([{ do: 'key', keys: 'enter' }]), words('ok')], { focusedLabel: async () => 'Search Google or type a URL' });
    await search.run('search');
    expect(search.ran).toHaveLength(1);
  });

  it('stops at once when the person presses Esc', async () => {
    const t = make([steps([{ do: 'click', x: 1, y: 1 }, { do: 'type', text: 'x' }])], { result: () => ({ ok: false, summary: 'you took over', data: { interrupted: true } }) });
    expect((await t.run('go')).spoken).toContain('You pressed Esc');
    expect(t.ran).toHaveLength(1);
  });

  it('looks again, without pressing, when another window came to the front while she was thinking', async () => {
    let front = 1;
    let asks = 0;
    const t = make([], {
      eyes: async () => ({ idleMs: 60_000, busy: false, front, grey: new Uint8Array(128 * 72) }),
      ask: async () => {
        asks += 1;
        if (asks === 1) front = 2; // (the person clicked into another window while she was thinking)
        return asks < 3 ? steps([{ do: 'click', x: 1, y: 1 }]) : words('Done.');
      },
    });
    expect((await t.run('go')).spoken).toBe('Done.');
    expect(t.ran).toHaveLength(1); // the first choice was not pressed; the one made from the new look was
  });

  it('does not repeat the same click for ever on a screen that does not change', async () => {
    const t = make(Array.from({ length: 12 }, () => steps([{ do: 'click', x: 5, y: 5 }], 'Closing it')), { still: true });
    const out = await t.run('close it');
    expect(out.ok).toBe(false);
    expect(out.spoken).toContain('nothing changed');
    expect(t.ran.length).toBeLessThanOrEqual(4);
    expect(userText(t.asked[3] ?? [])).toContain('do something different');
  });

  it('Stop ends it before the next step', async () => {
    const stop = new AbortController();
    const t = make([steps([{ do: 'click', x: 1, y: 1 }])], {
      result: () => {
        stop.abort();
        return ok;
      },
    });
    await expect(t.run('go', stop.signal)).rejects.toThrow();
    expect(t.ran).toHaveLength(1);
  });

  it('moves the bar out of the way of a click and puts it back', async () => {
    const back = vi.fn();
    const clearWay = vi.fn(() => back);
    const t = make([steps([{ do: 'click', x: 500, y: 0 }]), words('ok')], { clearWay });
    await t.run('click the tab');
    expect(clearWay).toHaveBeenCalledWith({ x: 1000, y: 0 });
    expect(back).toHaveBeenCalledOnce();
  });
});

describe('showing where something is', () => {
  const marker = () => ({ add: vi.fn(), clear: vi.fn() });
  const showing = (list: unknown[], answer?: string): AICompletion => ({ text: '', toolCalls: [{ id: 'c', name: 'computer', args: { say: 'Showing it', steps: list, ...(answer !== undefined ? { answer } : {}) } }] });

  it('rings the box it saw, moves the cursor there without clicking, and answers in one go', async () => {
    const m = marker();
    const t = make([showing([{ do: 'mark', x: 100, y: 200, to_x: 200, to_y: 260, label: 'Price' }], 'The price is 499.')], { marker: m });
    expect(await t.run('what is the price here')).toEqual({ ok: true, spoken: 'The price is 499.' });
    expect(t.asked).toHaveLength(1);
    expect(t.ran).toEqual([{ name: 'desktop_mouse', args: { action: 'move', x: 386, y: 252 } }]);
    expect(m.add).toHaveBeenCalledWith({ left: 200, top: 200, right: 400, bottom: 260 }, 'Price');
    expect(m.clear).toHaveBeenCalled();
  });

  it('uses the exact place of the words when the screen has them: nearest to where the AI saw them, not the paragraph around', async () => {
    const m = marker();
    const item = (name: string, left: number, top: number, width: number, height: number) => ({ type: 'Text', name, left, top, right: left + width, bottom: top + height, focused: false });
    const found = [item('Total 499 for all', 0, 100, 900, 200), item('Total', 210, 205, 60, 20), item('Total', 1500, 900, 60, 20)];
    const t = make([showing([{ do: 'mark', text: 'Total', x: 110, y: 210 }], 'Here.')], { marker: m, find: async () => found });
    await t.run('where is the total');
    expect(m.add).toHaveBeenCalledWith(found[1], 'Total');
  });

  it('marks several, says so when it cannot tell where one is, and takes the rings off before it clicks', async () => {
    const m = marker();
    const t = make([steps([{ do: 'mark', x: 100, y: 100 }, { do: 'mark', item: 9 }]), steps([{ do: 'click', x: 10, y: 10 }]), words('Done.')], { marker: m });
    expect(await t.run('show and click')).toEqual({ ok: true, spoken: 'Done.' });
    expect(m.add).toHaveBeenCalledTimes(1);
    expect(userText(t.asked[1] ?? [])).toContain('could not tell where it is');
    // (once for the new request, once before the click)
    expect(m.clear).toHaveBeenCalledTimes(2);
  });

  it('does not end on "answer" when something else was done too', async () => {
    const t = make([showing([{ do: 'mark', x: 1, y: 1 }, { do: 'click', x: 2, y: 2 }], 'Too early'), words('Really done.')], { marker: marker() });
    expect((await t.run('go')).spoken).toBe('Really done.');
  });
});

describe('the AI that looks', () => {
  const provider = (name: string, complete: AIProvider['complete']): AIProvider => ({ name, complete, isReady: () => true });

  it('uses the next one when the first fails, and says what to do when there is none', async () => {
    const eyes = createEyes(() => [provider('a', async () => Promise.reject(new Error('503'))), provider('b', async () => words('seen'))]);
    expect((await eyes([], [])).text).toBe('seen');
    await expect(createEyes(() => [])([], [])).rejects.toEqual(new CannotWork(NO_EYES));
  });

  it('every cloud provider sends the picture with the words', () => {
    const messages: AIChatMessage[] = [{ role: 'user', content: 'look', images: [{ mime: 'image/jpeg', base64: 'QUJD' }] }];
    expect(JSON.stringify(toResponsesInput(messages, new Map(), null).input)).toContain('{"type":"input_image","image_url":"data:image/jpeg;base64,QUJD"}');
    expect(JSON.stringify(toGeminiMessages(messages).contents)).toContain('{"inline_data":{"mime_type":"image/jpeg","data":"QUJD"}}');
    expect(JSON.stringify(toOpenAIMessages(messages))).toContain('"image_url":{"url":"data:image/jpeg;base64,QUJD"}');
    expect(toOpenAIMessages([{ role: 'user', content: 'plain' }])).toEqual([{ role: 'user', content: 'plain' }]);
  });
});

describe('asking the person, and hearing from them while she waits', () => {
  const ask = (question: string, options?: string[]): AICompletion => ({ text: '', toolCalls: [{ id: 'c', name: 'computer', args: { say: 'Asking', steps: [], question, ...(options ? { options } : {}) } }] });

  it('offers the choices, and the reply carries the same task on', async () => {
    const t = make([ask('Which one should I open?', ['March report', 'April report']), words('Opened the April report.')]);
    const out = await t.run('open the report');
    expect(out).toEqual({ ok: true, spoken: 'Which one should I open? (March report / April report)', choices: ['March report', 'April report'] });
    expect(t.agent.hasQuestion()).toBe(true);
    expect(t.agent.asksYesNo()).toBe(false);
    expect((await t.run('April report')).spoken).toBe('Opened the April report.');
    expect(userText(t.asked[1] ?? [])).toContain('The person asked: open the report');
    expect(userText(t.asked[1] ?? [])).toContain('the person replied "April report"');
  });

  it('keeps the task for a question asked in plain words, and not for "anything else?"', async () => {
    const t = make([words('Which browser do you want?'), words('Done. Anything else?')]);
    await t.run('open my mail');
    expect(t.agent.hasQuestion()).toBe(true);
    await t.run('Chrome');
    expect(userText(t.asked[1] ?? [])).toContain('the person replied "Chrome"');
    expect(t.agent.hasQuestion()).toBe(false);
  });

  it('allows nothing on a reply that is not a yes', async () => {
    const needsYes = (name: string, args: Record<string, unknown>): ToolResult =>
      name === 'desktop_mouse' && args['confirm'] !== true ? { ok: false, summary: 'needs confirmation', data: { status: 'permission_required', target: 'Send', reason: 'Send it?' } } : ok;
    const t = make([steps([{ do: 'click', x: 1, y: 1, label: 'Send' }]), steps([{ do: 'click', x: 1, y: 1, label: 'Send' }])], { result: needsYes });
    await t.run('send the mail');
    expect(t.agent.asksYesNo()).toBe(true);
    expect((await t.run('make it shorter first')).spoken).toBe('Send it?');
    expect(t.ran.filter((r) => r.args['confirm'] === true)).toHaveLength(0);
  });

  /** A screen that never changes and a person who has not touched anything. */
  const stillScreen = (): Partial<ComputerDeps> => {
    let now = 0;
    return { now: () => now, sleep: async (ms) => void (now += ms), eyes: async () => ({ grey: new Uint8Array(128 * 72), idleMs: 100_000, busy: false, front: 1 }) as never };
  };
  const waitFor = (what: string): AICompletion => ({ text: '', toolCalls: [{ id: 'c', name: 'computer', args: { say: 'Waiting', steps: [], wait_for_user: what } }] });

  it('can be typed to while she waits: the bar is given back, and the words go to the task in hand', async () => {
    const waiting: boolean[] = [];
    let told: { spoken: string } | null = null;
    const t = make([waitFor('Pick the date on the page.'), words('Booked for Friday.')], {
      ...stillScreen(),
      waiting: (on) => {
        waiting.push(on);
        if (on) setTimeout(() => void (told = t.agent.tell('make it Friday')), 0);
      },
      sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5))),
    });
    expect(t.agent.tell('hello')).toBeNull();
    const out = await t.run('book a ticket');
    expect(out.spoken).toBe('Booked for Friday.');
    expect(told).toEqual({ spoken: '' });
    expect(waiting).toEqual([true, false]);
    expect(userText(t.asked[1] ?? [])).toContain('the person typed to you: "make it Friday"');
  });

  it('does not take a password or a code typed to her', async () => {
    const stop = new AbortController();
    let told: { spoken: string } | null = null;
    const t = make([waitFor('Type your password on the page.')], {
      ...stillScreen(),
      waiting: (on) => {
        if (on)
          setTimeout(() => {
            told = t.agent.tell('Secret@123');
            stop.abort();
          }, 0);
      },
      sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5))),
    });
    await expect(t.run('sign me in', stop.signal)).rejects.toThrow();
    expect(told).toEqual({ spoken: 'Type that into the page itself, not to me.' });
    expect(t.asked).toHaveLength(1);
  });
});
