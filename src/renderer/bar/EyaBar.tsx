import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, PointerEvent as ReactPointerEvent, ReactElement, ReactNode } from 'react';
import type { AccessAllow } from '../../shared/access';
import type { BarPlaced } from '../../shared/ipcContract';
import type { EyaControl } from '../control';
import { NOTE_STAYS_MS, SECRET_WAIT, choicesFor, isReading, looksSecret } from '../../shared/barRules';
import { VOICE_PICKS } from '../../shared/constants';
import './bar.css';

/**
 * Eya as a bar at the top of the screen (the person can drag it anywhere): type or talk, and she does it on the screen with the cursor. While she works the box stays, so the next
 * thing can be typed or said, with what she is doing, a stop button and what is waiting under it. The small ▾ holds everything else: the ChatGPT
 * sign-in or an API key, and what she is allowed to do.
 */

interface Props {
  readonly c: EyaControl;
  /** Goes up each time the shortcut or the tray asks for the bar: the keyboard goes to its box. */
  readonly focusRequest: number;
}

/** Eya's own mark: a pointer in a round glow. */
function Orb({ busy, listening }: { readonly busy: boolean; readonly listening: boolean }): ReactElement {
  return (
    <span className={`eb-orb${busy ? ' is-busy' : ''}${listening ? ' is-listening' : ''}`} title="Drag to move me" aria-hidden="true">
      <svg viewBox="0 0 24 24" width="17" height="17">
        <path d="M5 3l14 7.5-6 1.7-3.2 5.8z" fill="#fff" />
      </svg>
    </span>
  );
}

const Icon = ({ d, size = 18 }: { readonly d: string; readonly size?: number }): ReactElement => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);
const MIC = 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM6 11a6 6 0 0 0 12 0M12 17v4';
const MIC_OFF = `${MIC}M4 4l16 16`;
const SPEAKER = 'M4 9.5v5h3.5L12 18V6L7.5 9.5zM15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11';
const SPEAKER_OFF = 'M4 9.5v5h3.5L12 18V6L7.5 9.5zM16 9.5l5 5M21 9.5l-5 5';
const DOWN = 'M6 9l6 6 6-6';
const EYE = 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z';
const SEND = 'M12 19V5M6 11l6-6 6 6';

function Switch({ on, label, hint, onChange }: { readonly on: boolean; readonly label: string; readonly hint: string; readonly onChange: (next: boolean) => void }): ReactElement {
  return (
    <label className="eb-switch">
      <span>
        <b>{label}</b>
        <small>{hint}</small>
      </span>
      <input type="checkbox" role="switch" checked={on} onChange={(e) => onChange(e.target.checked)} />
      <i aria-hidden="true" />
    </label>
  );
}

function Section({ title, children }: { readonly title: string; readonly children: ReactNode }): ReactElement {
  return (
    <section className="eb-section">
      <h3>{title}</h3>
      {children}
    </section>
  );
}

