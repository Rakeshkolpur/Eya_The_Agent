import { rootLogger } from '@main/logging/logger';
import { StoppedError, wasAborted } from '@main/agent/stopping';
import type { AIChatMessage, AICompletion, AIProvider, AIToolCall, AIToolSpec, CompleteOptions } from './AIProvider';
import { AIHttpError, parseWaitMs } from './OpenAICompatibleProvider';
import { NotConfiguredError } from './failure';
import { recordTokens } from './tokenMeter';

const log = rootLogger.child('ai.chatgpt');

/** The provider's name in logs, the usage list and the route. */
export const CHATGPT_PROVIDER = 'chatgpt';

/** Thrown when there is no working sign-in: the chain moves on, and says this if nothing else answers. */
export class PlanSignInError extends NotConfiguredError {
  readonly userMessage = 'Your ChatGPT sign-in has ended. Press "Continue with ChatGPT" again (▾ menu at the top, or Settings).';
  constructor() {
    super('The ChatGPT sign-in');
  }
}

export interface ChatGptPlanProviderConfig {
  /** Without a trailing slash. */
  readonly apiBase: string;
  readonly model: () => string | null;
  /** A sign-in token that works now; `force` replaces the saved one first. Throws when there is no sign-in. */
  readonly token: (force?: boolean) => Promise<string>;
  readonly fetchFn?: typeof fetch;
  /** Longest wait for the first piece of an answer, and between pieces after that. */
  readonly firstWordMs?: number;
  readonly idleMs?: number;
  /** A request that has had no sign of life by now is sent once more (a stuck connection once cost a whole 20 seconds). */
  readonly stalledMs?: number;
}

/**
 * How the tools are put into a request. OpenAI's pages for this sign-in say to group them in a namespace or pass them as an
 * `additional_tools` item; the plain list is the last resort. Whichever the service accepts is kept.
 */
type ToolShape = 'namespace' | 'additional' | 'flat';
const SHAPES: readonly ToolShape[] = ['namespace', 'additional', 'flat'];
const NAMESPACE = 'eya';
const VALID_ID = /^[A-Za-z0-9_-]{1,64}$/;
const REPLAY_LIMIT = 100;
const DEFAULT_FIRST_WORD_MS = 45_000;
const DEFAULT_IDLE_MS = 60_000;
const DEFAULT_STALLED_MS = 8_000;

type Item = Record<string, unknown>;

/** What the model itself sent in a turn that called tools (its reasoning included), to be sent back exactly while that turn goes on. */
interface Turn {
  readonly items: readonly Item[];
  readonly callIds: readonly string[];
}

/**
 * ChatGPT through the person's own plan: the Responses API with their sign-in token (streaming, nothing stored at OpenAI).
 */
export class ChatGptPlanProvider implements AIProvider {
  readonly name = CHATGPT_PROVIDER;
  private readonly fetchFn: typeof fetch;
  private shape: ToolShape = 'namespace';
  private thinking = true;
  private readonly turns = new Map<string, Turn>();

  constructor(private readonly cfg: ChatGptPlanProviderConfig) {
    this.fetchFn = cfg.fetchFn ?? fetch;
  }

  isReady(): boolean {
    return this.cfg.model() !== null;
  }

  currentModel(): string | undefined {
    return this.cfg.model() ?? undefined;
  }

