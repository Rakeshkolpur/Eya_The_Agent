import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ChatGptPlanProvider, PlanSignInError, toResponsesInput } from '../src/main/providers/ai/ChatGptPlanProvider';
import { ChainedAIProvider } from '../src/main/providers/ai/ChainedAIProvider';
import { SwitchableAIProvider } from '../src/main/providers/ai/SwitchableAIProvider';
import { failureOf } from '../src/main/providers/ai/failure';
import { StoppedError } from '../src/main/agent/stopping';
import { ChatGptPlanService, readModels } from '../src/main/config/chatgptPlan/service';
import { localEndpoints } from '../src/main/config/chatgptPlan/oauth';
import { PlanStore } from '../src/main/config/chatgptPlan/store';
import { createChosenAiNotice, describeRoute, routeBadge } from '../src/shared/aiRoute';
import { talkWay } from '../src/shared/liveFallback';
import type { AIChatMessage, AIProvider, AIToolSpec } from '../src/main/providers/ai/AIProvider';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — a plain module shared with the real-app test
import { startFakeOpenAi, textAnswer, toolAnswer } from './helpers/fakeOpenAi.mjs';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Fake = { base: string; state: any; close(): void };

const TOOL: AIToolSpec = { name: 'search_files', description: 'Looks for a file', parameters: { type: 'object', properties: { query: { type: 'string' } } } };
const ASK: AIChatMessage[] = [
  { role: 'system', content: 'You are Eya.' },
  { role: 'user', content: 'find my resume' },
];

let fake: Fake;
beforeEach(async () => {
  fake = await startFakeOpenAi();
});
afterEach(() => fake.close());

/** The sign-in service against the pretend OpenAI, keeping its file in memory. */
function setup(extra: { timeoutMs?: number; now?: () => number } = {}) {
  const disk: { data: Buffer | null } = { data: null };
  const store = new PlanStore(
    'plan.bin',
    { isAvailable: () => true, encrypt: (t) => Buffer.from(`enc:${t}`), decrypt: (d) => d.toString().slice(4) },
    { read: () => disk.data, write: (_p, d) => void (disk.data = d) },
  );
  const applied: boolean[] = [];
  const opened: string[] = [];
  const service = new ChatGptPlanService({
    store,
    endpoints: localEndpoints(fake.base),
    fetchFn: fetch,
    openBrowser: (url) => {
      opened.push(url);
      return fetch(url).then(() => undefined);
    },
    apply: (active) => applied.push(active),
    ...(extra.timeoutMs !== undefined ? { signInTimeoutMs: extra.timeoutMs } : {}),
    ...(extra.now !== undefined ? { now: extra.now } : {}),
  });
  service.start();
  const provider = new ChatGptPlanProvider({
    apiBase: `${fake.base}/v1`,
    model: () => service.model(),
    token: (force) => service.accessToken(force),
  });
  const saved = (): any => (disk.data === null ? null : JSON.parse(disk.data.toString().slice(4)));
  return { service, provider, applied, opened, saved, store };
}