function Account({ c }: { readonly c: EyaControl }): ReactElement {
  const [key, setKey] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const plan = c.chatgptPlan;
  const gemini = c.geminiKeys?.entries ?? [];
  const openai = (c.backupAi?.entries ?? []).filter((e) => e.provider === 'openai' && e.source === 'saved');

  const connect = (): void => {
    setNote('Approve it in your browser…');
    void c.connectChatGpt().then((r) => setNote(r.message));
  };

  const save = (): void => {
    const value = key.trim();
    if (value === '' || busy) return;
    const done = (message: string, ok: boolean): void => {
      setBusy(false);
      setNote(message);
      if (ok) setKey('');
    };
    setBusy(true);
    setNote('Checking the key…');
    if (value.startsWith('AIza')) void c.addGeminiKeys({ name: 'My key', key: value }).then((r) => done(r.message, r.ok), () => done('I could not save that key.', false));
    else if (value.startsWith('sk-')) void c.saveBackupAi({ provider: 'openai', key: value }).then((r) => done(r.message, r.ok), () => done('I could not save that key.', false));
    else done('Paste a Gemini key (it starts with AIza) or an OpenAI key (it starts with sk-).', false);
  };

  return (
    <Section title="AI">
      {plan?.state === 'connected' ? (
        <div className="eb-row">
          <span className="eb-ok">ChatGPT: {plan.email ?? 'signed in'}</span>
          <button type="button" className="eb-link" onClick={() => void c.disconnectChatGpt().then((r) => setNote(r.message))}>
            Sign out
          </button>
        </div>
      ) : plan?.state === 'connecting' ? (
        <div className="eb-row">
          <span>Waiting for you in the browser…</span>
          <button type="button" className="eb-link" onClick={c.cancelChatGpt}>
            Cancel
          </button>
        </div>
      ) : (
        <button type="button" className="eb-primary" onClick={connect} disabled={plan !== null && !plan.canSave}>
          Continue with ChatGPT
        </button>
      )}
      {plan?.state === 'connected' && plan.models.length > 1 ? (
        <select className="eb-select" aria-label="ChatGPT model" value={plan.model ?? ''} onChange={(e) => void c.changeChatGptPlan({ kind: 'model', model: e.target.value })}>
          {plan.models.map((m) => (
            <option key={m.slug} value={m.slug}>
              {m.name}
            </option>
          ))}
        </select>
      ) : null}

      <div className="eb-row">
        <input
          type="password"
          className="eb-key"
          placeholder="…or paste an API key (Gemini or OpenAI)"
          aria-label="API key"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') save();
          }}
        />
        <button type="button" className="eb-small" onClick={save} disabled={busy || key.trim() === ''}>
          Save
        </button>
      </div>
      {gemini.map((e) => (
        <div className="eb-row" key={e.id}>
          <span className="eb-ok">Gemini key saved</span>
          <button type="button" className="eb-link" onClick={() => void c.removeGeminiKeyEntry(e.id).then((r) => setNote(r.message))}>
            Remove
          </button>
        </div>
      ))}
      {openai.map((e) => (
        <div className="eb-row" key={e.id}>
          <span className="eb-ok">OpenAI key saved ({e.hint})</span>
          <button type="button" className="eb-link" onClick={() => void c.removeBackupAi(e.id).then((r) => setNote(r.message))}>
            Remove
          </button>
        </div>
      ))}
      {note !== '' ? <p className="eb-note">{note}</p> : null}
    </Section>
  );
}

function Permissions({ c }: { readonly c: EyaControl }): ReactElement | null {
  const allow = c.access?.allow;
  if (allow === undefined) return null;
  const set = (patch: Partial<AccessAllow>): void => void c.changeAccess({ ...allow, ...patch });
  const laptop = allow.control && allow.files && allow.web;
  return (
    <Section title="Permissions">
      <Switch on={allow.screen} label="Share my screen" hint="Eya looks at your screen while she does a task." onChange={(on) => set({ screen: on })} />
      <Switch on={allow.mic} label="Microphone" hint="So you can talk to her." onChange={(on) => set({ mic: on })} />
      <Switch on={laptop} label="Control this laptop" hint="Mouse, keyboard, apps, files and websites. Buying and deleting still ask you." onChange={(on) => set({ control: on, files: on, web: on })} />
      {!(allow.screen && allow.mic && laptop) ? (
        <button type="button" className="eb-small" onClick={() => set({ screen: true, mic: true, control: true, files: true, web: true })}>
          Allow all
        </button>
      ) : null}
    </Section>
  );
}

function Voice({ c }: { readonly c: EyaControl }): ReactElement {
  return (
    <Section title="Her voice">
      <select className="eb-select" aria-label="Her voice" value={c.voicePick} onChange={(e) => c.changeVoicePick(e.target.value)}>
        {VOICE_PICKS.map((v) => (
          <option key={v.id} value={v.id}>
            {v.label}
          </option>
        ))}
      </select>
    </Section>
  );
}

