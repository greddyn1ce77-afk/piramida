'use strict';
// Table-style solo games: Mines, Dice, Hi-Lo, Рулетка, Keno, Колесо, Tower.
// Every result comes from the server (provably fair, see server/pit.js); this file only draws and sends bets.
(() => {
  const A = window.PiramidaApp;
  const { $, send, toast, tap, haptic, setBalance, fmt } = A;
  const root = $('soloPit');
  const RTP = 0.97;

  const NAMES = { mines: 'Mines', dice: 'Dice', hilo: 'Hi-Lo', roulette: 'Рулетка', keno: 'Keno', wheel: 'Колесо', tower: 'Tower', baccarat: 'Баккара', slots: 'Слоти' };
  const P = { game: null, cfg: null, bounds: { min: 10, max: 5000 }, balance: 0, commits: {}, recent: {}, fair: {}, ladders: {}, busyUntil: 0, timers: [], raf: 0 };

  const store = {
    get(k, d) { try { const v = localStorage.getItem('piramida_' + k); return v == null ? d : v; } catch { return d; } },
    set(k, v) { try { localStorage.setItem('piramida_' + k, String(v)); } catch { /* ignore */ } },
  };
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const goldRgb = () => css('--gold-rgb') || '237, 207, 146';
  const round2 = (x) => Math.round(x * 100) / 100;
  const el = (id) => document.getElementById(id);
  const later = (fn, ms) => { const t = setTimeout(fn, ms); P.timers.push(t); return t; };
  const clearTimers = () => { P.timers.forEach(clearTimeout); P.timers.length = 0; cancelAnimationFrame(P.raf); P.raf = 0; };
  const multTxt = (m) => (m >= 100 ? Math.round(m) : m >= 10 ? m.toFixed(1) : m.toFixed(2)) + '×';
  const setBal = (n) => { P.balance = n; setBalance(n); };
  const shown = (n) => setBalance(n);   // balance shown on screen while an animation is still running
  const isRed = (c) => c === 1 || c === 2;   // ♥ ♦

  // ---------- bets ----------
  const betVal = () => Math.floor(Number(el('pBet')?.value)) || 0;
  const betOk = () => { const b = betVal(); return b >= P.bounds.min && b <= P.bounds.max; };
  function checkBet(total = betVal()) {
    if (total < P.bounds.min || total > P.bounds.max) { toast(`Ставка: від ${P.bounds.min} до ${P.bounds.max}`); return false; }
    if (total > P.balance) { toast('Недостатньо фішок'); return false; }
    return true;
  }
  const busy = () => performance.now() < P.busyUntil;
  const lock = (ms = 4000) => { P.busyUntil = performance.now() + ms; later(() => G[P.game]?.refresh?.(), ms + 20); };
  const unlock = () => { P.busyUntil = 0; };
  const sendOp = (op, extra = {}) => send({ t: 'solo', game: P.game, op, ...extra });

  const betBox = () => `<div class="bet-box"><div class="opt-title">Ставка</div>
    <div class="bet-row">
      <button class="btn sm ghost" data-pbet="half">½</button>
      <input class="bet-input" id="pBet" type="number" inputmode="numeric" min="10" max="5000" value="${store.get('bet_' + P.game, '50')}">
      <button class="btn sm ghost" data-pbet="dbl">2×</button>
      <button class="btn sm ghost" data-pbet="max">Макс</button>
    </div></div>`;

  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-pbet]');
    if (b) {
      tap();
      const input = el('pBet');
      if (input.disabled) return;
      const v = Number(input.value) || P.bounds.min;
      const next = b.dataset.pbet === 'half' ? v / 2 : b.dataset.pbet === 'dbl' ? v * 2 : Math.min(P.bounds.max, P.balance);
      input.value = Math.max(P.bounds.min, Math.min(P.bounds.max, Math.floor(next)));
      store.set('bet_' + P.game, input.value);
      G[P.game]?.refresh?.();
      return;
    }
    const a = e.target.closest('[data-act]');
    if (a && P.game) G[P.game].act?.(a.dataset.act, a, e);
  });
  root.addEventListener('input', (e) => {
    if (e.target.id === 'pBet') { store.set('bet_' + P.game, e.target.value); G[P.game]?.refresh?.(); }
    else G[P.game]?.input?.(e.target);
  });

  // ---------- shared pieces ----------
  function renderHist() {
    const items = (P.recent[P.game] || []).slice(0, 14);
    const g = G[P.game];
    el('pHist').innerHTML = items.map((it) => { const [cls, txt] = g.hist(it); return `<span class="mh ${cls}">${txt}</span>`; }).join('')
      || '<span class="muted xs">Тут буде історія ваших раундів</span>';
  }
  function pushRecent(game, item) {
    (P.recent[game] ||= []).unshift(item);
    P.recent[game].length = Math.min(P.recent[game].length, 30);
  }
  function renderFair() {
    if (!el('pfNext')) return;
    const g = P.game, f = P.fair[g];
    el('pfNext').textContent = P.commits[g] || '—';
    el('pfSeed').textContent = f?.seed || '—';
    el('pfHash').textContent = f?.hash || '—';
    el('pfRes').textContent = '';
  }
  async function checkFair() {
    const f = P.fair[P.game];
    if (!f) { el('pfRes').textContent = 'Спочатку зіграйте раунд.'; return; }
    try {
      const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(f.seed));
      const hex = [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
      el('pfRes').textContent = hex === f.hash ? '✓ Збігається: ключ відповідає хешу, який показували до ставки.' : '✗ Не збігається!';
    } catch { el('pfRes').textContent = 'Браузер не підтримує перевірку.'; }
  }
  // floating text over a stage
  function pop(stageId, text, win) {
    const st = el(stageId);
    if (!st) return;
    const d = document.createElement('div');
    d.className = 'pit-pop ' + (win ? 'win' : 'loss');
    d.textContent = text;
    st.appendChild(d);
    setTimeout(() => d.remove(), 1500);
  }
  const resultText = (payout, bet) => (payout > bet ? `+${fmt(payout - bet)}` : payout < bet ? `−${fmt(bet - payout)}` : '±0');

  // =====================================================================
  // game views
  // =====================================================================
  const G = {};

  // ---------------------------------------------------------------- DICE
  const D = { over: false, chance: 50, rolling: false };
  G.dice = {
    rules: `<li>Сервер кидає число від <b>0.00</b> до <b>99.99</b>. Оберіть «Менше» або «Більше» і шанс виграшу — смуга показує, де ви виграєте.</li>
      <li>Множник = 97 / шанс. Чим менший шанс, тим більший множник (при 1% це ×97).</li>
      <li>Повернення на дистанції — рівно <b>97%</b> за будь-якого шансу.</li>`,
    how: 'Число 0–9999 береться з HMAC-SHA256 від ключа з додатком «:dice» (з відкиданням зміщених значень) і показується як 0.00–99.99. Ключ відкривається одразу після кидка.',
    html() {
      return `<div class="stage pit-stage dice-stage" id="dStage">
        <div class="dice-roll" id="dRoll">—</div>
        <div class="dice-track"><div class="dice-zone" id="dZone"></div><div class="dice-mark hidden" id="dMark"></div></div>
        <div class="dice-scale"><span>0</span><span>25</span><span>50</span><span>75</span><span>100</span></div>
      </div>
      <div class="solo-ctl">
        <div class="seg" id="dDir"><button class="seg-btn" data-act="dir" data-v="under">Менше</button><button class="seg-btn" data-act="dir" data-v="over">Більше</button></div>
        <div class="raise-row"><span class="muted">Шанс виграшу</span><b id="dChanceV">50%</b></div>
        <input type="range" id="dChance" min="${P.cfg.dice.minChance}" max="${P.cfg.dice.maxChance}" step="0.5" value="50">
        <div class="pit-stats"><div><span class="k">Множник</span><b id="dMult">—</b></div><div><span class="k">Виграш</span><b id="dPay">—</b></div></div>
        ${betBox()}
        <button class="btn gold block big" id="dGo" data-act="go">Кинути</button>
      </div>`;
    },
    init() {
      D.over = store.get('dice_over', '0') === '1';
      D.chance = Math.max(P.cfg.dice.minChance, Math.min(P.cfg.dice.maxChance, Number(store.get('dice_chance', 50)) || 50));
      el('dChance').value = D.chance;
      this.refresh();
    },
    input(t) {
      if (t.id !== 'dChance' || D.rolling) return;
      D.chance = Number(t.value); store.set('dice_chance', D.chance);
      this.refresh();
    },
    act(a, b) {
      if (a === 'dir') { if (D.rolling) return; tap(); D.over = b.dataset.v === 'over'; store.set('dice_over', D.over ? '1' : '0'); this.refresh(); }
      if (a === 'go') {
        if (D.rolling || busy() || !checkBet()) return;
        tap(); lock();
        sendOp('bet', { bet: betVal(), chance: D.chance, over: D.over });
        this.refresh();
      }
    },
    refresh() {
      if (!el('dZone')) return;
      const c = D.chance, mult = RTP * 100 / c;
      document.querySelectorAll('#dDir .seg-btn').forEach((x) => x.classList.toggle('active', (x.dataset.v === 'over') === D.over));
      el('dChanceV').textContent = c.toFixed(c % 1 ? 1 : 0) + '%';
      el('dMult').textContent = multTxt(mult);
      el('dPay').textContent = fmt(Math.floor(betVal() * mult));
      const z = el('dZone');
      z.style.left = D.over ? 100 - c + '%' : '0'; z.style.width = c + '%';
      const go = el('dGo');
      go.textContent = `Кинути · ${fmt(betVal())}`;
      go.disabled = D.rolling || busy() || !betOk() || betVal() > P.balance;
      el('dChance').disabled = D.rolling;
      document.querySelectorAll('#dDir .seg-btn').forEach((x) => { x.disabled = D.rolling; });
    },
    onMessage(m) {
      unlock();
      D.rolling = true;
      shown(m.balance - m.payout);
      const roll = el('dRoll'), mark = el('dMark');
      roll.className = 'dice-roll spin';
      mark.classList.add('hidden');
      let n = 0;
      const t = setInterval(() => { roll.textContent = (Math.random() * 100).toFixed(2); if (++n > 9) clearInterval(t); }, 55);
      P.timers.push(t);
      later(() => {
        clearInterval(t);
        roll.textContent = (m.roll / 100).toFixed(2);
        roll.className = 'dice-roll ' + (m.win ? 'win' : 'loss');
        mark.classList.remove('hidden');
        mark.style.left = m.roll / 100 + '%';
        mark.className = 'dice-mark ' + (m.win ? 'win' : 'loss');
        D.rolling = false;
        shown(m.balance);
        P.fair.dice = { seed: m.seed, hash: m.hash }; P.commits.dice = m.nextHash;
        pushRecent('dice', this.recent(m));
        pop('dStage', m.win ? `+${fmt(m.payout - m.bet)}` : `−${fmt(m.bet)}`, m.win);
        if (m.win) haptic('success'); else tap();
        renderHist(); renderFair(); this.refresh();
      }, 620);
    },
    hist: (it) => [it.win ? 'win' : 'loss', (it.roll / 100).toFixed(2)],
    recent: (m) => ({ win: m.win, roll: m.roll }),
  };

  // ---------------------------------------------------------------- MINES
  const M = { round: null, cells: [], wait: false, ended: false };
  G.mines = {
    rules: `<li>Поле 5×5 ховає міни — кількість обираєте перед грою. Відкривайте клітинки: кожна безпечна збільшує множник.</li>
      <li>Натрапили на міну — ставка втрачена. Можна забрати виграш будь-коли після першої безпечної клітинки.</li>
      <li>Чим більше мін, тим швидше росте множник і тим ризикованіше. Повернення — рівно <b>97%</b> за будь-якої стратегії.</li>
      <li>Якщо піти з відкритим раундом, через 3 хвилини його закриє сервер із поточним виграшем.</li>`,
    how: 'Розташування мін — це перемішування 25 клітинок за HMAC-SHA256 від ключа з додатком «:mines»; перші N клітинок — міни. Множник = 0.97 / ймовірність пройти k клітинок без міни. Ключ відкривається після завершення раунду.',
    html() {
      const cells = Array.from({ length: 25 }, (_, i) => `<button class="mn-cell" data-act="cell" data-i="${i}" aria-label="Клітинка ${i + 1}"></button>`).join('');
      return `<div class="stage pit-stage" id="mStage"><div class="mn-grid" id="mnGrid">${cells}</div></div>
        <div class="pit-stats"><div><span class="k">Множник</span><b id="mnMult">—</b></div><div><span class="k">Наступна</span><b id="mnNext">—</b></div><div><span class="k">Забрати</span><b id="mnPay">—</b></div></div>
        <div class="solo-ctl">
          <div id="mnSetup">
            <div class="raise-row"><span class="muted">Кількість мін</span><b id="mnCountV">3</b></div>
            <input type="range" id="mnCount" min="${P.cfg.mines.min}" max="${P.cfg.mines.max}" step="1" value="3">
            ${betBox()}
          </div>
          <button class="btn gold block big" id="mnGo" data-act="go">Почати</button>
        </div>`;
    },
    init() {
      const c = Math.max(1, Math.min(24, Number(store.get('mines_count', 3)) || 3));
      el('mnCount').value = c; el('mnCountV').textContent = c;
      M.round = null; M.ended = false; M.wait = false;
      this.fromState(P.ladders.mines);
      this.refresh();
    },
    fromState(v) {
      if (!v) { if (M.round) { M.round = null; this.draw(); } return; }
      M.round = { bet: v.bet, count: v.count, k: v.k, mult: v.mult, next: v.next, picked: new Set(v.picked) };
      M.ended = false; M.wait = false;
      el('mnCount').value = v.count; el('mnCountV').textContent = v.count;
      this.draw();
    },
    input(t) {
      if (t.id !== 'mnCount' || M.round) return;
      store.set('mines_count', t.value); el('mnCountV').textContent = t.value; this.refresh();
    },
    act(a, b) {
      if (a === 'cell') {
        if (!M.round || M.wait) return;
        const i = Number(b.dataset.i);
        if (M.round.picked.has(i)) return;
        tap(); M.wait = true; later(() => { M.wait = false; }, 3000);
        b.classList.add('wait');
        sendOp('pick', { cell: i });
      } else if (a === 'go') {
        if (M.round) { tap(); return sendOp('cashout'); }
        if (busy() || !checkBet()) return;
        tap(); lock();
        sendOp('start', { bet: betVal(), count: Number(el('mnCount').value) });
        this.refresh();
      }
    },
    draw() {
      const r = M.round;
      const cells = document.querySelectorAll('#mnGrid .mn-cell');
      if (!el('mnGrid')) return;
      cells.forEach((c, i) => {
        c.className = 'mn-cell';
        c.textContent = '';
        c.disabled = !r;
        if (r && r.picked.has(i)) { c.classList.add('safe'); c.textContent = '💎'; c.disabled = true; }
      });
      this.refresh();
    },
    refresh() {
      if (!el('mnGo')) return;
      const r = M.round;
      el('mnSetup').classList.toggle('hidden', !!r);
      el('mnMult').textContent = r ? multTxt(r.mult) : '—';
      el('mnNext').textContent = r ? multTxt(r.next) : '—';
      el('mnPay').textContent = r ? fmt(r.k ? Math.floor(r.bet * r.mult) : r.bet) : '—';
      const go = el('mnGo');
      if (r) { go.className = 'btn cash block big'; go.textContent = r.k ? `Забрати ${fmt(Math.floor(r.bet * r.mult))}` : 'Скасувати раунд'; go.disabled = false; }
      else { go.className = 'btn gold block big'; go.textContent = `Почати · ${fmt(betVal())}`; go.disabled = busy() || !betOk() || betVal() > P.balance; }
    },
    onMessage(m) {
      const cells = document.querySelectorAll('#mnGrid .mn-cell');
      if (m.kind === 'start') {
        unlock(); setBal(m.balance);
        M.ended = false; M.wait = false;
        M.round = { bet: m.bet, count: m.count, k: 0, mult: m.mult, next: m.next, picked: new Set() };
        P.commits.mines = m.nextHash; renderFair();
        this.draw();
      } else if (m.kind === 'step') {
        M.wait = false;
        M.round.k = m.k; M.round.mult = m.mult; M.round.next = m.next; M.round.picked.add(m.cell);
        const c = cells[m.cell];
        if (c) { c.className = 'mn-cell safe pop'; c.textContent = '💎'; c.disabled = true; }
        haptic('light');
        this.refresh();
      } else if (m.kind === 'end') {
        M.wait = false; M.round = null; M.ended = true;
        setBal(m.balance);
        const mines = new Set(m.mines), picked = new Set(m.picked);
        cells.forEach((c, i) => {
          c.disabled = true;
          if (picked.has(i)) { c.className = 'mn-cell safe'; c.textContent = '💎'; }
          else if (mines.has(i)) { c.className = 'mn-cell mine' + (m.cell === i ? ' boom' : ''); c.textContent = '💣'; }
          else c.className = 'mn-cell dim';
        });
        P.fair.mines = { seed: m.seed, hash: m.hash }; P.commits.mines = m.nextHash;
        pushRecent('mines', this.recent(m));
        if (m.bust) { haptic('error'); pop('mStage', `−${fmt(m.bet)}`, false); }
        else { haptic('success'); pop('mStage', m.k ? `+${fmt(m.payout - m.bet)} · ${multTxt(m.mult)}` : 'Ставку повернено', true); }
        el('mnMult').textContent = m.bust ? '💥' : multTxt(m.mult);
        el('mnNext').textContent = '—'; el('mnPay').textContent = fmt(m.payout);
        renderHist(); renderFair();
        const go = el('mnGo');
        el('mnSetup').classList.remove('hidden');
        go.className = 'btn gold block big'; go.textContent = `Нова гра · ${fmt(betVal())}`; go.disabled = !betOk() || betVal() > P.balance;
      }
    },
    hist: (it) => [it.win ? 'win' : 'loss', it.win ? `${it.k}✓ ${multTxt(it.mult)}` : it.k ? `💥 ${it.k}✓` : '💥'],
    recent: (m) => ({ k: m.k, win: !m.bust && m.k > 0, mult: m.mult }),
  };

  // ---------------------------------------------------------------- HI-LO
  const H = { round: null, trail: [], chances: null, flipping: false };
  const cardHtml = (c, cls = '') => `<div class="hl-card ${cls} ${isRed(c.suit) ? 'red' : ''}"><span class="r">${P.cfg.hilo.ranks[c.rank - 1]}</span><span class="s">${P.cfg.hilo.suits[c.suit]}</span></div>`;
  G.hilo = {
    rules: `<li>Дивіться на карту й вгадуйте, чи наступна буде <b>вище</b>, <b>нижче</b> або <b>така сама</b>. Туз — найменша карта, король — найбільша.</li>
      <li>Кожна вгадана карта множить виграш на 1 / шанс варіанту, тож рідкісні варіанти платять більше. Забрати виграш можна будь-коли.</li>
      <li>«Пропустити» міняє поточну карту безкоштовно (до 20 разів за раунд).</li>
      <li>Повернення — рівно <b>97%</b> за будь-якого вибору й будь-якої стратегії.</li>`,
    how: 'Карти — незалежні витяги: ранг 1–13 і масть із HMAC-SHA256 від ключа з додатками «:hilo» і «:hilosuit». Множник = 0.97 / добуток шансів усіх вгаданих кроків. Ключ відкривається після завершення раунду.',
    html() {
      return `<div class="stage pit-stage hl-stage" id="hStage">
          <div class="hl-trail" id="hlTrail"></div>
          <div id="hlMain" class="hl-main"></div>
          <div class="hl-info"><span id="hlMult">—</span></div>
        </div>
        <div class="hl-btns">
          <button class="btn up" id="hlHi" data-act="hi">Вище</button>
          <button class="btn down" id="hlLo" data-act="lo">Нижче</button>
        </div>
        <div class="hl-btns2">
          <button class="btn sm ghost" id="hlEq" data-act="eq">Така сама</button>
          <button class="btn sm ghost" id="hlSkip" data-act="skip">Пропустити</button>
        </div>
        <div class="solo-ctl">
          <div id="hlSetup">${betBox()}</div>
          <button class="btn gold block big" id="hlGo" data-act="go">Почати</button>
        </div>`;
    },
    init() {
      H.round = null; H.trail = []; H.flipping = false;
      this.fromState(P.ladders.hilo);
      this.draw();
    },
    fromState(v) {
      if (!v) return;
      H.round = { bet: v.bet, k: v.k, mult: v.mult, skips: v.skips };
      H.trail = v.trail; H.chances = v.chances;
    },
    act(a) {
      if (a === 'go') {
        if (H.round) { tap(); return sendOp('cashout'); }
        if (busy() || !checkBet()) return;
        tap(); lock(); sendOp('start', { bet: betVal() }); this.refresh();
      } else if (['hi', 'lo', 'eq'].includes(a)) {
        if (!H.round || H.flipping || busy()) return;
        tap(); lock(2500); sendOp('guess', { dir: a }); this.refresh();
      } else if (a === 'skip') {
        if (!H.round || H.flipping || busy()) return;
        tap(); lock(2500); sendOp('skip'); this.refresh();
      }
    },
    draw() {
      if (!el('hlMain')) return;
      const last = H.trail[H.trail.length - 1];
      el('hlMain').innerHTML = last ? cardHtml(last) : '<div class="hl-card back"><span class="r">?</span></div>';
      el('hlTrail').innerHTML = H.trail.slice(-7, -1).map((c) => cardHtml(c, 'mini')).join('');
      this.refresh();
    },
    refresh() {
      if (!el('hlGo')) return;
      const r = H.round, ch = H.chances;
      const can = !!r && !H.flipping && !busy();
      const base = r ? (r.k ? r.mult : RTP) : 0;
      const label = (id, name, p) => {
        const b = el(id);
        b.disabled = !can || !(p > 0);
        b.innerHTML = r && p > 0 ? `${name}<small>${(p * 100).toFixed(p * 100 % 1 ? 1 : 0)}% · ${multTxt(base / p)}</small>` : name;
      };
      label('hlHi', 'Вище', ch?.hi); label('hlLo', 'Нижче', ch?.lo); label('hlEq', 'Така сама', ch?.eq);
      el('hlSkip').disabled = !can || r.skips >= 20;
      el('hlSkip').textContent = r ? `Пропустити (${20 - r.skips})` : 'Пропустити';
      el('hlSetup').classList.toggle('hidden', !!r);
      el('hlMult').textContent = r ? (r.k ? `${multTxt(r.mult)} · забрати ${fmt(Math.floor(r.bet * r.mult))}` : 'Зробіть перший вибір') : '';
      const go = el('hlGo');
      if (r) { go.className = 'btn cash block big'; go.textContent = r.k ? `Забрати ${fmt(Math.floor(r.bet * r.mult))}` : 'Скасувати раунд'; go.disabled = H.flipping; }
      else { go.className = 'btn gold block big'; go.textContent = `Почати · ${fmt(betVal())}`; go.disabled = busy() || !betOk() || betVal() > P.balance; }
    },
    flip(card, cls) {
      H.flipping = true;
      el('hlMain').innerHTML = cardHtml(card, 'flip ' + (cls || ''));
      later(() => { H.flipping = false; this.draw(); }, 420);
    },
    onMessage(m) {
      if (m.kind === 'start') {
        unlock(); setBal(m.balance);
        H.round = { bet: m.bet, k: 0, mult: m.mult, skips: 0 };
        H.trail = m.trail; H.chances = m.chances;
        P.commits.hilo = m.nextHash; renderFair();
        el('hlMain').innerHTML = cardHtml(m.trail[0], 'flip');
        this.draw();
      } else if (m.kind === 'step') {
        unlock();
        H.round.k = m.k; H.round.mult = m.mult; H.chances = m.chances;
        H.trail.push(m.card);
        haptic('light');
        this.flip(m.card, 'ok');
      } else if (m.kind === 'skip') {
        unlock();
        H.round.skips = m.skips; H.chances = m.chances;
        H.trail.push(m.card);
        this.flip(m.card);
      } else if (m.kind === 'end') {
        unlock();
        setBal(m.balance);
        H.round = null;
        if (m.card && (m.bust || m.reason === 'max')) H.trail.push(m.card); // otherwise the current card is already there
        P.fair.hilo = { seed: m.seed, hash: m.hash }; P.commits.hilo = m.nextHash;
        pushRecent('hilo', this.recent(m));
        if (m.bust) { haptic('error'); pop('hStage', `−${fmt(m.bet)}`, false); this.flip(m.card, 'bad'); }
        else { haptic('success'); pop('hStage', m.k ? `+${fmt(m.payout - m.bet)} · ${multTxt(m.mult)}` : 'Ставку повернено', true); this.draw(); }
        renderHist(); renderFair(); this.refresh();
      }
    },
    hist: (it) => [it.win ? 'win' : 'loss', it.win ? `${it.k}✓ ${multTxt(it.mult)}` : it.k ? `✗ ${it.k}✓` : '✗'],
    recent: (m) => ({ k: m.k, win: !m.bust && m.k > 0, mult: m.mult }),
  };

  // ---------------------------------------------------------------- TOWER
  const T = { round: null, diff: 'mid', picks: [], layout: null, wait: false, bustRow: -1, bustCol: -1 };
  const towerP = (d) => { const c = P.cfg.tower.diffs[d]; return (c.w - c.b) / c.w; };
  const towerMult = (d, k) => RTP / Math.pow(towerP(d), k);
  G.tower = {
    rules: `<li>Вежа з 9 поверхів. На кожному поверсі ховаються бомби — оберіть плитку без бомби, щоб піднятися вище.</li>
      <li>Кожен новий поверх множить виграш. Забрати можна будь-коли; потрапили на бомбу — ставка втрачена.</li>
      <li><b>Складність</b> задає плиток і бомб на поверсі: легко (3 безпечні з 4), середньо (2 з 3), важко (1 з 2), експерт (1 з 3).</li>
      <li>Повернення — рівно <b>97%</b> на кожній складності. Закинутий раунд сервер закриває сам через 3 хвилини.</li>`,
    how: 'Бомби кожного поверху — перемішування колонок за HMAC-SHA256 від ключа з додатком «:tower». Множник = 0.97 / (шанс безпечної плитки)^поверхів. Ключ відкривається після завершення раунду.',
    html() {
      return `<div class="stage pit-stage" id="tStage"><div class="tw-grid" id="twGrid"></div></div>
        <div class="pit-stats"><div><span class="k">Множник</span><b id="twMult">—</b></div><div><span class="k">Наступний</span><b id="twNext">—</b></div><div><span class="k">Забрати</span><b id="twPay">—</b></div></div>
        <div class="solo-ctl">
          <div id="twSetup">
            <div class="opt-title">Складність</div>
            <div class="seg" id="twDiff">${Object.entries(P.cfg.tower.diffs).map(([k, d]) => `<button class="seg-btn" data-act="diff" data-v="${k}">${d.name}</button>`).join('')}</div>
            ${betBox()}
          </div>
          <button class="btn gold block big" id="twGo" data-act="go">Почати</button>
        </div>`;
    },
    init() {
      const d = store.get('tower_diff', 'mid');
      T.diff = P.cfg.tower.diffs[d] ? d : 'mid';
      T.round = null; T.picks = []; T.layout = null; T.wait = false; T.bustRow = -1;
      this.fromState(P.ladders.tower);
      this.draw();
    },
    fromState(v) {
      if (!v) return;
      T.diff = v.diff; T.round = { bet: v.bet, k: v.k, mult: v.mult, next: v.next }; T.picks = v.picks.slice(); T.layout = null; T.bustRow = -1; T.wait = false;
    },
    act(a, b) {
      if (a === 'diff') { if (T.round) return; tap(); T.diff = b.dataset.v; store.set('tower_diff', T.diff); T.layout = null; T.picks = []; T.bustRow = -1; this.draw(); }
      else if (a === 'tile') {
        if (!T.round || T.wait) return;
        if (Number(b.dataset.row) !== T.round.k) return;
        tap(); T.wait = true; later(() => { T.wait = false; }, 3000);
        b.classList.add('wait');
        sendOp('pick', { cell: Number(b.dataset.col) });
      } else if (a === 'go') {
        if (T.round) { tap(); return sendOp('cashout'); }
        if (busy() || !checkBet()) return;
        tap(); lock(); sendOp('start', { bet: betVal(), diff: T.diff }); this.refresh();
      }
    },
    draw() {
      if (!el('twGrid')) return;
      const d = P.cfg.tower.diffs[T.diff], rows = P.cfg.tower.rows;
      const r = T.round, k = r ? r.k : T.picks.length;
      let h = '';
      for (let row = rows - 1; row >= 0; row--) {
        const cur = r && row === r.k;
        h += `<div class="tw-row ${cur ? 'cur' : ''} ${row < k ? 'done' : ''}"><span class="tw-m">${multTxt(towerMult(T.diff, row + 1))}</span>`;
        for (let c = 0; c < d.w; c++) {
          let cls = 'tw-tile', txt = '';
          const bomb = T.layout?.[row]?.includes(c);
          if (row < k && T.picks[row] === c) { cls += ' safe'; txt = '💎'; }
          else if (T.bustRow === row && T.bustCol === c) { cls += ' mine boom'; txt = '💣'; }
          else if (bomb) { cls += ' mine'; txt = '💣'; }
          else if (T.layout) cls += ' dim';
          h += `<button class="${cls}" data-act="tile" data-row="${row}" data-col="${c}" ${cur ? '' : 'disabled'}>${txt}</button>`;
        }
        h += '</div>';
      }
      el('twGrid').innerHTML = h;
      document.querySelectorAll('#twDiff .seg-btn').forEach((x) => { x.classList.toggle('active', x.dataset.v === T.diff); x.disabled = !!r; });
      this.refresh();
    },
    refresh() {
      if (!el('twGo')) return;
      const r = T.round;
      el('twSetup').classList.toggle('hidden', !!r);
      el('twMult').textContent = r ? multTxt(r.mult) : '—';
      el('twNext').textContent = r ? multTxt(r.next) : '—';
      el('twPay').textContent = r ? fmt(r.k ? Math.floor(r.bet * r.mult) : r.bet) : '—';
      const go = el('twGo');
      if (r) { go.className = 'btn cash block big'; go.textContent = r.k ? `Забрати ${fmt(Math.floor(r.bet * r.mult))}` : 'Скасувати раунд'; go.disabled = false; }
      else { go.className = 'btn gold block big'; go.textContent = `Почати · ${fmt(betVal())}`; go.disabled = busy() || !betOk() || betVal() > P.balance; }
    },
    onMessage(m) {
      if (m.kind === 'start') {
        unlock(); setBal(m.balance);
        T.diff = m.diff; T.round = { bet: m.bet, k: 0, mult: m.mult, next: m.next }; T.picks = []; T.layout = null; T.bustRow = -1; T.wait = false;
        P.commits.tower = m.nextHash; renderFair();
        this.draw();
      } else if (m.kind === 'step') {
        T.wait = false;
        T.picks.push(m.cell);
        T.round.k = m.k; T.round.mult = m.mult; T.round.next = m.next;
        haptic('light');
        this.draw();
      } else if (m.kind === 'end') {
        const r = T.round;
        T.wait = false; T.round = null;
        setBal(m.balance);
        T.layout = m.layout; T.picks = m.picks.slice(0, m.k);
        T.bustRow = m.bust ? m.k : -1; T.bustCol = m.bust ? m.cell : -1;
        P.fair.tower = { seed: m.seed, hash: m.hash }; P.commits.tower = m.nextHash;
        pushRecent('tower', this.recent(m));
        if (m.bust) { haptic('error'); pop('tStage', `−${fmt(m.bet)}`, false); }
        else { haptic('success'); pop('tStage', m.k ? `+${fmt(m.payout - m.bet)} · ${multTxt(m.mult)}` : 'Ставку повернено', true); }
        T.round = null;
        this.draw();
        el('twMult').textContent = m.bust ? '💥' : multTxt(m.mult);
        el('twPay').textContent = fmt(m.payout);
        renderHist(); renderFair();
        void r;
      }
    },
    hist: (it) => [it.win ? 'win' : 'loss', it.win ? `${it.k} пов. ${multTxt(it.mult)}` : it.k ? `💥 ${it.k}` : '💥'],
    recent: (m) => ({ k: m.k, win: !m.bust && m.k > 0, mult: m.mult }),
  };

  // ---------------------------------------------------------------- РУЛЕТКА
  const WHEEL_ORDER = [0, 32, 15, 19, 4, 21, 2, 25, 17, 34, 6, 27, 13, 36, 11, 30, 8, 23, 10, 5, 24, 16, 33, 1, 20, 14, 31, 9, 22, 18, 29, 7, 28, 12, 35, 3, 26];
  const REDS = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);
  const numCls = (n) => (n === 0 ? 'zero' : REDS.has(n) ? 'red' : 'black');
  const R = { bets: new Map(), stack: [], chip: Number(store.get('ro_chip', 50)) || 50, last: null, rot: 0, spinning: false, result: null };
  const rKey = (t, v) => `${t}:${v ?? ''}`;
  const rTotal = () => [...R.bets.values()].reduce((s, b) => s + b.amount, 0);
  G.roulette = {
    rules: `<li>Європейська рулетка: числа 0–36. Оберіть фішку, торкайтесь полів стола, щоб ставити, і крутіть.</li>
      <li>Число — ×36. Червоне/чорне, парне/непарне, 1–18/19–36 — ×2. Дюжини й колонки — ×3. Нуль забирає всі зовнішні ставки.</li>
      <li>Фішка від 10, сума всіх ставок за спін — до 5000. Повернення класичне: <b>97.30%</b> (36/37).</li>`,
    how: 'Число 0–36 береться з HMAC-SHA256 від ключа з додатком «:roulette» (з відкиданням зміщених значень). Ключ відкривається одразу після спіну.',
    html() {
      const rows = [3, 2, 1].map((off) => Array.from({ length: 12 }, (_, i) => i * 3 + off)
        .map((n) => `<button class="ro-cell ${numCls(n)}" data-act="bet" data-t="num" data-v="${n}">${n}</button>`).join('')).join('');
      const out = (t, v, label, cls = '') => `<button class="ro-out ${cls}" data-act="bet" data-t="${t}" ${v != null ? `data-v="${v}"` : ''}>${label}</button>`;
      return `<div class="stage pit-stage ro-stage" id="rStage"><canvas id="roCanvas"></canvas><div class="ro-res hidden" id="roRes"></div></div>
        <div class="ro-table" id="roTable">
          <button class="ro-cell zero ro-zero" data-act="bet" data-t="num" data-v="0">0</button>
          <div class="ro-nums">${rows}</div>
          <div class="ro-row3">${out('dozen', 1, '1–12')}${out('dozen', 2, '13–24')}${out('dozen', 3, '25–36')}</div>
          <div class="ro-row3">${out('col', 3, 'Ряд ⬆')}${out('col', 2, 'Ряд ➡')}${out('col', 1, 'Ряд ⬇')}</div>
          <div class="ro-row6">${out('low', null, '1–18')}${out('even', null, 'Парне')}${out('red', null, 'Червоне', 'red')}${out('black', null, 'Чорне', 'black')}${out('odd', null, 'Непарне')}${out('high', null, '19–36')}</div>
        </div>
        <div class="chips" id="roChips">${[10, 50, 100, 500].map((c) => `<button class="chip" data-act="chip" data-v="${c}">${c}</button>`).join('')}</div>
        <div class="ro-btns">
          <button class="btn sm ghost" data-act="undo">Скасувати</button>
          <button class="btn sm ghost" data-act="clear">Очистити</button>
          <button class="btn sm ghost" data-act="again" id="roAgain">Повторити</button>
        </div>
        <button class="btn gold block big" id="roGo" data-act="go">Крутити</button>`;
    },
    init() {
      R.bets.clear(); R.stack = []; R.spinning = false; R.result = null;
      this.draw(); this.render(); this.refresh();
    },
    act(a, b) {
      if (R.spinning) return;
      if (a === 'chip') { tap(); R.chip = Number(b.dataset.v); store.set('ro_chip', R.chip); this.refresh(); }
      else if (a === 'bet') {
        const t = b.dataset.t, v = b.dataset.v != null ? Number(b.dataset.v) : null;
        if (rTotal() + R.chip > P.bounds.max) return toast(`Сума ставок — не більше ${P.bounds.max}`);
        if (rTotal() + R.chip > P.balance) return toast('Недостатньо фішок');
        tap();
        const k = rKey(t, v), cur = R.bets.get(k);
        R.bets.set(k, { type: t, value: v, amount: (cur?.amount || 0) + R.chip });
        R.stack.push(k);
        this.render(); this.refresh();
      } else if (a === 'undo') {
        const k = R.stack.pop();
        if (!k) return;
        tap();
        const cur = R.bets.get(k);
        // the chip size that was added last is not stored: take the smallest chip back
        const dec = Math.min(cur.amount, R.chip);
        if (cur.amount - dec <= 0) R.bets.delete(k); else R.bets.set(k, { ...cur, amount: cur.amount - dec });
        this.render(); this.refresh();
      } else if (a === 'clear') { tap(); R.bets.clear(); R.stack = []; this.render(); this.refresh(); }
      else if (a === 'again') {
        if (!R.last) return;
        tap(); R.bets.clear(); R.stack = [];
        for (const b2 of R.last) { const k = rKey(b2.type, b2.value); R.bets.set(k, { ...b2 }); R.stack.push(k); }
        this.render(); this.refresh();
      } else if (a === 'go') {
        const total = rTotal();
        if (busy()) return;
        if (!total) return toast('Поставте фішки на стіл');
        if (!checkBet(total)) return;
        tap(); lock(6000);
        R.last = [...R.bets.values()].map((x) => ({ ...x }));
        sendOp('bet', { bets: R.last });
        this.refresh();
      }
    },
    render() {
      document.querySelectorAll('#roTable [data-act="bet"]').forEach((c) => {
        const cur = R.bets.get(rKey(c.dataset.t, c.dataset.v != null ? Number(c.dataset.v) : null));
        c.classList.toggle('has', !!cur);
        c.querySelector('.ro-chip')?.remove();
        if (cur) { const s = document.createElement('i'); s.className = 'ro-chip'; s.textContent = cur.amount >= 1000 ? Math.round(cur.amount / 100) / 10 + 'k' : cur.amount; c.appendChild(s); }
        c.classList.toggle('win', R.result != null && c.dataset.t === 'num' && Number(c.dataset.v) === R.result);
      });
    },
    refresh() {
      if (!el('roGo')) return;
      const total = rTotal();
      document.querySelectorAll('#roChips .chip').forEach((c) => c.classList.toggle('active', Number(c.dataset.v) === R.chip));
      const go = el('roGo');
      go.textContent = total ? `Крутити · ${fmt(total)}` : 'Крутити';
      go.disabled = R.spinning || busy() || !total || total > P.balance || total > P.bounds.max;
      el('roAgain').disabled = R.spinning || !R.last;
    },
    draw(extra) {
      const cv = el('roCanvas');
      if (!cv) return;
      const w = cv.parentElement.clientWidth, h = 230;
      if (!w) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      cv.style.width = w + 'px'; cv.style.height = h + 'px';
      if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
      const c = cv.getContext('2d');
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      c.clearRect(0, 0, w, h);
      const cx = w / 2, cy = h / 2 + 4, rad = Math.min(w / 2 - 14, h / 2 - 16);
      const n = 37, step = (Math.PI * 2) / n;
      const gold = goldRgb();
      for (let i = 0; i < n; i++) {
        const num = WHEEL_ORDER[i];
        const a0 = R.rot + i * step - Math.PI / 2 - step / 2, a1 = a0 + step;
        c.beginPath(); c.moveTo(cx, cy); c.arc(cx, cy, rad, a0, a1); c.closePath();
        c.fillStyle = num === 0 ? '#1f6b3a' : REDS.has(num) ? '#9c2a22' : '#17120d';
        c.fill();
        c.strokeStyle = `rgba(${gold}, .35)`; c.lineWidth = 1; c.stroke();
        const am = (a0 + a1) / 2;
        c.save(); c.translate(cx + Math.cos(am) * rad * 0.83, cy + Math.sin(am) * rad * 0.83); c.rotate(am + Math.PI / 2);
        c.fillStyle = '#f3eee5'; c.font = '700 9px Manrope, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(String(num), 0, 0); c.restore();
      }
      c.beginPath(); c.arc(cx, cy, rad * 0.62, 0, Math.PI * 2); c.fillStyle = '#0b0a08'; c.fill(); c.strokeStyle = `rgba(${gold}, .6)`; c.lineWidth = 2; c.stroke();
      c.beginPath(); c.arc(cx, cy, rad, 0, Math.PI * 2); c.strokeStyle = `rgb(${gold})`; c.lineWidth = 3; c.stroke();
      // pointer
      c.fillStyle = `rgb(${gold})`; c.beginPath(); c.moveTo(cx, cy - rad - 2); c.lineTo(cx - 8, cy - rad - 14); c.lineTo(cx + 8, cy - rad - 14); c.closePath(); c.fill();
      // ball
      if (extra?.ball) {
        const br = rad * extra.ball.r, ba = extra.ball.a;
        c.beginPath(); c.arc(cx + Math.cos(ba) * br, cy + Math.sin(ba) * br, 5, 0, Math.PI * 2);
        c.fillStyle = '#fff6dd'; c.shadowColor = '#000'; c.shadowBlur = 4; c.fill(); c.shadowBlur = 0;
      }
    },
    onMessage(m) {
      unlock();
      R.spinning = true; R.result = null;
      el('roRes').classList.add('hidden');
      shown(m.balance - m.payout);   // balance after the bet was taken, before the win
      this.refresh();
      const idx = WHEEL_ORDER.indexOf(m.n), step = (Math.PI * 2) / 37;
      const start = ((R.rot % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
      const want = (((-idx * step) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
      const end = start + Math.PI * 2 * 4 + ((want - start + Math.PI * 2) % (Math.PI * 2));
      const t0 = performance.now(), D = 3600;
      const frame = () => {
        const k = Math.min(1, (performance.now() - t0) / D);
        const e = 1 - Math.pow(1 - k, 3);
        R.rot = start + (end - start) * e;
        const ball = { a: -Math.PI / 2 - (1 - e) * Math.PI * 2 * 3.2, r: 0.9 - 0.13 * e };
        this.draw({ ball });
        if (k < 1) P.raf = requestAnimationFrame(frame);
        else this.landed(m);
      };
      P.raf = requestAnimationFrame(frame);
    },
    landed(m) {
      R.spinning = false; R.result = m.n;
      R.rot = ((R.rot % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
      const res = el('roRes');
      res.className = `ro-res ${numCls(m.n)}`;
      res.textContent = m.n;
      shown(m.balance);
      pop('rStage', resultText(m.payout, m.bet), m.payout >= m.bet && m.payout > 0);
      if (m.payout > m.bet) haptic('success'); else tap();
      P.fair.roulette = { seed: m.seed, hash: m.hash }; P.commits.roulette = m.nextHash;
      pushRecent('roulette', this.recent(m));
      R.bets.clear(); R.stack = [];
      this.draw({ ball: { a: -Math.PI / 2, r: 0.77 } });
      this.render(); this.refresh(); renderHist(); renderFair();
    },
    hist: (it) => [it.n === 0 ? 'mid' : REDS.has(it.n) ? 'loss' : 'ro-black', String(it.n)],
    recent: (m) => ({ n: m.n }),
  };

  // ---------------------------------------------------------------- KENO
  const K = { picks: new Set(), running: false, drawing: false };
  G.keno = {
    rules: `<li>Оберіть від 1 до 10 чисел із 40. Сервер витягує 10 чисел — чим більше збігів, тим більший множник.</li>
      <li>Таблиця виплат нижче залежить від кількості обраних чисел. Чим більше обираєте, тим рідше й тим більше платять за високі збіги.</li>
      <li>Повернення — рівно <b>97%</b> для будь-якої кількості обраних чисел.</li>`,
    how: '10 виграшних чисел — це перемішування чисел 1–40 за HMAC-SHA256 від ключа з додатком «:keno»; беруться перші 10. Ключ відкривається одразу після розіграшу.',
    html() {
      const cells = Array.from({ length: 40 }, (_, i) => `<button class="kn-cell" data-act="cell" data-n="${i + 1}">${i + 1}</button>`).join('');
      return `<div class="stage pit-stage" id="kStage"><div class="kn-grid" id="knGrid">${cells}</div></div>
        <div class="kn-pay" id="knPay"></div>
        <div class="kn-btns"><button class="btn sm ghost" data-act="auto">Випадково</button><button class="btn sm ghost" data-act="clear">Очистити</button></div>
        <div class="solo-ctl">${betBox()}<button class="btn gold block big" id="knGo" data-act="go">Грати</button></div>`;
    },
    init() {
      K.picks = new Set(); K.running = false;
      try { const s = JSON.parse(store.get('keno_picks', '[]')); if (Array.isArray(s)) s.slice(0, 10).forEach((n) => K.picks.add(n)); } catch { /* ignore */ }
      this.render();
    },
    act(a, b) {
      if (K.running) return;
      if (a === 'cell') {
        const n = Number(b.dataset.n);
        if (K.picks.has(n)) K.picks.delete(n);
        else { if (K.picks.size >= P.cfg.keno.max) return toast(`Найбільше ${P.cfg.keno.max} чисел`); K.picks.add(n); }
        tap(); this.clearMarks(); this.render();
      } else if (a === 'clear') { tap(); K.picks.clear(); this.clearMarks(); this.render(); }
      else if (a === 'auto') {
        tap();
        const count = K.picks.size || 5;
        K.picks.clear();
        while (K.picks.size < count) K.picks.add(1 + Math.floor(Math.random() * 40));
        this.clearMarks(); this.render();
      } else if (a === 'go') {
        if (!K.picks.size || busy() || !checkBet()) return;
        tap(); lock(); K.running = true;
        later(() => { if (K.running && !K.drawing) { K.running = false; this.render(); } }, 4500); // the server refused the bet
        this.clearMarks();
        sendOp('bet', { bet: betVal(), picks: [...K.picks] });
        this.render();
      }
    },
    clearMarks() { document.querySelectorAll('#knGrid .kn-cell').forEach((c) => c.classList.remove('drawn', 'hit')); },
    render() {
      if (!el('knGrid')) return;
      store.set('keno_picks', JSON.stringify([...K.picks]));
      document.querySelectorAll('#knGrid .kn-cell').forEach((c) => c.classList.toggle('pick', K.picks.has(Number(c.dataset.n))));
      this.refresh(); this.pay();
    },
    pay(hits = -1) {
      const k = K.picks.size, t = P.cfg.keno.tables[k];
      el('knPay').innerHTML = k ? t.map((m, h) => (m > 0 ? `<span class="kp ${h === hits ? 'on' : ''}"><b>${h}</b>${multTxt(m)}</span>` : '')).join('')
        : '<span class="muted xs">Оберіть числа — тут з’явиться таблиця виплат</span>';
    },
    refresh() {
      if (!el('knGo')) return;
      const go = el('knGo');
      go.textContent = K.picks.size ? `Грати · ${fmt(betVal())}` : 'Оберіть числа';
      go.disabled = K.running || busy() || !K.picks.size || !betOk() || betVal() > P.balance;
    },
    onMessage(m) {
      unlock();
      shown(m.balance - m.payout);
      const cells = document.querySelectorAll('#knGrid .kn-cell');
      K.drawing = true;
      let hits = 0;
      m.drawn.forEach((n, i) => later(() => {
        const c = cells[n - 1];
        c.classList.add('drawn');
        if (K.picks.has(n)) { c.classList.add('hit'); hits++; haptic('light'); this.pay(hits); }
        if (i === m.drawn.length - 1) this.done(m);
      }, 130 * (i + 1)));
    },
    done(m) {
      K.running = false; K.drawing = false;
      shown(m.balance);
      pop('kStage', m.mult ? `+${fmt(m.payout - m.bet)} · ${multTxt(m.mult)}` : `−${fmt(m.bet)}`, m.mult > 0 && m.payout >= m.bet);
      if (m.payout > m.bet) haptic('success'); else tap();
      P.fair.keno = { seed: m.seed, hash: m.hash }; P.commits.keno = m.nextHash;
      pushRecent('keno', this.recent(m));
      this.pay(m.hits.length); this.refresh(); renderHist(); renderFair();
    },
    hist: (it) => [it.mult ? 'win' : 'loss', `${it.hits}/${it.k}${it.mult ? ' ' + multTxt(it.mult) : ''}`],
    recent: (m) => ({ k: m.picks.length, hits: m.hits.length, mult: m.mult }),
  };

  // ---------------------------------------------------------------- КОЛЕСО
  const W = { risk: store.get('wh_risk', 'mid'), rot: 0, spinning: false, mult: null };
  const wheelColor = (m) => (m === 0 ? '#1d1a16' : m < 2 ? '#6e5a2c' : m < 5 ? '#b8904f' : m < 20 ? '#7fd18b' : '#edcf92');
  G.wheel = {
    rules: `<li>Колесо має 50 однакових секторів зі своїми множниками. Сектор, на якому воно зупиниться, множить вашу ставку.</li>
      <li><b>Низький</b> ризик — багато дрібних виграшів, <b>середній</b> — рідше, але більше, <b>високий</b> — виграє кожен 8-й спін, зате з множником до ×30.</li>
      <li>Повернення — рівно <b>97%</b> для кожного ризику.</li>`,
    how: 'Сектор 0–49 береться з HMAC-SHA256 від ключа з додатком «:wheel» (з відкиданням зміщених значень). Розкладка секторів для кожного ризику фіксована й показана на колесі. Ключ відкривається одразу після спіну.',
    html() {
      return `<div class="stage pit-stage" id="wStage"><canvas id="whCanvas"></canvas><div class="wh-res" id="whRes">—</div></div>
        <div class="solo-ctl">
          <div class="opt-title">Ризик</div>
          <div class="seg" id="whRisk"><button class="seg-btn" data-act="risk" data-v="low">Низький</button><button class="seg-btn" data-act="risk" data-v="mid">Середній</button><button class="seg-btn" data-act="risk" data-v="high">Високий</button></div>
          ${betBox()}
          <button class="btn gold block big" id="whGo" data-act="go">Крутити</button>
        </div>`;
    },
    init() {
      if (!P.cfg.wheel.layouts[W.risk]) W.risk = 'mid';
      W.spinning = false; W.mult = null;
      this.draw(); this.refresh();
    },
    act(a, b) {
      if (W.spinning) return;
      if (a === 'risk') { tap(); W.risk = b.dataset.v; store.set('wh_risk', W.risk); W.mult = null; el('whRes').textContent = '—'; this.draw(); this.refresh(); }
      else if (a === 'go') {
        if (busy() || !checkBet()) return;
        tap(); lock(); sendOp('bet', { bet: betVal(), risk: W.risk }); this.refresh();
      }
    },
    draw() {
      const cv = el('whCanvas');
      if (!cv) return;
      const w = cv.parentElement.clientWidth, h = 270;
      if (!w) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      cv.style.width = w + 'px'; cv.style.height = h + 'px';
      if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
      const c = cv.getContext('2d');
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      c.clearRect(0, 0, w, h);
      const cx = w / 2, cy = h / 2 + 8, rad = Math.min(w / 2 - 12, h / 2 - 22);
      const layout = P.cfg.wheel.layouts[W.risk], n = layout.length, step = (Math.PI * 2) / n;
      const gold = goldRgb();
      layout.forEach((m, i) => {
        const a0 = W.rot + i * step - Math.PI / 2 - step / 2, a1 = a0 + step;
        c.beginPath(); c.moveTo(cx, cy); c.arc(cx, cy, rad, a0, a1); c.closePath();
        c.fillStyle = wheelColor(m); c.fill();
        c.strokeStyle = 'rgba(0,0,0,.55)'; c.lineWidth = 1; c.stroke();
        if (m > 0) {
          const am = (a0 + a1) / 2;
          c.save(); c.translate(cx, cy); c.rotate(am);   // radial text: the label reads from the rim towards the hub
          c.fillStyle = m < 2 ? '#f3eee5' : '#0b0a08'; c.font = '800 8.5px Manrope, sans-serif'; c.textAlign = 'right'; c.textBaseline = 'middle';
          c.fillText(String(m), rad - 5, 0); c.restore();
        }
      });
      c.beginPath(); c.arc(cx, cy, rad * 0.5, 0, Math.PI * 2); c.fillStyle = '#0b0a08'; c.fill(); c.strokeStyle = `rgba(${gold}, .6)`; c.lineWidth = 2; c.stroke();
      c.beginPath(); c.arc(cx, cy, rad, 0, Math.PI * 2); c.strokeStyle = `rgb(${gold})`; c.lineWidth = 3; c.stroke();
      c.fillStyle = `rgb(${gold})`; c.beginPath(); c.moveTo(cx, cy - rad + 4); c.lineTo(cx - 9, cy - rad - 12); c.lineTo(cx + 9, cy - rad - 12); c.closePath(); c.fill();
    },
    refresh() {
      if (!el('whGo')) return;
      document.querySelectorAll('#whRisk .seg-btn').forEach((x) => { x.classList.toggle('active', x.dataset.v === W.risk); x.disabled = W.spinning; });
      const go = el('whGo');
      go.textContent = `Крутити · ${fmt(betVal())}`;
      go.disabled = W.spinning || busy() || !betOk() || betVal() > P.balance;
    },
    onMessage(m) {
      unlock();
      W.risk = m.risk; W.spinning = true;
      shown(m.balance - m.payout);
      el('whRes').textContent = '…';
      this.refresh();
      const n = P.cfg.wheel.layouts[m.risk].length, step = (Math.PI * 2) / n;
      const start = ((W.rot % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
      const want = (((-m.seg * step) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
      const end = start + Math.PI * 2 * 5 + ((want - start + Math.PI * 2) % (Math.PI * 2));
      const t0 = performance.now(), D = 4000;
      const frame = () => {
        const k = Math.min(1, (performance.now() - t0) / D);
        W.rot = start + (end - start) * (1 - Math.pow(1 - k, 3.4));
        this.draw();
        if (k < 1) P.raf = requestAnimationFrame(frame);
        else this.landed(m);
      };
      P.raf = requestAnimationFrame(frame);
    },
    landed(m) {
      W.spinning = false;
      W.rot = ((W.rot % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
      shown(m.balance);
      el('whRes').textContent = multTxt(m.mult);
      el('whRes').className = 'wh-res ' + (m.mult >= 1 ? 'win' : 'loss');
      pop('wStage', m.mult ? `+${fmt(m.payout - m.bet)}` : `−${fmt(m.bet)}`, m.mult >= 1);
      if (m.payout > m.bet) haptic('success'); else tap();
      P.fair.wheel = { seed: m.seed, hash: m.hash }; P.commits.wheel = m.nextHash;
      pushRecent('wheel', this.recent(m));
      this.draw(); this.refresh(); renderHist(); renderFair();
    },
    hist: (it) => [it.mult >= 2 ? 'win' : it.mult > 0 ? 'mid' : 'loss', multTxt(it.mult)],
    recent: (m) => ({ mult: m.mult }),
  };


  // ---------------------------------------------------------------- БАККАРА
  const B = { side: store.get('bc_side', 'player'), dealing: false };
  const BC_NAMES = { player: 'Гравець', banker: 'Банкір', tie: 'Нічия' };
  const bcVal = (r) => (r >= 10 ? 0 : r);
  G.baccarat = {
    rules: `<li>Дві руки: <b>Гравець</b> і <b>Банкір</b>. Виграє та, чиє число очок ближче до 9 (туз = 1, 2–9 за номіналом, 10 і картинки = 0, остання цифра суми).</li>
      <li>Ставите на Гравця, Банкіра або Нічию. Якщо руки зійшлися, ставка на Гравця чи Банкіра повертається, а ставка на Нічию виграє.</li>
      <li>Третю карту роздають за класичними правилами (8 колод): кожна рука з 8 або 9 очками зупиняє роздачу.</li>
      <li>Виплати: Гравець ×1.96, Банкір ×1.91, Нічия ×10.2 (ставка входить у виплату). Повернення на дистанції ≈ <b>97%</b> для кожної ставки.</li>`,
    how: 'Шість перших карт — це початок перемішування шухляди з 8 колод за HMAC-SHA256 від ключа з додатком «:baccarat» (масті з «:baccsuit» лише для вигляду). Карти роздаються в порядку Гравець, Банкір, Гравець, Банкір, далі третя карта за правилами. Ключ відкривається одразу після роздачі.',
    html() {
      const m = P.cfg.baccarat.mult;
      return `<div class="stage pit-stage bc-stage" id="bStage">
          <div class="bc-side"><div class="bc-label">Гравець <b id="bcPT"></b></div><div class="bc-hand" id="bcP"></div></div>
          <div class="bc-side"><div class="bc-label">Банкір <b id="bcBT"></b></div><div class="bc-hand" id="bcB"></div></div>
          <div class="bc-res hidden" id="bcRes"></div>
        </div>
        <div class="solo-ctl">
          <div class="opt-title">Ставка на</div>
          <div class="seg" id="bcSide">
            <button class="seg-btn" data-act="side" data-v="player">Гравець<small>×${m.player}</small></button>
            <button class="seg-btn" data-act="side" data-v="tie">Нічия<small>×${m.tie}</small></button>
            <button class="seg-btn" data-act="side" data-v="banker">Банкір<small>×${m.banker}</small></button>
          </div>
          ${betBox()}
          <button class="btn gold block big" id="bcGo" data-act="go">Роздати</button>
        </div>`;
    },
    init() {
      if (!BC_NAMES[B.side]) B.side = 'player';
      B.dealing = false;
      this.refresh();
    },
    act(a, b) {
      if (B.dealing) return;
      if (a === 'side') { tap(); B.side = b.dataset.v; store.set('bc_side', B.side); this.refresh(); }
      else if (a === 'go') {
        if (busy() || !checkBet()) return;
        tap(); lock(); sendOp('bet', { bet: betVal(), side: B.side }); this.refresh();
      }
    },
    refresh() {
      if (!el('bcGo')) return;
      document.querySelectorAll('#bcSide .seg-btn').forEach((x) => { x.classList.toggle('active', x.dataset.v === B.side); x.disabled = B.dealing; });
      const go = el('bcGo');
      go.textContent = `Роздати · ${fmt(betVal())}`;
      go.disabled = B.dealing || busy() || !betOk() || betVal() > P.balance;
    },
    onMessage(m) {
      unlock();
      B.dealing = true;
      shown(m.balance - m.payout);
      el('bcRes').classList.add('hidden');
      el('bcP').innerHTML = ''; el('bcB').innerHTML = '';
      el('bcPT').textContent = ''; el('bcBT').textContent = '';
      // dealing order: P, B, P, B, then the third cards
      const order = [['P', 0], ['B', 0], ['P', 1], ['B', 1], ['P', 2], ['B', 2]]
        .filter(([w, i]) => (w === 'P' ? m.player : m.banker)[i]);
      const hands = { P: [], B: [] };
      order.forEach(([w, i], n) => later(() => {
        const card = (w === 'P' ? m.player : m.banker)[i];
        hands[w].push(card);
        el(w === 'P' ? 'bcP' : 'bcB').insertAdjacentHTML('beforeend', cardHtml(card, 'bc flip'));
        el(w === 'P' ? 'bcPT' : 'bcBT').textContent = hands[w].reduce((a, c) => a + bcVal(c.rank), 0) % 10;
        tap();
        if (n === order.length - 1) later(() => this.done(m), 650);
      }, 480 * (n + 1)));
    },
    done(m) {
      B.dealing = false;
      shown(m.balance);
      const win = m.mult > 1, push = m.mult === 1;
      const res = el('bcRes');
      res.className = 'bc-res ' + m.outcome;
      res.textContent = BC_NAMES[m.outcome];
      el('bStage').dataset.win = m.outcome;
      pop('bStage', push ? 'Ставку повернено' : win ? `+${fmt(m.payout - m.bet)}` : `−${fmt(m.bet)}`, win || push);
      if (win) haptic('success'); else tap();
      P.fair.baccarat = { seed: m.seed, hash: m.hash }; P.commits.baccarat = m.nextHash;
      pushRecent('baccarat', this.recent(m));
      this.refresh(); renderHist(); renderFair();
    },
    hist: (it) => ['bc-' + it.outcome, { player: 'Г', banker: 'Б', tie: 'Н' }[it.outcome]],
    recent: (m) => ({ outcome: m.outcome, side: m.side, win: m.mult > 1 }),
  };


  // ---------------------------------------------------------------- СЛОТИ
  const SL = { spinning: false, grid: null, last: null };
  G.slots = {
    get rules() {
      const c = P.cfg.slots;
      const rows = c.symbols.map((s, i) => `<tr><td>${s}</td><td>${c.pays[i][0]}×</td><td>${c.pays[i][1]}×</td><td>${c.pays[i][2]}×</td></tr>`).join('');
      return `<li>5 барабанів × 3 ряди і <b>10 ліній виплат</b>. Ставка ділиться між лініями. Виграє лінія, де від першого барабана зліва підряд 3, 4 або 5 однакових символів.</li>
        <li>Виплати нижче — у <b>ставках</b> за кожну виграшну лінію (ставка входить у виплату). Виграшні лінії сумуються.</li>
        <table class="pay-table"><tr><th></th><th>3</th><th>4</th><th>5</th></tr>${rows}</table>
        <li>Повернення на дистанції ≈ <b>97%</b>.</li>`;
    },
    how: 'Кожна з 15 клітинок — незалежний витяг із HMAC-SHA256 від ключа з додатком «:slots» (по порядку: барабан за барабаном, зверху вниз) за вагами символів. Ключ відкривається одразу після спіну.',
    html() {
      const cells = Array.from({ length: 15 }, (_, i) => `<div class="sl-cell" data-r="${i % 3}" data-c="${Math.floor(i / 3)}"></div>`).join('');
      return `<div class="stage pit-stage sl-stage" id="sStage"><div class="sl-grid" id="slGrid">${cells}</div><div class="sl-win hidden" id="slWin"></div></div>
        <div class="solo-ctl">${betBox()}<button class="btn gold block big" id="slGo" data-act="go">Крутити</button></div>`;
    },
    init() {
      SL.spinning = false;
      if (!SL.grid) SL.grid = [[0, 1, 2, 3, 4], [5, 6, 7, 0, 1], [2, 3, 4, 5, 6]];
      this.paint(SL.grid);
      this.refresh();
    },
    paint(grid, cls = '') {
      document.querySelectorAll('#slGrid .sl-cell').forEach((c) => {
        c.className = 'sl-cell ' + cls;
        c.textContent = P.cfg.slots.symbols[grid[Number(c.dataset.r)][Number(c.dataset.c)]];
      });
    },
    act(a) {
      if (a !== 'go' || SL.spinning || busy() || !checkBet()) return;
      tap(); lock(); sendOp('bet', { bet: betVal() }); this.refresh();
    },
    refresh() {
      if (!el('slGo')) return;
      const go = el('slGo');
      go.textContent = `Крутити · ${fmt(betVal())}`;
      go.disabled = SL.spinning || busy() || !betOk() || betVal() > P.balance;
    },
    onMessage(m) {
      unlock();
      SL.spinning = true;
      shown(m.balance - m.payout);
      el('slWin').classList.add('hidden');
      const cells = [...document.querySelectorAll('#slGrid .sl-cell')];
      const nSym = P.cfg.slots.symbols.length;
      const stopAt = [0, 1, 2, 3, 4].map((c) => 700 + c * 380);
      const t0 = performance.now();
      cells.forEach((c) => c.classList.remove('hit', 'dim'));
      const tick = () => {
        const dt = performance.now() - t0;
        let all = true;
        cells.forEach((c) => {
          const col = Number(c.dataset.c);
          if (dt >= stopAt[col]) { c.textContent = P.cfg.slots.symbols[m.grid[Number(c.dataset.r)][col]]; c.classList.remove('spin'); }
          else { all = false; c.classList.add('spin'); c.textContent = P.cfg.slots.symbols[Math.floor(Math.random() * nSym)]; }
        });
        if (all) return this.done(m);
        P.raf = setTimeout(tick, 70);
        P.timers.push(P.raf);
      };
      tick();
    },
    done(m) {
      SL.spinning = false; SL.grid = m.grid;
      shown(m.balance);
      const cells = [...document.querySelectorAll('#slGrid .sl-cell')];
      if (m.wins.length) {
        const lit = new Set();
        for (const w of m.wins) for (let c = 0; c < w.n; c++) lit.add(`${P.cfg.slots.lines[w.line][c]}:${c}`);
        cells.forEach((c) => c.classList.add(lit.has(`${c.dataset.r}:${c.dataset.c}`) ? 'hit' : 'dim'));
        const win = el('slWin');
        win.className = 'sl-win';
        win.textContent = `+${fmt(m.payout - m.bet >= 0 ? m.payout : m.payout)} · ${multTxt(m.mult)}`;
        haptic(m.payout > m.bet ? 'success' : 'light');
      } else tap();
      pop('sStage', m.payout >= m.bet ? `+${fmt(m.payout - m.bet)}` : `−${fmt(m.bet - m.payout)}`, m.payout >= m.bet);
      P.fair.slots = { seed: m.seed, hash: m.hash }; P.commits.slots = m.nextHash;
      pushRecent('slots', this.recent(m));
      this.refresh(); renderHist(); renderFair();
    },
    hist: (it) => [it.mult >= 1 ? 'win' : it.mult > 0 ? 'mid' : 'loss', it.mult ? multTxt(it.mult) : '0'],
    recent: (m) => ({ mult: m.mult }),
  };

  // =====================================================================
  // lifecycle
  // =====================================================================
  function open(game) {
    clearTimers(); unlock();
    P.game = game;
    if (!P.cfg) { root.innerHTML = '<p class="muted center-t">Завантаження…</p>'; return; }
    build();
  }

  function build() {
    const g = G[P.game];
    root.innerHTML = `<div class="mult-hist" id="pHist"></div>
      ${g.html()}
      <details class="panel"><summary>Правила «${NAMES[P.game]}»</summary><ul>${g.rules}</ul></details>
      <details class="panel fair solo-fair">
        <summary>Перевірити чесність раунду</summary>
        <p class="small muted">Хеш наступного раунду (зафіксований до ставки): <code id="pfNext">—</code></p>
        <p class="small muted">Останній раунд — ключ: <code id="pfSeed">—</code></p>
        <p class="small muted">Хеш останнього раунду: <code id="pfHash">—</code></p>
        <button class="btn sm ghost" data-act="fairCheck">Звірити sha256(ключ) з хешем</button>
        <p class="small muted" id="pfRes"></p>
        <p class="small muted">${g.how}</p>
      </details>`;
    window.scrollTo(0, 0);
    g.init();
    renderHist(); renderFair();
  }

  root.addEventListener('click', (e) => { if (e.target.closest('[data-act="fairCheck"]')) checkFair(); });

  function onState(m) {
    P.bounds = m.bounds; P.commits = m.commits; P.balance = m.balance;
    P.recent = Object.assign(P.recent, m.recent);
    P.fair = P.fair || {};
    P.cfg = m.pit; P.ladders = m.ladders || {};
    if (!P.game) return;
    setBalance(m.balance);
    if (!el('pHist')) return build();
    // a reconnect: restore a round that is still open on the server, or drop one that has finished
    const g = G[P.game];
    if (['mines', 'hilo', 'tower'].includes(P.game)) {
      const v = P.ladders[P.game];
      if (v && !(P.game === 'mines' ? M.round : P.game === 'hilo' ? H.round : T.round)) { g.fromState(v); g.draw?.(); }
      if (!v) { if (P.game === 'mines') M.round = null; else if (P.game === 'hilo') H.round = null; else T.round = null; g.draw?.(); }
    }
    g.refresh?.(); renderHist(); renderFair();
  }

  function onMessage(m) {
    if (m.game !== P.game || !G[m.game] || !el('pHist')) {
      // the player is somewhere else: just settle
      if (m.balance != null) { P.balance = m.balance; }
      if (m.nextHash && P.commits) P.commits[m.game] = m.nextHash;
      if ((m.kind === 'result' || m.kind === 'end') && G[m.game]) pushRecent(m.game, G[m.game].recent(m));
      return;
    }
    G[m.game].onMessage(m);
  }

  const active = () => (P.game === 'mines' && !!M.round) || (P.game === 'hilo' && !!H.round) || (P.game === 'tower' && !!T.round);
  const stop = () => { clearTimers(); P.game = null; M.round = null; H.round = null; T.round = null; D.rolling = false; R.spinning = false; K.running = false; K.drawing = false; W.spinning = false; };

  window.addEventListener('resize', () => { if (P.game === 'roulette') G.roulette.draw(); if (P.game === 'wheel') G.wheel.draw(); });

  window.PiramidaPit = { open, onState, onMessage, active, stop };
})();
