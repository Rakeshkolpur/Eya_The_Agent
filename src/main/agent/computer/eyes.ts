import type { AIChatMessage, AICompletion, AIProvider, AIToolSpec } from '@main/providers/ai/AIProvider';
import { rootLogger } from '@main/logging/logger';

const log = rootLogger.child('computer.eyes');

/** Eya cannot do it, and the reason is for the person to read. */
export class CannotWork extends Error {
  constructor(readonly userMessage: string) {
    super(userMessage);
    this.name = 'CannotWork';
  }
}

export const NO_EYES = 'I have no AI that can see the screen yet. Open the ▾ menu at the top and sign in with ChatGPT, or add an API key.';

/**
 * Asks an AI that can see, in the order given (the person's ChatGPT plan first): the next one stands in when one fails. The local AI is never in the
 * list: it cannot see.
 */
export function createEyes(providers: () => readonly AIProvider[], whyNone: () => string = () => NO_EYES) {
  return async (messages: readonly AIChatMessage[], tools: readonly AIToolSpec[], signal?: AbortSignal): Promise<AICompletion> => {
    const list = providers();
    if (list.length === 0) throw new CannotWork(whyNone());
    let last: unknown;
    for (const provider of list) {
      try {
        return await provider.complete(messages, tools, { failFast: list.length > 1, ...(signal !== undefined ? { signal } : {}) });
      } catch (err) {
        if (signal?.aborted === true) throw err;
        last = err;
        log.warn('an AI could not look at the screen', { provider: provider.name, err: err instanceof Error ? err.message.slice(0, 200) : String(err) });
      }
    }
    throw last;
  };
}