  async complete(messages: readonly AIChatMessage[], tools: readonly AIToolSpec[], options?: CompleteOptions): Promise<AICompletion> {
    const model = this.cfg.model();
    if (model === null) throw new PlanSignInError();
    let token = await this.tokenOrSignIn(false);
    let refreshed = false;
    let retried = false;
    const longest = this.firstWord(options);
    const stalled = this.cfg.stalledMs ?? DEFAULT_STALLED_MS;
    // (each turn of this loop changes one thing the service said it does not take, so it ends)
    for (let attempt = 0; ; attempt += 1) {
      const body = this.body(model, messages, tools);
      // (the first try waits only a short while for a first sign of life; the second gets what is left of the usual wait)
      const wait = longest <= stalled ? longest : retried ? Math.max(longest - stalled, stalled) : stalled;
      try {
        return await this.send(body, token, options, wait);
      } catch (err) {
        if (wasAborted(options?.signal)) throw new StoppedError();
        if (err instanceof NoSignOfLife && !retried && longest > stalled) {
          retried = true;
          log.info('no sign of life from ChatGPT, sending the request again', { waitedMs: wait });
          continue;
        }
        if (!(err instanceof PlanHttpError)) throw err;
        if (err.status === 401 && !refreshed) {
          refreshed = true;
          token = await this.tokenOrSignIn(true);
          continue;
        }
        if (err.status === 400 && attempt < 4 && this.adapt(err, tools.length > 0)) {
          log.info('ChatGPT does not take this shape of request, trying another', { tools: this.shape, thinking: this.thinking });
          continue;
        }
        throw err;
      }
    }
  }

