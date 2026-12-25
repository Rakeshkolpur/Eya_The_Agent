/** The page of what she says under the bar: black cards with white Tahoma, each with a close button. It can do only what notesPreload.ts lets it. */
export const NOTES_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>Eya</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { background: transparent; overflow: hidden; font: 14px/1.5 Tahoma, "Segoe UI", sans-serif; color: #fff; user-select: none; }
  #root { width: 416px; padding: 8px; display: flex; flex-direction: column; gap: 8px; }
  .card { position: relative; background: #000; border: 1px solid rgba(255,255,255,0.18); border-radius: 14px; box-shadow: 0 3px 8px rgba(0,0,0,0.35); overflow: hidden; }
  .card.ask, .card.turn { border-color: #f5b301; }
  .card.error { border-color: #ff6b7a; }
  .head { padding: 7px 40px 0 14px; min-height: 26px; cursor: move; font-size: 11px; font-weight: bold; color: #9aa3b8; }
  .card.ask .head, .card.turn .head { color: #f5b301; }
  button { font: inherit; cursor: pointer; border-radius: 8px; border: 1px solid rgba(255,255,255,0.35); background: #000; color: #fff; }
  .close { position: absolute; top: 5px; right: 6px; width: 26px; height: 24px; border: 0; font-size: 18px; line-height: 1; }
  .close:hover { background: #2b2b2b; }
  .text { padding: 2px 14px 11px; max-height: 360px; overflow-y: auto; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
  .text::-webkit-scrollbar { width: 8px; }
  .text::-webkit-scrollbar-thumb { background: #444; border-radius: 4px; }
  .acts { display: flex; flex-wrap: wrap; gap: 8px; padding: 0 14px 11px; }
  .acts button { padding: 4px 16px; }
  .acts button:hover { background: #2b2b2b; }
  .acts button.main { background: #3b5bfd; border-color: #3b5bfd; }
  .hint { padding: 0 14px 10px; font-size: 12px; color: #9aa3b8; }
</style>
</head>
<body>
<div id="root"></div>
<script>
  const root = document.getElementById('root');
  const typed = new Set();
  let state = { notes: [] };
  let timers = [];

  const make = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const button = (label, cls, what, title) => { const b = make('button', cls, label); b.title = title || label; b.setAttribute('aria-label', title || label); b.addEventListener('click', what); return b; };
  const title = { info: 'Eya', done: 'Eya', error: 'Eya', ask: 'Eya asks', turn: 'Your turn' };
  const size = () => window.eyaNotes.size(Math.ceil(root.getBoundingClientRect().height));

  // New words appear a few letters at a time, once.
  function type(el, note) {
    if (typed.has(note.id + note.text)) { el.textContent = note.text; return; }
    typed.add(note.id + note.text);
    let at = 0;
    const step = Math.max(2, Math.ceil(note.text.length / 45));
    el.textContent = '';
    const timer = setInterval(() => {
      at += step;
      el.textContent = note.text.slice(0, at);
      size();
      if (at >= note.text.length) clearInterval(timer);
    }, 24);
    timers.push(timer);
  }

  function draw() {
    for (const t of timers) clearInterval(t);
    timers = [];
    root.textContent = '';
    for (const note of state.notes) {
      const card = make('div', 'card ' + note.kind);
      card.dataset.kind = note.kind;
      const head = make('div', 'head', title[note.kind]);
      drag(head);
      card.appendChild(head);
      card.appendChild(button('\\u00d7', 'close', () => window.eyaNotes.close(note.id), 'Close'));
      const text = make('div', 'text');
      card.appendChild(text);
      type(text, note);
      if (note.choices.length > 0) {
        const acts = make('div', 'acts');
        note.choices.forEach((choice, i) => acts.appendChild(button(choice, i === 0 ? 'main' : '', () => window.eyaNotes.answer(note.id, choice))));
        card.appendChild(acts);
      }
      if (note.kind === 'ask') card.appendChild(make('div', 'hint', 'Or type your answer in the bar above.'));
      root.appendChild(card);
    }
    size();
  }

  // The window is moved by hand (it never takes the keyboard, so Windows' own dragging is not used).
  function drag(handle) {
    handle.addEventListener('pointerdown', (e) => {
      handle.setPointerCapture(e.pointerId);
      let x = e.screenX, y = e.screenY;
      const move = (m) => { window.eyaNotes.move(m.screenX - x, m.screenY - y); x = m.screenX; y = m.screenY; };
      const up = () => { handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up); };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
    });
  }

  window.eyaNotes.onShow((next) => { state = next; draw(); });
  window.eyaNotes.ready();
</script>
</body>
</html>`;