describe('Continue with ChatGPT: signing in', () => {
  it('signs in with PKCE, keeps the sign-in encrypted and puts ChatGPT to work', async () => {
    const { service, applied, saved } = setup();
    const r = await service.connect();
    expect(r.ok).toBe(true);
    expect(r.status).toMatchObject({ state: 'connected', email: 'person@example.com', model: 'gpt-test-large', useForAnswers: true, showWelcome: true });
    expect(r.status.models.map((m) => m.slug)).toEqual(['gpt-test-large', 'gpt-test-small']);
    expect(applied).toEqual([true]);
    const asked = fake.state.authorizeRequests[0];
    expect(asked).toMatchObject({ client_id: 'dynamic_agent_client', agent_name_hint: 'Eya', response_type: 'code', code_challenge_method: 'S256', resource: 'https://api.openai.com/v1' });
    expect(asked.scope.split(' ')).toContain('chatgpt.tokens.use.direct');
    expect(asked.redirect_uri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
    expect(asked.ext_agent_host_id).toMatch(/^urn:uuid:/);
    expect(saved().clientId).toBe('oaiapp_test_1');
    // no token ever reaches the interface
    expect(JSON.stringify(r)).not.toMatch(/access-|refresh-/);
  });

  it('reuses the issued client id and the same installation name the next time', async () => {
    const { service } = setup();
    await service.connect();
    await service.disconnect();
    await service.connect();
    const [first, second] = fake.state.authorizeRequests;
    expect(second.client_id).toBe('oaiapp_test_1');
    expect(second.agent_name_hint).toBeUndefined();
    expect(second.ext_agent_host_id).toBe(first.ext_agent_host_id);
  });

  it.each([
    ['deny', /did not approve/i],
    ['no-plan', /did not allow Eya to use your plan/i],
    ['bad-signature', /bad_id_token/],
    ['bad-nonce', /bad_id_token/],
  ])('connects nothing when the answer is %s', async (mode, message) => {
    const { service, applied, saved } = setup();
    fake.state.mode = mode;
    const r = await service.connect();
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(message);
    expect(r.status.state).toBe('off');
    expect(applied).toEqual([]);
    expect(saved().refreshToken).toBeUndefined();
  });

  it('ignores a callback with another state, and gives up after its time', async () => {
    const { service } = setup({ timeoutMs: 700 });
    fake.state.mode = 'wrong-state';
    const r = await service.connect();
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/nobody approved/i);
    expect(fake.state.tokenRequests).toHaveLength(0);
  });

  it('can be cancelled while the browser is open', async () => {
    const { service } = setup({ timeoutMs: 10_000 });
    fake.state.mode = 'never';
    const waiting = service.connect();
    await new Promise((r) => setTimeout(r, 200));
    expect(service.status().state).toBe('connecting');
    service.cancel();
    const r = await waiting;
    expect(r.message).toMatch(/cancelled/i);
    expect(service.status().state).toBe('off');
  });

  it('refreshes once for two callers, and keeps the replaced refresh token', async () => {
    let now = Date.now();
    const { service, saved } = setup({ now: () => now });
    await service.connect();
    const first = saved().refreshToken;
    now += 3600_000;
    const [a, b] = await Promise.all([service.accessToken(), service.accessToken()]);
    expect(a).toBe(b);
    expect(fake.state.refreshes).toBe(1);
    expect(saved().refreshToken).not.toBe(first);
  });

  it('asks to sign in again when the sign-in is dead, and stops using it', async () => {
    const { service, applied, saved } = setup();
    await service.connect();
    fake.state.refreshDead = true;
    await expect(service.accessToken(true)).rejects.toMatchObject({ code: 'invalid_grant' });
    expect(service.status().state).toBe('sign-in-again');
    expect(applied).toEqual([true, false]);
    expect(saved().refreshToken).toBeUndefined();
    expect(saved().accessToken).toBeUndefined();
  });

  it('signs out: takes the sign-in back and deletes the tokens', async () => {
    const { service, applied, saved } = setup();
    await service.connect();
    const refresh = saved().refreshToken;
    const r = await service.disconnect();
    expect(r.status.state).toBe('off');
    expect(fake.state.revoked[0]).toMatchObject({ token: refresh, token_type_hint: 'refresh_token', client_id: 'oaiapp_test_1' });
    expect(saved().refreshToken).toBeUndefined();
    expect(saved().email).toBeUndefined();
    expect(applied).toEqual([true, false]);
  });

  it('is still connected after a restart, and "use it" off keeps the sign-in', async () => {
    const one = setup();
    await one.service.connect();
    one.service.setUse(false);
    expect(one.applied).toEqual([true, false]);
    const again = new ChatGptPlanService({ store: one.store, endpoints: localEndpoints(fake.base), fetchFn: fetch, openBrowser: () => undefined, apply: () => undefined });
    again.start();
    expect(again.status()).toMatchObject({ state: 'connected', useForAnswers: false, model: 'gpt-test-large' });
    expect(again.active()).toBe(false);
  });

  it('saves nothing when Windows cannot protect it', async () => {
    const store = new PlanStore('p', { isAvailable: () => false, encrypt: () => Buffer.from(''), decrypt: () => '' }, { read: () => null, write: () => expect.unreachable('nothing may be written') });
    const service = new ChatGptPlanService({ store, endpoints: localEndpoints(fake.base), fetchFn: fetch, openBrowser: () => expect.unreachable('no browser'), apply: () => undefined });
    service.start();
    expect((await service.connect()).ok).toBe(false);
  });

  it('reads either shape of model list and leaves hidden ones out', () => {
    expect(readModels({ models: [{ slug: 'a', display_name: 'A', visibility: 'list' }, { slug: 'b', visibility: 'hide' }] })).toEqual([{ slug: 'a', name: 'A' }]);
    expect(readModels({ data: [{ id: 'c' }] })).toEqual([{ slug: 'c', name: 'c' }]);
    expect(readModels(null)).toEqual([]);
  });
});

