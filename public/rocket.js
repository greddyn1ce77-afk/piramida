'use strict';
// «Спільна ракета»: one flight for everybody. The server owns the round (betting window, flight, crash);
// this file draws it and sends the player's own bet / cash-out. The multiplier is computed locally from the
// moment the server says the flight started, exactly like the personal «Ракета».
(() => {
  const A = window.PiramidaApp;
  const { $, send, toast, tap, haptic, setBalance, fmt, esc } = A;
  const RATE = 0.00012;   // growth per ms, same as server/crash.js
  const root = $('soloRocket');

  const R = {
    open: false, bounds: { min: 10, max: 5000 }, balance: 0, round: null, t0: 0, betEnd: 0, mine: null, bets: [], hist: [],
    ended: null, fair: null, cashSent: false, betSent: 0, raf: 0, players: 0, mineSeen: null,
  };

  const store = {
    get(k, d) { try { const v = localStorage.getItem('piramida_' + k); return v == null ? d : v; } catch { return d; } },
    set(k, v) { try { localStorage.setItem('piramida_' + k, String(v)); } catch { /* ignore */ } },
  };
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const goldRgb = () => css('--gold-rgb') || '237, 207, 146';
  const xAt = (ms) => Math.floor(Math.exp(RATE * Math.max(0, ms)) * 100 + 1e-9) / 100;
  const fmtMult = (m) => (m >= 100 ? Math.round(m) : m.toFixed(2)) + '×';
  const betVal = () => Math.floor(Number($('rkBet').value)) || 0;
  const betOk = () => betVal() >= R.bounds.min && betVal() <= R.bounds.max;
  const phase = () => R.round?.phase || null;
  const plural = (n) => (n % 10 === 1 && n % 100 !== 11 ? 'ставка' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? 'ставки' : 'ставок');

  $('rkBet').value = store.get('bet_rocket', '50');

  // ---------- open / stop ----------
  function open() {
    R.open = true;
    R.cashSent = false;
    send({ t: 'solo', game: 'rocket', op: 'join' });
    paint();
    loop();
  }

  function stop() {
    if (!R.open) return;
    R.open = false;
    cancelAnimationFrame(R.raf); R.raf = 0;
    send({ t: 'solo', game: 'rocket', op: 'leave' });
  }

  // a bet that is still in play: leaving would lose it
  const active = () => R.open && !!R.mine && R.mine.cashed == null && (phase() === 'bet' || phase() === 'fly');
  const resync = () => { if (R.open) send({ t: 'solo', game: 'rocket', op: 'join' }); };

  // ---------- server messages ----------
  function applyRound(round) {
    R.round = round;
    const now = performance.now();
    if (round.phase === 'bet') R.betEnd = now + round.left;
    if (round.phase === 'fly') R.t0 = now - round.elapsed;
    if (round.phase === 'crash') {
      R.ended = { c: round.c, t: now - 2000 };
      R.fair = { seed: round.seed, hash: round.hash };
    }
  }

  function onMessage(m) {
    if (m.balance != null) { R.balance = m.balance; if (R.open) setBalance(m.balance); }
    switch (m.ev) {
      case 'rocketState':
        R.bounds = m.bounds; R.hist = m.hist || []; R.bets = m.bets || []; R.mine = m.mine; R.players = m.players || 0;
        R.ended = null; R.cashSent = false;
        applyRound(m.round);
        break;
      case 'rocketRound':
        R.ended = null; R.cashSent = false; R.betSent = 0;
        R.bets = []; R.mine = null; R.mineSeen = null;
        applyRound(m.round);
        break;
      case 'rocketFly':
        R.bets = m.bets || R.bets;
        applyRound(m.round);
        break;
      case 'rocketBets':
        R.bets = m.bets; R.players = m.players || R.players;
        break;
      case 'rocketMine':
        R.mine = m.mine; R.betSent = 0;
        if (m.cashedNow && m.mine) {
          haptic('success');
          toast(`Забрано ${fmtMult(m.mine.cashed)} · +${fmt(m.mine.payout - m.mine.bet)}`);
        }
        break;
      case 'rocketCrash': {
        const mineBefore = R.mine;
        R.bets = m.bets || R.bets; R.mine = m.mine; R.hist = m.hist || R.hist;
        applyRound(m.round);
        R.ended = { c: m.round.c, t: performance.now() };
        if (mineBefore && mineBefore.cashed == null && R.open) haptic('error');
        break;
      }
      default: return;
    }
    if (R.open) { paint(); loop(); }
  }

  // ---------- controls ----------
  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-rbet],[data-rauto]');
    if (b) {
      tap();
      if (b.dataset.rbet) {
        const v = Number($('rkBet').value) || R.bounds.min;
        const next = b.dataset.rbet === 'half' ? v / 2 : b.dataset.rbet === 'dbl' ? v * 2 : Math.min(R.bounds.max, R.balance);
        $('rkBet').value = Math.max(R.bounds.min, Math.min(R.bounds.max, Math.floor(next)));
        store.set('bet_rocket', $('rkBet').value);
      } else $('rkAuto').value = b.dataset.rauto;
      paint();
      return;
    }
    if (e.target.closest('[data-rfair]')) checkFair();
  });
  $('rkBet').addEventListener('input', () => { store.set('bet_rocket', $('rkBet').value); paint(); });

  $('rkGo').addEventListener('click', () => {
    if (phase() === 'bet' && !R.mine) {
      if (!betOk()) return toast(`Ставка: від ${R.bounds.min} до ${R.bounds.max}`);
      if (betVal() > R.balance) return toast('Недостатньо фішок');
      if (performance.now() - R.betSent < 1500) return;
      R.betSent = performance.now();
      tap();
      const auto = $('rkAuto').value.trim();
      send({ t: 'solo', game: 'rocket', op: 'bet', bet: betVal(), auto: auto ? Number(auto) : null });
    } else if (phase() === 'fly' && R.mine && R.mine.cashed == null) {
      if (R.cashSent || xAt(performance.now() - R.t0) < 1.01) return;
      R.cashSent = true;
      tap();
      send({ t: 'solo', game: 'rocket', op: 'cashout' });
      setTimeout(() => { R.cashSent = false; }, 1200); // an error answer lets the player try again
    }
  });

  // ---------- render ----------
  function paint() {
    if (!R.open) return;
    renderHist();
    renderPlayers();
    renderButton();
    renderFair();
  }

  function renderHist() {
    $('rkHist').innerHTML = R.hist.slice(0, 14).map((it) => `<span class="mh ${it.c < 2 ? 'loss' : it.c < 10 ? 'mid' : 'win'}">${fmtMult(it.c)}</span>`).join('')
      || '<span class="muted xs">Тут буде історія польотів</span>';
  }

  function renderPlayers() {
    const ph = phase();
    $('rkCount').textContent = R.bets.length ? `${R.bets.length} ${plural(R.bets.length)}` : 'ставок поки немає';
    $('rkPlayers').innerHTML = R.bets.map((p) => {
      let st = '';
      if (p.x != null) st = `<b class="rk-win">${fmtMult(p.x)} · +${fmt(Math.max(0, p.p - p.b))}</b>`;
      else if (ph === 'crash') st = `<b class="rk-loss">−${fmt(p.b)}</b>`;
      else st = '<span class="muted">у польоті</span>';
      return `<div class="rk-row ${p.me ? 'me' : ''}"><span class="rk-n">${esc(p.n)}${p.me ? ' (ви)' : ''}</span><span class="rk-b">${fmt(p.b)}</span><span class="rk-s">${st}</span></div>`;
    }).join('');
  }

  function renderButton() {
    const btn = $('rkGo');
    const ph = phase();
    const locked = !!R.mine && (ph === 'bet' || ph === 'fly');
    for (const id of ['rkBet', 'rkAuto']) $(id).disabled = locked;
    root.querySelectorAll('[data-rbet],[data-rauto]').forEach((x) => { x.disabled = locked; });
    btn.classList.remove('cash');
    if (ph === 'bet') {
      if (R.mine) { btn.textContent = `Ставку прийнято · ${fmt(R.mine.bet)}`; btn.disabled = true; }
      else { btn.textContent = `Поставити · ${fmt(betVal())}`; btn.disabled = !betOk() || betVal() > R.balance; }
    } else if (ph === 'fly') {
      if (R.mine && R.mine.cashed == null) {
        btn.classList.add('cash');
        const x = xAt(performance.now() - R.t0);
        if (x < 1.01) { btn.textContent = 'Зліт…'; btn.disabled = true; }
        else { btn.textContent = `Забрати ${fmt(Math.floor(R.mine.bet * x))}`; btn.disabled = R.cashSent; }
      } else if (R.mine) { btn.textContent = `Забрано ${fmtMult(R.mine.cashed)}`; btn.disabled = true; }
      else { btn.textContent = 'Політ іде · ставки в наступному'; btn.disabled = true; }
    } else {
      btn.textContent = 'Новий політ за мить…';
      btn.disabled = true;
    }
  }

  function renderFair() {
    $('rkfNext').textContent = R.round?.hash || '—';
    $('rkfSeed').textContent = R.fair?.seed || '—';
    $('rkfHash').textContent = R.fair?.hash || '—';
  }

  async function checkFair() {
    if (!R.fair) { $('rkfRes').textContent = 'Спочатку дочекайтесь кінця польоту.'; return; }
    try {
      const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(R.fair.seed));
      const hex = [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, '0')).join('');
      $('rkfRes').textContent = hex === R.fair.hash ? '✓ Збігається: ключ відповідає хешу, який показували до ставок.' : '✗ Не збігається!';
    } catch { $('rkfRes').textContent = 'Браузер не підтримує перевірку.'; }
  }

  // ---------- canvas ----------
  function fit(canvas, h) {
    const w = canvas.parentElement.clientWidth;
    if (!w) return null;
    const r = Math.min(2, window.devicePixelRatio || 1);
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
    const pw = Math.round(w * r), ph = Math.round(h * r);
    if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
    const c = canvas.getContext('2d');
    c.setTransform(r, 0, 0, r, 0, 0);
    c.clearRect(0, 0, w, h);
    return { c, w, h };
  }

  function loop() {
    cancelAnimationFrame(R.raf);
    const tick = () => {
      if (!R.open) { R.raf = 0; return; }
      draw();
      const ph = phase();
      const boom = R.ended && performance.now() - R.ended.t < 900;
      if (ph === 'fly' || ph === 'bet' || boom) R.raf = requestAnimationFrame(tick); else R.raf = 0;
    };
    tick();
  }

  function draw() {
    const ph = phase();
    const now = performance.now();
    const flying = ph === 'fly';
    const crashed = ph === 'crash';
    const endMs = crashed && R.ended ? Math.log(Math.max(1.0001, R.ended.c)) / RATE : 0;
    const ms = flying ? now - R.t0 : crashed ? endMs : 0;
    const x = flying ? xAt(ms) : crashed ? R.ended.c : 1;
    const mult = $('rkMult'), note = $('rkNote');
    const mine = R.mine;
    if (flying) {
      mult.textContent = x.toFixed(2) + '×'; mult.className = mine?.cashed != null ? 'cr-mult win' : 'cr-mult run';
      note.textContent = mine ? (mine.cashed != null ? `Ви забрали ${fmtMult(mine.cashed)} · +${fmt(mine.payout - mine.bet)}`
        : mine.auto ? `Авто-вивід на ${Number(mine.auto).toFixed(2)}×` : 'Натисніть «Забрати», поки ракета летить') : 'Ви спостерігаєте: ставки на наступний політ';
      renderButton();
    } else if (crashed) {
      mult.textContent = R.ended.c.toFixed(2) + '×'; mult.className = 'cr-mult lose';
      note.textContent = !mine ? 'Ракета вибухнула' : mine.cashed != null ? `Ви забрали ${fmtMult(mine.cashed)} · +${fmt(mine.payout - mine.bet)}` : `Ракета вибухнула · −${fmt(mine.bet)}`;
    } else {
      const left = Math.max(0, R.betEnd - now);
      mult.textContent = (left / 1000).toFixed(1) + ' с'; mult.className = 'cr-mult';
      note.textContent = mine ? `Ставка ${fmt(mine.bet)} прийнята, злітаємо…` : 'Приймаємо ставки на наступний політ';
    }
    $('rkBar').style.width = ph === 'bet' ? `${Math.min(100, Math.max(0, ((R.betEnd - now) / 8000) * 100))}%` : '0%';

    const f = fit($('rkCanvas'), 230);
    if (!f) return;
    const { c, w, h } = f;
    const gold = goldRgb();
    const pad = 16;
    const xNow = Math.exp(RATE * ms);
    const Tdom = Math.max(7000, ms * 1.12);
    const Ymax = Math.max(2, xNow * 1.18);
    const px = (t) => pad + (t / Tdom) * (w - 2 * pad);
    const py = (v) => h - pad - ((v - 1) / (Ymax - 1)) * (h - 2 * pad);
    c.strokeStyle = 'rgba(255,255,255,.06)'; c.lineWidth = 1;
    for (let i = 1; i < 5; i++) { const yy = pad + (i * (h - 2 * pad)) / 5; c.beginPath(); c.moveTo(0, yy); c.lineTo(w, yy); c.stroke(); }
    const N = 70;
    c.beginPath();
    for (let i = 0; i <= N; i++) {
      const t = (ms * i) / N;
      const X = px(t), Y = py(Math.exp(RATE * t));
      i ? c.lineTo(X, Y) : c.moveTo(X, Y);
    }
    const hx = px(ms), hy = py(xNow);
    const col = crashed ? '226, 87, 76' : mine?.cashed != null ? '127, 209, 139' : gold;
    c.strokeStyle = `rgb(${col})`; c.lineWidth = 3; c.lineCap = 'round'; c.stroke();
    c.lineTo(hx, h - pad); c.lineTo(px(0), h - pad); c.closePath();
    const grad = c.createLinearGradient(0, hy, 0, h);
    grad.addColorStop(0, `rgba(${col}, .26)`); grad.addColorStop(1, `rgba(${col}, 0)`);
    c.fillStyle = grad; c.fill();
    if (crashed) {
      const k = Math.min(1, (now - R.ended.t) / 700);
      c.save(); c.translate(hx, hy);
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2, r1 = 6 + 26 * k, r2 = r1 + 10 * (1 - k) + 4;
        c.strokeStyle = i % 2 ? '#e2574c' : `rgb(${gold})`; c.lineWidth = 3; c.globalAlpha = 1 - k * 0.6;
        c.beginPath(); c.moveTo(Math.cos(a) * r1, Math.sin(a) * r1); c.lineTo(Math.cos(a) * r2, Math.sin(a) * r2); c.stroke();
      }
      c.restore(); c.globalAlpha = 1;
    } else {
      const t2 = Math.max(0, ms - 40);
      const ang = Math.atan2(py(Math.exp(RATE * ms)) - py(Math.exp(RATE * t2)), px(ms) - px(t2));
      drawRocket(c, hx, hy, ms === 0 ? -Math.PI / 4 : ang, flying, gold);
    }
  }

  function drawRocket(c, x, y, ang, flame, gold) {
    c.save();
    c.translate(x, y); c.rotate(ang + Math.PI / 2);
    if (flame) {
      const fl = 10 + Math.random() * 8;
      c.fillStyle = `rgba(${gold}, .9)`;
      c.beginPath(); c.moveTo(-4, 12); c.lineTo(0, 12 + fl); c.lineTo(4, 12); c.closePath(); c.fill();
    }
    c.fillStyle = '#16140f'; c.strokeStyle = `rgb(${gold})`; c.lineWidth = 2;
    c.beginPath(); c.moveTo(0, -20); c.bezierCurveTo(9, -10, 9, 6, 6, 14); c.lineTo(-6, 14); c.bezierCurveTo(-9, 6, -9, -10, 0, -20); c.closePath(); c.fill(); c.stroke();
    c.fillStyle = `rgb(${gold})`;
    c.beginPath(); c.arc(0, -3, 3.4, 0, Math.PI * 2); c.fill();
    c.beginPath(); c.moveTo(-6, 7); c.lineTo(-13, 17); c.lineTo(-6, 14); c.closePath(); c.fill();
    c.beginPath(); c.moveTo(6, 7); c.lineTo(13, 17); c.lineTo(6, 14); c.closePath(); c.fill();
    c.restore();
  }

  window.addEventListener('resize', () => { if (R.open) draw(); });

  window.PiramidaRocket = { open, stop, active, onMessage, resync };
})();
