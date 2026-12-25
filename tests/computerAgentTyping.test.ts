import { describe, expect, it } from 'vitest';
import { ComputerAgent } from '../src/main/agent/computer/computerAgent';
import type { ComputerDeps, ScreenShot } from '../src/main/agent/computer/computerAgent';
import type { AIChatMessage, AICompletion } from '../src/main/providers/ai/AIProvider';
import type { ToolResult } from '../src/main/tools/types';

const steps = (list: unknown[]): AICompletion => ({ text: '', toolCalls: [{ id: 'c', name: 'computer', args: { say: 'Working', steps: list } }] });
const words = (text: string): AICompletion => ({ text, toolCalls: [] });
const click = { do: 'click', x: 100, y: 100 };

function make(script: AICompletion[], over: Partial<ComputerDeps> & { result?: (name: string) => ToolResult; onAsk?: (n: number) => void } = {}) {
  const asked: (readonly AIChatMessage[])[] = [];
  const ran: string[] = [];
  const said: string[] = [];
  let looks = 0;
  const agent = new ComputerAgent({
    ask: async (messages) => {
      asked.push(messages);
      over.onAsk?.(asked.length);
      return script.shift() ?? words('All done.');
    },
    look: async (): Promise<ScreenShot> => ({ image: { mime: 'image/jpeg', base64: `shot${(looks += 1)}` }, box: { left: 0, top: 0, width: 2000, height: 1000 } }),
    invoke: async (name) => {
      ran.push(name);
      return over.result?.(name) ?? { ok: true, summary: 'done' };
    },
    sleep: async () => undefined,
    ...over,
  });
  const run = () => agent.run({ text: 'convert it', report: (m) => said.push(m) });
  const userText = (turn: number): string => asked[turn]?.find((m) => m.role === 'user')?.content ?? '';
  return { agent, ran, said, run, userText, asked };
}

const interrupted: ToolResult = { ok: false, summary: 'you took over', data: { interrupted: true } };

describe('the person types while she works', () => {
  it('does nothing with the mouse or keyboard until they have finished, then gives the keyboard back', async () => {
    let looks = 3;
    let released = 0;
    const t = make([steps([click])], { typing: () => looks-- > 0, release: async () => void (released += 1) });
    await t.run();
    expect(t.said).toContain('Waiting while you type…');
    expect(released).toBe(1);
    expect(t.ran).toEqual(['desktop_mouse']);
  });

  it('thinks again instead of acting when they began to type while she was thinking', async () => {
    let typing = false;
    const t = make([steps([click]), words('All done.')], {
      typing: () => typing,
      release: async () => undefined,
      onAsk: (n) => {
        typing = n === 1;
        if (n === 1) setTimeout(() => (typing = false), 0);
      },
      sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 2))),
    });
    await t.run();
    expect(t.ran).toEqual([]);
    expect(t.asked).toHaveLength(2);
  });

  it('takes what they add into the job in hand, also just before she would have finished', async () => {
    const t = make([words('Saved as PDF.'), words('Saved in Downloads.')], { onAsk: (n) => void (n === 1 && t.agent.add('put it in Downloads')) });
    const out = await t.run();
    expect(out.spoken).toBe('Saved in Downloads.');
    expect(t.userText(1)).toContain('the person said: "put it in Downloads"');
  });
});

describe('Esc', () => {
  it('stops her (moving the mouse does not: the helper shares the pointer)', async () => {
    const t = make([steps([click])], { result: () => interrupted, typing: () => false });
    const out = await t.run();
    expect(out).toMatchObject({ ok: false, takenOver: true });
    expect(out.spoken).toContain('You pressed Esc');
  });
});

describe('the question is left when something else is next', () => {
  it('is not taken as the reply to it', async () => {
    const asked = make([{ text: 'Which file?', toolCalls: [] }, words('Opened.')]);
    expect((await asked.run()).spoken).toBe('Which file?');
    expect(asked.agent.hasQuestion()).toBe(true);
    asked.agent.setAside();
    expect(asked.agent.hasQuestion()).toBe(false);
  });
});