  /**
   * Reads a picture (the screen, a window) with the person's plan. Pictures only: other kinds of file stay with Gemini.
   * (The plan's route takes pictures; it has no computer-use tool, so this only looks.)
   */
  async analyzeFile(dataBase64: string, mimeType: string, question: string): Promise<string> {
    const model = this.cfg.model();
    if (model === null) throw new PlanSignInError();
    if (!/^image\/(png|jpe?g|webp)$/.test(mimeType)) throw new AIHttpError(415, `chatgpt: cannot read ${mimeType}`);
    const body: Record<string, unknown> = {
      model,
      instructions: 'You read pictures of a Windows screen and answer the question about them.',
      input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: question }, { type: 'input_image', image_url: `data:${mimeType};base64,${dataBase64}` }] }],
      store: false,
      stream: true,
      ...(this.thinking ? { reasoning: { effort: 'low' } } : {}),
    };
    const options: CompleteOptions = { failFast: true };
    const token = await this.tokenOrSignIn(false);
    try {
      return (await this.send(body, token, options, this.firstWord(options))).text;
    } catch (err) {
      if (!(err instanceof PlanHttpError) || err.status !== 401) throw err;
      return (await this.send(body, await this.tokenOrSignIn(true), options, this.firstWord(options))).text;
    }
  }

  private firstWord(options: CompleteOptions | undefined): number {
    const usual = this.cfg.firstWordMs ?? DEFAULT_FIRST_WORD_MS;
    return options?.failFast === true ? Math.min(usual, 20_000) : usual;
  }

  private async tokenOrSignIn(force: boolean): Promise<string> {
    try {
      return await this.cfg.token(force);
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code;
      if (code === 'unreachable') throw new AIHttpError(0, 'chatgpt: OpenAI could not be reached');
      throw new PlanSignInError();
    }
  }

  private adapt(err: PlanHttpError, hasTools: boolean): boolean {
    const about = `${err.param} ${err.detail}`;
    if (this.thinking && /reasoning|include|encrypted_content/i.test(err.param === '' ? err.detail : err.param)) {
      this.thinking = false;
      return true;
    }
    if (hasTools && /tools|namespace|additional_tools/i.test(about)) {
      const next = SHAPES[SHAPES.indexOf(this.shape) + 1];
      if (next === undefined) return false;
      this.shape = next;
      this.turns.clear();
      return true;
    }
    return false;
  }

  private body(model: string, messages: readonly AIChatMessage[], tools: readonly AIToolSpec[]): Record<string, unknown> {
    const { instructions, input } = toResponsesInput(messages, this.turns, this.shape === 'namespace' ? NAMESPACE : null);
    const body: Record<string, unknown> = { model, input, store: false, stream: true };
    if (instructions !== '') body['instructions'] = instructions;
    if (tools.length > 0) {
      const functions = tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters, strict: false }));
      if (this.shape === 'namespace') body['tools'] = [{ type: 'namespace', name: NAMESPACE, description: 'Tools that act on the person’s Windows PC.', tools: functions }];
      else if (this.shape === 'additional') body['input'] = [{ type: 'additional_tools', role: 'developer', tools: functions }, ...input];
      else body['tools'] = functions;
    }
    if (this.thinking) {
      // (little thinking: a person is waiting; the thinking is returned sealed so a tool step can carry it back)
      body['reasoning'] = { effort: 'low' };
      body['include'] = ['reasoning.encrypted_content'];
    }
    return body;
  }

  private async send(body: Record<string, unknown>, token: string, options: CompleteOptions | undefined, firstMs: number): Promise<AICompletion> {
    const started = Date.now();
    let heard = false;
    const idle = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wait = (ms: number): void => {
      clearTimeout(timer);
      timer = setTimeout(() => idle.abort(), ms);
    };
    const signal = options?.signal === undefined ? idle.signal : AbortSignal.any([idle.signal, options.signal]);
    wait(firstMs);
    try {
      const res = await this.fetchFn(`${this.cfg.apiBase}/responses`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'text/event-stream', authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
        signal,
      });
      if (!res.ok) throw await httpError(res);

      let text = '';
      let refusal = '';
      const items: Item[] = [];
      let finished: Record<string, unknown> | null = null;
      for await (const event of serverEvents(res)) {
        heard = true;
        wait(this.cfg.idleMs ?? DEFAULT_IDLE_MS);
        const type = event['type'];
        if (type === 'response.output_text.delta' && typeof event['delta'] === 'string') {
          text += event['delta'];
          options?.onPartial?.(text);
        } else if (type === 'response.refusal.delta' && typeof event['delta'] === 'string') {
          refusal += event['delta'];
        } else if (type === 'response.output_item.done') {
          const item = event['item'];
          if (typeof item === 'object' && item !== null) items.push(item as Item);
        } else if (type === 'response.completed' || type === 'response.incomplete') {
          finished = (event['response'] ?? {}) as Record<string, unknown>;
          break;
        } else if (type === 'response.failed' || type === 'error') {
          throw streamError(event);
        }
      }
      // (only a finished answer counts: a stream that just stops is a dropped connection)
      if (finished === null) throw new AIHttpError(0, 'chatgpt: the answer was cut off');

      recordUsage(finished);
      const toolCalls = items.flatMap((item): AIToolCall[] => {
        if (item['type'] !== 'function_call' || typeof item['name'] !== 'string' || typeof item['call_id'] !== 'string') return [];
        return [{ id: item['call_id'], name: item['name'], args: parseArgs(item['arguments']) }];
      });
      this.remember(items, toolCalls);
      const answer = (text !== '' ? text : textOf(items)).trim();
      log.info('completed', { model: String(body['model']), ms: Date.now() - started, tools: toolCalls.length });
      const filtered = (finished['incomplete_details'] as { reason?: unknown } | null | undefined)?.reason === 'content_filter';
      if (toolCalls.length === 0 && answer === '' && (refusal !== '' || filtered)) {
        return { text: refusal.trim(), toolCalls, blocked: refusal !== '' ? 'the model declined' : 'the answer was stopped by a content filter' };
      }
      return { text: answer, toolCalls };
    } catch (err) {
      if (wasAborted(options?.signal)) throw new StoppedError();
      if (idle.signal.aborted) throw heard ? new AIHttpError(0, 'chatgpt did not answer in time') : new NoSignOfLife();
      if (err instanceof AIHttpError) throw err;
      throw new AIHttpError(0, `chatgpt: ${err instanceof Error ? err.message : 'the connection failed'}`);
    } finally {
      clearTimeout(timer);
    }
  }

  private remember(items: readonly Item[], calls: readonly AIToolCall[]): void {
    if (calls.length === 0) return;
    const turn: Turn = {
      // (item ids and status are dropped: nothing is stored at OpenAI, so an id refers to nothing; reasoning without its sealed content is useless)
      items: items
        .filter((i) => i['type'] === 'function_call' || i['type'] === 'message' || (i['type'] === 'reasoning' && typeof i['encrypted_content'] === 'string'))
        .map((i) => {
          const { id: _id, status: _status, ...rest } = i;
          return rest;
        }),
      callIds: calls.map((c) => c.id),
    };
    for (const id of turn.callIds) this.turns.set(id, turn);
    while (this.turns.size > REPLAY_LIMIT) this.turns.delete(this.turns.keys().next().value as string);
  }
}

