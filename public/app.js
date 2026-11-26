'use strict';
(() => {
  const tg = window.Telegram?.WebApp;
  const $ = (id) => document.getElementById(id);
  const SUIT = { S: '♠', H: '♥', D: '♦', C: '♣' };
  const RANK = { J: 'В', Q: 'Д', K: 'К', A: 'Т' };
  const JOKER = '7C';

  const state = { user: null, devMode: false, screen: 'loader', lobby: null, table: null, clockOffset: 0, prevHandKey: null, raiseOpen: false };
  let ws = null;
  let retry = 0;

  // ---------- Telegram setup ----------
  if (tg) {
    tg.ready();
    tg.expand();
    try { tg.setHeaderColor('#0f1a14'); tg.setBackgroundColor('#0f1a14'); } catch {}
    tg.BackButton.onClick(() => leaveTable());
  }
  const haptic = (kind) => { try { tg?.HapticFeedback?.notificationOccurred(kind); } catch {} };
  const tap = () => { try { tg?.HapticFeedback?.impactOccurred('light'); } catch {} };

  // ---------- helpers ----------
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n) => Number(n).toLocaleString('uk-UA');

  function cardHTML(c, cls = '') {
    if (!c) return `<div class="card back ${cls}"></div>`;
    const r = c.slice(0, -1), s = c.slice(-1);
    const red = s === 'H' || s === 'D' ? 'red' : '';
    const joker = c === JOKER ? 'joker' : '';
    const rr = RANK[r] || r;
    return `<div class="card ${red} ${joker} ${cls}"><span class="r">${rr}</span><span class="s">${SUIT[s]}</span><span class="pip">${SUIT[s]}</span></div>`;
  }

  function hydrateStaticCards() {
    document.querySelectorAll('[data-c]').forEach((el) => { el.outerHTML = cardHTML(el.dataset.c, 'big'); });
  }

  let toastTimer;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), 2600);
  }

  function show(screen) {
    state.screen = screen;
    $('loader').classList.toggle('hidden', screen !== 'loader');
    $('lobby').classList.toggle('hidden', screen !== 'lobby');
    $('table').classList.toggle('hidden', screen !== 'table');
    const atTable = screen === 'table';
    $('backBtn').classList.toggle('hidden', !atTable || !!tg?.initData);
    if (tg?.initData) atTable ? tg.BackButton.show() : tg.BackButton.hide();
    if (!atTable) $('result').classList.add('hidden');
  }

  function setBalance(n) {
    $('balance').innerHTML = `${fmt(n)} <span class="chip-ico"></span>`;
  }

  // ---------- connection ----------
  function devIdentity() {
    let id = localStorage.getItem('piramida_dev_id');
    if (!id) { id = Math.random().toString(36).slice(2, 10); localStorage.setItem('piramida_dev_id', id); }
    const q = new URLSearchParams(location.search);
    return { id: q.get('dev') || id, name: q.get('name') || 'Гість ' + id.slice(0, 3) };
  }

  function connect() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}/ws`);
    ws.onopen = () => {
      retry = 0;
      const msg = { t: 'auth', initData: tg?.initData || '' };
      if (!tg?.initData) msg.dev = devIdentity();
      ws.send(JSON.stringify(msg));
    };
    ws.onmessage = (e) => onMessage(JSON.parse(e.data));
    ws.onclose = (e) => {
      if (e.code === 4003) {
        $('loaderText').textContent = 'Відкрийте гру через Telegram-бота.';
        show('loader');
        $('loader').querySelector('.spinner').classList.add('hidden');
        return;
      }
      if (e.code === 4000) return; // replaced by another tab
      $('loaderText').textContent = 'Перепідключення…';
      show('loader');
      setTimeout(connect, Math.min(8000, 500 * 2 ** retry++));
    };
  }

  function send(msg) {
    if (ws?.readyState === 1) ws.send(JSON.stringify(msg));
  }

  function onMessage(m) {
    switch (m.t) {
      case 'hello':
        state.user = m.user;
        state.devMode = m.devMode;
        break;
      case 'lobby':
        state.lobby = m;
        state.table = null;
        setBalance(m.balance);
        renderLobby();
        show('lobby');
        break;
      case 'table':
        state.clockOffset = m.table.serverNow - Date.now();
        state.table = m.table;
        renderTable();
        show('table');
        break;
      case 'error':
        toast(m.message);
        haptic('error');
        break;
    }
  }

  // ---------- lobby ----------
  function renderLobby() {
    const l = state.lobby;
    $('tableList').innerHTML = l.tables.map((t) => `
      <div class="tcard">
        <div class="tinfo">
          <div class="tname">${esc(t.name)}</div>
          <div class="tmeta">Анте ${fmt(t.ante)} · вхід ${fmt(t.ante * 50)} · ${t.players}/${t.maxSeats} за столом</div>
        </div>
        <button class="btn gold small" data-join="${t.id}" ${l.balance < t.ante * 2 ? 'disabled' : ''}>Сісти</button>
      </div>`).join('');
    const b = l.bonus;
    $('bonusBtn').classList.toggle('hidden', !b.available);
    $('bonusBtn').textContent = `Отримати бонус +${fmt(b.amount)}`;
    const note = $('bonusNote');
    if (!b.available && l.balance < b.below && b.waitMs > 0) {
      note.textContent = `Наступний бонус через ${Math.ceil(b.waitMs / 60000)} хв`;
      note.classList.remove('hidden');
    } else note.classList.add('hidden');
  }

  $('tableList').addEventListener('click', (e) => {
    const id = e.target.closest('[data-join]')?.dataset.join;
    if (id) { tap(); send({ t: 'join', tableId: id }); }
  });
  $('bonusBtn').addEventListener('click', () => { tap(); send({ t: 'bonus' }); });

  // ---------- table ----------
  const POS = {
    1: [[50, 14]],
    2: [[22, 20], [78, 20]],
    3: [[14, 46], [50, 12], [86, 46]],
    4: [[13, 52], [28, 15], [72, 15], [87, 52]],
    5: [[12, 60], [17, 22], [50, 10], [83, 22], [88, 60]],
  };

  function remainingMs() {
    const t = state.table;
    if (!t?.deadline) return 0;
    return Math.max(0, t.deadline - (Date.now() + state.clockOffset));
  }

  function renderTable() {
    const t = state.table;
    const h = t.hand;
    const me = t.meId;
    const handPlayers = new Map((h?.players || []).map((p) => [p.id, p]));
    const result = t.result;
    const winnerId = result?.type === 'win' ? result.winnerId : null;
    const revealMap = new Map((result?.reveal || []).map((r) => [r.id, r]));

    // seats: rotate so that I'm first, opponents around the felt
    const idx = Math.max(0, t.seats.findIndex((s) => s.id === me));
    const order = [...t.seats.slice(idx), ...t.seats.slice(0, idx)];
    const opps = order.filter((s) => s.id !== me);
    const pos = POS[Math.min(5, opps.length)] || [];

    const handKey = h ? `${h.seedHash}` : null;
    const newDeal = handKey && handKey !== state.prevHandKey;
    state.prevHandKey = handKey;

    const felt = $('felt');
    felt.querySelectorAll('.seat').forEach((el) => el.remove());
    opps.forEach((s, i) => {
      const p = handPlayers.get(s.id);
      const [x, y] = pos[i] || [50, 50];
      const el = document.createElement('div');
      const isTurn = h && h.turnId === s.id && t.phase === 'playing';
      el.className = `seat ${s.isBot ? 'bot' : ''} ${p?.folded ? 'folded' : ''} ${isTurn ? 'turn' : ''} ${winnerId === s.id ? 'winner' : ''}`;
      el.style.left = x + '%';
      el.style.top = y + '%';
      const rv = revealMap.get(s.id);
      let cards = '';
      if (p) cards = (p.cards || [null, null, null]).map((c) => cardHTML(c, `sm ${newDeal ? 'deal' : ''}`)).join('');
      el.innerHTML = `
        ${p && p.contrib > 0 ? `<div class="bet">${fmt(p.contrib)}</div>` : ''}
        <div class="ava">${esc((s.name || '?').replace('Бот ', '')[0])}<div class="ring"></div></div>
        <div class="nm">${esc(s.name)}</div>
        <div class="st">${fmt(p ? p.stack : s.stack)}</div>
        <div class="cards">${cards}</div>
        ${rv ? `<div class="tag">${esc(rv.label)}</div>` : p?.folded ? '<div class="tag">пас</div>' : !p && t.phase === 'playing' ? '<div class="tag">чекає</div>' : ''}`;
      felt.appendChild(el);
    });

    // center
    const svaraNow = h?.isSvara && t.phase === 'playing';
    $('pot').textContent = fmt(h ? h.pot : t.svaraNext ? t.svaraNext.pot : 0);
    let status = '';
    if (t.phase === 'waiting') status = t.seats.length < 2 ? 'Чекаємо гравців…' : 'Чекаємо…';
    else if (t.phase === 'countdown') status = t.svaraNext ? 'Свара! Нова роздача…' : 'Роздача…';
    else if (t.phase === 'playing') {
      const turnSeat = t.seats.find((s) => s.id === h.turnId);
      status = h.turnId === me ? 'Ваш хід' : turnSeat ? `Хід: ${esc(turnSeat.name)}` : '';
    } else if (t.phase === 'result' && result) {
      status = result.type === 'svara' ? 'Свара!'
        : result.winnerId === me ? 'Ви забираєте банк' : `${esc(nameOf(result.winnerId))} забирає банк`;
    }
    $('status').innerHTML = (svaraNow ? '<div class="svara-badge">СВАРА</div><br>' : '') + status;

    // me
    const mySeat = t.seats.find((s) => s.id === me);
    const mp = handPlayers.get(me);
    $('meName').textContent = state.user?.name || '';
    $('meStack').textContent = `Фішки за столом: ${fmt(mp ? mp.stack : mySeat?.stack || 0)}${mp?.contrib ? ` · ставка ${fmt(mp.contrib)}` : ''}`;
    $('me').classList.toggle('folded', !!mp?.folded);
    if (mp?.cards) {
      $('meCards').innerHTML = mp.cards.map((c) => cardHTML(c, newDeal ? 'deal' : '')).join('');
      $('meScore').textContent = mp.score ? mp.score.label : '';
      $('meScore').classList.remove('hidden');
    } else {
      $('meCards').innerHTML = '';
      $('meScore').classList.add('hidden');
    }

    // actions
    const legal = h?.legal;
    const myTurn = !!legal && t.phase === 'playing';
    $('actions').classList.toggle('waiting', !myTurn);
    $('callBtn').textContent = legal ? `Підтримати ${fmt(legal.toCall)}` : 'Підтримати';
    $('raiseBtn').disabled = !legal?.canRaise;
    if (!myTurn) closeRaise();
    if (myTurn && newTurn(h)) haptic('warning');

    $('addBotBtn').disabled = t.seats.length >= 6;

    // result sheet
    if (t.phase === 'result' && result) renderResult(result, h);
    else $('result').classList.add('hidden');
  }

  let lastTurnKey = null;
  function newTurn(h) {
    const key = h.seedHash + ':' + h.pot + ':' + h.turnId;
    const fresh = key !== lastTurnKey;
    lastTurnKey = key;
    return fresh;
  }

  function nameOf(id) {
    if (id === state.table?.meId) return 'Ви';
    return state.table?.seats.find((s) => s.id === id)?.name || 'Гравець';
  }

  let lastResultKey = null;
  function renderResult(r, h) {
    const key = (r.seed || '') + r.type + r.pot;
    if (key === lastResultKey && !$('result').classList.contains('hidden')) return;
    const first = key !== lastResultKey;
    lastResultKey = key;
    const me = state.table.meId;
    let title;
    if (r.type === 'svara') title = `Свара! Банк ${fmt(r.pot)} розіграють ще раз`;
    else if (r.winnerId === me) title = `Ви виграли ${fmt(r.pot)}!`;
    else title = `${esc(nameOf(r.winnerId))} виграє ${fmt(r.pot)}`;
    $('resultTitle').innerHTML = title;
    const hands = (r.reveal || []).slice().sort((a, b) => b.points - a.points);
    $('resultHands').innerHTML = hands.length
      ? hands.map((x) => `
        <div class="rhand ${x.id === r.winnerId ? 'win' : ''}">
          <div class="who">${esc(nameOf(x.id))}</div>
          <div class="cards">${x.cards.map((c) => cardHTML(c)).join('')}</div>
          <div class="pts">${esc(x.label)}</div>
        </div>`).join('')
      : '<p class="muted small" style="text-align:center">Усі інші спасували — карти не відкривали.</p>';
    $('fairHash').textContent = h?.seedHash || '—';
    $('fairSeed').textContent = r.seed || '—';
    $('result').classList.remove('hidden');
    if (first) haptic(r.winnerId === me ? 'success' : r.type === 'svara' ? 'warning' : 'error');
  }

  $('result').addEventListener('click', (e) => {
    if (e.target.id === 'result') $('result').classList.add('hidden');
  });

  // timers (my bar + ring on opponent)
  setInterval(() => {
    const t = state.table;
    if (!t || state.screen !== 'table') return;
    const rem = remainingMs();
    const playing = t.phase === 'playing' && t.hand;
    const frac = playing ? rem / t.turnMs : 0;
    const myTurn = playing && t.hand.turnId === t.meId;
    $('meTimerBar').style.width = myTurn ? `${(frac * 100).toFixed(1)}%` : '0%';
    $('meTimerBar').style.background = frac < 0.25 ? 'var(--red)' : 'var(--gold)';
    document.querySelectorAll('.seat.turn .ring').forEach((el) => {
      const isHuman = !el.closest('.seat').classList.contains('bot');
      el.style.background = isHuman ? `conic-gradient(var(--gold) ${frac * 360}deg, transparent 0)` : '';
      el.style.mask = 'radial-gradient(circle, transparent 60%, #000 61%)';
      el.style.webkitMask = el.style.mask;
    });
  }, 200);

  // ---------- actions ----------
  $('foldBtn').addEventListener('click', () => { tap(); send({ t: 'act', type: 'fold' }); });
  $('callBtn').addEventListener('click', () => { tap(); send({ t: 'act', type: 'call' }); });
  $('raiseBtn').addEventListener('click', () => { tap(); openRaise(); });
  $('raiseCancel').addEventListener('click', closeRaise);
  $('raiseConfirm').addEventListener('click', () => {
    tap();
    send({ t: 'act', type: 'raise', to: Number($('raiseRange').value) });
    closeRaise();
  });
  $('raiseRange').addEventListener('input', () => { $('raiseVal').textContent = fmt($('raiseRange').value); });
  document.querySelector('.raise-quick').addEventListener('click', (e) => {
    const q = e.target.dataset.q;
    const legal = state.table?.hand?.legal;
    if (!q || !legal) return;
    const r = $('raiseRange');
    const step = Number(r.step);
    const v = q === 'min' ? legal.raiseMin : q === 'max' ? legal.raiseMax
      : Math.round((legal.raiseMin + (legal.raiseMax - legal.raiseMin) / 2) / step) * step;
    r.value = Math.max(legal.raiseMin, Math.min(legal.raiseMax, v));
    $('raiseVal').textContent = fmt(r.value);
  });

  function openRaise() {
    const t = state.table;
    const legal = t?.hand?.legal;
    if (!legal?.canRaise) return;
    const r = $('raiseRange');
    r.min = legal.raiseMin;
    r.max = legal.raiseMax;
    r.step = t.ante;
    r.value = legal.raiseMin;
    $('raiseVal').textContent = fmt(legal.raiseMin);
    $('raisePanel').classList.remove('hidden');
    $('actions').classList.add('hidden');
  }

  function closeRaise() {
    $('raisePanel').classList.add('hidden');
    $('actions').classList.remove('hidden');
  }

  $('addBotBtn').addEventListener('click', () => { tap(); send({ t: 'addBot' }); });
  $('leaveBtn').addEventListener('click', leaveTable);
  $('backBtn').addEventListener('click', leaveTable);

  function leaveTable() {
    const h = state.table?.hand;
    const inHand = h && state.table.phase === 'playing' && h.players.some((p) => p.id === state.table.meId && !p.folded);
    const go = () => send({ t: 'leave' });
    if (!inHand) return go();
    const text = 'Ви зараз у роздачі. Вийти й спасувати?';
    if (tg?.showConfirm) tg.showConfirm(text, (ok) => ok && go());
    else if (confirm(text)) go();
  }

  hydrateStaticCards();
  connect();
})();
