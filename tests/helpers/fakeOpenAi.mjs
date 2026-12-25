// A pretend OpenAI for tests, on 127.0.0.1: the "Continue with ChatGPT" sign-in (authorize, token, keys, revoke), the model list and a
// streaming /v1/responses. It checks what the real one checks: PKCE, one-time codes, refresh tokens that are replaced on every use.
import { createServer } from 'node:http';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';

const b64 = (value) => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');

export async function startFakeOpenAi(options = {}) {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const wrong = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const state = {
    /** What to do at the next sign-in: null, 'deny', 'no-plan', 'bad-signature', 'bad-nonce', 'wrong-state', 'never'. */
    mode: null,
    refreshDead: false,
    expiresIn: 3600,
    authorizeRequests: [],
    tokenRequests: [],
    revoked: [],
    responses: [],
    refreshes: 0,
    /** (body, index) => events[] | { status, body } — what the pretend model answers. */
    answer: options.answer ?? (() => textAnswer('Hello from the pretend ChatGPT.')),
    models: options.models ?? [
      { slug: 'gpt-test-large', display_name: 'GPT Test Large', visibility: 'list' },
      { slug: 'gpt-test-hidden', display_name: 'Hidden', visibility: 'hide' },
      { slug: 'gpt-test-small', display_name: 'GPT Test Small', visibility: 'list' },
    ],
  };
  const codes = new Map();
  // (options.access: a token that is already good, for tests that skip the sign-in)
  let current = { access: options.access ?? null, refresh: null };
  let base = '';

  const idToken = (clientId, nonce, key = privateKey) => {
    const head = b64({ alg: 'RS256', kid: 'test-key', typ: 'JWT' });
    const body = b64({ iss: base, aud: clientId, sub: 'user-1', email: 'person@example.com', nonce, exp: Math.floor(Date.now() / 1000) + 3600 });
    return `${head}.${body}.${sign('RSA-SHA256', Buffer.from(`${head}.${body}`), key).toString('base64url')}`;
  };
  const issue = () => {
    current = { access: `access-${randomUUID()}`, refresh: `refresh-${randomUUID()}` };
    return { access_token: current.access, refresh_token: current.refresh, token_type: 'Bearer', expires_in: state.expiresIn, scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct' };
  };

  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      const url = new URL(req.url, base);
      const json = (status, body) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (url.pathname === '/api/accounts/authorize') {
        const q = Object.fromEntries(url.searchParams);
        state.authorizeRequests.push(q);
        if (state.mode === 'never') return json(200, {});
        const back = new URL(q.redirect_uri);
        back.searchParams.set('state', state.mode === 'wrong-state' ? 'somebody-else' : q.state);
        if (state.mode === 'deny') back.searchParams.set('error', 'access_denied');
        else {
          const clientId = q.client_id === 'dynamic_agent_client' ? 'oaiapp_test_1' : q.client_id;
          const code = `code-${randomUUID()}`;
          codes.set(code, { q, clientId, mode: state.mode });
          back.searchParams.set('code', code);
          if (q.client_id === 'dynamic_agent_client') back.searchParams.set('client_id', clientId);
        }
        res.writeHead(302, { location: back.toString() });
        return res.end();
      }
      if (url.pathname === '/api/accounts/oauth/token') {
        const form = Object.fromEntries(new URLSearchParams(raw));
        state.tokenRequests.push(form);
        if (form.grant_type === 'authorization_code') {
          const grant = codes.get(form.code);
          codes.delete(form.code);
          const challenge = createHash('sha256').update(form.code_verifier ?? '').digest('base64url');
          if (!grant || form.client_id !== grant.clientId || form.redirect_uri !== grant.q.redirect_uri || challenge !== grant.q.code_challenge) return json(400, { error: 'invalid_grant' });
          const tokens = issue();
          if (grant.mode === 'no-plan') tokens.scope = 'openid profile email offline_access';
          tokens.id_token = idToken(grant.clientId, grant.mode === 'bad-nonce' ? 'another' : grant.q.nonce, grant.mode === 'bad-signature' ? wrong : privateKey);
          return json(200, tokens);
        }
        state.refreshes += 1;
        if (state.refreshDead || form.refresh_token !== current.refresh) return json(400, { error: 'invalid_grant' });
        const tokens = issue();
        delete tokens.scope;
        return json(200, tokens);
      }
      if (url.pathname === '/.well-known/jwks.json') return json(200, { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'test-key', alg: 'RS256', use: 'sig' }] });
      if (url.pathname === '/api/accounts/oauth/revoke') {
        state.revoked.push(Object.fromEntries(new URLSearchParams(raw)));
        current = { access: null, refresh: null };
        return json(200, {});
      }
      if (req.headers.authorization !== `Bearer ${current.access}`) return json(401, { detail: 'not signed in' });
      if (url.pathname === '/v1/models') return json(200, { models: state.models });
      if (url.pathname === '/v1/responses' && req.method === 'POST') {
        const body = JSON.parse(raw);
        state.responses.push(body);
        // (the answer may be a promise, for a model that takes its time)
        void Promise.resolve(state.answer(body, state.responses.length - 1)).then((answer) => {
          // (a stuck connection: nothing is ever sent back)
          if (answer === 'silent') return undefined;
          if (!Array.isArray(answer)) return json(answer.status, answer.body);
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          for (const event of answer) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
          return res.end();
        });
        return undefined;
      }
      return json(404, { detail: 'nothing here' });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    state,
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}

const completed = { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 20, output_tokens: 5, total_tokens: 25 } } };

export function textAnswer(text) {
  const half = Math.ceil(text.length / 2);
  return [
    { type: 'response.created', response: {} },
    { type: 'response.output_text.delta', delta: text.slice(0, half) },
    { type: 'response.output_text.delta', delta: text.slice(half) },
    { type: 'response.output_item.done', item: { type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] } },
    completed,
  ];
}

export function toolAnswer(name, args, namespace = 'eya') {
  return [
    { type: 'response.output_item.done', item: { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'sealed-thoughts' } },
    { type: 'response.output_item.done', item: { type: 'function_call', id: 'fc_1', call_id: 'call_abc123', name, arguments: JSON.stringify(args), status: 'completed', namespace } },
    completed,
  ];
}