/** Eya's conversation as Responses input. Leading system messages become the instructions; later ones stay where they are. */
export function toResponsesInput(
  messages: readonly AIChatMessage[],
  turns: ReadonlyMap<string, Turn>,
  namespace: string | null,
): { instructions: string; input: Item[] } {
  const instructions: string[] = [];
  const input: Item[] = [];
  const ids = new Map<string, string>();
  const idFor = (original: string): string => {
    let id = ids.get(original);
    if (id === undefined) {
      id = VALID_ID.test(original) ? original : `call_eya_${ids.size + 1}`;
      ids.set(original, id);
    }
    return id;
  };
  const lastCallByName = new Map<string, string>();
  const said = (role: string, type: 'input_text' | 'output_text', text: string): Item => ({
    type: 'message',
    role,
    content: [type === 'output_text' ? { type, text, annotations: [] } : { type, text }],
  });
  for (const m of messages) {
    if (m.role === 'system') {
      if (input.length === 0) instructions.push(m.content);
      else input.push(said('developer', 'input_text', m.content));
    } else if (m.role === 'user') {
      const message = said('user', 'input_text', m.content);
      for (const image of m.images ?? []) (message['content'] as Item[]).push({ type: 'input_image', image_url: `data:${image.mime};base64,${image.base64}` });
      input.push(message);
    } else if (m.role === 'assistant') {
      const calls = m.toolCalls ?? [];
      for (const c of calls) lastCallByName.set(c.name, c.id);
      const turn = calls[0] === undefined ? undefined : turns.get(calls[0].id);
      if (turn !== undefined && turn.callIds.length === calls.length && calls.every((c) => turn.callIds.includes(c.id))) {
        for (const c of calls) ids.set(c.id, c.id);
        input.push(...turn.items.map((i) => ({ ...i })));
        continue;
      }
      if (m.content.trim() !== '') input.push(said('assistant', 'output_text', m.content));
      for (const c of calls) {
        input.push({ type: 'function_call', call_id: idFor(c.id), name: c.name, arguments: JSON.stringify(c.args), ...(namespace !== null ? { namespace } : {}) });
      }
    } else {
      const original = m.toolCallId ?? (m.name !== undefined ? lastCallByName.get(m.name) : undefined) ?? `tool_${input.length}`;
      input.push({ type: 'function_call_output', call_id: idFor(original), output: m.content });
    }
  }
  return { instructions: instructions.join('\n\n'), input: paired(input) };
}

/** The service refuses a call with no result and a result with no call (a request that was stopped half way leaves those). */
function paired(input: readonly Item[]): Item[] {
  const calls = new Set(input.filter((i) => i['type'] === 'function_call').map((i) => i['call_id']));
  const answered = new Set(input.filter((i) => i['type'] === 'function_call_output').map((i) => i['call_id']));
  const out: Item[] = [];
  let owed: unknown[] = [];
  const settle = (): void => {
    for (const id of owed) out.push({ type: 'function_call_output', call_id: id, output: '(this did not run)' });
    owed = [];
  };
  for (const item of input) {
    const type = item['type'];
    if (type === 'function_call_output') {
      if (!calls.has(item['call_id'])) continue;
      out.push(item);
      continue;
    }
    // (a message after the calls and their results: anything still unanswered is settled first)
    if (type === 'message' && out.at(-1)?.['type'] !== 'reasoning') settle();
    out.push(item);
    if (type === 'function_call' && !answered.has(item['call_id'])) owed.push(item['call_id']);
  }
  settle();
  return out;
}

/** Nothing at all came back in time: the request is safe to send again (nothing is stored and no tool has run). */
class NoSignOfLife extends AIHttpError {
  constructor() {
    super(0, 'chatgpt did not answer in time');
  }
}

class PlanHttpError extends AIHttpError {
  constructor(
    status: number,
    message: string,
    readonly param = '',
    readonly detail = '',
    retryAfterMs?: number,
  ) {
    super(status, message, retryAfterMs);
  }
}