describe('Continue with ChatGPT: answering', () => {
  async function connected() {
    const s = setup();
    await s.service.connect();
    return s;
  }

  it('sends a streaming request that stores nothing, with the tools grouped, and reads the answer as it grows', async () => {
    const { provider } = await connected();
    const partials: string[] = [];
    const done = await provider.complete(ASK, [TOOL], { onPartial: (t) => partials.push(t) });
    expect(done).toEqual({ text: 'Hello from the pretend ChatGPT.', toolCalls: [] });
    expect(partials.length).toBeGreaterThanOrEqual(2);
    const body = fake.state.responses[0];
    expect(body).toMatchObject({ model: 'gpt-test-large', store: false, stream: true, instructions: 'You are Eya.', reasoning: { effort: 'low' } });
    expect(body.input).toEqual([{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'find my resume' }] }]);
    expect(body.tools[0]).toMatchObject({ type: 'namespace', name: 'eya' });
    expect(body.tools[0].tools[0]).toMatchObject({ type: 'function', name: 'search_files', strict: false });
    for (const refused of ['temperature', 'max_output_tokens', 'previous_response_id', 'user']) expect(body).not.toHaveProperty(refused);
  });

  it('runs a tool step: the call comes back with its sealed reasoning, without item ids', async () => {
    const { provider } = await connected();
    fake.state.answer = (_b: any, i: number) => (i === 0 ? toolAnswer('search_files', { query: 'resume' }) : textAnswer('Found it.'));
    const step = await provider.complete(ASK, [TOOL]);
    expect(step.toolCalls).toEqual([{ id: 'call_abc123', name: 'search_files', args: { query: 'resume' } }]);
    const next = await provider.complete(
      [...ASK, { role: 'assistant', content: '', toolCalls: step.toolCalls }, { role: 'tool', name: 'search_files', toolCallId: 'call_abc123', content: 'resume.pdf' }],
      [TOOL],
    );
    expect(next.text).toBe('Found it.');
    const input = fake.state.responses[1].input;
    expect(input.map((i: any) => i.type)).toEqual(['message', 'reasoning', 'function_call', 'function_call_output']);
    expect(input[1]).toEqual({ type: 'reasoning', summary: [], encrypted_content: 'sealed-thoughts' });
    expect(input[2]).toEqual({ type: 'function_call', call_id: 'call_abc123', name: 'search_files', arguments: '{"query":"resume"}', namespace: 'eya' });
    expect(input[3]).toEqual({ type: 'function_call_output', call_id: 'call_abc123', output: 'resume.pdf' });
  });

  it('carries on a conversation another AI started, and repairs a call that never ran', () => {
    const { input, instructions } = toResponsesInput(
      [
        { role: 'system', content: 'S' },
        { role: 'user', content: 'u' },
        { role: 'assistant', content: '', toolCalls: [{ id: 'weird id with spaces', name: 'a', args: {} }] },
        { role: 'user', content: 'stop, do this instead' },
        { role: 'system', content: 'a later nudge' },
      ],
      new Map(),
      'eya',
    );
    expect(instructions).toBe('S');
    expect(input.map((i) => i['type'])).toEqual(['message', 'function_call', 'function_call_output', 'message', 'message']);
    expect(input[1]).toMatchObject({ call_id: 'call_eya_1' });
    expect(input[2]).toMatchObject({ call_id: 'call_eya_1', output: '(this did not run)' });
    expect(input[4]).toMatchObject({ role: 'developer' });
  });

  it.each(['tools', 'namespace'])('falls back to another tool shape when %s is refused, and keeps it', async (param) => {
    const { provider } = await connected();
    fake.state.answer = (body: any) =>
      body.tools?.[0]?.type === 'namespace'
        ? { status: 400, body: { error: { code: 'subscription_sharing_unsupported_capability', param, message: 'not supported' } } }
        : textAnswer('ok');
    expect((await provider.complete(ASK, [TOOL])).text).toBe('ok');
    expect(fake.state.responses.at(-1).input[0]).toMatchObject({ type: 'additional_tools', role: 'developer' });
    await provider.complete(ASK, [TOOL]);
    expect(fake.state.responses).toHaveLength(3);
  });

  it('drops the reasoning settings when a model does not take them', async () => {
    const { provider } = await connected();
    fake.state.answer = (body: any) => (body.reasoning !== undefined ? { status: 400, body: { error: { code: 'unsupported', param: 'reasoning.effort', message: 'no' } } } : textAnswer('ok'));
    expect((await provider.complete(ASK, [TOOL])).text).toBe('ok');
    expect(fake.state.responses.at(-1)).not.toHaveProperty('include');
  });

  it('gets a new token once when the old one is refused', async () => {
    const { provider } = await connected();
    let refused = false;
    fake.state.answer = () => {
      if (!refused) {
        refused = true;
        return { status: 401, body: { detail: 'expired' } };
      }
      return textAnswer('ok');
    };
    expect((await provider.complete(ASK, [])).text).toBe('ok');
    expect(fake.state.refreshes).toBe(1);
  });

  it('says the plan limit is reached, before the answer or in the middle of it', async () => {
    const { provider } = await connected();
    fake.state.answer = () => ({ status: 429, body: { error: { code: 'subscription_sharing_usage_limit_exceeded', message: 'limit' } } });
    const before = await provider.complete(ASK, []).catch((e: unknown) => e);
    expect(failureOf(before).kind).toBe('rate');
    fake.state.answer = () => [{ type: 'response.output_text.delta', delta: 'Hal' }, { type: 'response.failed', response: { error: { code: 'subscription_sharing_usage_limit_exceeded', message: 'limit' } } }];
    const during = await provider.complete(ASK, []).catch((e: unknown) => e);
    expect(failureOf(during).kind).toBe('rate');
  });

  it('does not take a cut-off stream for an answer', async () => {
    const { provider } = await connected();
    fake.state.answer = () => [{ type: 'response.output_text.delta', delta: 'Half an ans' }];
    await expect(provider.complete(ASK, [])).rejects.toThrow(/cut off/);
  });

  it('a Stop is a Stop, not a failure', async () => {
    const { provider } = await connected();
    const stop = new AbortController();
    stop.abort();
    await expect(provider.complete(ASK, [], { signal: stop.signal })).rejects.toBeInstanceOf(StoppedError);
  });

  it('first in the chain: answers when signed in; hands over to the next AI at the limit or when signed out', async () => {
    const other: AIProvider = { name: 'gemini', isReady: () => true, complete: async () => ({ text: 'from gemini', toolCalls: [] }) };
    const slot = new SwitchableAIProvider('chatgpt');
    const chain = new ChainedAIProvider([slot, other]);
    expect((await chain.complete(ASK, [])).text).toBe('from gemini');
    const { service, provider } = await connected();
    slot.set(provider);
    expect((await chain.complete(ASK, [])).text).toBe('Hello from the pretend ChatGPT.');
    fake.state.answer = () => ({ status: 429, body: { error: { code: 'subscription_sharing_usage_limit_exceeded' } } });
    expect((await chain.complete(ASK, [])).text).toBe('from gemini');
    expect(chain.route()[0]).toMatchObject({ name: 'chatgpt', restKind: 'rate' });
    await service.disconnect();
    chain.clearRests('chatgpt');
    await expect(provider.complete(ASK, [])).rejects.toBeInstanceOf(PlanSignInError);
    expect((await chain.complete(ASK, [])).text).toBe('from gemini');
  });
});

