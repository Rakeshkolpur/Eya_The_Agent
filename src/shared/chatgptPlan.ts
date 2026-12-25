/**
 * "Continue with ChatGPT": the person signs in with their own ChatGPT account and Eya uses the AI allowance of their plan,
 * through OpenAI's official sign-in for open-source apps (no API key, nothing billed to a card). What the Settings page is told about it.
 */

/** Where the person sees and limits what Eya has used of their plan. */
export const CHATGPT_USAGE_URL = 'https://chatgpt.com/settings/usage';

export type ChatGptPlanState =
  /** Not signed in. */
  | 'off'
  /** The browser is open and Eya is waiting for the person to approve. */
  | 'connecting'
  | 'connected'
  /** The sign-in ran out or was taken back: the person has to press the button again. */
  | 'sign-in-again';

export interface ChatGptModel {
  /** What is sent to OpenAI. */
  readonly slug: string;
  /** What the person sees. */
  readonly name: string;
}

export interface ChatGptPlanStatus {
  readonly state: ChatGptPlanState;
  /** The account that is signed in, to show which one it is. */
  readonly email: string | null;
  readonly model: string | null;
  readonly models: readonly ChatGptModel[];
  /** Signed in AND switched on: Eya asks ChatGPT first. */
  readonly useForAnswers: boolean;
  /** The one-time "You're using your ChatGPT plan" card has not been closed yet. */
  readonly showWelcome: boolean;
  /** Whether Windows can protect the sign-in on this account (it is never saved unprotected). */
  readonly canSave: boolean;
}

export interface ChatGptPlanResult {
  readonly ok: boolean;
  readonly message: string;
  readonly status: ChatGptPlanStatus;
}

export type ChatGptPlanChange =
  | { readonly kind: 'model'; readonly model: string }
  | { readonly kind: 'use'; readonly on: boolean }
  | { readonly kind: 'welcome-seen' };
