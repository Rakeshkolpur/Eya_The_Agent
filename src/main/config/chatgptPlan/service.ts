import { randomUUID } from 'node:crypto';
import { rootLogger } from '@main/logging/logger';
import type { ChatGptModel, ChatGptPlanResult, ChatGptPlanState, ChatGptPlanStatus } from '@shared/chatgptPlan';
import { startCallbackServer } from './callback';
import { DEAD_GRANT, PLAN_GRANT, PlanAuthError, authorizeUrl, checkIdToken, exchangeCode, pkcePair, randomToken, refreshTokens, revokeRefreshToken } from './oauth';
import type { PlanEndpoints, TokenSet } from './oauth';
import type { PlanRecord, PlanStore } from './store';

const log = rootLogger.child('ai.chatgpt');

/** How long the person has to approve in the browser. */
const SIGN_IN_TIMEOUT_MS = 5 * 60_000;
/** An access token with less than this left is replaced before it is used. */
const EARLY_REFRESH_MS = 2 * 60_000;

interface Outcome {
  readonly ok: boolean;
  readonly message: string;
}

export interface ChatGptPlanDeps {
  readonly store: PlanStore;
  readonly endpoints: PlanEndpoints;
  readonly fetchFn: typeof fetch;
  /** Opens the sign-in page in the person's own browser. */
  readonly openBrowser: (url: string) => void | Promise<void>;
  /** Puts ChatGPT to work (or takes it out), whenever being signed in and switched on changes. */
  readonly apply: (active: boolean) => void;
  readonly onChange?: () => void;
  readonly now?: () => number;
  readonly signInTimeoutMs?: number;
}

export class ChatGptPlanService {
  private record: PlanRecord | null = null;
  private models: readonly ChatGptModel[] = [];
  private connecting: AbortController | null = null;
  private dead = false;
  private refreshing: Promise<string> | null = null;
  private applied = false;

  constructor(private readonly deps: ChatGptPlanDeps) {}

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  start(): void {
    this.record = this.deps.store.load();
    this.changed();
    if (this.signedIn()) void this.loadModels();
  }

  private signedIn(): boolean {
    return this.record?.refreshToken !== undefined && this.record.clientId !== undefined;
  }

  /** Signed in, switched on and with a model to ask: what makes ChatGPT the first AI. */
  active(): boolean {
    return this.signedIn() && this.record?.useForAnswers === true && this.model() !== null;
  }

  model(): string | null {
    return this.record?.model ?? this.models[0]?.slug ?? null;
  }

  status(): ChatGptPlanStatus {
    const state: ChatGptPlanState = this.connecting !== null ? 'connecting' : this.signedIn() ? 'connected' : this.dead ? 'sign-in-again' : 'off';
    return {
      state,
      email: this.signedIn() ? (this.record?.email ?? null) : null,
      model: this.signedIn() ? this.model() : null,
      models: this.signedIn() ? this.models : [],
      useForAnswers: this.record?.useForAnswers ?? true,
      showWelcome: this.signedIn() && this.record?.welcomeSeen !== true,
      canSave: this.deps.store.canSave,
    };
  }

  private result(ok: boolean, message: string): ChatGptPlanResult {
    return { ok, message, status: this.status() };
  }

  private changed(): void {
    const active = this.active();
    if (active !== this.applied) {
      this.applied = active;
      this.deps.apply(active);
    }
    this.deps.onChange?.();
  }

  private save(record: PlanRecord): boolean {
    this.record = record;
    return this.deps.store.save(record);
  }

  async connect(): Promise<ChatGptPlanResult> {
    if (this.connecting !== null) return this.result(false, 'A sign-in is already waiting in your browser.');
    if (!this.deps.store.canSave) return this.result(false, 'Windows cannot protect a sign-in on this account, so I will not save one.');
    const abort = new AbortController();
    this.connecting = abort;
    this.changed();
    let outcome: Outcome;
    try {
      outcome = await this.signIn(abort);
    } catch (err) {
      const code = err instanceof PlanAuthError ? err.code : 'failed';
      log.warn('sign-in did not finish', { code, err: err instanceof Error ? err.message : String(err) });
      outcome = { ok: false, message: signInProblem(code) };
    } finally {
      this.connecting = null;
    }
    this.changed();
    // (read after the wait is over, so it says where things ended up)
    return this.result(outcome.ok, outcome.message);
  }

