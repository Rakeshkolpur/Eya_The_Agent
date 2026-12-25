import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ChatGptPlanProvider } from '../src/main/providers/ai/ChatGptPlanProvider';
import { createScreenBrain } from '../src/main/providers/ai/screenBrain';
// @ts-expect-error a plain .mjs test helper
import { startFakeOpenAi, textAnswer } from './helpers/fakeOpenAi.mjs';

let fake: any;
beforeEach(async () => {
  fake = await startFakeOpenAi({ access: 'access-test' });
});
afterEach(() => fake.close());

const provider = (extra: { firstWordMs?: number; idleMs?: number; stalledMs?: number; model?: string | null } = {}) =>
  new ChatGptPlanProvider({
    apiBase: `${fake.base}/v1`,
    model: () => (extra.model === undefined ? 'gpt-test-large' : extra.model),
    token: async () => 'access-test',
    ...(extra.firstWordMs !== undefined ? { firstWordMs: extra.firstWordMs } : {}),
    ...(extra.idleMs !== undefined ? { idleMs: extra.idleMs } : {}),
    ...(extra.stalledMs !== undefined ? { stalledMs: extra.stalledMs } : {}),
  });
const ask = [{ role: 'user' as const, content: 'hi' }];

describe('a ChatGPT request that gets no sign of life', () => {
  it('is sent once more, and the second answer is used', async () => {
    fake.state.answer = (_body: unknown, n: number) => (n === 0 ? 'silent' : textAnswer('here now'));
    const started = Date.now();
    const r = await provider({ stalledMs: 150, firstWordMs: 5_000 }).complete(ask, []);
    expect(r.text).toBe('here now');
    expect(fake.state.responses).toHaveLength(2);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('is given up on after the second try, not sent for ever', async () => {
    fake.state.answer = () => 'silent';
    await expect(provider({ stalledMs: 100, firstWordMs: 300 }).complete(ask, [])).rejects.toThrow('did not answer in time');
    expect(fake.state.responses).toHaveLength(2);
  });

  it('is not sent twice when the usual wait is already shorter', async () => {
    fake.state.answer = () => 'silent';
    await expect(provider({ firstWordMs: 120 }).complete(ask, [])).rejects.toThrow('did not answer in time');
    expect(fake.state.responses).toHaveLength(1);
  });
});

describe('reading a picture with the ChatGPT plan', () => {
  it('sends the picture and the question, stored nowhere, and returns the words', async () => {
    fake.state.answer = () => textAnswer('a Notepad window');
    const answer = await provider().analyzeFile('QUJD', 'image/jpeg', 'What is on the screen?');
    expect(answer).toBe('a Notepad window');
    const body = fake.state.responses[0];
    expect(body).toMatchObject({ model: 'gpt-test-large', store: false, stream: true });
    expect(body.input[0].content).toEqual([
      { type: 'input_text', text: 'What is on the screen?' },
      { type: 'input_image', image_url: 'data:image/jpeg;base64,QUJD' },
    ]);
    expect(body.tools).toBeUndefined();
  });

  it('sends nothing for a file that is not a picture', async () => {
    await expect(provider().analyzeFile('QUJD', 'application/pdf', 'What is this?')).rejects.toThrow('cannot read application/pdf');
    expect(fake.state.responses).toHaveLength(0);
  });
});

describe('who reads the screen', () => {
  const reader = (answer: string | Error, seen: string[], name: string) => ({
    hasKey: () => true,
    analyzeFile: async () => {
      seen.push(name);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  });
  const look = (first: 'plan' | 'gemini', plan: string | Error | null, gemini: string | Error | null, seen: string[]) =>
    createScreenBrain(
      {
        plan: () => (plan === null ? null : reader(plan, seen, 'chatgpt')),
        gemini: gemini === null ? { hasKey: () => false, analyzeFile: async () => 'never' } : reader(gemini, seen, 'gemini'),
      },
      first,
    ).analyzeFile('QUJD', 'image/jpeg', 'q');

  it('asks ChatGPT first and leaves Gemini alone when it answers', async () => {
    const seen: string[] = [];
    expect(await look('plan', 'from the plan', 'from gemini', seen)).toBe('from the plan');
    expect(seen).toEqual(['chatgpt']);
  });

  it('asks Gemini first for where a thing is', async () => {
    const seen: string[] = [];
    expect(await look('gemini', 'from the plan', 'from gemini', seen)).toBe('from gemini');
    expect(seen).toEqual(['gemini']);
  });

  it('asks the other when the first fails or says nothing', async () => {
    const seen: string[] = [];
    expect(await look('plan', new Error('limit'), 'from gemini', seen)).toBe('from gemini');
    expect(await look('plan', '  ', 'from gemini', seen)).toBe('from gemini');
    expect(await look('gemini', 'from the plan', new Error('503'), seen)).toBe('from the plan');
  });

  it('uses whichever is set up, and says so when neither is', async () => {
    const seen: string[] = [];
    expect(await look('plan', null, 'from gemini', seen)).toBe('from gemini');
    expect(await look('gemini', 'from the plan', null, seen)).toBe('from the plan');
    await expect(look('plan', null, null, seen)).rejects.toThrow('No AI that can see the screen');
  });

  it('reports the failure when both fail', async () => {
    await expect(look('plan', new Error('limit'), new Error('busy'), [])).rejects.toThrow('busy');
  });
});
