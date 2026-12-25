import { DesktopView } from './DesktopView';
import { Workspace } from './Workspace';
import React, { useEffect, useState } from 'react';
import type { AppPage, EyaControl } from '../control';
import { Icon } from '../ui/icons';
import { ShareConsent } from '../ui/ShareConsent';
import { Spinner } from '../ui/widgets';
import { LiveBadge, Timeline, useLastRun } from './HomePage';

/** Optional preview. The main process handles automatic checks for voice and text actions. */
export function ScreenPage(props: { c: EyaControl; go: (page: AppPage) => void }) {
  // Your real screen opens first. The private desktop (a separate computer inside Eya, which cannot see or touch yours) is behind its own button.
  const [view, show] = useState<'checking' | 'real' | 'private' | 'browser'>('checking');
  useEffect(() => {
    let here = true;
    // A private desktop that is still running takes Eya's tools away from your desktop, so it is shown (and can be ended there); otherwise your real screen.
    void window.desktop({ op: 'status' })
      .then((s) => s.state !== 'stopped', () => false)
      .then((running) => {
        if (here) show(running ? 'private' : 'real');
      });
    return () => {
      here = false;
    };
  }, []);
  if (view === 'checking') return <div className="screen-page" />;
  if (view === 'private') return <DesktopView browser={() => show('browser')} host={() => show('real')} />;
  if (view === 'browser') return <><button onClick={() => show('private')}>Return to desktop</button><Workspace host={() => show('real')} /></>;
  return (
    <HostScreen
      {...props}
      openPrivate={() => {
        props.c.stopShare();
        show('private');
      }}
    />
  );
}

