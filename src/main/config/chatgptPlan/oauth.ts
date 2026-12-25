import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto';
import type { JsonWebKey } from 'node:crypto';

/**
 * OpenAI's sign-in for open-source apps that use a person's ChatGPT plan (developers.openai.com/siwc/token-sharing-open-source):
 * a public client (no secret), PKCE, a callback on 127.0.0.1, and a client id that is issued to this installation on first sign-in.
 */
export interface PlanEndpoints {
  readonly issuer: string;
  readonly authorize: string;
  readonly token: string;
  readonly revoke: string;
  readonly jwks: string;
  /** Without a trailing slash. */
  readonly apiBase: string;
}

export const OPENAI_ENDPOINTS: PlanEndpoints = {
  issuer: 'https://auth.openai.com',
  authorize: 'https://auth.openai.com/api/accounts/authorize',
  token: 'https://auth.openai.com/api/accounts/oauth/token',
  revoke: 'https://auth.openai.com/api/accounts/oauth/revoke',
  jwks: 'https://auth.openai.com/.well-known/jwks.json',
  apiBase: 'https://api.openai.com/v1',
};

/** The same shape on a pretend server on this PC, for testing. */
export function localEndpoints(base: string): PlanEndpoints {
  const at = base.replace(/\/+$/, '');
  return {
    issuer: at,
    authorize: `${at}/api/accounts/authorize`,
    token: `${at}/api/accounts/oauth/token`,
    revoke: `${at}/api/accounts/oauth/revoke`,
    jwks: `${at}/.well-known/jwks.json`,
    apiBase: `${at}/v1`,
  };
}

export const PLAN_SCOPE = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
/** Without this scope the sign-in worked but the plan was not granted. */
export const PLAN_GRANT = 'chatgpt.tokens.use.direct';
export const PLAN_RESOURCE = 'https://api.openai.com/v1';
/** The client id to ask with the first time; OpenAI answers with the one that belongs to this installation. */
export const NEW_CLIENT_ID = 'dynamic_agent_client';
export const AGENT_NAME = 'Eya';

const TIMEOUT_MS = 20_000;

/** A refusal from OpenAI's sign-in, with its machine code ("invalid_grant"). Never carries a token. */
export class PlanAuthError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 0,
  ) {
    super(message);
    this.name = 'PlanAuthError';
  }
}

/** The codes that mean the saved sign-in is dead: only signing in again helps. */
export const DEAD_GRANT = new Set(['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused']);

const b64url = (data: Buffer): string => data.toString('base64url');

export function randomToken(bytes = 32): string {
  return b64url(randomBytes(bytes));
}

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomToken(48);
  return { verifier, challenge: b64url(createHash('sha256').update(verifier).digest()) };
}

export interface AuthorizeInput {
  /** The id issued to this installation, or null for the first sign-in. */
  readonly clientId: string | null;
  readonly hostId: string;
  readonly redirectUri: string;
  readonly state: string;
  readonly nonce: string;
  readonly challenge: string;
}

export function authorizeUrl(endpoints: PlanEndpoints, input: AuthorizeInput): string {
  const url = new URL(endpoints.authorize);
  const set = (key: string, value: string): void => url.searchParams.set(key, value);
  set('client_id', input.clientId ?? NEW_CLIENT_ID);
  if (input.clientId === null) set('agent_name_hint', AGENT_NAME);
  set('ext_agent_host_id', input.hostId);
  set('response_type', 'code');
  set('redirect_uri', input.redirectUri);
  set('scope', PLAN_SCOPE);
  set('resource', PLAN_RESOURCE);
  set('state', input.state);
  set('nonce', input.nonce);
  set('code_challenge', input.challenge);
  set('code_challenge_method', 'S256');
  return url.toString();
}

export interface TokenSet {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly idToken: string | null;
  /** Epoch ms. */
  readonly expiresAt: number;
  /** What was granted, or null when the answer did not say (a refresh keeps what was granted before). */
  readonly scope: string | null;
}

async function postForm(fetchFn: typeof fetch, url: string, form: Record<string, string>): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetchFn(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams(form).toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new PlanAuthError('unreachable', 'OpenAI could not be reached');
  }
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const raw = data['error'];
    const code = typeof raw === 'string' ? raw : typeof (raw as { code?: unknown } | null)?.code === 'string' ? (raw as { code: string }).code : `http_${res.status}`;
    throw new PlanAuthError(code, `OpenAI sign-in said ${code} (${res.status})`, res.status);
  }
  return data;
}