function Notes({ c }: { readonly c: EyaControl }): ReactElement | null {
  const s = c.settings?.settings;
  if (s === undefined) return null;
  return (
    <Section title="Floating notes">
      <Switch on={s.floatingNotes} label="Show notes on the screen" hint="Summaries, explanations and other things to read appear in a black box by the bar. It closes by itself after 90 seconds." onChange={(on) => c.changeSettings({ floatingNotes: on })} />
      {s.floatingNotes ? (
        <>
          <label className="eb-range">
            <span>Solid</span>
            <input type="range" min={40} max={100} step={5} value={Math.round(s.noteOpacity * 100)} onChange={(e) => c.changeSettings({ noteOpacity: Number(e.target.value) / 100 })} aria-label="How solid the notes are" />
          </label>
        </>
      ) : null}
    </Section>
  );
}

/** A press that travels this far is a drag of the bar, not a click. */
const DRAG_FROM_PX = 5;

/** How long the drop-down takes to go (the same as its fade in bar.css). */
const MENU_GOES_MS = 120;

/** While she works, an empty box that has had the keyboard this long hands it back. */
const IDLE_BOX_MS = 10_000;

/** As tall as the box gets before it scrolls. */
const TALLEST = 168;

/**
 * The box is small while nothing much is in it; after two or three words it grows wide, and then taller line by line so that all of it can be read.
 * `wide` also holds the window's room open for a moment on the way back, so that the shrinking is not cut off.
 */
function useGrowingBox(box: React.RefObject<HTMLTextAreaElement | null>, text: string, always: boolean): { readonly wide: boolean; readonly room: boolean; readonly settled: boolean } {
  const [grown, setGrown] = useState(false);
  const [settled, setSettled] = useState(false);
  const [room, setRoom] = useState(false);
  const wide = grown || always;

  useLayoutEffect(() => {
    const el = box.current;
    if (text === '') setGrown(false);
    else if (!grown && (text.trim().split(/\s+/).length > 2 || text.includes('\n') || (el !== null && el.scrollWidth > el.clientWidth + 1))) setGrown(true);
  }, [box, text, grown]);

  // Lines wrap only once the box has finished growing sideways (before that, its height would jump).
  useEffect(() => {
    if (wide) {
      setRoom(true);
      const t = window.setTimeout(() => setSettled(true), 240);
      return () => window.clearTimeout(t);
    }
    setSettled(false);
    const t = window.setTimeout(() => setRoom(false), 260);
    return () => window.clearTimeout(t);
  }, [wide]);

  useLayoutEffect(() => {
    const el = box.current;
    if (el === null) return;
    el.style.height = '';
    if (settled) el.style.height = `${Math.min(el.scrollHeight, TALLEST)}px`;
  }, [box, text, settled]);

  return { wide, room: wide || room, settled };
}