function HostScreen({ c, go, openPrivate }: { c: EyaControl; go: (page: AppPage) => void; openPrivate: () => void }): React.ReactElement {
  const [question, setQuestion] = useState('');
  // Which answer the right side shows: the work Eya was asked to do, or the last quick look.
  const [shown, setShown] = useState<'do' | 'look'>('do');
  const { share, frame, screenAsk: ask } = c;
  const paused = share.paused;
  const last = useLastRun(c);
  const doing = c.agent.working;
  const looking = ask.phase === 'working';
  const busy = doing || looking;
  const canLook = share.active && paused === null && !busy;

  const send = (): void => {
    const q = question.trim();
    if (q === '' || busy) return;
    setQuestion('');
    setShown('do');
    void c.submit(q, undefined, { agent: true });
  };
  const look = (mode: 'analyze' | 'explain' | 'next'): void => {
    setShown('look');
    c.askScreen({ mode });
  };

  const statusPill = !share.active ? (
    <span className="share-pill off">Screen sharing off</span>
  ) : paused !== null ? (
    <span className="share-pill paused">Paused · {paused.app} is showing</span>
  ) : (
    <span className="share-pill on">
      <span className="status-dot live" />
      {frame?.localOnly ? "Watching locally" : "Screen Active"}
    </span>
  );


  return (
    <div className="screen-page">
      <div className="page-head">
        <h1>Live Screen</h1>
        <span className="mem-spacer" />
        {statusPill}
        {share.active && (
          <button
            type="button"
            className="btn danger"
            onClick={() => {
              c.stopShare();
            }}
          >
            Stop sharing
          </button>
        )}
        <button type="button" className="btn" onClick={openPrivate} title="A separate computer inside Eya with its own mouse. It cannot see or use your desktop.">
          Private desktop
        </button>
      </div>

      {!share.active ? (
        <div className="screen-off">
          <div className="card screen-off-card">
            <ShareConsent onStart={c.startShare} />
            {share.stopped !== undefined && share.stopped !== 'user' && share.message !== undefined && <div className="screen-stopped">{share.message}</div>}
          </div>
          <div className="card screen-off-side">
            <div className="card-head">
              <h2>What you can do</h2>
            </div>
            <ul className="side-steps">
              <li>
                <Icon name="check" size={15} /> Tell Eya what to do: she sees your screen and does the work (open a site, click, type, find a file).
              </li>
              <li>
                <Icon name="check" size={15} /> Ask “what is on my screen?” or “what should I do next?”.
              </li>
              <li>
                <Icon name="check" size={15} /> Press the mic and just talk: she sees the same screen while you speak.
              </li>
              <li>
                <Icon name="check" size={15} /> Capture saves a picture on your Desktop.
              </li>
            </ul>
          </div>
        </div>
      ) : (
        <div className="screen-body">
          <section className="screen-main">
            <div className={`screen-view ${paused !== null ? 'paused' : ''}`}>
              {paused !== null ? (
                <div className="screen-pause">
                  <Icon name="lock" size={30} />
                  <div className="screen-pause-title">Paused</div>
                  <div>
                    {paused.app} is open and Chats are OFF for it, so I am not looking at the screen. It carries on by itself when it is closed.
                  </div>
                </div>
              ) : frame !== null ? (
                <img className="screen-img" src={`data:image/jpeg;base64,${frame.jpeg}`} alt="What Eya can see on your screen" />
              ) : (
                <div className="screen-wait">Waiting for the first picture…</div>
              )}
            </div>
            <div className="ask-bar">
              <input
                className="ask-input"
                value={question}
                placeholder="Tell Eya what to do — she sees this screen and does the work…"
                spellCheck={false}
                disabled={busy}
                onChange={(e) => setQuestion(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') send();
                }}
              />
              <button type="button" className={`ask-mic ${c.talk !== 'off' ? 'on' : ''}`} onClick={c.toggleTalk} disabled={c.talk === 'off' && !c.voiceOn} title={c.talk === 'off' ? 'Talk to Eya about this screen' : 'End the conversation'} aria-label="Talk to Eya about this screen">
                <Icon name="mic" size={18} />
              </button>
              {doing ? (
                <button type="button" className="ask-send" onClick={c.stopAll} title="Stop what Eya is doing" aria-label="Stop">
                  <Icon name="stop" size={16} />
                </button>
              ) : (
                <button type="button" className="ask-send" onClick={send} disabled={busy || question.trim() === ''} title="Send to Eya" aria-label="Send to Eya">
                  <Icon name="send" size={17} />
                </button>
              )}
            </div>
            <div className="screen-actions">
              <button type="button" className="btn" disabled={!canLook} onClick={() => look('analyze')}>
                <Icon name="screen" size={15} /> Analyze
              </button>
              <button type="button" className="btn" disabled={!canLook} onClick={() => look('explain')}>
                <Icon name="info" size={15} /> Explain
              </button>
              <button type="button" className="btn" disabled={!canLook} onClick={() => look('next')}>
                <Icon name="bolt" size={15} /> What next?
              </button>
              <button type="button" className="btn" disabled={paused !== null} onClick={c.captureScreen} title="Save a picture of the screen on your Desktop">
                <Icon name="file" size={15} /> Capture
              </button>
            </div>
            {ask.note !== '' && <div className="screen-note">{ask.note}</div>}
          </section>

          <aside className="card screen-side">
            <div className="card-head">
              <h2>{doing ? 'Eya is working…' : looking ? 'Eya is looking…' : shown === 'look' && ask.phase === 'done' ? 'Eya says' : 'Eya at work'}</h2>
              <LiveBadge c={c} />
            </div>
            {shown === 'do' || doing ? (
              <Timeline c={c} go={go} last={last} />
            ) : (
              <>
                {looking && (
                  <ul className="side-steps">
                    <li className="running">
                      <Spinner /> Looking at your screen and reading it…
                    </li>
                  </ul>
                )}
                {ask.phase === 'done' && (
                  <div className="screen-answer">
                    {ask.answer}
                    <button type="button" className="btn small" onClick={c.speakAnswer}>
                      Read it aloud
                    </button>
                  </div>
                )}
                {ask.phase === 'error' && <div className="screen-error">{ask.error}</div>}
              </>
            )}
            <div className="side-foot">
              Eya sees your screen about once a second while this is on. Pictures are only used to answer you and are never saved. {c.talk === 'on' ? 'Live conversation is on: she sees this screen while you speak.' : ''}
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
