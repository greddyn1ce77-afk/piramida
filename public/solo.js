'use strict';
// Solo games against the house: Plinko, «Ракета», «Вгору/Вниз».
// All results come from the server (provably fair); this file only draws and sends bets.
(() => {
  const A = window.PiramidaApp;
  const { $, send, toast, tap, haptic, setBalance, fmt, show, state, tg } = A;

  const TITLES = { plinko: 'Plinko', crash: 'Ракета', trade: 'Вгору/Вниз', mines: 'Mines', dice: 'Dice', hilo: 'Hi-Lo', roulette: 'Рулетка', keno: 'Keno', wheel: 'Колесо', tower: 'Tower', baccarat: 'Баккара', slots: 'Слоти', rocket: 'Спільна ракета' };
  const PIT = ['mines', 'dice', 'hilo', 'roulette', 'keno', 'wheel', 'tower', 'baccarat', 'slots']; // drawn by pit.js
  const isPit = (g) => PIT.includes(g);
  const VIEWS = { plinko: 'soloPlinko', crash: 'soloCrash', trade: 'soloTrade', rocket: 'soloRocket' };
  const BET_INPUT = { plinko: 'plBet', crash: 'crBet', trade: 'trBet' };
  const RATE = 0.00012;   // crash growth per ms (same as server/crash.js)
  const STEP = 0.001;     // price step per tick (same as server/trade.js)
  const TICK_MS = 100;    // server tick period of «Вгору/Вниз»

  const S = { game: null, bounds: { min: 10, max: 5000 }, balance: 0, pending: 0, commits: {}, recent: { plinko: [], crash: [], trade: [] }, tables: null, fair: {} };

  const store = {
    get(k, d) { try { const v = localStorage.getItem('piramida_' + k); return v == null ? d : v; } catch { return d; } },
    set(k, v) { try { localStorage.setItem('piramida_' + k, String(v)); } catch { /* ignore */ } },
  };
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#edcf92';
  const goldRgb = () => css('--gold-rgb') || '237, 207, 146';
  const round2 = (x) => Math.round(x * 100) / 100;
  const showBalance = () => setBalance(S.balance - S.pending);

  // canvas sized to its box with devicePixelRatio; returns null while the view is hidden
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

  // ---------- bets ----------
  const getBet = (g) => Math.floor(Number($(BET_INPUT[g]).value)) || 0;
  const clampBet = (v) => Math.max(S.bounds.min, Math.min(S.bounds.max, Math.floor(v)));
  const betOk = (g) => { const b = getBet(g); return b >= S.bounds.min && b <= S.bounds.max; };

  $('solo').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-bet],[data-auto],[data-tp]');
    if (!btn) return;
    tap();
    const box = btn.closest('.bet-box');
    const input = box.querySelector('input');
    if (btn.dataset.bet) {
      const v = Number(input.value) || S.bounds.min;
      const next = btn.dataset.bet === 'half' ? v / 2 : btn.dataset.bet === 'dbl' ? v * 2 : Math.min(S.bounds.max, S.balance - S.pending);
      input.value = clampBet(next);
      store.set('bet_' + S.game, input.value);
    } else input.value = btn.dataset.auto || btn.dataset.tp;
    refreshButtons();
  });
  for (const g of Object.keys(BET_INPUT)) {
    const el = $(BET_INPUT[g]);
    el.value = store.get('bet_' + g, '50');
    el.addEventListener('input', () => { store.set('bet_' + g, el.value); refreshButtons(); });
  }

  // ---------- history strip ----------
  function renderHist(el, items, cls, text) {
    el.innerHTML = items.slice(0, 14).map((it) => `<span class="mh ${cls(it)}">${text(it)}</span>`).join('') || '<span class="muted xs">Тут буде історія ваших раундів</span>';
  }
  const fmtMult = (m) => (m >= 100 ? Math.round(m) : m.toFixed(2)) + '×';

  // ---------- open / leave ----------
  function open(game) {
    tap();
    S.game = game;
    state.soloOpen = game;
    show('solo');
    $('tableTitle').textContent = TITLES[game];
    for (const g of Object.keys(VIEWS)) $(VIEWS[g]).classList.toggle('hidden', g !== game);
    $('soloPit').classList.toggle('hidden', !isPit(game));
    $('soloFair').classList.toggle('hidden', isPit(game) || game === 'rocket');
    $('soloFair').open = false;
    if (isPit(game)) window.PiramidaPit.open(game);
    window.scrollTo(0, 0);
    if (game === 'rocket') window.PiramidaRocket.open();
    else send({ t: 'solo', game, op: 'state' });
    refreshAll();
    requestAnimationFrame(() => { refreshAll(); if (game === 'trade') trStartDemo(); });
  }

  function stopAll() {
    cancelAnimationFrame(P.raf); cancelAnimationFrame(C.raf); cancelAnimationFrame(T.raf); T.raf = 0;
    clearInterval(T.demoTimer); T.demoTimer = 0;
    clearTimeout(C.repTimer);
    P.balls.length = 0; P.flashes.length = 0; P.floats.length = 0; S.pending = 0;
    window.PiramidaPit?.stop();
    window.PiramidaRocket?.stop();
    showBalance();
  }

  function leave() {
    const pitActive = isPit(S.game) && window.PiramidaPit?.active();
    const rocketActive = S.game === 'rocket' && window.PiramidaRocket?.active();
    const active = (S.game === 'crash' && C.round) || (S.game === 'trade' && T.pos) || pitActive || rocketActive;
    const go = () => { stopAll(); state.soloOpen = null; S.game = null; show(state.tab || 'lobby'); send({ t: 'lobby' }); };
    if (!active) return go();
    const text = rocketActive ? 'Ваша ставка лишається в польоті: ракета летить і без вас. Авто-вивід спрацює, якщо він заданий, інакше ставка згорить. Вийти?'
      : pitActive ? 'Раунд лишиться відкритим. Якщо не повернетесь, за 3 хвилини його закриють автоматично з поточним виграшем. Вийти?'
      : S.game === 'crash'
        ? 'Раунд триває й закінчиться без вас: якщо не встигнете забрати, ставка згорить. Вийти?'
        : 'Позиція лишиться відкритою й може ліквідуватись, поки вас немає. Вийти?';
    try {
      if (tg?.showConfirm) return tg.showConfirm(text, (ok) => ok && go());
    } catch { /* old clients */ }
    if (confirm(text)) go();
  }

  function resync() {
    if (S.game === 'rocket') return window.PiramidaRocket?.resync();
    if (S.game) send({ t: 'solo', game: S.game, op: 'state' });
  }

  $('soloTiles').addEventListener('click', (e) => {
    const g = e.target.closest('[data-solo]')?.dataset.solo;
    if (g) open(g);
  });

  // ---------- messages ----------
  function onMessage(m) {
    switch (m.ev) {
      case 'state': return onState(m);
      case 'plinko': return onPlinko(m);
      case 'crashStart': return onCrashStart(m);
      case 'crashEnd': return onCrashEnd(m);
      case 'tradeStart': return onTradeStart(m);
      case 'tick': return onTick(m);
      case 'tradeEnd': return onTradeEnd(m);
      case 'pit': return window.PiramidaPit?.onMessage(m);
      case 'rocketState': case 'rocketRound': case 'rocketFly': case 'rocketBets': case 'rocketMine': case 'rocketCrash':
        return window.PiramidaRocket?.onMessage(m);
    }
  }

  function onState(m) {
    S.bounds = m.bounds; S.commits = m.commits; S.recent = m.recent; S.tables = m.plinkoTables; S.balance = m.balance;
    window.PiramidaPit?.onState(m);
    if (isPit(S.game)) return;
    showBalance();
    // restore a running round after a reconnect
    if (m.crash && !C.round) { C.round = { bet: m.crash.bet, auto: m.crash.auto, t0: performance.now() - m.crash.elapsed }; C.ended = null; crLoop(); }
    if (!m.crash && C.round) { C.round = null; }
    if (m.trade && !T.pos) {
      const t = m.trade;
      T.pos = { bet: t.bet, dir: t.dir, lev: t.lev, tp: t.tp, p0: t.p0, liq: t.liq, k: t.k, value: t.value, capital: t.capital };
      T.series = t.hist.concat(t.ks.map((k) => round2(t.p0 * (1 + STEP * k))));
      T.tLast = performance.now() - TICK_MS; T.lo = null;
    }
    if (!m.trade && T.pos) T.pos = null;
    refreshAll();
  }

  // ---------- fairness panel ----------
  const HOW = {
    plinko: 'Кожен рух кулі (вліво чи вправо) береться з HMAC-SHA256 від ключа з додатком «:plinko» (по одному біту на ряд). Ключ відкривається одразу після кидка.',
    crash: 'Момент вибуху виводиться з HMAC-SHA256(ключ, «crash»): 53 біти дають число u від 0 до 1, вибух = 0.97 / (1 − u), округлено вниз до 0.01 (від 1.00 до 1000).',
    trade: 'Ціна входу й кожен крок ціни (±0.1%) беруться з HMAC-SHA256 від ключа з додатками «:price», «:future» і «:past». Ключ відкривається після закриття позиції.',
  };
  function renderFair() {
    const g = S.game;
    if (!g) return;
    $('sfNext').textContent = S.commits[g] || '—';
    $('sfSeed').textContent = S.fair[g]?.seed || '—';
    $('sfHash').textContent = S.fair[g]?.hash || '—';
    $('sfHow').textContent = HOW[g];
    $('sfRes').textContent = '';
  }
  $('sfCheck').addEventListener('click', async () => {
    const f = S.fair[S.game];
    if (!f) { $('sfRes').textContent = 'Спочатку зіграйте раунд.'; return; }
    try {
      const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(f.seed));
      const hex = [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
      $('sfRes').textContent = hex === f.hash ? '✓ Збігається: ключ відповідає хешу, який показували до ставки.' : '✗ Не збігається!';
    } catch { $('sfRes').textContent = 'Браузер не підтримує перевірку.'; }
  });

  // =====================================================================
  // PLINKO
  // =====================================================================
  const P = { risk: store.get('pl_risk', 'mid'), rows: Number(store.get('pl_rows', 12)) || 12, balls: [], flashes: [], floats: [], raf: 0, lastSend: 0 };
  if (!['low', 'mid', 'high'].includes(P.risk)) P.risk = 'mid';
  P.rows = Math.max(8, Math.min(16, P.rows));
  $('plRows').value = P.rows;
  $('plRowsVal').textContent = P.rows;
  document.querySelectorAll('#plRisk .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.risk === P.risk));

  $('plRisk').addEventListener('click', (e) => {
    const b = e.target.closest('[data-risk]');
    if (!b || P.balls.length) return;
    tap();
    P.risk = b.dataset.risk; store.set('pl_risk', P.risk);
    document.querySelectorAll('#plRisk .seg-btn').forEach((x) => x.classList.toggle('active', x === b));
    plDraw();
  });
  $('plRows').addEventListener('input', () => {
    if (P.balls.length) { $('plRows').value = P.rows; return; }
    P.rows = Number($('plRows').value); store.set('pl_rows', P.rows);
    $('plRowsVal').textContent = P.rows;
    plDraw();
  });
  $('plGo').addEventListener('click', () => {
    const now = performance.now();
    if (now - P.lastSend < 150) return;
    if (!betOk('plinko')) return toast(`Ставка: від ${S.bounds.min} до ${S.bounds.max}`);
    if (getBet('plinko') > S.balance - S.pending) return toast('Недостатньо фішок');
    P.lastSend = now;
    tap();
    send({ t: 'solo', game: 'plinko', op: 'bet', bet: getBet('plinko'), risk: P.risk, rows: P.rows });
  });

  function plLayout(w, R) {
    const mx = 10, H = 330, top = 24, binH = 26;
    const binsY = H - binH - 6;
    return { w, H, R, top, binH, binsY, mx, dx: (w - 2 * mx) / (R + 1), dy: (binsY - top - 8) / (R + 0.4), cx: w / 2 };
  }

  function binColors(m) {
    if (m < 1) return ['#2a1512', '#e2574c'];
    if (m < 2) return ['#2a2110', '#cfae6a'];
    if (m < 10) return ['#3b2e12', '#edcf92'];
    return ['#edcf92', '#1d1405'];
  }
  function binText(m, dx) {
    if (m >= 1000) return Math.round(m / 100) / 10 + 'k';
    if (m >= 100) return String(Math.round(m));
    if (m >= 10) return dx >= 24 ? m.toFixed(1) : String(Math.round(m));
    return dx >= 26 ? m.toFixed(2) : m.toFixed(1);
  }

  function plPoints(ball, L) {
    const { R, dx, dy, top, cx, binsY, binH } = L;
    const pts = [{ x: cx, y: top - dy * 0.9 }];
    let j = 0;
    for (let k = 0; k < R; k++) {
      pts.push({ x: cx + (j - k / 2) * dx, y: top + k * dy - 8 });
      j += ball.path[k];
    }
    pts.push({ x: cx + (ball.bin - R / 2) * dx, y: binsY + binH / 2 });
    return pts;
  }

  function plDraw() {
    const f = fit($('plCanvas'), 330);
    if (!f) return;
    const { c, w } = f;
    const R = P.balls[0]?.rows || P.rows;
    const risk = P.balls[0]?.risk || P.risk;
    const L = plLayout(w, R);
    const gold = goldRgb();
    const now = performance.now();
    // pegs
    c.fillStyle = `rgba(${gold}, .75)`;
    for (let r = 0; r < R; r++) {
      for (let m = 0; m < r + 3; m++) {
        c.beginPath();
        c.arc(L.cx + (m - (r + 2) / 2) * L.dx, L.top + r * L.dy, 2.6, 0, Math.PI * 2);
        c.fill();
      }
    }
    // bins
    const tbl = S.tables?.[risk]?.[R];
    if (tbl) {
      c.font = `700 ${L.dx >= 26 ? 10 : 8}px Manrope, sans-serif`;
      c.textAlign = 'center'; c.textBaseline = 'middle';
      tbl.forEach((m, i) => {
        const x = L.cx + (i - R / 2) * L.dx;
        const fl = P.flashes.find((q) => q.bin === i && q.until > now);
        const [bg, fg] = binColors(m);
        c.fillStyle = fl ? `rgb(${gold})` : bg;
        c.beginPath();
        c.roundRect(x - L.dx / 2 + 1.5, L.binsY, L.dx - 3, L.binH, 5);
        c.fill();
        c.fillStyle = fl ? '#1d1405' : fg;
        c.fillText(binText(m, L.dx), x, L.binsY + L.binH / 2 + 0.5);
      });
    }
    // balls
    for (const b of P.balls) {
      const pts = b.pts || (b.pts = plPoints(b, L));
      const tau = now - b.t0;
      const seg = Math.min(R, Math.floor(tau / b.D));
      const fr = Math.min(1, (tau - seg * b.D) / b.D);
      const A0 = pts[seg], B0 = pts[seg + 1];
      const hop = seg > 0 ? L.dy * 0.45 * 4 * fr * (1 - fr) : 0;
      const x = A0.x + (B0.x - A0.x) * fr;
      const y = A0.y + (B0.y - A0.y) * fr - hop;
      const g = c.createRadialGradient(x - 2, y - 2, 1, x, y, 7);
      g.addColorStop(0, '#fff3cf'); g.addColorStop(1, `rgb(${gold})`);
      c.fillStyle = g;
      c.beginPath(); c.arc(x, y, 6.5, 0, Math.PI * 2); c.fill();
    }
    // floating results
    for (const q of P.floats) {
      if (q.until <= now) continue;
      const k = 1 - (q.until - now) / 900;
      c.globalAlpha = 1 - k;
      c.fillStyle = q.win ? '#7fd18b' : '#e2574c';
      c.font = '700 14px Manrope, sans-serif';
      c.textAlign = 'center';
      c.fillText(q.text, q.x, q.y - 14 - k * 26);
      c.globalAlpha = 1;
    }
  }

  function plFrame() {
    const now = performance.now();
    for (let i = P.balls.length - 1; i >= 0; i--) {
      const b = P.balls[i];
      if (now - b.t0 >= b.D * (b.rows + 1)) {
        P.balls.splice(i, 1);
        plLand(b);
      }
    }
    P.flashes = P.flashes.filter((q) => q.until > now);
    P.floats = P.floats.filter((q) => q.until > now);
    plDraw();
    if (P.balls.length || P.flashes.length || P.floats.length) P.raf = requestAnimationFrame(plFrame);
    else { P.raf = 0; refreshButtons(); }
  }

  function plLand(b) {
    S.pending -= b.payout;
    showBalance();
    const f = fit($('plCanvas'), 330);
    const L = f && plLayout(f.w, b.rows);
    const x = L ? L.cx + (b.bin - b.rows / 2) * L.dx : 0;
    const now = performance.now();
    P.flashes.push({ bin: b.bin, until: now + 600 });
    P.floats.push({ x, y: L ? L.binsY : 0, text: b.payout > b.bet ? `+${fmt(b.payout - b.bet)}` : b.payout < b.bet ? `−${fmt(b.bet - b.payout)}` : '±0', win: b.payout >= b.bet, until: now + 900 });
    S.recent.plinko.unshift({ mult: b.mult, bin: b.bin });
    S.recent.plinko.length = Math.min(S.recent.plinko.length, 30);
    renderPlHist();
    if (b.payout > b.bet) haptic('success'); else tap();
  }

  function onPlinko(m) {
    S.balance = m.balance;
    S.pending += m.payout;
    S.commits.plinko = m.nextHash;
    S.fair.plinko = { seed: m.seed, hash: m.hash };
    showBalance();
    if (S.game !== 'plinko') { // left the screen: just settle
      S.pending -= m.payout; showBalance();
      S.recent.plinko.unshift({ mult: m.mult, bin: m.bin });
      return;
    }
    const D = Math.max(70, Math.min(150, 1300 / (m.rows + 1)));
    P.balls.push({ path: m.path, bin: m.bin, rows: m.rows, risk: m.risk, mult: m.mult, payout: m.payout, bet: m.bet, t0: performance.now(), D });
    if (!P.raf) P.raf = requestAnimationFrame(plFrame);
    renderFair();
    refreshButtons();
  }

  function renderPlHist() {
    renderHist($('plHist'), S.recent.plinko, (it) => (it.mult >= 1 ? 'win' : 'loss'), (it) => fmtMult(it.mult));
  }

  // =====================================================================
  // РАКЕТА
  // =====================================================================
  const C = { round: null, ended: null, endMs: 0, busy: false, cashSent: false, repeat: false, raf: 0, repTimer: 0 };
  const crX = (ms) => Math.floor(Math.exp(RATE * Math.max(0, ms)) * 100 + 1e-9) / 100;

  $('crGo').addEventListener('click', () => {
    if (C.round) {
      if (C.cashSent) return;
      if (crX(performance.now() - C.round.t0) < 1.01) return;
      C.cashSent = true;
      tap();
      return send({ t: 'solo', game: 'crash', op: 'cashout' });
    }
    crStart();
  });

  function crStart() {
    if (C.round || C.busy) return;
    if (!betOk('crash')) return toast(`Ставка: від ${S.bounds.min} до ${S.bounds.max}`);
    if (getBet('crash') > S.balance) return toast('Недостатньо фішок');
    const auto = $('crAuto').value.trim();
    if (auto && !(Number(auto) >= 1.01 && Number(auto) <= 1000)) return toast('Авто-вивід: від 1.01 до 1000');
    C.busy = true;
    setTimeout(() => { C.busy = false; refreshButtons(); }, 4000);
    tap();
    send({ t: 'solo', game: 'crash', op: 'bet', bet: getBet('crash'), auto: auto ? Number(auto) : null });
    refreshButtons();
  }

  $('crRepeat').addEventListener('click', () => {
    C.repeat = !C.repeat;
    $('crRepeat').textContent = `Автоповтор: ${C.repeat ? 'увімк' : 'вимк'}`;
    $('crRepeat').classList.toggle('on', C.repeat);
    tap();
    if (!C.repeat) clearTimeout(C.repTimer);
  });

  function onCrashStart(m) {
    C.round = { bet: m.bet, auto: m.auto, t0: performance.now() - m.elapsed };
    C.ended = null; C.busy = false; C.cashSent = false;
    S.balance = m.balance; S.commits.crash = m.nextHash;
    showBalance();
    if (S.game === 'crash') { crLoop(); renderFair(); refreshButtons(); }
  }

  function onCrashEnd(m) {
    const win = m.cashed != null;
    C.round = null; C.busy = false; C.cashSent = false;
    C.ended = { c: m.crash, cashed: m.cashed, payout: m.payout, bet: m.bet, t: performance.now() };
    C.endMs = Math.log(Math.max(1.0001, win ? m.cashed : m.crash)) / RATE;
    S.balance = m.balance; S.commits.crash = m.nextHash;
    S.fair.crash = { seed: m.seed, hash: m.hash };
    S.recent.crash.unshift({ c: m.crash, win });
    S.recent.crash.length = Math.min(S.recent.crash.length, 30);
    showBalance();
    if (S.game !== 'crash') return;
    haptic(win ? 'success' : 'error');
    renderCrHist(); renderFair(); crLoop(); refreshButtons();
    if (C.repeat) {
      clearTimeout(C.repTimer);
      C.repTimer = setTimeout(() => {
        if (S.game !== 'crash' || !C.repeat) return;
        if (S.balance < getBet('crash')) { C.repeat = false; $('crRepeat').textContent = 'Автоповтор: вимк'; $('crRepeat').classList.remove('on'); return toast('Автоповтор зупинено: замало фішок'); }
        crStart();
      }, 1500);
    }
  }

  function renderCrHist() {
    renderHist($('crHist'), S.recent.crash, (it) => (it.c < 2 ? 'loss' : it.c < 10 ? 'mid' : 'win'), (it) => fmtMult(it.c));
  }

  function crLoop() {
    cancelAnimationFrame(C.raf);
    const tick = () => {
      crDraw();
      const boom = C.ended && !C.ended.cashed && performance.now() - C.ended.t < 900;
      if (C.round || boom) C.raf = requestAnimationFrame(tick); else C.raf = 0;
    };
    tick();
  }

  function crDraw() {
    const f = fit($('crCanvas'), 230);
    const running = !!C.round;
    const ms = running ? performance.now() - C.round.t0 : (C.ended ? C.endMs : 0);
    const x = running ? crX(ms) : C.ended ? (C.ended.cashed || C.ended.c) : 1;
    // text overlay
    const mult = $('crMult'), note = $('crNote');
    if (running) {
      mult.textContent = x.toFixed(2) + '×'; mult.className = 'cr-mult run';
      note.textContent = C.round.auto ? `Авто-вивід на ${Number(C.round.auto).toFixed(2)}×` : 'Натисніть «Забрати», поки ракета летить';
    } else if (C.ended) {
      const e = C.ended;
      if (e.cashed) {
        mult.textContent = e.cashed.toFixed(2) + '×'; mult.className = 'cr-mult win';
        note.textContent = `Забрано +${fmt(e.payout - e.bet)} · ракета вибухла б на ${e.c.toFixed(2)}×`;
      } else {
        mult.textContent = e.c.toFixed(2) + '×'; mult.className = 'cr-mult lose';
        note.textContent = `Ракета вибухнула · −${fmt(e.bet)}`;
      }
    } else {
      mult.textContent = '1.00×'; mult.className = 'cr-mult';
      note.textContent = 'Зробіть ставку й запустіть ракету';
    }
    if (running) crUpdateBtn();
    if (!f) return;
    const { c, w, h } = f;
    const gold = goldRgb();
    const pad = 16;
    const xNow = Math.exp(RATE * ms);
    const Tdom = Math.max(7000, ms * 1.12);
    const Ymax = Math.max(2, xNow * 1.18);
    const px = (t) => pad + (t / Tdom) * (w - 2 * pad);
    const py = (v) => h - pad - ((v - 1) / (Ymax - 1)) * (h - 2 * pad);
    // grid
    c.strokeStyle = 'rgba(255,255,255,.06)'; c.lineWidth = 1;
    for (let i = 1; i < 5; i++) { const yy = pad + (i * (h - 2 * pad)) / 5; c.beginPath(); c.moveTo(0, yy); c.lineTo(w, yy); c.stroke(); }
    // curve
    const N = 70;
    c.beginPath();
    for (let i = 0; i <= N; i++) {
      const t = (ms * i) / N;
      const X = px(t), Y = py(Math.exp(RATE * t));
      i ? c.lineTo(X, Y) : c.moveTo(X, Y);
    }
    const hx = px(ms), hy = py(xNow);
    const lose = C.ended && !C.ended.cashed;
    const col = lose ? '226, 87, 76' : C.ended ? '127, 209, 139' : gold;
    c.strokeStyle = `rgb(${col})`; c.lineWidth = 3; c.lineCap = 'round'; c.stroke();
    c.lineTo(hx, h - pad); c.lineTo(px(0), h - pad); c.closePath();
    const grad = c.createLinearGradient(0, hy, 0, h);
    grad.addColorStop(0, `rgba(${col}, .26)`); grad.addColorStop(1, `rgba(${col}, 0)`);
    c.fillStyle = grad; c.fill();
    // rocket or explosion at the head
    if (lose) {
      const k = Math.min(1, (performance.now() - C.ended.t) / 700);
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
      drawRocket(c, hx, hy, ms === 0 ? -Math.PI / 4 : ang, running, gold);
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

  function crUpdateBtn() {
    const btn = $('crGo');
    const running = !!C.round;
    for (const id of ['crBet', 'crAuto']) $(id).disabled = running;
    document.querySelectorAll('#soloCrash [data-bet],#soloCrash [data-auto]').forEach((b) => { b.disabled = running; });
    if (running) {
      const x = crX(performance.now() - C.round.t0);
      btn.classList.add('cash');
      if (x < 1.01) { btn.textContent = 'Зліт…'; btn.disabled = true; }
      else { btn.textContent = `Забрати ${fmt(Math.floor(C.round.bet * x))}`; btn.disabled = C.cashSent; }
    } else {
      btn.classList.remove('cash');
      btn.textContent = `Старт · ${fmt(getBet('crash'))}`;
      btn.disabled = C.busy || !betOk('crash') || getBet('crash') > S.balance;
    }
  }

  // =====================================================================
  // ВГОРУ/ВНИЗ
  // =====================================================================
  const T = { pos: null, series: [], tLast: 0, lo: null, hi: null, raf: 0, demoTimer: 0, lev: Number(store.get('tr_lev', 50)) || 50, busy: false, bannerT: 0 };
  if (![2, 5, 10, 25, 50, 100].includes(T.lev)) T.lev = 50;
  document.querySelectorAll('#trLev .seg-btn').forEach((b) => b.classList.toggle('active', Number(b.dataset.lev) === T.lev));

  $('trLev').addEventListener('click', (e) => {
    const b = e.target.closest('[data-lev]');
    if (!b || T.pos) return;
    tap();
    T.lev = Number(b.dataset.lev); store.set('tr_lev', T.lev);
    document.querySelectorAll('#trLev .seg-btn').forEach((x) => x.classList.toggle('active', x === b));
    trNote();
  });
  const levWord = (l) => (l <= 5 ? 'Спокійно' : l <= 25 ? 'Помірно' : 'Дико');
  function trNote() {
    const pct = 100 / T.lev;
    $('trLevNote').textContent = `${levWord(T.lev)} · ліквідація при русі ціни проти вас на ${pct % 1 ? pct.toFixed(1) : pct}% · комісія 3%`;
  }

  for (const [id, dir] of [['trUp', 1], ['trDown', -1]]) {
    $(id).addEventListener('click', () => {
      if (T.pos || T.busy) return;
      if (!betOk('trade')) return toast(`Ставка: від ${S.bounds.min} до ${S.bounds.max}`);
      if (getBet('trade') > S.balance) return toast('Недостатньо фішок');
      const tp = $('trTp').value.trim();
      if (tp && !(Number(tp) >= 1.05 && Number(tp) <= 500)) return toast('Авто-вихід: від ×1.05 до ×500');
      T.busy = true;
      setTimeout(() => { T.busy = false; refreshButtons(); }, 4000);
      tap();
      send({ t: 'solo', game: 'trade', op: 'open', bet: getBet('trade'), dir, lev: T.lev, tp: tp ? Number(tp) : null });
      refreshButtons();
    });
  }
  $('trClose').addEventListener('click', () => { if (!T.pos) return; tap(); send({ t: 'solo', game: 'trade', op: 'close' }); });

  // idle chart: purely decorative random walk until a position is opened
  function trStartDemo() {
    if (!T.series.length) {
      let p = 1000;
      T.series = Array.from({ length: 120 }, () => (p = round2(p * (1 + (Math.random() < 0.5 ? -1 : 1) * STEP))));
      T.tLast = performance.now() - TICK_MS;
    }
    clearInterval(T.demoTimer);
    T.demoTimer = setInterval(() => {
      if (S.game !== 'trade' || T.pos) return;
      const last = T.series[T.series.length - 1];
      T.series.push(round2(last * (1 + (Math.random() < 0.5 ? -1 : 1) * STEP)));
      if (T.series.length > 400) T.series.shift();
      T.tLast = performance.now();
    }, TICK_MS);
    trLoop();
  }

  function onTradeStart(m) {
    T.busy = false;
    T.pos = { bet: m.bet, dir: m.dir, lev: m.lev, tp: m.tp, p0: m.p0, liq: m.liq, k: m.k, value: m.value, capital: m.capital };
    T.series = m.hist.slice();
    T.tLast = performance.now() - TICK_MS; T.lo = null;
    S.balance = m.balance; S.commits.trade = m.nextHash;
    showBalance();
    $('trBanner').classList.add('hidden');
    if (S.game === 'trade') { renderFair(); refreshAll(); }
  }
  function onTick(m) {
    if (!T.pos) return;
    T.pos.k = m.k; T.pos.value = m.value;
    T.series.push(m.price);
    T.tLast = performance.now();
    if (S.game === 'trade') trUpdateBtn();
  }
  const END_TEXT = { liquidated: 'Ліквідація', tp: 'Авто-вихід', time: 'Час вийшов', manual: 'Закрито' };
  function onTradeEnd(m) {
    const pos = T.pos;
    T.pos = null; T.busy = false;
    T.series.push(m.price);
    S.balance = m.balance; S.commits.trade = m.nextHash;
    S.fair.trade = { seed: m.seed, hash: m.hash };
    showBalance();
    if (!pos || S.game !== 'trade') return;
    const delta = m.payout - m.bet;
    haptic(delta > 0 ? 'success' : 'error');
    const b = $('trBanner');
    b.className = `tr-banner ${delta > 0 ? 'win' : 'loss'}`;
    b.innerHTML = `<div class="b-t">${END_TEXT[m.reason] || 'Закрито'}</div><div class="b-v">${delta > 0 ? '+' : delta < 0 ? '−' : ''}${fmt(Math.abs(delta))}</div>`;
    clearTimeout(T.bannerT);
    T.bannerT = setTimeout(() => b.classList.add('hidden'), 3500);
    renderFair(); refreshAll();
  }

  function trUpdateBtn() {
    const open = !!T.pos;
    $('trOpen').classList.toggle('hidden', open);
    $('trClose').classList.toggle('hidden', !open);
    for (const id of ['trBet', 'trTp']) $(id).disabled = open;
    document.querySelectorAll('#soloTrade [data-bet],#soloTrade [data-tp],#trLev .seg-btn').forEach((b) => { b.disabled = open; });
    if (open) {
      const v = T.pos.value;
      const d = v - T.pos.bet;
      $('trClose').textContent = `Закрити · ${fmt(v)}`;
      $('trPnl').innerHTML = `<div class="v ${d >= 0 ? 'win' : 'loss'}">${fmt(v)}</div><div class="k ${d >= 0 ? 'win' : 'loss'}">${d >= 0 ? '+' : '−'}${fmt(Math.abs(d))} · ${d >= 0 ? '+' : '−'}${Math.abs((v / T.pos.bet - 1) * 100).toFixed(1)}%</div>`;
      $('trTag').textContent = `${T.pos.dir > 0 ? '▲ Вгору' : '▼ Вниз'} ×${T.pos.lev} · ціна симульована`;
    } else {
      $('trPnl').innerHTML = '';
      $('trTag').textContent = 'Демо-графік · ціна симульована';
    }
    const ok = betOk('trade') && getBet('trade') <= S.balance && !T.busy;
    $('trUp').disabled = !ok; $('trDown').disabled = !ok;
  }

  // The server sends a price tick every TICK_MS; between ticks the head of the line glides to the
  // new price and the chart scrolls left continuously, so it moves at the screen's frame rate.
  function trDraw(now = performance.now()) {
    const f = fit($('trCanvas'), 250);
    if (!f) return;
    const { c, w, h } = f;
    const gold = goldRgb();
    const n = T.series.length;
    if (n < 2) return;
    const N = T.pos ? 150 : 120;
    const p = Math.min(1, (now - T.tLast) / TICK_MS);
    const u = n - 2 + p;                                   // fractional index of the head
    const prev = T.series[n - 2], last = T.series[n - 1];
    const headVal = prev + (last - prev) * p;
    const first = Math.max(0, Math.floor(u - (N - 1)));
    const pts = [];
    for (let i = first; i <= n - 2; i++) pts.push([i, T.series[i]]);
    pts.push([u, headVal]);
    let lo = Infinity, hi = -Infinity;
    for (const [, v] of pts) { if (v < lo) lo = v; if (v > hi) hi = v; }
    const pos = T.pos;
    if (pos) {
      lo = Math.min(lo, pos.p0); hi = Math.max(hi, pos.p0);
      const span = hi - lo || 1;
      if (Math.abs(pos.liq - pos.p0) <= span * 2.5) { lo = Math.min(lo, pos.liq); hi = Math.max(hi, pos.liq); }
    }
    const padV = (hi - lo || 1) * 0.12;
    lo -= padV; hi += padV;
    // ease the vertical range so rescaling doesn't jump
    if (T.lo == null) { T.lo = lo; T.hi = hi; } else { T.lo += (lo - T.lo) * 0.12; T.hi += (hi - T.hi) * 0.12; }
    const vLo = T.lo, vHi = T.hi;
    const px = (i) => 8 + ((i - (u - (N - 1))) / (N - 1)) * (w - 70);
    const py = (v) => 14 + (1 - (v - vLo) / (vHi - vLo)) * (h - 28);
    // grid
    c.strokeStyle = 'rgba(255,255,255,.05)'; c.lineWidth = 1;
    for (let i = 1; i < 5; i++) { const yy = 14 + (i * (h - 28)) / 5; c.beginPath(); c.moveTo(0, yy); c.lineTo(w, yy); c.stroke(); }
    const up = pos ? (headVal - pos.p0) * pos.dir >= 0 : last >= T.series[Math.max(0, n - N)];
    const col = pos ? (up ? '127, 209, 139' : '226, 87, 76') : gold;
    c.beginPath();
    pts.forEach(([i, v], k) => (k ? c.lineTo(px(i), py(v)) : c.moveTo(px(i), py(v))));
    c.strokeStyle = `rgb(${col})`; c.lineWidth = 2.5; c.lineJoin = 'round'; c.stroke();
    const hx = px(u), hy = py(headVal);
    c.lineTo(hx, h); c.lineTo(px(pts[0][0]), h); c.closePath();
    const g = c.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, `rgba(${col}, .2)`); g.addColorStop(1, `rgba(${col}, 0)`);
    c.fillStyle = g; c.fill();
    // entry and liquidation lines
    const label = (txt, y, color) => { c.fillStyle = color; c.font = '600 10px Manrope, sans-serif'; c.textAlign = 'right'; c.fillText(txt, w - 4, y - 3); };
    c.setLineDash([5, 4]); c.lineWidth = 1.2;
    if (pos) {
      c.strokeStyle = 'rgba(243,238,229,.55)';
      c.beginPath(); c.moveTo(0, py(pos.p0)); c.lineTo(w - 62, py(pos.p0)); c.stroke();
      label(`Вхід ${pos.p0.toFixed(2)}`, py(pos.p0), 'rgba(243,238,229,.8)');
      if (pos.liq >= vLo && pos.liq <= vHi) {
        c.strokeStyle = 'rgba(226,87,76,.85)';
        c.beginPath(); c.moveTo(0, py(pos.liq)); c.lineTo(w - 62, py(pos.liq)); c.stroke();
        label(`Ліквід. ${pos.liq.toFixed(2)}`, py(pos.liq), '#e2574c');
      }
    }
    c.setLineDash([]);
    // head dot
    c.fillStyle = `rgb(${col})`;
    c.beginPath(); c.arc(hx, hy, 4.5, 0, Math.PI * 2); c.fill();
    c.strokeStyle = `rgba(${col}, .35)`; c.lineWidth = 6; c.beginPath(); c.arc(hx, hy, 6, 0, Math.PI * 2); c.stroke();
    $('trPrice').textContent = last.toFixed(2);
  }

  function trLoop() {
    cancelAnimationFrame(T.raf);
    const frame = () => {
      if (S.game !== 'trade' || state.screen !== 'solo') { T.raf = 0; return; }
      trDraw();
      T.raf = requestAnimationFrame(frame);
    };
    frame();
  }

  // ---------- refresh ----------
  function refreshButtons() {
    if (!S.game || isPit(S.game) || S.game === 'rocket') return;
    const bal = S.balance - S.pending;
    if (S.game === 'plinko') {
      const b = $('plGo');
      b.textContent = `Кинути кулю · ${fmt(getBet('plinko'))}`;
      b.disabled = !betOk('plinko') || getBet('plinko') > bal;
      const busy = P.balls.length > 0;
      document.querySelectorAll('#plRisk .seg-btn').forEach((x) => { x.disabled = busy; });
      $('plRows').disabled = busy;
    } else if (S.game === 'crash') crUpdateBtn();
    else trUpdateBtn();
  }

  function refreshAll() {
    if (!S.game || isPit(S.game) || S.game === 'rocket') return;
    renderFair();
    if (S.game === 'plinko') { renderPlHist(); plDraw(); }
    else if (S.game === 'crash') { renderCrHist(); crLoop(); }
    else { trNote(); trLoop(); }
    refreshButtons();
  }

  window.addEventListener('resize', () => { if (S.game) refreshAll(); });
  trNote();

  window.PiramidaSolo = { onMessage, leave, resync };
})();
