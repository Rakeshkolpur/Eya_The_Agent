import { rootLogger } from '@main/logging/logger';

const log = rootLogger.child('ai.screen');

/** Anything that can answer a question about a picture. */
export interface PictureReader {
  analyzeFile(dataBase64: string, mimeType: string, question: string): Promise<string>;
}

export interface ScreenBrainDeps {
  /** The person's ChatGPT plan, when it is signed in, switched on and a cloud AI is allowed; null otherwise. */
  readonly plan: () => PictureReader | null;
  readonly gemini: PictureReader & { hasKey(): boolean };
}

/**
 * Who reads a picture of the screen: the one asked first, and the other when it fails or says nothing. (Gemini alone once took
 * 12 seconds for one look: two of its models answered "high demand" before a third one read the picture.)
 */
export function createScreenBrain(deps: ScreenBrainDeps, first: 'plan' | 'gemini'): PictureReader & { hasKey(): boolean } {
  const readers = (): Array<readonly [string, PictureReader]> => {
    const plan = deps.plan();
    const both: Array<readonly [string, PictureReader | null]> = [
      ['chatgpt', plan],
      ['gemini', deps.gemini.hasKey() ? deps.gemini : null],
    ];
    if (first === 'gemini') both.reverse();
    return both.filter((entry): entry is readonly [string, PictureReader] => entry[1] !== null);
  };
  return {
    hasKey: () => readers().length > 0,
    async analyzeFile(dataBase64, mimeType, question) {
      const list = readers();
      if (list.length === 0) throw new Error('No AI that can see the screen is set up: connect ChatGPT or add a Gemini key in Settings.');
      let failed: unknown = null;
      for (const [who, reader] of list) {
        try {
          const answer = await reader.analyzeFile(dataBase64, mimeType, question);
          if (answer.trim() !== '') return answer;
        } catch (err) {
          failed = err;
          log.warn('could not read the picture', { who, err: (err instanceof Error ? err.message : String(err)).slice(0, 160) });
        }
      }
      if (failed !== null) throw failed;
      return '';
    },
  };
}
