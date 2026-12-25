import React, { useState } from 'react';
import type { ChatGptPlanResult } from '../../shared/chatgptPlan';
import type { EyaControl } from '../control';
import { Icon } from '../ui/icons';
import { SettingRow, Toggle } from '../ui/widgets';

/**
 * Settings → ChatGPT: "Continue with ChatGPT", so Eya uses the person's own ChatGPT plan as her AI. Says which account is signed in,
 * that requests use the plan, where to see the usage, and lets the person switch it off or sign out.
 */
export function ChatGptPlanCard({ c }: { c: EyaControl }): React.ReactElement {
  const plan = c.chatgptPlan;
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const run = (work: Promise<ChatGptPlanResult>): void => {
    setBusy(true);
    setNote(null);
    void work
      .then((r) => setNote(r.message === '' ? null : { ok: r.ok, text: r.message }))
      .catch(() => setNote({ ok: false, text: "That didn't work. Try again in a moment." }))
      .finally(() => setBusy(false));
  };

  if (plan === null) return <div className="set-note">Looking…</div>;
  const connected = plan.state === 'connected';

  return (
    <>
      <h3 className="set-sub">Your ChatGPT account</h3>
      <div className="set-note">
        <Icon name="info" size={15} />
        <span>
          Sign in with your own ChatGPT account and Eya uses your plan as her AI: no API key, and nothing is billed to a card. What she uses counts against your
          plan's limit, which your other apps on the plan share. When Eya looks at your screen, the picture goes to ChatGPT (Gemini if ChatGPT cannot). The live voice call still uses Gemini.
        </span>
      </div>

      {plan.state === 'connecting' ? (
        <SettingRow name="Waiting for you" desc="Approve in the browser window that opened, then come back here.">
          <button type="button" className="btn" onClick={() => c.cancelChatGpt()}>
            Cancel
          </button>
        </SettingRow>
      ) : !connected ? (
        <SettingRow
          name={plan.state === 'sign-in-again' ? 'Your sign-in ended' : 'Not connected'}
          desc="Your browser opens on OpenAI's page; you approve there. Eya never sees your password."
        >
          <button type="button" className="btn primary" disabled={busy || !plan.canSave} onClick={() => run(c.connectChatGpt())}>
            Continue with ChatGPT
          </button>
        </SettingRow>
      ) : (
        <>
          {plan.showWelcome && (
            <div className="set-note">
              <Icon name="bolt" size={15} />
              <span>
                <b>You're using your ChatGPT plan.</b> Eya's answers now come from it, and you can see what is used or set a limit in ChatGPT.{' '}
                <button type="button" className="btn small" onClick={() => run(c.changeChatGptPlan({ kind: 'welcome-seen' }))}>
                  Got it
                </button>
              </span>
            </div>
          )}
          <SettingRow name="Connected" desc={`${plan.email ?? 'Your ChatGPT account'} · ${plan.useForAnswers ? 'Using ChatGPT plan' : 'signed in, not used'}`}>
            <button type="button" className="btn" onClick={() => c.openChatGptUsage()}>
              Manage usage
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => run(c.disconnectChatGpt())}>
              Disconnect
            </button>
          </SettingRow>
          <SettingRow name="Use it for Eya's answers" desc="Off: you stay signed in, and Eya uses Gemini and your other AIs.">
            <Toggle on={plan.useForAnswers} label="Use my ChatGPT plan" onChange={(on) => run(c.changeChatGptPlan({ kind: 'use', on }))} />
          </SettingRow>
          {plan.models.length > 0 ? (
            <SettingRow name="Model" desc="What your plan offers. A bigger one thinks better and answers more slowly.">
              <select className="select" value={plan.model ?? ''} aria-label="ChatGPT plan model" onChange={(e) => run(c.changeChatGptPlan({ kind: 'model', model: e.target.value }))}>
                {plan.models.map((m) => (
                  <option key={m.slug} value={m.slug}>
                    {m.name}
                  </option>
                ))}
              </select>
            </SettingRow>
          ) : (
            <SettingRow name="Model" desc="OpenAI has not listed your plan's models yet.">
              <button type="button" className="btn" disabled={busy} onClick={() => run(c.changeChatGptPlan({ kind: 'refresh' }))}>
                Check again
              </button>
            </SettingRow>
          )}
        </>
      )}

      {note !== null && (
        <div className={`set-note ${note.ok ? '' : 'bad'}`}>
          <Icon name={note.ok ? 'info' : 'lock'} size={15} />
          <span>{note.text}</span>
        </div>
      )}
    </>
  );
}
