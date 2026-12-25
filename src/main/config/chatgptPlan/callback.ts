import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { PlanAuthError } from './oauth';

/**
 * The one-time page the browser is sent back to after the person approves: a server on 127.0.0.1 only, on a free port, that accepts one
 * answer carrying the `state` this sign-in started with, and then closes.
 */
export interface CallbackServer {
  readonly redirectUri: string;
  /** The browser's answer. Rejects when the time runs out or the sign-in is cancelled. */
  wait(state: string, timeoutMs: number, signal: AbortSignal): Promise<URLSearchParams>;
  close(): void;
}

const PAGE = (text: string): string =>
  `<!doctype html><meta charset="utf-8"><title>Eya</title><body style="font:16px system-ui;margin:4rem auto;max-width:28rem;text-align:center"><h1 style="font-size:1.3rem">Eya</h1><p>${text}</p></body>`;

export async function startCallbackServer(): Promise<CallbackServer> {
  let deliver: ((params: URLSearchParams) => void) | null = null;
  let expected: string | null = null;
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const answer = (status: number, text: string): void => {
      res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', connection: 'close' });
      res.end(PAGE(text));
    };
    if (req.method !== 'GET' || url.pathname !== '/auth/callback') return answer(404, 'Nothing here.');
    // (a request that does not carry this sign-in's state is ignored: it must not end the wait)
    if (expected === null || url.searchParams.get('state') !== expected || deliver === null) return answer(400, 'This sign-in link is not the current one. Go back to Eya and try again.');
    const give = deliver;
    deliver = null;
    answer(200, url.searchParams.get('error') !== null ? 'Sign-in was not approved. You can close this tab.' : 'Thank you. You can close this tab and go back to Eya.');
    give(url.searchParams);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  const close = (): void => {
    server.close();
    server.closeAllConnections();
  };
  return {
    redirectUri: `http://127.0.0.1:${port}/auth/callback`,
    wait: (state, timeoutMs, signal) =>
      new Promise((resolve, reject) => {
        const done = (): void => {
          clearTimeout(timer);
          signal.removeEventListener('abort', onAbort);
        };
        const onAbort = (): void => {
          done();
          deliver = null;
          reject(new PlanAuthError('cancelled', 'Sign-in was cancelled'));
        };
        const timer = setTimeout(() => {
          done();
          deliver = null;
          reject(new PlanAuthError('timeout', 'Nobody approved the sign-in in time'));
        }, timeoutMs);
        if (signal.aborted) return onAbort();
        signal.addEventListener('abort', onAbort, { once: true });
        expected = state;
        deliver = (params) => {
          done();
          resolve(params);
        };
      }),
    close,
  };
}
