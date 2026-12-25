import { parseLocalIntent } from '@main/local/localIntents';
import type { ComputerStep } from './computerAgent';

/**
 * Requests with only one possible way of doing them ("open Chrome", "open YouTube", "search flights on Google"): done at once with the mouse and
 * keyboard, without waiting for any AI. Anything longer or unsure is left to the AI.
 */

export interface Quick {
  readonly say: string;
  readonly steps: readonly ComputerStep[];
  readonly done: string;
}

/** Two things asked at once, or something that needs a look: not a quick one. */
const MORE_THAN_ONE = /\b(and|then|after|also|download|send|message|file|folder|latest|last)\b|[,;]/i;

export function quickPlan(text: string, appNamed: (text: string) => string | null): Quick | null {
  const asked = text.trim();
  if (asked === '' || asked.length > 120 || MORE_THAN_ONE.test(asked)) return null;
  const app = appNamed(asked);
  if (app !== null) return { say: `Opening ${app}`, steps: [{ do: 'open', app }], done: `${app} is open.` };
  const intent = parseLocalIntent(asked);
  if (intent === null || (intent.kind !== 'open_site' && intent.kind !== 'search') || intent.browser !== undefined) return null;
  // ("search 12345" with a court's site open means that site's own box: only a search whose place is named is done blind)
  if (intent.kind === 'search' && !intent.site.names.some((name) => asked.toLowerCase().includes(name))) return null;
  return intent.kind === 'open_site'
    ? { say: `Opening ${intent.label}`, steps: [{ do: 'goto', text: intent.url }], done: `I opened ${intent.label}.` }
    : { say: `Searching ${intent.site.label}`, steps: [{ do: 'goto', text: intent.url }], done: `Here is what ${intent.site.label} shows for ${intent.query}.` };
}
