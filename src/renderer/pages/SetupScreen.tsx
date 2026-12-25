import React, { useEffect, useState } from 'react';
import '../app.css';
import '../shell.css';
import { ALL_ALLOWED } from '../../shared/access';
import type { AccessAllow } from '../../shared/access';
import type { EyaControl } from '../control';
import { AccessSwitches } from '../ui/AccessSwitches';
import { Icon } from '../ui/icons';
import { getTheme } from '../ui/prefs';
import { SettingRow } from '../ui/widgets';

/**
 * Shown once, the first time Eya starts: what she may do on this PC, and which AI answers. Nothing is allowed until the person presses the
 * button, and everything here can be changed later in Settings.
 */
export function SetupScreen({ c, onAllow }: { c: EyaControl; onAllow: (allow: AccessAllow) => Promise<void> }): React.ReactElement {
  const [allow, setAllow] = useState<AccessAllow>(ALL_ALLOWED);
  const [key, setKey] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const ollama = c.localAi;
  const hasKey = (c.geminiKeys?.entries.length ?? 0) > 0 || (c.geminiKey !== null && c.geminiKey.source !== 'none') || (c.backupAi?.entries.length ?? 0) > 0;

  useEffect(() => {
    void c.refreshLocalAi().catch(() => undefined);
    // (looked once when the screen opens)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const start = async (): Promise<void> => {
    setBusy(true);
    setNote('');
    try {
      let restart = false;
      if (key.trim() !== '') {
        const saved = await c.addGeminiKeys({ name: 'My key', key: key.trim() });
        if (!saved.ok) {
          // The key was not accepted: say why and stay here, so it can be corrected or removed.
          setNote(saved.message);
          return;
        }
        restart = saved.status.pendingRestart;
      }
      await onAllow(allow);
      // A first key switches some things on only from the next start.
      if (restart && c.settings?.info.packaged === true) c.relaunch();
    } catch {
      setNote('That could not be saved. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`appwin ${getTheme() === 'dark' ? 'dark' : 'light'}`}>
      <div className="setup scroll">
        <div className="setup-head">
          <h1>Welcome to Eya</h1>
          <button type="button" className="tb-btn close" onClick={() => c.setWindowMode('bubble')} title="Decide later (Eya waits as a bubble)" aria-label="Decide later">
            <Icon name="close" size={16} />
          </button>
        </div>
        <p className="setup-lead">Choose what Eya may do on this PC. You are asked only once, and you can change it any time in Settings.</p>

        <div className="card setup-card">
          <AccessSwitches allow={allow} onChange={setAllow} />
          <div className="set-note">
            <Icon name="shield" size={15} />
            <span>
              Sending a message, posting, buying and deleting are still asked every time. WhatsApp and other chat apps stay off until you turn them on in Settings → Privacy &amp; Chats.
            </span>
          </div>
        </div>

        <div className="card setup-card">
          <h2>Which AI answers</h2>
          <SettingRow name="Ollama (free, runs on this PC)" desc={ollama === null ? 'Looking…' : ollama.state === 'connected' ? ollama.message : `${ollama.message} You can set it up later.`}>
            <span className={`local-dot ${ollama?.state ?? 'checking'}`} aria-hidden="true" />
            <span className="local-state">{ollama === null ? 'Checking' : ollama.state === 'connected' ? 'Connected' : 'Not found'}</span>
          </SettingRow>
          <SettingRow name={hasKey ? 'Gemini key (a key is already set)' : 'Gemini key (optional)'} desc="For harder tasks, reading the screen and live voice. Get your own at aistudio.google.com/apikey. It is stored encrypted on this PC.">
            <input className="ask-input" type="password" autoComplete="off" spellCheck={false} value={key} placeholder="AIza…" aria-label="Gemini API key" onChange={(e) => setKey(e.target.value)} />
          </SettingRow>
          <div className="set-note">
            <Icon name="info" size={15} />
            <span>With an AI key, what you ask (and the screen, when she looks) is sent to that AI company. Opening apps, files and websites needs no AI. More AI keys can be added in Settings.</span>
          </div>
        </div>

        {note !== '' && (
          <div className="set-note bad">
            <Icon name="info" size={15} />
            <span>{note}</span>
          </div>
        )}
        <div className="setup-actions">
          <button type="button" className="btn primary" disabled={busy} onClick={() => void start()}>
            {busy ? 'Saving…' : 'Allow and start'}
          </button>
        </div>
      </div>
    </div>
  );
}