function tokenSet(data: Record<string, unknown>, now: number, oldRefresh: string | null): TokenSet {
  const accessToken = data['access_token'];
  const refreshToken = typeof data['refresh_token'] === 'string' && data['refresh_token'] !== '' ? data['refresh_token'] : oldRefresh;
  if (typeof accessToken !== 'string' || accessToken === '' || refreshToken === null) throw new PlanAuthError('bad_response', 'OpenAI sent no tokens');
  const seconds = typeof data['expires_in'] === 'number' && data['expires_in'] > 0 ? data['expires_in'] : 3600;
  return {
    accessToken,
    refreshToken,
    idToken: typeof data['id_token'] === 'string' ? data['id_token'] : null,
    expiresAt: now + seconds * 1000,
    scope: typeof data['scope'] === 'string' ? data['scope'] : null,
  };
}

export async function exchangeCode(
  fetchFn: typeof fetch,
  endpoints: PlanEndpoints,
  input: { clientId: string; code: string; verifier: string; redirectUri: string },
  now: number = Date.now(),
): Promise<TokenSet> {
  const data = await postForm(fetchFn, endpoints.token, {
    grant_type: 'authorization_code',
    client_id: input.clientId,
    code: input.code,
    code_verifier: input.verifier,
    redirect_uri: input.redirectUri,
    resource: PLAN_RESOURCE,
  });
  return tokenSet(data, now, null);
}

export async function refreshTokens(
  fetchFn: typeof fetch,
  endpoints: PlanEndpoints,
  input: { clientId: string; refreshToken: string },
  now: number = Date.now(),
): Promise<TokenSet> {
  const data = await postForm(fetchFn, endpoints.token, {
    grant_type: 'refresh_token',
    client_id: input.clientId,
    refresh_token: input.refreshToken,
    resource: PLAN_RESOURCE,
  });
  return tokenSet(data, now, input.refreshToken);
}

/** Takes the sign-in back at OpenAI. Best effort: the local copy is deleted whatever this answers. */
export async function revokeRefreshToken(fetchFn: typeof fetch, endpoints: PlanEndpoints, input: { clientId: string; refreshToken: string }): Promise<boolean> {
  try {
    const res = await fetchFn(endpoints.revoke, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: input.refreshToken, token_type_hint: 'refresh_token', client_id: input.clientId }).toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return res.ok;
  } catch {
    return false;
  }
}

function decodePart(part: string): Record<string, unknown> {
  const data = JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as unknown;
  if (typeof data !== 'object' || data === null) throw new PlanAuthError('bad_id_token', 'The identity token is not readable');
  return data as Record<string, unknown>;
}

/** Checks the identity token is OpenAI's, for this app, fresh, and answers this very sign-in. Returns who signed in. */
export async function checkIdToken(
  fetchFn: typeof fetch,
  endpoints: PlanEndpoints,
  idToken: string,
  expect: { clientId: string; nonce: string; now?: number },
): Promise<{ email: string | null }> {
  const fail = (why: string): never => {
    throw new PlanAuthError('bad_id_token', `The identity token was not accepted: ${why}`);
  };
  const parts = idToken.split('.');
  if (parts.length !== 3) return fail('it is not a signed token');
  const [head, body, signature] = parts as [string, string, string];
  const header = decodePart(head);
  if (header['alg'] !== 'RS256') return fail('unexpected signing method');
  let keys: Array<Record<string, unknown>> = [];
  try {
    const res = await fetchFn(endpoints.jwks, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    keys = ((await res.json()) as { keys?: Array<Record<string, unknown>> }).keys ?? [];
  } catch {
    return fail('the signing keys could not be read');
  }
  const jwk = keys.find((k) => k['kid'] === header['kid']) ?? (keys.length === 1 && header['kid'] === undefined ? keys[0] : undefined);
  if (jwk === undefined) return fail('it was signed with an unknown key');
  const key = createPublicKey({ key: jwk as unknown as JsonWebKey, format: 'jwk' });
  if (!verify('RSA-SHA256', Buffer.from(`${head}.${body}`), key, Buffer.from(signature, 'base64url'))) return fail('the signature does not match');
  const claims = decodePart(body);
  const now = (expect.now ?? Date.now()) / 1000;
  const audience = claims['aud'];
  if (claims['iss'] !== endpoints.issuer) return fail('wrong issuer');
  if (!(audience === expect.clientId || (Array.isArray(audience) && audience.includes(expect.clientId)))) return fail('it is for another app');
  if (typeof claims['exp'] !== 'number' || claims['exp'] < now - 60) return fail('it has expired');
  if (claims['nonce'] !== expect.nonce) return fail('it does not belong to this sign-in');
  return { email: typeof claims['email'] === 'string' ? claims['email'] : null };
}