  private async signIn(abort: AbortController): Promise<Outcome> {
    let server: Awaited<ReturnType<typeof startCallbackServer>> | null = null;
    try {
      const before = this.record ?? { hostId: `urn:uuid:${randomUUID()}`, useForAnswers: true, welcomeSeen: false };
      this.save(before);
      server = await startCallbackServer();
      const state = randomToken();
      const nonce = randomToken();
      const pkce = pkcePair();
      const url = authorizeUrl(this.deps.endpoints, {
        clientId: before.clientId ?? null,
        hostId: before.hostId,
        redirectUri: server.redirectUri,
        state,
        nonce,
        challenge: pkce.challenge,
      });
      const answer = server.wait(state, this.deps.signInTimeoutMs ?? SIGN_IN_TIMEOUT_MS, abort.signal);
      answer.catch(() => undefined);
      await this.deps.openBrowser(url);
      const params = await answer;
      const refused = params.get('error');
      if (refused !== null) throw new PlanAuthError(refused, 'The sign-in was not approved');
      const code = params.get('code');
      const clientId = params.get('client_id') ?? before.clientId;
      if (code === null || clientId === undefined || clientId === null) throw new PlanAuthError('bad_response', 'OpenAI sent no code');
      const tokens = await exchangeCode(this.deps.fetchFn, this.deps.endpoints, { clientId, code, verifier: pkce.verifier, redirectUri: server.redirectUri }, this.now());
      if (tokens.idToken === null) throw new PlanAuthError('bad_id_token', 'OpenAI sent no identity token');
      const who = await checkIdToken(this.deps.fetchFn, this.deps.endpoints, tokens.idToken, { clientId, nonce, now: this.now() });
      const granted = (tokens.scope ?? params.get('scope') ?? '').split(' ');
      if (!granted.includes(PLAN_GRANT)) throw new PlanAuthError('plan_not_granted', 'The plan was not granted');
      // (a cancel that came while the answer was being checked still wins)
      if (abort.signal.aborted) throw new PlanAuthError('cancelled', 'Sign-in was cancelled');
      this.dead = false;
      if (!this.save({ ...this.kept(), ...this.tokenFields(tokens), clientId, useForAnswers: true, ...(who.email !== null ? { email: who.email } : {}) })) {
        this.record = before;
        return { ok: false, message: 'I could not save the sign-in on this PC, so I am not connected.' };
      }
      log.info('signed in with ChatGPT');
      await this.loadModels();
      if (this.model() === null) return { ok: false, message: 'Signed in, but OpenAI listed no model for your plan, so Eya keeps using the other AIs. Press Check again in a minute.' };
      return { ok: true, message: `Connected. Eya now uses your ChatGPT plan (${this.model()}).` };
    } finally {
      server?.close();
    }
  }

  cancel(): ChatGptPlanResult {
    this.connecting?.abort();
    return this.result(true, 'Sign-in cancelled.');
  }

  /** What survives a sign-out: the installation's name and issued client id, and the person's choices. */
  private kept(): PlanRecord {
    const r = this.record;
    return {
      hostId: r?.hostId ?? `urn:uuid:${randomUUID()}`,
      ...(r?.clientId !== undefined ? { clientId: r.clientId } : {}),
      ...(r?.email !== undefined ? { email: r.email } : {}),
      ...(r?.model !== undefined ? { model: r.model } : {}),
      useForAnswers: r?.useForAnswers ?? true,
      welcomeSeen: r?.welcomeSeen ?? false,
    };
  }

  private tokenFields(tokens: TokenSet): { accessToken: string; refreshToken: string; expiresAt: number } {
    return { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken, expiresAt: tokens.expiresAt };
  }

  async disconnect(): Promise<ChatGptPlanResult> {
    this.connecting?.abort();
    const r = this.record;
    if (r?.refreshToken !== undefined && r.clientId !== undefined) {
      await revokeRefreshToken(this.deps.fetchFn, this.deps.endpoints, { clientId: r.clientId, refreshToken: r.refreshToken });
    }
    const { email: _email, ...rest } = this.kept();
    this.save(rest);
    this.dead = false;
    this.models = [];
    this.changed();
    return this.result(true, 'Signed out. Eya no longer uses your ChatGPT plan.');
  }

