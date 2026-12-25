/**
 * The page inside the see-through mark window: a ring around the thing, drawn once like a marker stroke, and a small label. Nothing loops (a
 * repeating animation would keep the graphics chip busy for as long as the mark is up).
 */
export const MARKS_HTML = `<!doctype html><meta charset="utf-8"><title>Eya mark</title>
<style>
  html, body { margin: 0; padding: 0; overflow: hidden; background: transparent; font-family: 'Segoe UI', sans-serif; user-select: none; }
  .ring { position: absolute; overflow: visible; animation: pop .35s ease-out 1; }
  .ring rect { fill: none; }
  .halo { stroke: #ffffff; stroke-width: 7; opacity: .92; }
  .line { stroke: #7c3aed; stroke-width: 3.5; }
  .wash { fill: rgba(139, 92, 246, .14) !important; }
  .halo, .line { stroke-dasharray: 100; stroke-dashoffset: 100; animation: draw .45s ease-out forwards 1; }
  .tag { position: absolute; box-sizing: border-box; height: 26px; max-width: 280px; padding: 0 10px; border-radius: 9px; overflow: hidden; white-space: nowrap;
         text-overflow: ellipsis; font: 600 13px/22px 'Segoe UI', sans-serif; color: #fff; background: #5b21b6; border: 2px solid #fff;
         box-shadow: 0 2px 8px rgba(20, 10, 50, .4); animation: rise .3s ease-out 1; }
  @keyframes draw { to { stroke-dashoffset: 0; } }
  @keyframes pop { from { transform: scale(1.35); opacity: 0; } to { transform: scale(1); opacity: 1; } }
  @keyframes rise { from { transform: translateY(5px); opacity: 0; } to { transform: translateY(0); opacity: 1; } }
</style>
<div id="marks"></div>
<script>
  const NS = 'http://www.w3.org/2000/svg';
  const shown = new Map();
  function rect(cls, w, h) {
    const r = document.createElementNS(NS, 'rect');
    r.setAttribute('class', cls);
    r.setAttribute('x', '1.75'); r.setAttribute('y', '1.75');
    r.setAttribute('width', String(Math.max(1, w - 3.5))); r.setAttribute('height', String(Math.max(1, h - 3.5)));
    r.setAttribute('rx', '9'); r.setAttribute('pathLength', '100');
    return r;
  }
  window.draw = function (list) {
    const root = document.getElementById('marks');
    const keep = new Set(list.map((m) => m.id));
    for (const [id, parts] of shown) if (!keep.has(id)) { parts.ring.remove(); if (parts.tag) parts.tag.remove(); shown.delete(id); }
    for (const m of list) {
      let parts = shown.get(m.id);
      if (!parts) {
        const ring = document.createElementNS(NS, 'svg');
        ring.setAttribute('class', 'ring');
        ring.setAttribute('width', String(m.box.width)); ring.setAttribute('height', String(m.box.height));
        ring.append(rect('wash', m.box.width, m.box.height), rect('halo', m.box.width, m.box.height), rect('line', m.box.width, m.box.height));
        let tag = null;
        if (m.tag) { tag = document.createElement('div'); tag.className = 'tag'; tag.textContent = m.label; }
        root.append(ring);
        if (tag) root.append(tag);
        parts = { ring, tag };
        shown.set(m.id, parts);
      }
      parts.ring.style.left = m.box.x + 'px';
      parts.ring.style.top = m.box.y + 'px';
      if (parts.tag && m.tag) {
        parts.tag.style.top = m.tag.y + 'px';
        parts.tag.style.left = m.tag.right ? 'auto' : m.tag.x + 'px';
        parts.tag.style.right = m.tag.right ? (window.innerWidth - m.tag.x) + 'px' : 'auto';
      }
    }
    return shown.size;
  };
</script>`;