function planError(status: number, code: string, detail: string, param: string, retryAfterMs?: number): PlanHttpError {
  if (code === 'subscription_sharing_usage_limit_exceeded' || code === 'rate_limit_exceeded' || status === 429) {
    return new PlanHttpError(429, 'chatgpt plan limit reached (429)', param, detail, retryAfterMs);
  }
  if (status === 401) return new PlanHttpError(401, 'chatgpt refused the sign-in (401)', param, detail);
  if (status === 403) return new PlanHttpError(403, `chatgpt plan is not allowed here (403 ${code})`, param, detail);
  if (status === 400) return new PlanHttpError(400, `chatgpt http 400: ${detail.slice(0, 200)}`, param, detail);
  return new PlanHttpError(status, `chatgpt http ${status} ${code}`.trim(), param, detail, retryAfterMs);
}

async function httpError(res: Response): Promise<PlanHttpError> {
  const raw = await res.text().catch(() => '');
  let code = '';
  let param = '';
  let detail = raw.slice(0, 300);
  try {
    const body = JSON.parse(raw) as { error?: { code?: unknown; message?: unknown; param?: unknown }; detail?: unknown };
    if (typeof body.error?.code === 'string') code = body.error.code;
    if (typeof body.error?.param === 'string') param = body.error.param;
    if (typeof body.error?.message === 'string') detail = body.error.message;
    else if (typeof body.detail === 'string') detail = body.detail;
  } catch {
    // not JSON: the text itself is the detail
  }
  log.warn('ChatGPT refused a request', { status: res.status, code, param, detail: detail.slice(0, 160) });
  return planError(res.status, code, detail, param, parseWaitMs(res.headers.get('retry-after')));
}

/** A failure that arrives inside the stream, after it began. */
function streamError(event: Record<string, unknown>): PlanHttpError {
  const inner = ((event['response'] as { error?: unknown } | undefined)?.error ?? event['error'] ?? event) as { code?: unknown; message?: unknown; param?: unknown };
  const code = typeof inner.code === 'string' ? inner.code : '';
  const detail = typeof inner.message === 'string' ? inner.message : '';
  const status =
    code === 'subscription_sharing_usage_limit_exceeded' || code === 'rate_limit_exceeded' ? 429 : code === 'subscription_sharing_usage_unavailable' ? 503 : code.startsWith('subscription_sharing') ? 403 : 500;
  log.warn('ChatGPT stopped an answer', { code, detail: detail.slice(0, 160) });
  return planError(status, code, detail, typeof inner.param === 'string' ? inner.param : '');
}

/** The server-sent events of a streaming answer, one parsed object each. */
async function* serverEvents(res: Response): AsyncGenerator<Record<string, unknown>> {
  const reader = res.body?.getReader();
  if (reader === undefined) return;
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += done ? `${decoder.decode()}\n\n` : decoder.decode(value, { stream: true });
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() ?? '';
      for (const block of blocks) {
        const data = block
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n');
        if (data === '' || data === '[DONE]') continue;
        try {
          yield JSON.parse(data) as Record<string, unknown>;
        } catch {
          // a piece that is not JSON is not an event of this API
        }
      }
      if (done) return;
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

function textOf(items: readonly Item[]): string {
  return items
    .filter((i) => i['type'] === 'message')
    .flatMap((i) => (Array.isArray(i['content']) ? (i['content'] as Item[]) : []))
    .map((c) => (c['type'] === 'output_text' && typeof c['text'] === 'string' ? c['text'] : ''))
    .join('');
}

function recordUsage(response: Record<string, unknown>): void {
  const u = response['usage'] as { input_tokens?: number; output_tokens?: number; total_tokens?: number; input_tokens_details?: { cached_tokens?: number } } | undefined;
  if (u === undefined) return;
  recordTokens(CHATGPT_PROVIDER, { prompt: u.input_tokens, completion: u.output_tokens, total: u.total_tokens, cached: u.input_tokens_details?.cached_tokens });
}

function parseArgs(raw: unknown): Readonly<Record<string, unknown>> {
  if (typeof raw !== 'string' || raw.trim() === '') return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