describe('Continue with ChatGPT: what the person is shown', () => {
  const entries = [
    { name: 'chatgpt', ready: true, model: 'gpt-test-large' },
    { name: 'gemini', ready: true, model: 'gemini-x' },
  ];
  const base = { geminiKey: true, backups: [], prefer: 'auto' as const, now: 1000 };

  it('says ChatGPT is answering on the plan', () => {
    const route = describeRoute({ ...base, entries, chatgpt: true });
    expect(route.using).toMatchObject({ role: 'chatgpt', label: 'ChatGPT' });
    expect(routeBadge(route)).toMatchObject({ text: 'ChatGPT · gpt-test-large', sub: 'Using ChatGPT plan' });
  });

  it('is as before when nobody signed in', () => {
    const route = describeRoute({ ...base, entries: [{ name: 'chatgpt', ready: false }, entries[1]!] });
    expect(route.using).toMatchObject({ role: 'gemini' });
    expect(talkWay(route)).toBe('live');
  });

  it('says once that the plan is at its limit and who answers instead', () => {
    const route = describeRoute({ ...base, entries: [{ ...entries[0]!, restingUntil: 9000, restKind: 'rate' }, entries[1]!], chatgpt: true });
    const notice = createChosenAiNotice(() => route, () => 0);
    expect(notice()).toMatch(/ChatGPT plan has reached its limit, so Gemini is answering/);
    expect(notice()).toBeNull();
    expect(routeBadge(route).sub).toBe('ChatGPT limit over');
  });

  it('talks the hands-free way with ChatGPT when Gemini’s live voice cannot answer', () => {
    const route = describeRoute({ ...base, geminiKey: false, entries, chatgpt: true });
    expect(talkWay(route)).toBe('hands-free');
  });
});
