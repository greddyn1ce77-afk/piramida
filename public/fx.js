'use strict';
// Table and rank effects: gold burst, chips flying to the pot and back, floating "+win". Purely cosmetic.
(() => {
  const { $, fmt } = window.PiramidaApp;
  const reduced = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let layer = null;
  const L = () => {
    if (!layer) { layer = document.createElement('div'); layer.className = 'fx-layer'; document.body.appendChild(layer); }
    return layer;
  };
  const center = (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
  const num = (s) => Number(String(s || '').replace(/[^\d]/g, '')) || 0;
  const done = (node, anim) => { anim.onfinish = () => node.remove(); anim.oncancel = () => node.remove(); };

  // gold sparks flying out from an element
  function burst(el, n = 30) {
    if (reduced() || !el) return;
    const c = center(el);
    for (let i = 0; i < n; i++) {
      const p = document.createElement('i');
      p.className = 'fx-p' + (i % 3 === 0 ? ' star' : '');
      const s = 4 + Math.random() * 7;
      p.style.cssText = `left:${c.x - s / 2}px;top:${c.y - s / 2}px;width:${s}px;height:${s}px`;
      L().appendChild(p);
      const a = Math.random() * Math.PI * 2;
      const d = 60 + Math.random() * 130;
      const dx = Math.cos(a) * d, dy = Math.sin(a) * d - 40;
      done(p, p.animate([
        { transform: 'translate(0,0) scale(1) rotate(0)', opacity: 1 },
        { transform: `translate(${dx}px,${dy}px) scale(.9) rotate(${Math.random() * 360}deg)`, opacity: 1, offset: 0.6 },
        { transform: `translate(${dx * 1.15}px,${dy + 70}px) scale(.2)`, opacity: 0 },
      ], { duration: 900 + Math.random() * 500, easing: 'cubic-bezier(.2,.7,.3,1)' }));
    }
  }

  // chips from one element to another
  function chips(from, to, n = 3) {
    if (reduced() || !from || !to) return;
    const a = center(from), b = center(to);
    window.PiramidaSfx?.play(n > 2 ? 'chips' : 'chip');
    for (let i = 0; i < n; i++) {
      const c = document.createElement('i');
      c.className = 'fx-chip';
      const jx = (Math.random() - 0.5) * 26, jy = (Math.random() - 0.5) * 14;
      c.style.cssText = `left:${a.x - 11 + jx}px;top:${a.y - 11 + jy}px;opacity:0`;
      L().appendChild(c);
      done(c, c.animate([
        { transform: 'translate(0,0) scale(.6)', opacity: 0 },
        { transform: 'translate(0,0) scale(1)', opacity: 1, offset: 0.12 },
        { transform: `translate(${b.x - a.x - jx}px,${b.y - a.y - jy}px) scale(.85)`, opacity: 1, offset: 0.92 },
        { transform: `translate(${b.x - a.x - jx}px,${b.y - a.y - jy}px) scale(.5)`, opacity: 0 },
      ], { duration: 650, delay: i * 90, easing: 'cubic-bezier(.45,.05,.3,1)', fill: 'backwards' }));
    }
  }

  function floatText(at, text) {
    if (reduced() || !at) return;
    const c = center(at);
    const t = document.createElement('div');
    t.className = 'fx-win';
    t.textContent = text;
    t.style.cssText = `left:${c.x}px;top:${c.y}px;margin-left:-${text.length * 9}px`;
    L().appendChild(t);
    done(t, t.animate([
      { transform: 'translateY(10px) scale(.6)', opacity: 0 },
      { transform: 'translateY(-14px) scale(1.15)', opacity: 1, offset: 0.25 },
      { transform: 'translateY(-70px) scale(1)', opacity: 0 },
    ], { duration: 1700, easing: 'ease-out' }));
  }

  // called after every table render: compares with the previous snapshot of the same table
  let last = null;
  function onTable(t) {
    if (!t) { last = null; return; }
    const seat = t.seats && t.seats.find((s) => s.id === t.meId);
    if (!seat) return;
    const stack = Math.round(seat.stack || 0);
    const pot = num($('pot').textContent);
    const me = $('meAva') || $('me');
    const potEl = $('pot');
    if (last && last.id === t.id) {
      const ante = Math.max(1, t.ante || 1);
      if (pot > last.pot) chips(me, potEl, Math.min(5, Math.max(1, Math.round((pot - last.pot) / ante))));
      const gain = stack - last.stack;
      const potTaken = last.pot > 0 && pot < last.pot;
      const houseGame = last.pot === 0 && pot === 0;
      if (gain >= ante && (potTaken || houseGame)) {
        chips(potEl, me, 4);
        setTimeout(() => { burst(me, 34); floatText(me, `+${fmt(gain)}`); window.PiramidaApp.haptic('success'); }, 500);
      }
    }
    last = { id: t.id, stack, pot };
  }

  window.PiramidaFx = { burst, chips, floatText, onTable };
})();