export function EyaBar({ c, focusRequest }: Props): ReactElement {
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  // (the drop-down stays a moment after it is closed, to fade out)
  const [lingering, setLingering] = useState(false);
  const menuThere = open || lingering;
  // (where the bar is on the screen: which way what it shows opens)
  const [placed, setPlaced] = useState<BarPlaced | null>(null);
  const [hidden, setHidden] = useState<number | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  // (a password or a code typed here while she waits for one is not sent)
  const [warning, setWarning] = useState('');

  // (only a request being answered makes her busy: what the microphone picks up never does, on its own)
  const busy = c.state === 'working' || c.agent.working || c.pending > 0;
  const talking = c.micOn && c.access?.allow.mic === true;
  const [inBox, setInBox] = useState(false);
  // (she is waiting for the person to do their part: said so, in another colour, and the box is there to answer in)
  const yours = busy && c.agent.message.startsWith('Your turn:');
  const box = useGrowingBox(input, text, yours);
  const allow = c.access?.allow;
  const hasAi = c.chatgptPlan?.state === 'connected' || (c.geminiKeys?.entries.length ?? 0) > 0 || (c.geminiKey !== null && c.geminiKey.source !== 'none') || c.backupAi?.configured === true;
  const ready = hasAi && allow?.screen === true && allow.control;

  // The first start: the drop-down is open so the person can sign in and say what she may do.
  const decided = c.access?.decided;
  useEffect(() => {
    if (decided === false) setOpen(true);
  }, [decided]);

  useEffect(() => {
    if (focusRequest > 0) input.current?.focus();
  }, [focusRequest]);

  useEffect(() => window.eya.onBarPlaced?.((next) => setPlaced((was) => (was !== null && was.up === next.up && was.side === next.side && was.room === next.room ? was : next))), []);

  useEffect(() => {
    if (open) {
      setLingering(true);
      return undefined;
    }
    const timer = window.setTimeout(() => setLingering(false), MENU_GOES_MS);
    return () => window.clearTimeout(timer);
  }, [open]);

  // The drop-down closes when the person presses anywhere else: in another program or on the desktop (the window loses the keyboard), or on a part of
  // her own window that is not the drop-down.
  useEffect(() => {
    if (!open) return undefined;
    // (she has to hold the keyboard to notice it being taken away: also when the drop-down opened by itself. It is not typing: her work goes on.)
    window.eya.takeKeyboard(false);
    const away = (): void => setOpen(false);
    const press = (e: PointerEvent): void => {
      if ((e.target as Element).closest('.eb-menu, .eb-icon[aria-expanded]') === null) setOpen(false);
    };
    window.addEventListener('blur', away);
    document.addEventListener('pointerdown', press, true);
    return () => {
      window.removeEventListener('blur', away);
      document.removeEventListener('pointerdown', press, true);
    };
  }, [open]);

  /** Drag the bar by any part of it that is not a button. */
  const takeHold = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0 || (e.target as Element).closest('button') !== null) return;
    // (over words already typed, a drag selects them)
    if (e.target === input.current && input.current.value !== '') return;
    const from = { x: e.screenX, y: e.screenY };
    let dragging = false;
    const move = (m: PointerEvent): void => {
      if ((m.buttons & 1) === 0) return end();
      if (dragging || Math.hypot(m.screenX - from.x, m.screenY - from.y) < DRAG_FROM_PX) return;
      dragging = true;
      setOpen(false);
      // (how far the pointer came before this: the bar starts from where it was taken hold of, not from here)
      window.eya.dragWindow('start', { x: m.screenX - from.x, y: m.screenY - from.y });
    };
    const end = (): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      if (dragging) window.eya.dragWindow('end');
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };
  // She cannot use her keyboard while it is in this box: left empty, the box lets go of it.
  useEffect(() => {
    if (!busy || yours || !inBox || text !== '') return undefined;
    const timer = window.setTimeout(() => {
      input.current?.blur();
      window.eya.leaveKeyboard();
    }, IDLE_BOX_MS);
    return () => window.clearTimeout(timer);
  }, [busy, yours, inBox, text]);

  // What she said last, if it came after what was asked (and was not dismissed).
  // (a task she stopped before the end can be picked up with one press)
  const [since] = useState(() => Date.now()); // (what was said before the bar was opened stays in the chat)
  const last = [...c.thread].reverse().find((m) => m.role === 'eya');
  const ask = [...c.thread].reverse().find((m) => m.role === 'user');
  // The newest thing she said, unless something has been asked since (so a short answer shows even while she works on something else).
  const said = last !== undefined && last.at >= since && last.id > (ask?.id ?? 0) && last.id !== hidden && last.text !== '' ? last : null;
  const request = said === null ? '' : (ask?.text ?? '');
  const reading = said !== null && isReading(request, said.text);
  const picks = said === null ? [] : choicesFor(said.text, c.choices?.text === said.text ? c.choices.list : undefined);
  // (a question stays until it is answered or closed; everything else leaves by itself)
  const waiting = said !== null && !reading && (picks.length > 0 || said.text.endsWith('?'));
  // Something to read is in the floating black box, and here only when that box is switched off. Everything else is the small popup.
  const notesOn = c.settings?.settings.floatingNotes !== false;
  const card = reading && !notesOn ? said : null;
  // (what the microphone side has to say, never the answer a second time)
  const heard = talking && !busy && c.transcript !== '' && c.transcript.trim() !== last?.text ? c.transcript : '';
  const line = !reading && said !== null && (waiting || heard === '') ? said : null;
  const leaving = said !== null && !waiting ? said : null;
  useEffect(() => {
    if (leaving === null) return undefined;
    const timer = window.setTimeout(() => setHidden(leaving.id), Math.max(0, leaving.at + NOTE_STAYS_MS - Date.now()));
    return () => window.clearTimeout(timer);
  }, [leaving?.id, leaving?.at]);

  const send = useCallback(
    (words: string) => {
      const t = words.trim();
      if (t === '') return;
      if (yours && looksSecret(c.agent.message, t)) {
        setText('');
        setWarning('Type that into the page itself. Do not give it to me.');
        return;
      }
      setWarning('');
      setOpen(false);
      setText('');
      c.noteTyping('');
      void c.submit(t);
    },
    [c, yours],
  );

  const pressMic = (): void => {
    // (switching it on needs the permission first: the drop-down is where that is given)
    if (!c.micOn && allow?.mic !== true) {
      setOpen(true);
      return;
    }
    c.toggleMic();
  };

  /** The window may be refusing the keyboard (she is working): a press on the box asks for it. */
  const typeHere = (): void => window.eya.takeKeyboard();

  const hint = yours
    ? SECRET_WAIT.test(c.agent.message)
      ? 'Not here: type it on the page'
      : 'Answer here, or do it on the screen'
    : talking
      ? c.listening
        ? 'Listening…'
        : 'Getting ready…'
      : 'Ask Eya…';

  const onKey = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key !== 'Escape') return;
    if (open) setOpen(false);
    else if (said !== null) setHidden(said.id);
    else {
      input.current?.blur();
      if (busy && !yours) window.eya.leaveKeyboard();
    }
  };

  // The window is one size all the time (resizing it would shake what is in it). What is drawn in it is reported, so that a click anywhere else in it
  // goes to what is underneath.
  const reported = useRef('');
  const report = useCallback(() => {
    const el = root.current;
    if (el === null) return;
    const rects = [...el.children]
      .filter((child) => !child.classList.contains('is-leaving'))
      .map((child) => child.getBoundingClientRect())
      .filter((r) => r.width > 0 && r.height > 0)
      .map((r) => ({ x: Math.floor(r.x), y: Math.floor(r.y), width: Math.ceil(r.width), height: Math.ceil(r.height) }));
    const key = JSON.stringify(rects);
    if (key === reported.current) return;
    reported.current = key;
    window.eya.setBarShape(rects);
  }, []);
  useLayoutEffect(report);
  useLayoutEffect(() => {
    const el = root.current;
    if (el === null) return undefined;
    const watch = new ResizeObserver(report);
    watch.observe(el);
    const box = el.querySelector('.eb-bar');
    if (box !== null) watch.observe(box);
    // (what moved or faded into place is measured again where it ended up)
    el.addEventListener('transitionend', report);
    el.addEventListener('animationend', report);
    return () => {
      watch.disconnect();
      el.removeEventListener('transitionend', report);
      el.removeEventListener('animationend', report);
    };
  }, [report]);

  const working = (
    <div className="eb-working" role="status">
      <div className={`eb-pill${yours ? ' is-yours' : ''}`}>
        <span className="eb-eye" title="Eya is watching the screen for this task. Stop ends it." aria-label="Eya is watching the screen">
          <Icon d={EYE} size={15} />
        </span>
        <span className="eb-doing">{c.agent.message !== '' ? c.agent.message : 'Working…'}</span>
        <button type="button" className="eb-stop" onClick={c.stopAll} title="Stop" aria-label="Stop">
          <i />
        </button>
      </div>
    </div>
  );

  const answers =
    picks.length > 0 ? (
      <div className="eb-row eb-actions">
        {picks.map((choice, i) => (
          <button type="button" key={choice} className={`eb-small${i === 0 ? ' is-primary' : ''}`} onClick={() => send(choice)}>
            {choice}
          </button>
        ))}
      </div>
    ) : null;

  // (the send button takes the speaker's place while there is something to send and the box is small)
  const sendable = text.trim() !== '';

  return (
    <div
      className={`eb-root${box.room ? ' has-room' : ''}${placed?.up === true ? ' opens-up' : ''}${placed !== null && placed.side !== 'center' ? ` at-${placed.side}` : ''}`}
      style={placed !== null ? ({ '--eb-room': `${Math.max(160, placed.room - 8)}px` } as CSSProperties) : undefined}
      ref={root}
      onKeyDown={onKey}
      data-state={c.state}
    >
      <div className={`eb-bar${box.wide ? ' is-wide' : ''}${box.settled ? ' is-settled' : ''}`} onPointerDown={takeHold}>
        <Orb busy={busy} listening={talking && c.listening} />
        <textarea
          ref={input}
          rows={1}
          className="eb-input"
          value={text}
          placeholder={hint}
          aria-label="Ask Eya"
          onPointerDown={typeHere}
          onFocus={() => setInBox(true)}
          onBlur={() => setInBox(false)}
          onChange={(e) => {
            setText(e.target.value);
            setWarning('');
            c.noteTyping(e.target.value);
          }}
          onKeyDown={(e) => {
            // (Enter sends; Shift+Enter is a new line; a half-typed word of another language is not sent)
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send(text);
            } else c.noteTyping(text);
          }}
        />
        {sendable ? (
          <button type="button" className="eb-icon is-send" onClick={() => send(text)} title="Do it" aria-label="Send">
            <Icon d={SEND} />
          </button>
        ) : null}
        <button type="button" className={`eb-icon is-mic${talking ? ' is-on' : ''}`} onClick={pressMic} title={talking ? 'Microphone is on. Click to switch it off.' : 'Microphone is off. Click to talk to Eya.'} aria-label="Microphone" aria-pressed={talking}>
          <Icon d={talking ? MIC : MIC_OFF} />
        </button>
        {box.wide || !sendable ? (
          <button type="button" className={`eb-icon is-voice${c.voiceOn ? '' : ' is-muted'}`} onClick={c.toggleSpeak} title={c.voiceOn ? 'Eya speaks aloud. Click to silence her.' : 'Eya is silent. Click to let her speak.'} aria-label="Eya's voice" aria-pressed={c.voiceOn}>
            <Icon d={c.voiceOn ? SPEAKER : SPEAKER_OFF} />
          </button>
        ) : null}
        <button type="button" className={`eb-icon${open ? ' is-open' : ''}`} onClick={() => setOpen((v) => !v)} title="Sign in and permissions" aria-label="Sign in and permissions" aria-expanded={open}>
          <Icon d={DOWN} />
        </button>
      </div>
      {busy ? working : null}
      {c.queued.length > 0 ? (
        <div className="eb-next" role="status">
          {c.queued.map((job, i) => (
            <span key={`${i} ${job}`}>
              <b>{i === 0 ? 'Next' : 'Then'}:</b> {job}
            </span>
          ))}
        </div>
      ) : null}

      {warning !== '' ? <div className="eb-heard is-warning">{warning}</div> : null}

      {heard !== '' && line === null && !menuThere ? <div className="eb-heard">{heard}</div> : null}

      {line !== null && !menuThere ? (
        <div className={`eb-heard is-said${waiting ? ' is-asking' : ''}`} role="status">
          {waiting ? (
            <button type="button" className="eb-close" onClick={() => setHidden(line.id)} title="Close" aria-label="Close">
              ×
            </button>
          ) : null}
          <p>{line.text}</p>
          {answers}
        </div>
      ) : null}

      {card !== null && !menuThere ? (
        <div className="eb-caption" role="status">
          <button type="button" className="eb-close" onClick={() => setHidden(card.id)} title="Close" aria-label="Close">
            ×
          </button>
          <p>{card.text}</p>
          {answers}
        </div>
      ) : null}

      {!busy && !menuThere && !ready && c.access !== null ? (
        <button type="button" className="eb-setup" onClick={() => setOpen(true)}>
          {hasAi ? 'Allow screen and control to start' : 'Sign in to start'}
        </button>
      ) : null}

      {menuThere ? (
        <div className={`eb-menu${open ? '' : ' is-leaving'}`}>
          <Account c={c} />
          <Permissions c={c} />
          <Voice c={c} />
          <Notes c={c} />
          <div className="eb-row eb-foot">
            <small>Press Stop or Esc to take over.</small>
            <button type="button" className="eb-link" onClick={c.quit}>
              Quit Eya
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