  /**
   * A token that works now. Refreshes are one at a time: OpenAI replaces the refresh token on every use, and using an old one twice ends
   * the sign-in.
   */
  async accessToken(force = false): Promise<string> {
    const r = this.record;
    if (r?.refreshToken === undefined || r.clientId === undefined) throw new PlanAuthError('signed_out', 'Not signed in to ChatGPT');
    if (!force && r.accessToken !== undefined && (r.expiresAt ?? 0) - this.now() > EARLY_REFRESH_MS) return r.accessToken;
    this.refreshing ??= this.refresh(r.clientId, r.refreshToken).finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private async refresh(clientId: string, refreshToken: string): Promise<string> {
    try {
      const tokens = await refreshTokens(this.deps.fetchFn, this.deps.endpoints, { clientId, refreshToken }, this.now());
      // (signed out while this was on its way: the new tokens are not kept)
      if (this.record?.refreshToken !== refreshToken) throw new PlanAuthError('signed_out', 'Signed out meanwhile');
      this.save({ ...this.record, ...this.tokenFields(tokens) });
      return tokens.accessToken;
    } catch (err) {
      if (err instanceof PlanAuthError && DEAD_GRANT.has(err.code)) {
        log.warn('the ChatGPT sign-in has ended', { code: err.code });
        this.dead = true;
        this.models = [];
        this.save(this.kept());
        this.changed();
      }
      throw err;
    }
  }

  async loadModels(): Promise<void> {
    try {
      const token = await this.accessToken();
      const res = await this.deps.fetchFn(`${this.deps.endpoints.apiBase}/models`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) });
      if (!res.ok) throw new Error(`models ${res.status}`);
      const models = readModels(await res.json());
      if (models.length === 0 || !this.signedIn() || this.record === null) return;
      this.models = models;
      // (the model in use is remembered, so ChatGPT is ready the moment Eya starts; one the plan no longer lists is replaced by the first)
      const chosen = models.find((m) => m.slug === this.record?.model) ?? models[0];
      if (chosen !== undefined && chosen.slug !== this.record.model) this.save({ ...this.record, model: chosen.slug });
    } catch (err) {
      log.warn('could not list the ChatGPT models', { err: err instanceof Error ? err.message : String(err) });
    } finally {
      this.changed();
    }
  }

  setModel(model: string): ChatGptPlanResult {
    if (this.record === null || !this.models.some((m) => m.slug === model)) return this.result(false, 'That model is not on your plan’s list.');
    this.save({ ...this.record, model });
    this.changed();
    return this.result(true, `ChatGPT model: ${model}.`);
  }

  setUse(on: boolean): ChatGptPlanResult {
    if (this.record === null) return this.result(false, 'Sign in with ChatGPT first.');
    this.save({ ...this.record, useForAnswers: on });
    this.changed();
    return this.result(true, on ? 'Eya asks your ChatGPT plan first.' : 'Eya no longer uses your ChatGPT plan (you stay signed in).');
  }

  welcomeSeen(): ChatGptPlanResult {
    if (this.record !== null) this.save({ ...this.record, welcomeSeen: true });
    this.changed();
    return this.result(true, '');
  }
}

/** The models the person can pick: what OpenAI lists for this sign-in, in its order. */
export function readModels(data: unknown): ChatGptModel[] {
  const body = (data ?? {}) as { models?: unknown; data?: unknown };
  const list = Array.isArray(body.models) ? body.models : Array.isArray(body.data) ? body.data : [];
  return list.flatMap((entry) => {
    const m = (entry ?? {}) as { slug?: unknown; id?: unknown; display_name?: unknown; visibility?: unknown };
    const slug = typeof m.slug === 'string' ? m.slug : typeof m.id === 'string' ? m.id : '';
    if (slug === '' || (m.visibility !== undefined && m.visibility !== 'list')) return [];
    return [{ slug, name: typeof m.display_name === 'string' && m.display_name !== '' ? m.display_name : slug }];
  });
}

function signInProblem(code: string): string {
  switch (code) {
    case 'cancelled':
      return 'Sign-in cancelled.';
    case 'access_denied':
      return 'You did not approve it, so nothing was connected.';
    case 'timeout':
      return 'I waited five minutes and nobody approved it. Press the button again when you are ready.';
    case 'plan_not_granted':
      return 'You signed in, but did not allow Eya to use your plan. Press the button again and allow plan usage.';
    case 'unreachable':
      return 'OpenAI could not be reached. Check the internet connection and try again.';
    default:
      return `Sign-in did not work (${code}). Nothing was connected.`;
  }
}
