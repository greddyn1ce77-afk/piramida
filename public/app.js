'use strict';
(() => {
  const tg = window.Telegram?.WebApp;
  const $ = (id) => document.getElementById(id);
  const SUIT = { S: '♠', H: '♥', D: '♦', C: '♣' };
  const RANK = { J: 'В', Q: 'Д', K: 'К', A: 'Т' };
  const JOKER = '7C';
  const CLIENT_VERSION = 12;

  const state = { user: null, devMode: false, screen: 'loader', tab: 'lobby', game: (() => { try { return localStorage.getItem('piramida_game') || 'seka'; } catch { return 'seka'; } })(), lobby: null, table: null, history: null, clockOffset: 0, prevHandKey: null, raiseOpen: false };
  const startQ = new URLSearchParams(location.search);
  const startParam = tg?.initDataUnsafe?.start_param || '';
  state.refCode = /^r_/.test(startParam) ? startParam : startQ.get('ref') || null;      // invite link of a friend → referral
  state.startCode = (/^r_/.test(startParam) ? '' : startParam) || startQ.get('table') || null; // invite link → private table
  let ws = null;
  let retry = 0;

  // ---------- Telegram setup ----------
  if (tg) {
    tg.ready();
    tg.expand();
    try { tg.disableVerticalSwipes?.(); } catch {} // a light swipe down must scroll the page, not collapse the Mini App
    try { tg.setHeaderColor('#000000'); tg.setBackgroundColor('#000000'); tg.setBottomBarColor?.('#000000'); } catch {}
    tg.BackButton.onClick(() => leaveTable());
    // full screen on phones (Bot API 8.0+). In full screen Telegram draws its own buttons over the top of the page,
    // so the app keeps clear of the status bar and those buttons via --safe-top.
    const insets = () => {
      const a = tg.safeAreaInset || {}, c = tg.contentSafeAreaInset || {};
      const top = tg.isFullscreen ? (a.top || 0) + (c.top || 0) : 0;
      document.documentElement.style.setProperty('--safe-top', `${top}px`);
    };
    for (const ev of ['safeAreaChanged', 'contentSafeAreaChanged', 'fullscreenChanged']) { try { tg.onEvent(ev, insets); } catch {} }
    if (tg.requestFullscreen && (tg.platform === 'ios' || tg.platform === 'android')) { try { tg.requestFullscreen(); } catch {} }
    insets();
  }
  const haptic = (kind) => { try { tg?.HapticFeedback?.notificationOccurred(kind); } catch {} };
  const tap = () => { try { tg?.HapticFeedback?.impactOccurred('light'); } catch {} };

  // ---------- helpers ----------
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n) => Number(n).toLocaleString('uk-UA');

  // ---------- avatars ----------
  // humans: their Telegram profile picture (the server sends the URLs of everyone at the table); bots: our own portraits by name
  const BOT_AV = { 'Бот Петро': 'petro', 'Бот Оксана': 'oksana', 'Бот Тарас': 'taras', 'Бот Галя': 'halya', 'Бот Микола': 'mykola', 'Бот Ірина': 'iryna' };
  const avatarUrl = (id, name) => (BOT_AV[name] ? `av/${BOT_AV[name]}.svg` : (state.avatars && state.avatars[id]) || null);
  // the letter stays underneath: if the picture fails to load it simply disappears
  const avaInner = (s) => {
    const letter = esc((s.name || '?').replace('Бот ', '')[0]);
    const url = avatarUrl(s.id, s.name);
    const lv = !s.isBot && !BOT_AV[s.name] && state.ranks && state.ranks[s.id];
    const ring = lv ? `<i class="rk-ring rk${lv}"></i>` : '';
    const bn = lv && state.badges && state.badges[s.id];
    const pin = bn && window.PiramidaLeague ? `<i class="bd-pin">${window.PiramidaLeague.badgeByNo(bn)}</i>` : '';
    return ring + pin + (url ? `${letter}<img class="ava-img" src="${esc(url)}" alt="" referrerpolicy="no-referrer" draggable="false" onerror="this.remove()">` : letter);
  };
  const ownPhoto = () => state.user?.photo || tg?.initDataUnsafe?.user?.photo_url || null;
  // a round avatar: the letter underneath, the Telegram photo on top when there is one
  function setAva(el, name, url) {
    const key = `${url}|${name}`;
    if (el.dataset.k === key) return;
    el.dataset.k = key;
    el.innerHTML = `<span>${esc((name || '?').trim()[0]?.toUpperCase() || '?')}</span>${url ? `<img class="ava-img" src="${esc(url)}" alt="" referrerpolicy="no-referrer" draggable="false" onerror="this.remove()">` : ''}`;
  }

  // ---------- rank: badge, XP bar, avatar frames ----------
  const RANK_NAMES = ['Новачок', 'Гравець', 'Азартний', 'Знавець', 'Майстер', 'Профі', 'Експерт', 'Магнат', 'Легенда', 'Фараон'];
  function renderRank(r) {
    if (!r) return;
    const prev = state.rank;
    state.rank = r;
    const name = state.user?.name || tg?.initDataUnsafe?.user?.first_name || 'Гравець';
    $('heroName').textContent = name;
    setAva($('heroAva'), name, ownPhoto());
    for (const el of document.querySelectorAll('.pf-ava, .rank-badge, .me-ava')) {
      el.className = el.className.replace(/\brk\d+\b/g, '').trim() + ` rk${r.lv}`;
    }
    document.querySelectorAll('.js-rank-name').forEach((el) => { el.textContent = r.name; });
    document.querySelectorAll('.js-xp-fill').forEach((el) => { el.style.width = `${Math.max(4, r.pct)}%`; });
    document.querySelectorAll('.js-xp-text').forEach((el) => { el.textContent = `${fmt(r.xp)} XP`; });
    document.querySelectorAll('.js-xp-next').forEach((el) => { el.textContent = r.next == null ? 'Найвищий ранг' : `до «${r.nextName}» ще ${fmt(r.next - r.xp)} XP`; });
    $('rankLadder').innerHTML = RANK_NAMES.map((n, i) => `<span class="rl rk${i + 1} ${i + 1 < r.lv ? 'done' : i + 1 === r.lv ? 'now' : ''}" title="${esc(n)}"><svg viewBox="0 0 24 24"><path d="M12 2 21 9 12 22 3 9Z" fill="currentColor"/></svg></span>`).join('');
    if (prev && r.lv > prev.lv) {   // ranked up while playing
      toast(`Новий ранг: «${r.name}»!`);
      haptic('success');
      setTimeout(() => window.PiramidaSfx?.play('rank'), 200);
      window.PiramidaFx?.burst(document.querySelector('#lobby:not(.hidden) .pf-ava, #profile:not(.hidden) .pf-ava') || document.body, 36);
    }
  }

  function renderMeAva() {
    const name = state.user?.name || '';
    const url = (state.avatars && state.avatars[state.table?.meId]) || tg?.initDataUnsafe?.user?.photo_url || null;
    const key = `${url}|${name}`;
    if ($('meAva').dataset.k === key) return;
    $('meAva').dataset.k = key;
    $('meAva').innerHTML = `${esc(name.trim()[0]?.toUpperCase() || '?')}${url ? `<img class="ava-img" src="${esc(url)}" alt="" referrerpolicy="no-referrer" draggable="false" onerror="this.remove()">` : ''}`;
  }
  const smallAva = (url, name) => (url ? `<img class="mini-ava" src="${esc(url)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : `<span class="mini-ava ph">${esc((name || '?').replace('Бот ', '')[0])}</span>`);

  function cardHTML(c, cls = '') {
    if (!c) return `<div class="card back ${cls}"></div>`;
    const r = c.slice(0, -1), s = c.slice(-1);
    const red = s === 'H' || s === 'D' ? 'red' : '';
    const joker = c === JOKER ? 'joker' : '';
    const rr = RANK[r] || r;
    return `<div class="card ${red} ${joker} ${cls}"><span class="r">${rr}</span><span class="s">${SUIT[s]}</span><span class="pip">${SUIT[s]}</span></div>`;
  }

  // ---------- appearance: themes, table felts, card backs and faces ----------
  const THEMES = [
    { id: 'gold', name: 'Золото', gold: '#edcf92', hi: '#f6dfa8', lo: '#b8904f' },
    { id: 'emerald', name: 'Смарагд', gold: '#7fe0b4', hi: '#b4f5d4', lo: '#2f9a72' },
    { id: 'sapphire', name: 'Сапфір', gold: '#8cc2ff', hi: '#bfdcff', lo: '#3d7fcf' },
    { id: 'ruby', name: 'Рубін', gold: '#ff9aa2', hi: '#ffc2c7', lo: '#c9444f' },
    { id: 'amethyst', name: 'Аметист', gold: '#cfa8ff', hi: '#e6d0ff', lo: '#8a5bd0' },
    { id: 'platinum', name: 'Платина', gold: '#dfe3ea', hi: '#f4f6fa', lo: '#8d96a6' },
    { id: 'copper', name: 'Мідь', gold: '#f0a672', hi: '#ffd0a8', lo: '#b4622f' },
    { id: 'jade', name: 'Нефрит', gold: '#b7e36f', hi: '#dcf5a8', lo: '#6f9a2c' },
  ];
  // classic follows the theme accent; the others have their own cloth colour
  const FELTS = [
    { id: 'classic', name: 'Класика' },
    { id: 'green', name: 'Зелене', c: ['#1f6b47', '#0f3d29', '#06190f'] },
    { id: 'burgundy', name: 'Бордо', c: ['#7a2233', '#431120', '#180509'] },
    { id: 'navy', name: 'Синє', c: ['#1f4380', '#112650', '#050b1a'] },
    { id: 'violet', name: 'Фіолет', c: ['#522f84', '#2c1749', '#0f0719'] },
    { id: 'graphite', name: 'Графіт', c: ['#3e4146', '#212326', '#0a0a0b'] },
    { id: 'teal', name: 'Бірюза', c: ['#176b6b', '#0c3d3f', '#041819'] },
    { id: 'noir', name: 'Нуар', c: ['#161616', '#0a0a0a', '#000000'] },
  ];
  const enc = (svg) => `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
  const BACKS = [
    { id: 'pyramid', name: 'Піраміда', make: (g) => ({ size: '78% auto', repeat: 'no-repeat', img: enc(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 140"><rect x="3" y="3" width="94" height="134" rx="8" fill="none" stroke="${g}" stroke-opacity=".35" stroke-width="1.5"/><g fill="none" stroke="${g}" stroke-width="22" transform="translate(13 52) scale(.08)"><path d="M13 400 L273 105 L523 392"/><path d="M337 167 L491 18 L772 387"/><path d="M491 18 L371 209"/><path d="M642 209 L706 153 L913 412"/><path d="M706 153 L662 237"/><path d="M50 420 H276 M388 420 H589 M746 420 H858"/></g></svg>`) }) },
    { id: 'diamonds', name: 'Ромби', make: (g, c) => ({ size: 'auto', repeat: 'repeat',
      img: `repeating-linear-gradient(45deg, rgba(${c},.6) 0 1.5px, transparent 1.5px 7px), repeating-linear-gradient(-45deg, rgba(${c},.6) 0 1.5px, transparent 1.5px 7px)` }) },
    { id: 'stripes', name: 'Смуги', make: (g, c) => ({ size: 'auto', repeat: 'repeat', img: `repeating-linear-gradient(90deg, rgba(${c},.45) 0 2px, transparent 2px 7px)` }) },
    { id: 'dots', name: 'Крапки', make: (g, c) => ({ size: '9px 9px', repeat: 'repeat', img: `radial-gradient(rgba(${c},.6) 1.3px, transparent 1.8px)` }) },
    { id: 'rings', name: 'Кола', make: (g, c) => ({ size: 'auto', repeat: 'no-repeat',
      img: `radial-gradient(circle at 50% 50%, transparent 0 20%, rgba(${c},.6) 21% 24%, transparent 25% 34%, rgba(${c},.35) 35% 37%, transparent 38%)` }) },
    { id: 'plain', name: 'Гладка', make: () => ({ size: 'auto', repeat: 'no-repeat', img: 'none' }) },
  ];
  const FACES = [
    { id: 'dark', name: 'Темні', v: { f1: '#1d1b18', f2: '#0b0b0a', fg: 'var(--gold)', fred: '#e2574c', fline: 'rgba(var(--gold-rgb), .18)' } },
    { id: 'ivory', name: 'Кістка', v: { f1: '#fbf7ea', f2: '#ece3cd', fg: '#1c1b19', fred: '#c22f27', fline: 'rgba(0,0,0,.14)' } },
    { id: 'gold', name: 'Золоті', v: { f1: 'var(--gold-hi)', f2: 'var(--gold-lo)', fg: '#1a1307', fred: '#8f1d15', fline: 'rgba(0,0,0,.22)' } },
    { id: 'midnight', name: 'Нічні', v: { f1: '#18284d', f2: '#0b1428', fg: '#d3e3ff', fred: '#ff8f8f', fline: 'rgba(160,200,255,.25)' } },
  ];
  // ----- table designs: full table pictures (public/tables/*.webp, cut out with alpha) stretched over the felt -----
  const TABLES = [
    { id: 'classic', name: 'Класика' },
    { id: 'green-wood', name: 'Сукно й дерево', w: 1000, h: 629 },
    { id: 'navy-wood', name: 'Синє й дуб', w: 1000, h: 680 },
    { id: 'burgundy', name: 'Бордова шкіра', w: 1000, h: 565 },
    { id: 'noir-gold', name: 'Нуар і золото', w: 1000, h: 652 },
    { id: 'noir-leather', name: 'Чорна шкіра', w: 1000, h: 663 },
    { id: 'marble', name: 'Чорний мармур', w: 1000, h: 609 },
    { id: 'ebony', name: 'Ебен і бірюза', w: 1000, h: 563 },
  ];
  const DEFAULT_PREFS = { theme: 'gold', felt: 'classic', table: 'classic', back: 'pyramid', face: 'dark' };
  const PREF_STORE = 'piramida_prefs';
  const pick = (list, id) => list.find((x) => x.id === id) || list[0];
  const hexRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const mixBlack = (rgb, k) => `rgb(${rgb.map((v) => Math.round(v * k)).join(',')})`;

  let prefs = { ...DEFAULT_PREFS };
  try { Object.assign(prefs, JSON.parse(localStorage.getItem(PREF_STORE) || '{}')); } catch { /* storage may be unavailable */ }
  const hadLocalPrefs = (() => { try { return !!localStorage.getItem(PREF_STORE); } catch { return false; } })();

  function applyPrefs() {
    const root = document.documentElement.style;
    const th = THEMES[0]; // one fixed gold theme, the choice was removed from the profile
    const rgb = hexRgb(th.gold);
    root.setProperty('--gold', th.gold);
    root.setProperty('--gold-hi', th.hi);
    root.setProperty('--gold-lo', th.lo);
    root.setProperty('--gold-rgb', rgb.join(', '));
    root.setProperty('--tint-a', mixBlack(rgb, .16));
    root.setProperty('--tint-b', mixBlack(rgb, .07));
    root.setProperty('--tint-c', mixBlack(rgb, .12));
    root.setProperty('--tint-d', mixBlack(rgb, .05));
    const fe = pick(FELTS, prefs.felt);
    const fc = fe.c || [mixBlack(rgb, .13), mixBlack(rgb, .06), '#050505'];
    fc.forEach((c, i) => root.setProperty(`--felt-${i + 1}`, c));
    for (const [k, v] of Object.entries(pick(FACES, prefs.face).v)) root.setProperty(`--${k}`, v);
    const tb = pick(TABLES, prefs.table);
    document.documentElement.classList.toggle('tbl-active', tb.id !== 'classic');
    if (tb.id !== 'classic') tableVars((k, v) => root.setProperty(k, v), tb);
    setBack(root, pick(BACKS, prefs.back), th, rgb);
  }
  // CSS variable of one table design: the picture
  function tableVars(set, tb) {
    set('--t-img', `url("/tables/${tb.id}.webp")`);
    set('--t-felt', `url("/tables/${tb.id}-t.webp")`);
    set('--t-felt-p', `url("/tables/${tb.id}-p.webp")`);
  }

  function setBack(style, b, th, rgb) {
    const m = b.make(th.gold, rgb.join(','));
    style.setProperty('--bk-img', m.img);
    style.setProperty('--bk-size', m.size);
    style.setProperty('--bk-repeat', m.repeat);
  }

  function savePrefs() {
    try { localStorage.setItem(PREF_STORE, JSON.stringify(prefs)); } catch { /* ignore */ }
    send({ t: 'prefs', prefs });
  }

  function renderLook() {
    const th = THEMES[0], rgb = hexRgb(th.gold);
    $('lookPrev').innerHTML = `<svg class="felt-mark"><use href="#i-mark"/></svg>${cardHTML('AS')}${cardHTML('QH')}${cardHTML(null)}`;
    const row = (id, list, key, swatch) => {
      $(id).innerHTML = '';
      for (const it of list) {
        const b = document.createElement('button');
        b.className = 'opt' + (prefs[key] === it.id ? ' on' : '');
        b.dataset.k = key; b.dataset.id = it.id;
        const sw = document.createElement('div');
        sw.className = 'sw';
        swatch(sw, it);
        const lbl = document.createElement('span');
        lbl.className = 'lbl'; lbl.textContent = it.name;
        b.append(sw, lbl);
        $(id).append(b);
      }
    };
    row('optTable', TABLES, 'table', (sw, t) => {
      if (t.id === 'classic') {
        sw.innerHTML = '<div class="sw-felt"></div>';
        sw.firstChild.style.background = `radial-gradient(ellipse at 50% 45%, ${mixBlack(rgb, .13)}, ${mixBlack(rgb, .06)} 60%, #050505)`;
        return;
      }
      sw.innerHTML = '<div class="sw-tbl"></div>';
      sw.firstChild.style.backgroundImage = `url("/tables/${t.id}-s.webp")`;
    });
    row('optFelt', FELTS, 'felt', (sw, f) => {
      const c = f.c || [mixBlack(rgb, .13), mixBlack(rgb, .06), '#050505'];
      sw.innerHTML = '<div class="sw-felt"></div>';
      sw.firstChild.style.background = `radial-gradient(ellipse at 50% 45%, ${c[0]}, ${c[1]} 60%, ${c[2]})`;
    });
    row('optBack', BACKS, 'back', (sw, b) => {
      sw.innerHTML = cardHTML(null);
      const m = b.make(th.gold, rgb.join(','));
      const st = sw.firstChild.style;
      st.setProperty('--bk-img', m.img); st.setProperty('--bk-size', m.size); st.setProperty('--bk-repeat', m.repeat);
    });
    row('optFace', FACES, 'face', (sw, f) => {
      sw.innerHTML = cardHTML('AS');
      for (const [k, v] of Object.entries(f.v)) sw.firstChild.style.setProperty(`--${k}`, v);
    });
  }

  document.addEventListener('click', (e) => {
    const o = e.target.closest('.opt');
    if (o) {
      prefs[o.dataset.k] = o.dataset.id;
      applyPrefs(); renderLook(); savePrefs(); tap();
    } else if (e.target.closest('#optReset')) {
      prefs = { ...DEFAULT_PREFS };
      applyPrefs(); renderLook(); savePrefs(); tap();
    }
  });
  applyPrefs();

  let toastTimer;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), 2600);
  }

  const TABS = ['lobby', 'quests', 'friends', 'history', 'profile'];
  function show(screen) {
    state.screen = screen;
    if (TABS.includes(screen)) state.tab = screen;
    $('loader').classList.toggle('hidden', screen !== 'loader');
    for (const id of [...TABS, 'table', 'solo', 'case', 'admin', 'league']) $(id).classList.toggle('hidden', screen !== id);
    const atTable = screen === 'table' || screen === 'solo'; // both have the top bar with a back button
    $('topbar').classList.toggle('hidden', !atTable);
    $('tabbar').classList.toggle('hidden', !TABS.includes(screen));
    document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === screen));
    $('backBtn').classList.toggle('hidden', !atTable || !!tg?.initData);
    if (tg?.initData) atTable ? tg.BackButton.show() : tg.BackButton.hide();
    if (!atTable) $('result').classList.add('hidden');
    if (screen === 'table') closeSheets();
    document.body.classList.toggle('at-table', screen === 'table');
    window.PiramidaBg?.sync();
  }

  function setBalance(n) {
    document.querySelectorAll('.js-balance').forEach((el) => { el.textContent = fmt(n); });
  }

  // ---------- tabs ----------
  $('tabbar').addEventListener('click', (e) => {
    const tab = e.target.closest('[data-tab]')?.dataset.tab;
    if (!tab || tab === state.screen) return;
    tap();
    if (tab === 'history') send({ t: 'history' });
    if (tab === 'quests') send({ t: 'quests' });
    if (tab === 'friends') send({ t: 'friends' });
    if (tab === 'profile') renderProfile();
    show(tab);
    window.scrollTo(0, 0);
  });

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
      const msg = { t: 'auth', v: CLIENT_VERSION, initData: tg?.initData || '' };
      if (state.refCode) msg.ref = state.refCode;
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
      if (e.code === 4000 || e.code === 4004) return; // replaced by another tab / banned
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
        state.isAdmin = !!m.isAdmin;
        $('adminOpen').classList.toggle('hidden', !state.isAdmin);
        break;
      case 'chatLog':
        state.chat = m.log || [];
        state.chatUnread = 0;
        renderChat();
        break;
      case 'chat':
        onChatMessage(m.m);
        break;
      case 'lobby':
        state.lobby = m;
        renderMode(m);
        renderRgBrief(m.rg);
        send({ t: 'rg', op: 'get' });
        state.table = null;
        window.PiramidaFx?.onTable(null);
        state.chat = [];
        closeChat();
        setBalance(m.balance);
        if (!state.prefsSynced) {
          state.prefsSynced = true;
          if (m.prefs) { prefs = { ...DEFAULT_PREFS, ...m.prefs }; applyPrefs(); try { localStorage.setItem(PREF_STORE, JSON.stringify(prefs)); } catch { /* ignore */ } }
          else if (!m.prefs && hadLocalPrefs) send({ t: 'prefs', prefs });
        }
        renderLobby();
        renderProfile();
        renderRank(m.rank);
        renderLook();
        if (state.soloOpen) {
          // after a reconnect go back to the solo game and ask for its state again
          if (state.screen === 'loader') { show('solo'); window.PiramidaSolo?.resync(); }
        } else if (!TABS.includes(state.screen) && state.screen !== 'case' && state.screen !== 'admin') show(state.tab);
        if (state.startCode) {
          send({ t: 'joinCode', code: state.startCode });
          state.startCode = null;
        }
        break;
      case 'table':
        state.clockOffset = m.table.serverNow - Date.now();
        state.avatars = { ...state.avatars, ...(m.av || {}) };
        state.ranks = { ...state.ranks, ...(m.lv || {}) };
        state.badges = { ...state.badges, ...(m.bd || {}) };
        state.table = m.table;
        renderMeAva();
        if (m.balance != null) setBalance(m.balance);
        renderTable();
        show('table');
        window.PiramidaFx?.onTable(state.table);
        break;
      case 'history':
        state.history = m;
        renderHistory();
        break;
      case 'solo':
        window.PiramidaSolo?.onMessage(m);
        break;
      case 'quests': case 'friends': case 'case': case 'caseResult':
        if (m.balance != null && m.t !== 'caseResult') setBalance(m.balance); // the case shows its balance after the reel stops
        window.PiramidaMeta?.onMessage(m);
        break;
      case 'league':
        if (m.balance != null) setBalance(m.balance);
        window.PiramidaLeague?.onMessage(m);
        break;
      case 'ach': case 'lgPrize':
        window.PiramidaLeague?.onMessage(m);
        break;
      case 'admin':
        window.PiramidaAdmin?.onMessage(m);
        break;
      case 'invoice':   // Telegram shows its own payment sheet; the credit arrives from the server as `deposited`
        if (tg?.openInvoice) tg.openInvoice(m.link, (st) => { if (st === 'paid') toast('Оплачено. Зараховуємо ⭐…'); else if (st === 'failed') toast('Оплата не пройшла'); });
        else toast('Оплата працює лише всередині Telegram');
        break;
      case 'tonInfo':
        renderTon(m);
        break;
      case 'deposited':
        toast(`+${fmt(m.amount)} ⭐ зараховано`);
        haptic('success');
        break;
      case 'rg':
        state.rgFull = m;
        renderRg();
        break;
      case 'banned':
        state.banned = true;
        $('loaderText').textContent = 'Акаунт заблоковано' + (m.reason ? `: ${m.reason}` : '.');
        $('loader').querySelector('.spinner').classList.add('hidden');
        show('loader');
        break;
      case 'error':
        toast(m.message);
        haptic('error');
        break;
    }
  }

  // ---------- lobby ----------
  // announcement from the admin panel + games switched off for maintenance
  const annSeen = () => { try { return Number(localStorage.getItem('piramida_ann_closed')) || 0; } catch { return 0; } };
  function renderLobbyExtras(l) {
    const a = l.ann;
    $('annBar').classList.toggle('hidden', !a || annSeen() === a.ts);
    if (a) { $('annText').textContent = a.text; state.annTs = a.ts; }
    const off = new Set(l.maint || []);
    document.querySelectorAll('.tile[data-solo], .tile[data-game]').forEach((el) => {
      el.classList.toggle('maint', off.has(el.dataset.solo || el.dataset.game));
    });
  }
  $('annClose').addEventListener('click', () => {
    try { localStorage.setItem('piramida_ann_closed', String(state.annTs || 0)); } catch {}
    $('annBar').classList.add('hidden');
  });
  // a tile of a game that is down: say so instead of opening it
  document.addEventListener('click', (e) => {
    if (e.target.closest('.tile.maint')) { e.stopPropagation(); e.preventDefault(); toast('Ця гра на технічному обслуговуванні'); }
  }, true);

  function seatDots(n, max) {
    return `<span class="dots">${Array.from({ length: max }, (_, i) => `<i class="${i < n ? 'on' : ''}"></i>`).join('')}</span>`;
  }

  const SOLO_NAMES = { plinko: 'Plinko', crash: 'Ракета', trade: 'Вгору/Вниз', mines: 'Mines', dice: 'Dice', hilo: 'Hi-Lo', roulette: 'Рулетка', keno: 'Keno', wheel: 'Колесо', tower: 'Tower', baccarat: 'Баккара', slots: 'Слоти', rocket: 'Ракета' };
  const GAME_NAMES = { seka: 'Сєка', ochko: '21', durak: 'Дурак', bura: 'Бура', blackjack: 'Блекджек', poker: 'Покер' };
  const GAME_META = { poker: 'Техаський холдем · до 6 гравців', blackjack: 'Проти дилера · до 5 гравців', seka: '3 карти · до 6 гравців', ochko: 'Очко з банкіром · до 6 гравців', durak: 'Підкидний і перевідний · до 6 гравців', bura: 'Класична 1×1 · до 31 очка' };
  function setGame(g) {
    state.game = GAME_NAMES[g] ? g : 'seka';
    try { localStorage.setItem('piramida_game', state.game); } catch { /* ignore */ }
    if (state.lobby) renderLobby();
  }

  function renderLobby() {
    const l = state.lobby;
    const g = state.game;
    $('hero').classList.toggle('g-ochko', g === 'ochko');
    $('hero').classList.toggle('g-durak', g === 'durak');
    $('hero').classList.toggle('g-bura', g === 'bura');
    $('hero').classList.toggle('g-blackjack', g === 'blackjack');
    $('hero').classList.toggle('g-poker', g === 'poker');
    $('heroTitle').textContent = GAME_NAMES[g];
    $('heroMeta').textContent = GAME_META[g];
    document.querySelectorAll('#gameTiles .tile').forEach((el) => el.classList.toggle('on', el.dataset.game === g));
    $('tablesTitle').textContent = `Столи · ${GAME_NAMES[g]}`;
    $('tableList').innerHTML = l.tables.filter((t) => (t.game || 'seka') === g).map((t) => `
      <div class="tcard">
        <div class="t-ico">${fmt(t.ante)}</div>
        <div class="tinfo">
          <div class="tname">${esc(t.name)}</div>
          <div class="tmeta">Анте ${fmt(t.ante)} · вхід ${fmt(t.ante * 50)} ${seatDots(t.players, t.maxSeats)}</div>
        </div>
        <button class="btn gold sm" data-join="${t.id}" ${l.balance < t.ante * 2 ? 'disabled' : ''}>Сісти</button>
      </div>`).join('');
    window.PiramidaMeta?.renderHome(l.meta);
    window.PiramidaLeague?.renderHome(l.lg);
    renderLobbyExtras(l);
    renderBonus($('bonusBtn'), $('bonusNote'));
    $('bonusLine').classList.toggle('hidden', $('bonusBtn').classList.contains('hidden') && $('bonusNote').classList.contains('hidden'));
  }

  $('gameTiles').addEventListener('click', (e) => {
    const g = e.target.closest('[data-game]')?.dataset.game;
    if (g) { tap(); setGame(g); }
  });

  function renderBonus(btn, note) {
    const l = state.lobby;
    if (!l) return;
    const b = l.bonus;
    btn.classList.toggle('hidden', !b.available);
    btn.textContent = `Отримати бонус +${fmt(b.amount)}`;
    if (!b.available && l.balance < b.below && b.waitMs > 0) {
      note.textContent = `Наступний бонус через ${Math.ceil(b.waitMs / 60000)} хв`;
      note.classList.remove('hidden');
    } else note.classList.add('hidden');
  }

  // quick play: the cheapest public table the balance allows
  const quickPlay = () => {
    const l = state.lobby;
    if (!l) return;
    const ok = l.tables.filter((t) => (t.game || 'seka') === state.game && l.balance >= t.ante * 2 && t.players < t.maxSeats).sort((a, b) => a.ante - b.ante);
    if (!ok.length) return toast(l.bonus.available ? 'Замало фішок — заберіть бонус' : 'Замало фішок для гри');
    tap();
    send({ t: 'join', tableId: ok[0].id });
  };
  $('quickPlay').addEventListener('click', quickPlay);
  $('quickPlay2').addEventListener('click', quickPlay);
  $('joinCode2').addEventListener('click', () => $('tileJoin').click());

  // ---------- history ----------
  function statTiles(st) {
    const rate = st.hands ? Math.round((st.wins / st.hands) * 100) : 0;
    return { hands: fmt(st.hands), wins: fmt(st.wins), rate: `${rate}%`, best: st.best > 0 ? '+' + fmt(st.best) : '—' };
  }
  function dayLabel(ts) {
    const d = new Date(ts), now = new Date();
    const y = new Date(now); y.setDate(now.getDate() - 1);
    if (d.toDateString() === now.toDateString()) return 'Сьогодні';
    if (d.toDateString() === y.toDateString()) return 'Вчора';
    return d.toLocaleDateString('uk-UA', { day: 'numeric', month: 'long' });
  }
  function renderHistory() {
    const h = state.history;
    if (!h) return;
    const st = statTiles(h.stats);
    $('histStats').innerHTML = `
      <div class="stat"><div class="v">${st.hands}</div><div class="k">Роздач</div></div>
      <div class="stat"><div class="v">${st.wins}</div><div class="k">Виграно</div></div>
      <div class="stat"><div class="v">${st.best}</div><div class="k">Найбільший виграш</div></div>`;
    if (!h.items.length) {
      $('histList').innerHTML = `<div class="empty"><svg><use href="#i-mark"/></svg>
        <div>Тут з'являться ваші роздачі</div><button class="btn gold sm" id="histToLobby">До столів</button></div>`;
      $('histToLobby').onclick = () => show('lobby');
      return;
    }
    let lastDay = '';
    $('histList').innerHTML = h.items.map((e) => {
      const day = dayLabel(e.ts);
      const head = day !== lastDay ? `<div class="hist-day">${day}</div>` : '';
      lastDay = day;
      const time = new Date(e.ts).toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' });
      const cls = e.delta > 0 ? 'win' : e.delta < 0 ? 'loss' : '';
      const isSolo = !!SOLO_NAMES[e.game];
      const where = e.private ? 'Приватний стіл' : e.table;
      const sub = [time, `${isSolo ? 'ставка' : 'анте'} ${fmt(e.ante)}`, e.folded ? 'пас' : e.combo ? esc(e.combo) : ''].filter(Boolean).join(' · ');
      return `${head}<div class="hrow ${cls}">
        <div class="h-ico">${e.delta > 0 ? '♛' : e.folded ? '✕' : '♠'}</div>
        <div class="h-main"><div class="h-title">${isSolo ? esc(SOLO_NAMES[e.game]) : `${esc(GAME_NAMES[e.game] || e.game)} · ${esc(where)}`}</div><div class="h-sub">${sub}</div></div>
        <div class="h-delta">${e.delta > 0 ? '+' : e.delta < 0 ? '−' : ''}${fmt(Math.abs(e.delta))}</div>
      </div>`;
    }).join('');
  }

  // ---------- profile ----------
  function renderProfile() {
    const name = state.user?.name || tg?.initDataUnsafe?.user?.first_name || 'Гравець';
    $('profName').textContent = name;
    setAva($('profAva'), name, ownPhoto());
    const st = statTiles(state.lobby?.stats || { hands: 0, wins: 0, best: 0 });
    $('profStats').innerHTML = `
      <div class="stat"><div class="v">${st.hands}</div><div class="k">Зіграно роздач</div></div>
      <div class="stat"><div class="v">${st.wins}</div><div class="k">Перемог</div></div>
      <div class="stat"><div class="v">${st.rate}</div><div class="k">Відсоток перемог</div></div>
      <div class="stat"><div class="v">${st.best}</div><div class="k">Найбільший виграш</div></div>`;
    renderBonus($('profBonusBtn'), $('profBonusNote'));
    renderChat();
  }
  $('profBonusBtn').addEventListener('click', () => { tap(); send({ t: 'bonus' }); });

  // ---------- private-table sheets ----------
  function closeSheets() {
    $('createSheet').classList.add('hidden');
    $('joinSheet').classList.add('hidden');
  }
  $('tileCreate').addEventListener('click', () => {
    tap();
    privGame = state.game;
    document.querySelectorAll('#privGame .seg-btn').forEach((x) => x.classList.toggle('active', x.dataset.game === privGame));
    $('privMode').classList.toggle('hidden', privGame !== 'durak');
    $('createSheet').classList.remove('hidden');
  });
  $('tileJoin').addEventListener('click', () => {
    tap();
    $('joinSheet').classList.remove('hidden');
    setTimeout(() => $('codeInput').focus(), 250);
  });
  for (const id of ['createSheet', 'joinSheet']) {
    $(id).addEventListener('click', (e) => { if (e.target.id === id) closeSheets(); });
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
    renderTableCore();
    applyBubbles();
  }

  function renderTableCore() {
    const t = state.table;
    $('table').dataset.game = t.game === 'bura' ? 'durak' : t.game || 'seka'; // Бура shares the «Дурак» layout and styles
    $('me').classList.toggle('d-hand', t.game === 'durak' || t.game === 'bura');
    $('me').classList.toggle('b-hand', t.game === 'bura');
    if (t.game === 'poker') return renderPoker();
    if (t.game === 'blackjack') return renderBlackjack();
    if (t.game === 'ochko') return renderOchko();
    if (t.game === 'durak') return renderDurak();
    if (t.game === 'bura') return renderBura();
    $('potLabel').textContent = 'Банк';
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
    if (newDeal) window.PiramidaSfx?.play('deal');
    state.prevHandKey = handKey;

    const felt = $('felt');
    felt.querySelectorAll('.seat').forEach((el) => el.remove());
    opps.forEach((s, i) => {
      const p = handPlayers.get(s.id);
      const [x, y] = pos[i] || [50, 50];
      const el = document.createElement('div');
      const isTurn = h && h.turnId === s.id && t.phase === 'playing';
      el.dataset.id = s.id;
      el.className = `seat ${s.isBot ? 'bot' : ''} ${p?.folded ? 'folded' : ''} ${isTurn ? 'turn' : ''} ${winnerId === s.id ? 'winner' : ''}`;
      el.style.left = x + '%';
      el.style.top = y + '%';
      const rv = revealMap.get(s.id);
      let cards = '';
      if (p) cards = (p.cards || [null, null, null]).map((c) => cardHTML(c, `sm ${newDeal ? 'deal' : ''}`)).join('');
      el.innerHTML = `
        ${p && p.contrib > 0 ? `<div class="bet">${fmt(p.contrib)}</div>` : ''}
        <div class="ava">${avaInner(s)}<div class="ring"></div></div>
        <div class="nm">${esc(s.name)}</div>
        <div class="st">${fmt(p ? p.stack : s.stack)}</div>
        <div class="cards">${cards}</div>
        ${rv ? `<div class="tag">${esc(rv.label)}</div>` : p?.folded ? `<div class="tag">${p.score ? esc(p.score.label) + ' · ' : ''}пас</div>`
          : p?.score ? `<div class="tag">${esc(p.score.label)}</div>`
          : p?.allIn ? '<div class="tag">ва-банк</div>'
          : p?.blind ? '<div class="tag blind">в темну</div>' : !p && t.phase === 'playing' ? '<div class="tag">чекає</div>' : ''}`;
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
      status = (h.turnId === me ? 'Ваш хід' : turnSeat ? `Хід: ${esc(turnSeat.name)}` : '')
        + `<div class="round-info">Коло ${h.circle} · ставка ${fmt(h.stake)}</div>`;
      announceReveal(h);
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
    const isBlind = !!(mp && mp.blind && !mp.cards);
    if (mp?.cards) {
      $('meCards').innerHTML = mp.cards.map((c) => cardHTML(c, newDeal || state.justLooked ? 'deal' : '')).join('');
      $('meScore').textContent = mp.score ? mp.score.label : '';
      $('meScore').classList.remove('hidden');
      state.justLooked = false;
    } else if (isBlind) {
      $('meCards').innerHTML = [null, null, null].map((c) => cardHTML(c, newDeal ? 'deal' : '')).join('');
      $('meScore').classList.add('hidden');
    } else {
      $('meCards').innerHTML = '';
      $('meScore').classList.add('hidden');
    }
    $('blindRow').classList.toggle('hidden', !(isBlind && !mp.folded && t.phase === 'playing'));

    $('tableTitle').textContent = t.private ? `Приватний стіл · анте ${fmt(t.ante)}` : `${t.name} · анте ${fmt(t.ante)}`;

    // private table: code + invite
    $('invite').classList.toggle('hidden', !t.private);
    if (t.private) $('tableCode').textContent = t.code;

    updateSvaraJoin(t);

    // actions
    const legal = h?.legal;
    const myTurn = !!legal && t.phase === 'playing';
    $('actions').classList.toggle('waiting', !myTurn);
    $('callBtn').textContent = !legal ? 'Підтримати' : legal.short ? `Ва-банк ${fmt(legal.callCost)}` : `Підтримати ${fmt(legal.callCost)}`;
    $('raiseBtn').disabled = !legal?.canRaise;
    $('revealBtn').disabled = !legal?.canReveal;
    $('revealBtn').textContent = legal?.canReveal ? `Вскритися ${fmt(legal.revealCost)}` : 'Вскритися';
    if (!myTurn) closeRaise();
    if (myTurn && newTurn(h)) { haptic('warning'); window.PiramidaSfx?.play('turn'); }

    $('addBotBtn').disabled = t.seats.length >= 6;

    // result sheet
    if (t.phase === 'result' && result) renderResult(result, h);
    else $('result').classList.add('hidden');
  }


  // ---------- «21» table ----------
  const signed = (n) => (n > 0 ? '+' : n < 0 ? '−' : '') + fmt(Math.abs(n));
  const O_STATUS = { betting: 'ставить…', bet: 'ставка', skipped: 'пропускає', stand: 'досить', bust: 'перебір' };

  function renderOchko() {
    const t = state.table;
    const h = t.hand;
    const me = t.meId;
    const hp = new Map((h?.players || []).map((p) => [p.id, p]));
    const result = t.result && t.result.type === 'settled' ? t.result : null;
    const rowMap = new Map((result?.rows || []).map((x) => [x.id, x]));
    const deltaOf = (id) => (result ? (id === result.bankerId ? result.banker.delta : rowMap.get(id)?.delta) : undefined);

    const idx = Math.max(0, t.seats.findIndex((s) => s.id === me));
    const order = [...t.seats.slice(idx), ...t.seats.slice(0, idx)];
    const opps = order.filter((s) => s.id !== me);
    const pos = POS[Math.min(5, opps.length)] || [];
    const handKey = h ? h.seedHash : null;
    const newDeal = handKey && handKey !== state.prevHandKey;
    if (newDeal) window.PiramidaSfx?.play('deal');
    state.prevHandKey = handKey;

    const felt = $('felt');
    felt.querySelectorAll('.seat').forEach((el) => el.remove());
    opps.forEach((s, i) => {
      const p = hp.get(s.id);
      const [x, y] = pos[i] || [50, 50];
      const d = deltaOf(s.id);
      const isTurn = !!h && t.phase === 'playing' && h.turnId === s.id;
      const el = document.createElement('div');
      el.dataset.id = s.id;
      el.className = `seat ${s.isBot ? 'bot' : ''} ${p?.isBanker ? 'banker' : ''} ${isTurn ? 'turn' : ''} ${d > 0 ? 'winner' : ''}`;
      el.style.left = x + '%';
      el.style.top = y + '%';
      let tag = '';
      if (!p) tag = t.phase === 'playing' ? 'чекає' : '';
      else if (result) tag = [p.isBanker ? 'Банкір' : '', p.score?.label, d != null && (p.bet > 0 || p.isBanker) ? signed(d) : ''].filter(Boolean).join(' · ');
      else tag = p.isBanker ? 'Банкір' : O_STATUS[p.status] || '';
      const cards = p ? p.cards.map((c) => cardHTML(c, `sm ${newDeal ? 'deal' : ''}`)).join('') : '';
      el.innerHTML = `
        ${p && p.bet > 0 ? `<div class="bet">${fmt(p.bet)}</div>` : ''}
        <div class="ava">${avaInner(s)}<div class="ring"></div></div>
        <div class="nm">${esc(s.name)}</div>
        <div class="st">${fmt(p ? p.stack : s.stack)}</div>
        <div class="cards">${cards}</div>
        ${tag ? `<div class="tag ${p?.isBanker ? 'banker' : ''}">${esc(tag)}</div>` : ''}`;
      felt.appendChild(el);
    });

    // centre
    $('potLabel').textContent = 'Ставки';
    $('pot').textContent = fmt(h ? h.pot : 0);
    const bankerName = h ? (h.bankerId === me ? 'Ви' : nameOf(h.bankerId)) : '';
    const mp = hp.get(me);
    let status = '';
    if (t.phase === 'waiting') status = t.seats.length < 2 ? 'Чекаємо гравців…' : 'Чекаємо…';
    else if (t.phase === 'countdown') status = 'Роздача…';
    else if (t.phase === 'playing' && h) {
      if (h.phase === 'betting') status = h.legal?.canBet ? 'Робіть ставку' : mp?.isBanker ? 'Ви банкір. Приймаємо ставки' : mp ? 'Чекаємо ставки' : 'Йде прийом ставок';
      else {
        const turnSeat = t.seats.find((x) => x.id === h.turnId);
        status = h.turnId === me ? 'Ваш хід' : turnSeat ? `Хід: ${esc(turnSeat.name)}` : '';
      }
      status += `<div class="round-info">Банкір: ${esc(bankerName)}</div>`;
      if (!mp) status += '<div class="round-info">Ви зіграєте наступну роздачу</div>';
    } else if (t.phase === 'result' && result) {
      const d = deltaOf(me);
      status = d == null ? `Банкір: ${esc(bankerName)}` : d > 0 ? `Ви виграли ${fmt(d)}` : d < 0 ? `Ви програли ${fmt(-d)}` : 'У нуль';
    }
    $('status').innerHTML = status;

    // me
    const mySeat = t.seats.find((x) => x.id === me);
    $('meName').textContent = (state.user?.name || '') + (mp?.isBanker ? ' · банкір' : '');
    $('meStack').textContent = `Фішки за столом: ${fmt(mp ? mp.stack : mySeat?.stack || 0)}${mp?.bet ? ` · ставка ${fmt(mp.bet)}` : ''}`;
    $('me').classList.toggle('folded', mp?.status === 'bust');
    if (mp && mp.count > 0) {
      $('meCards').innerHTML = mp.cards.map((c) => cardHTML(c, newDeal ? 'deal' : '')).join('');
      $('meScore').textContent = mp.score ? mp.score.label : '';
      $('meScore').classList.toggle('hidden', !mp.score);
    } else {
      $('meCards').innerHTML = '';
      $('meScore').classList.add('hidden');
    }
    $('tableTitle').textContent = `21 · ${t.private ? 'Приватний стіл' : t.name} · анте ${fmt(t.ante)}`;
    $('invite').classList.toggle('hidden', !t.private);
    if (t.private) $('tableCode').textContent = t.code;
    $('addBotBtn').disabled = t.seats.length >= 6;

    // actions
    const legal = h?.legal;
    const betting = !!legal?.canBet;
    $('betPanel').classList.toggle('hidden', !betting);
    $('actionsOchko').classList.toggle('hidden', betting);
    $('actionsOchko').classList.toggle('waiting', !legal?.canHit);
    if (betting) setupBet(h, legal);
    if (legal?.canHit && newOchkoTurn(h)) haptic('warning');

    if (t.phase === 'result' && result) renderOchkoResult(result, h);
    else $('result').classList.add('hidden');
  }

  let lastOTurn = null;
  function newOchkoTurn(h) {
    const key = h.seedHash + ':' + h.turnId + ':' + h.players.reduce((s, p) => s + p.count, 0);
    const fresh = key !== lastOTurn;
    lastOTurn = key;
    return fresh;
  }

  // betting slider keeps the player's choice across re-renders within the same hand
  let betKey = null;
  function setupBet(h, legal) {
    const r = $('betRange');
    const key = h.seedHash + ':' + legal.minBet + ':' + legal.maxBet;
    if (key !== betKey) {
      betKey = key;
      r.min = legal.minBet;
      r.max = legal.maxBet;
      r.step = legal.step;
      r.value = legal.minBet;
      $('betHint').textContent = `Від ${fmt(legal.minBet)} до ${fmt(legal.maxBet)}`;
    }
    updateBetVal();
  }
  function updateBetVal() {
    const v = Number($('betRange').value);
    $('betVal').textContent = fmt(v);
    $('betConfirm').textContent = `Поставити ${fmt(v)}`;
  }
  $('betRange').addEventListener('input', updateBetVal);
  document.querySelector('#betPanel .raise-quick').addEventListener('click', (e) => {
    const q = e.target.dataset.q;
    const legal = state.table?.hand?.legal;
    if (!q || !legal?.canBet) return;
    const step = legal.step;
    const v = q === 'min' ? legal.minBet : q === 'max' ? legal.maxBet
      : Math.round((legal.minBet + (legal.maxBet - legal.minBet) / 2) / step) * step;
    $('betRange').value = Math.max(legal.minBet, Math.min(legal.maxBet, v));
    updateBetVal();
  });
  $('betConfirm').addEventListener('click', () => { tap(); send({ t: 'act', type: 'bet', amount: Number($('betRange').value) }); });
  $('betSkip').addEventListener('click', () => { tap(); send({ t: 'act', type: 'skip' }); });
  $('hitBtn').addEventListener('click', () => { tap(); send({ t: 'act', type: 'hit' }); });
  $('standBtn').addEventListener('click', () => { tap(); send({ t: 'act', type: 'stand' }); });

  let lastOResultKey = null;
  function renderOchkoResult(r, h) {
    const key = 'o' + r.seed;
    if (key === lastOResultKey && !$('result').classList.contains('hidden')) return;
    const first = key !== lastOResultKey;
    lastOResultKey = key;
    const me = state.table.meId;
    const mine = r.rows.find((x) => x.id === me);
    const d = me === r.bankerId ? r.banker.delta : mine?.delta;
    let title;
    if (d == null) title = `Банкір ${esc(nameOf(r.bankerId))}: ${signed(r.banker.delta)}`;
    else if (me === r.bankerId) title = d > 0 ? `Банк виграв ${fmt(d)}` : d < 0 ? `Банк програв ${fmt(-d)}` : 'Банк у нуль';
    else title = d > 0 ? `Ви виграли ${fmt(d)}!` : `Ви програли ${fmt(-d)}`;
    $('resultTitle').innerHTML = title;
    const row = (id, name, tagline, cards, label, delta) => `
      <div class="rhand ${delta > 0 ? 'win' : ''}">
        <div class="who">${esc(name)}${tagline ? `<small>${tagline}</small>` : ''}</div>
        <div class="cards">${cards.map((c) => cardHTML(c)).join('')}</div>
        <div class="pts">${esc(label)}<span class="d ${delta > 0 ? 'plus' : delta < 0 ? 'minus' : ''}">${signed(delta)}</span></div>
      </div>`;
    $('resultHands').innerHTML = row(r.bankerId, nameOf(r.bankerId), 'банкір', r.banker.cards, r.banker.label, r.banker.delta)
      + r.rows.map((x) => row(x.id, nameOf(x.id), `ставка ${fmt(x.bet)}`, x.cards, x.label, x.delta)).join('');
    $('sheetJoin').classList.add('hidden');
    $('fairHash').textContent = h?.seedHash || '—';
    $('fairSeed').textContent = r.seed || '—';
    $('result').classList.remove('hidden');
    if (first) haptic(d > 0 ? 'success' : d < 0 ? 'error' : 'warning');
  }


  // ---------- «Блекджек» table ----------
  const BJ_POS = {
    1: [[84, 47]],
    2: [[14, 47], [86, 47]],
    3: [[14, 42], [86, 42], [50, 80]],
    4: [[14, 40], [86, 40], [22, 79], [78, 79]],
  };
  const BJ_STATUS = { betting: 'ставить…', bet: 'ставка', skipped: 'пропускає', playing: 'думає…', stand: 'досить', bust: 'перебір', blackjack: 'блекджек' };
  const BJ_OUT = { win: 'виграш', blackjack: 'блекджек', push: 'нічия', lose: 'програш', bust: 'перебір' };
  let lastBjTurn = null;

  function renderBlackjack() {
    const t = state.table;
    const h = t.hand;
    const me = t.meId;
    const hp = new Map((h?.players || []).map((p) => [p.id, p]));
    const result = t.result && t.result.type === 'settled' ? t.result : null;
    const rowMap = new Map((result?.rows || []).map((x) => [x.id, x]));
    const opps = t.seats.filter((s) => s.id !== me);
    const pos = BJ_POS[Math.min(4, opps.length)] || [];
    const handKey = h ? h.seedHash : null;
    const newDeal = handKey && handKey !== state.prevHandKey;
    if (newDeal) window.PiramidaSfx?.play('deal');
    state.prevHandKey = handKey;

    // dealer
    const dc = h ? h.dealer.cards : [];
    const dealerLbl = h && h.phase !== 'betting' && dc.length
      ? (h.dealer.label || (dc.includes(null) ? `${h.dealer.points}` : ''))
      : '';
    $('bjDealer').innerHTML = `
      <div class="lbl">Дилер</div>
      <div class="cards">${dc.map((c) => cardHTML(c, `sm ${newDeal ? 'deal' : ''}`)).join('')}</div>
      <div class="pts">${esc(dealerLbl)}</div>`;

    // other players
    const felt = $('felt');
    felt.querySelectorAll('.seat').forEach((el) => el.remove());
    opps.forEach((s, i) => {
      const p = hp.get(s.id);
      const row = rowMap.get(s.id);
      const [x, y] = pos[i] || [50, 50];
      const isTurn = !!h && t.phase === 'playing' && h.turnId === s.id;
      const el = document.createElement('div');
      el.dataset.id = s.id;
      el.className = `seat bj ${s.isBot ? 'bot' : ''} ${isTurn ? 'turn' : ''} ${row && row.delta > 0 ? 'winner' : ''}`;
      el.style.left = x + '%';
      el.style.top = y + '%';
      let tag = '';
      if (!p) tag = t.phase === 'playing' ? 'чекає' : '';
      else if (row) tag = [BJ_OUT[row.outcome], signed(row.delta)].join(' · ');
      else tag = p.score && p.cards.length ? `${p.score.points}${p.status === 'blackjack' ? ' · БД' : p.status === 'bust' ? ' · перебір' : ''}` : BJ_STATUS[p.status] || '';
      const cards = p ? p.cards.map((c) => cardHTML(c, `sm ${newDeal ? 'deal' : ''}`)).join('') : '';
      el.innerHTML = `
        ${p && p.bet > 0 ? `<div class="bet">${fmt(p.bet)}</div>` : ''}
        <div class="ava">${avaInner(s)}<div class="ring"></div></div>
        <div class="nm">${esc(s.name)}</div>
        <div class="st">${fmt(p ? p.stack : s.stack)}</div>
        <div class="cards">${cards}</div>
        ${tag ? `<div class="tag">${esc(tag)}</div>` : ''}`;
      felt.appendChild(el);
    });

    // centre
    $('potLabel').textContent = 'Ставки';
    $('pot').textContent = fmt(h ? h.pot : 0);
    const mp = hp.get(me);
    const myRow = rowMap.get(me);
    let status = '';
    if (t.phase === 'waiting') status = 'Чекаємо…';
    else if (t.phase === 'countdown') status = 'Роздача…';
    else if (t.phase === 'playing' && h) {
      if (h.phase === 'betting') status = h.legal?.canBet ? 'Робіть ставку' : mp ? 'Чекаємо ставки' : 'Йде прийом ставок';
      else if (h.phase === 'dealer') status = 'Грає дилер';
      else {
        const turnSeat = t.seats.find((x) => x.id === h.turnId);
        status = h.turnId === me ? 'Ваш хід' : turnSeat ? `Хід: ${esc(turnSeat.name)}` : '';
      }
      if (!mp && h.phase !== 'betting') status += '<div class="round-info">Ви зіграєте наступну роздачу</div>';
    } else if (t.phase === 'result' && result) {
      const d = myRow?.delta;
      status = d == null ? 'Раунд завершено' : d > 0 ? `Ви виграли ${fmt(d)}` : d < 0 ? `Ви програли ${fmt(-d)}` : 'Нічия, ставку повернено';
    }
    $('status').innerHTML = status;

    // me
    const mySeat = t.seats.find((x) => x.id === me);
    $('meName').textContent = state.user?.name || '';
    $('meStack').textContent = `Фішки за столом: ${fmt(mp ? mp.stack : mySeat?.stack || 0)}${mp?.bet ? ` · ставка ${fmt(mp.bet)}` : ''}`;
    $('me').classList.toggle('folded', mp?.status === 'bust');
    if (mp && mp.cards.length) {
      $('meCards').innerHTML = mp.cards.map((c) => cardHTML(c, newDeal ? 'deal' : '')).join('');
      $('meScore').textContent = mp.score ? (mp.score.kind === 'points' ? `${mp.score.points}${mp.score.soft ? ' (м’яка)' : ''}` : mp.score.label) : '';
      $('meScore').classList.toggle('hidden', !mp.score);
    } else {
      $('meCards').innerHTML = '';
      $('meScore').classList.add('hidden');
    }
    $('tableTitle').textContent = `Блекджек · ${t.private ? 'Приватний стіл' : t.name} · анте ${fmt(t.ante)}`;
    $('invite').classList.toggle('hidden', !t.private);
    if (t.private) $('tableCode').textContent = t.code;
    $('addBotBtn').disabled = t.seats.length >= t.maxSeats;

    // actions
    const legal = h?.legal;
    const betting = !!legal?.canBet;
    $('betPanel').classList.toggle('hidden', !betting);
    $('actionsBj').classList.toggle('hidden', betting);
    $('actionsBj').classList.toggle('waiting', !legal?.canHit);
    $('bjDouble').disabled = !legal?.canDouble;
    if (betting) setupBet(h, legal);
    if (legal?.canHit) {
      const key = h.seedHash + ':' + h.turnId + ':' + (mp ? mp.cards.length : 0);
      if (key !== lastBjTurn) haptic('warning');
      lastBjTurn = key;
    }

    if (t.phase === 'result' && result) renderBlackjackResult(result, h);
    else $('result').classList.add('hidden');
  }

  $('bjHit').addEventListener('click', () => { tap(); send({ t: 'act', type: 'hit' }); });
  $('bjStand').addEventListener('click', () => { tap(); send({ t: 'act', type: 'stand' }); });
  $('bjDouble').addEventListener('click', () => { tap(); send({ t: 'act', type: 'double' }); });

  let lastBjResultKey = null;
  function renderBlackjackResult(r, h) {
    const key = 'b' + r.seed;
    if (key === lastBjResultKey && !$('result').classList.contains('hidden')) return;
    const first = key !== lastBjResultKey;
    lastBjResultKey = key;
    const me = state.table.meId;
    const mine = r.rows.find((x) => x.id === me);
    const d = mine?.delta;
    $('resultTitle').innerHTML = d == null ? 'Раунд завершено' : d > 0 ? `Ви виграли ${fmt(d)}!` : d < 0 ? `Ви програли ${fmt(-d)}` : 'Нічия, ставку повернено';
    const row = (name, tagline, cards, label, delta) => `
      <div class="rhand ${delta > 0 ? 'win' : ''}">
        <div class="who">${esc(name)}${tagline ? `<small>${tagline}</small>` : ''}</div>
        <div class="cards">${cards.map((c) => cardHTML(c)).join('')}</div>
        <div class="pts">${esc(label)}${delta == null ? '' : `<span class="d ${delta > 0 ? 'plus' : delta < 0 ? 'minus' : ''}">${signed(delta)}</span>`}</div>
      </div>`;
    $('resultHands').innerHTML = row('Дилер', 'будинок', r.dealer.cards, r.dealer.label, null)
      + r.rows.map((x) => row(nameOf(x.id), `ставка ${fmt(x.bet)}${x.doubled ? ' ×2' : ''}`, x.cards, x.label, x.delta)).join('');
    $('sheetJoin').classList.add('hidden');
    $('fairHash').textContent = h?.seedHash || '—';
    $('fairSeed').textContent = r.seed || '—';
    $('result').classList.remove('hidden');
    if (first) haptic(d > 0 ? 'success' : d < 0 ? 'error' : 'warning');
  }


  // ---------- «Покер» (техаський холдем) table ----------
  const PK_POS = {
    1: [[50, 13]],
    2: [[20, 20], [80, 20]],
    3: [[13, 42], [50, 13], [87, 42]],
    4: [[13, 46], [30, 13], [70, 13], [87, 46]],
    5: [[12, 54], [17, 20], [50, 14], [83, 20], [88, 54]],
  };
  const STREET_RU = { preflop: 'Префлоп', flop: 'Флоп', turn: 'Тьорн', river: 'Рівер' };
  state.pkPrevBoard = 0;
  state.pkRaiseOpen = false;
  let pkTurnKey = null;

  function pkAmounts(h, lg) {
    const toCall = lg.callAmount;
    const potAfterCall = h.pot + toCall;
    const step = h.sb;
    const frac = (f) => Math.max(lg.minRaiseTo, Math.min(lg.maxRaiseTo, Math.round((lg.currentBet + f * potAfterCall) / step) * step));
    return { min: lg.minRaiseTo, half: frac(0.5), pot: frac(1), max: lg.maxRaiseTo };
  }

  function renderPoker() {
    const t = state.table;
    const h = t.hand;
    const me = t.meId;
    const hp = new Map((h?.players || []).map((p) => [p.id, p]));
    const result = t.result && t.result.type === 'settled' ? t.result : null;
    const rowMap = new Map((result?.rows || []).map((x) => [x.id, x]));
    const opps = t.seats.filter((s) => s.id !== me);
    const pos = PK_POS[Math.min(5, opps.length)] || [];
    const newDeal = !!h && h.seedHash !== state.prevHandKey;
    state.prevHandKey = h ? h.seedHash : null;
    if (newDeal || !h) state.pkPrevBoard = 0;

    // board
    const board = h ? h.board : [];
    let boardHtml = '';
    for (let i = 0; i < 5; i++) {
      boardHtml += board[i] ? cardHTML(board[i], `sm ${i >= state.pkPrevBoard ? 'deal' : ''}`) : '<div class="pk-slot"></div>';
    }
    $('pkBoard').innerHTML = boardHtml;
    state.pkPrevBoard = board.length;

    // opponents
    const felt = $('felt');
    felt.querySelectorAll('.seat').forEach((el) => el.remove());
    opps.forEach((s, i) => {
      const p = hp.get(s.id);
      const row = rowMap.get(s.id);
      const [x, y] = pos[i] || [50, 50];
      const isTurn = !!h && t.phase === 'playing' && h.turnId === s.id;
      const folded = p?.status === 'folded';
      const el = document.createElement('div');
      el.dataset.id = s.id;
      el.className = `seat pk ${s.isBot ? 'bot' : ''} ${isTurn ? 'turn' : ''} ${folded ? 'folded' : ''} ${row && row.delta > 0 ? 'winner' : ''}`;
      el.style.left = x + '%';
      el.style.top = y + '%';
      let tag = '';
      if (!p) tag = t.phase === 'playing' ? 'чекає' : '';
      else if (row) tag = row.delta > 0 ? `${row.label ? row.label + ' · ' : ''}${signed(row.delta)}` : row.folded ? 'Фолд' : (row.label || '');
      else tag = folded ? 'Фолд' : p.last || (p.status === 'allin' ? 'Олл-ін' : '');
      const blind = h ? (h.sbId === s.id ? 'SB' : h.bbId === s.id ? 'BB' : '') : '';
      const cards = p ? p.cards.map((c) => cardHTML(c, `sm ${newDeal ? 'deal' : ''}`)).join('') : '';
      el.innerHTML = `
        ${p && p.bet > 0 ? `<div class="bet">${fmt(p.bet)}</div>` : ''}
        ${h && h.buttonId === s.id ? '<div class="dbtn">D</div>' : ''}
        <div class="ava">${avaInner(s)}<div class="ring"></div></div>
        <div class="nm">${esc(s.name)}${blind ? `<span class="blind">${blind}</span>` : ''}</div>
        <div class="st">${fmt(p ? p.stack : s.stack)}</div>
        <div class="cards">${cards}</div>
        ${tag ? `<div class="tag">${esc(tag)}</div>` : ''}`;
      felt.appendChild(el);
    });

    // centre
    const mp = hp.get(me);
    const myRow = rowMap.get(me);
    $('potLabel').textContent = h ? `Банк · ${STREET_RU[h.street] || ''}` : 'Банк';
    $('pot').textContent = fmt(h ? h.pot : 0);
    let status = '';
    if (t.phase === 'waiting') status = 'Чекаємо…';
    else if (t.phase === 'countdown') status = 'Роздача…';
    else if (t.phase === 'playing' && h) {
      if (h.phase === 'runout') status = 'Відкриваємо карти…';
      else {
        const turnSeat = t.seats.find((x) => x.id === h.turnId);
        status = h.turnId === me ? 'Ваш хід' : turnSeat ? `Хід: ${esc(turnSeat.name)}` : '';
      }
      if (!mp) status += '<div class="round-info">Ви зіграєте наступну роздачу</div>';
    } else if (t.phase === 'result' && result) {
      const d = myRow?.delta;
      status = d == null ? 'Роздача завершена' : d > 0 ? `Ви виграли ${fmt(d)}` : d < 0 ? `Ви програли ${fmt(-d)}` : 'Ви в нулі';
    }
    $('status').innerHTML = status;

    // me
    const mySeat = t.seats.find((x) => x.id === me);
    $('meName').textContent = state.user?.name || '';
    const mark = h && h.buttonId === me ? ' · кнопка' : h && h.sbId === me ? ' · SB' : h && h.bbId === me ? ' · BB' : '';
    $('meStack').textContent = `Фішки за столом: ${fmt(mp ? mp.stack : mySeat?.stack || 0)}${mp?.bet ? ` · ставка ${fmt(mp.bet)}` : ''}${mark}`;
    $('me').classList.toggle('folded', mp?.status === 'folded');
    if (mp && mp.cards.length) {
      $('meCards').innerHTML = mp.cards.map((c) => cardHTML(c, newDeal ? 'deal' : '')).join('');
      const lbl = h.best || (mp.status === 'allin' ? 'Олл-ін' : mp.last || '');
      $('meScore').textContent = lbl;
      $('meScore').classList.toggle('hidden', !lbl);
    } else {
      $('meCards').innerHTML = '';
      $('meScore').classList.add('hidden');
    }
    $('tableTitle').textContent = `Покер · ${t.private ? 'Приватний стіл' : t.name} · блайнди ${fmt(Math.max(1, Math.floor(t.ante / 2)))}/${fmt(t.ante)}`;
    $('invite').classList.toggle('hidden', !t.private);
    if (t.private) $('tableCode').textContent = t.code;
    $('addBotBtn').disabled = t.seats.length >= t.maxSeats;

    // actions
    const lg = h?.legal;
    $('betPanel').classList.add('hidden');
    $('actionsPk').classList.remove('hidden');
    $('actionsPk').classList.toggle('waiting', !lg);
    const key = lg ? `${h.seedHash}:${h.street}:${lg.currentBet}:${h.turnId}` : null;
    if (key !== pkTurnKey) { state.pkRaiseOpen = false; pkTurnKey = key; }
    $('pkCall').textContent = lg && lg.canCall ? `Колл ${fmt(lg.callAmount)}` : 'Чек';
    $('pkRaiseBtn').textContent = lg && lg.currentBet === 0 ? 'Ставка' : 'Рейз';
    $('pkRaiseBtn').disabled = !lg?.canRaise;
    $('pkFold').disabled = !lg;
    $('pkCall').disabled = !lg;
    if (lg && lg.canCall && lg.callAmount >= (mp?.stack || 0)) $('pkCall').textContent = `Олл-ін ${fmt(lg.callAmount)}`;
    const showRaise = !!lg?.canRaise && state.pkRaiseOpen;
    $('pkRaisePanel').classList.toggle('hidden', !showRaise);
    $('actionsPk').classList.toggle('hidden', showRaise);
    if (showRaise) setupPkRaise(h, lg);
    if (lg) { if (pkNotifyKey !== key) haptic('warning'); pkNotifyKey = key; }

    if (t.phase === 'result' && result) renderPokerResult(result, h);
    else $('result').classList.add('hidden');
  }
  let pkNotifyKey = null;

  let pkRaiseKey = null;
  function setupPkRaise(h, lg) {
    const r = $('pkRaiseRange');
    const k = `${h.seedHash}:${h.street}:${lg.minRaiseTo}:${lg.maxRaiseTo}`;
    if (k !== pkRaiseKey) {
      pkRaiseKey = k;
      r.min = lg.minRaiseTo;
      r.max = lg.maxRaiseTo;
      r.step = Math.max(1, h.sb);
      r.value = lg.minRaiseTo;
      $('pkRaiseHint').textContent = `Від ${fmt(lg.minRaiseTo)} до ${fmt(lg.maxRaiseTo)} · банк ${fmt(h.pot)}`;
    }
    updatePkRaiseVal();
  }
  function updatePkRaiseVal() {
    const lg = state.table?.hand?.legal;
    if (!lg) return;
    let v = Number($('pkRaiseRange').value);
    if (v >= lg.maxRaiseTo - Number($('pkRaiseRange').step) / 2) v = lg.maxRaiseTo;
    v = Math.max(lg.minRaiseTo, Math.min(lg.maxRaiseTo, v));
    const allin = v >= lg.maxRaiseTo;
    $('pkRaiseVal').textContent = fmt(v);
    $('pkRaiseTitle').textContent = lg.currentBet === 0 ? 'Ставка' : 'Рейз до';
    $('pkRaiseConfirm').textContent = allin ? `Олл-ін ${fmt(v)}` : `${lg.currentBet === 0 ? 'Поставити' : 'Рейз до'} ${fmt(v)}`;
    $('pkRaiseConfirm').dataset.v = v;
  }
  $('pkRaiseRange').addEventListener('input', updatePkRaiseVal);
  document.querySelector('#pkRaisePanel .pk-quick').addEventListener('click', (e) => {
    const q = e.target.dataset.q;
    const h = state.table?.hand;
    const lg = h?.legal;
    if (!q || !lg?.canRaise) return;
    $('pkRaiseRange').value = pkAmounts(h, lg)[q];
    updatePkRaiseVal();
  });
  $('pkRaiseBtn').addEventListener('click', () => { tap(); state.pkRaiseOpen = true; renderTable(); });
  $('pkRaiseCancel').addEventListener('click', () => { tap(); state.pkRaiseOpen = false; renderTable(); });
  $('pkRaiseConfirm').addEventListener('click', () => {
    const lg = state.table?.hand?.legal;
    if (!lg) return;
    tap();
    const v = Number($('pkRaiseConfirm').dataset.v);
    state.pkRaiseOpen = false;
    send(v >= lg.maxRaiseTo ? { t: 'act', type: 'allin' } : { t: 'act', type: 'raise', amount: v });
  });
  $('pkFold').addEventListener('click', () => { tap(); send({ t: 'act', type: 'fold' }); });
  $('pkCall').addEventListener('click', () => {
    tap();
    send({ t: 'act', type: state.table?.hand?.legal?.canCall ? 'call' : 'check' });
  });

  let lastPkResultKey = null;
  function renderPokerResult(r, h) {
    const key = 'k' + r.seed;
    if (key === lastPkResultKey && !$('result').classList.contains('hidden')) return;
    const first = key !== lastPkResultKey;
    lastPkResultKey = key;
    const me = state.table.meId;
    const mine = r.rows.find((x) => x.id === me);
    const d = mine?.delta;
    $('resultTitle').innerHTML = d == null ? 'Роздача завершена' : d > 0 ? `Ви виграли ${fmt(d)}!` : d < 0 ? `Ви програли ${fmt(-d)}` : 'Ви в нулі';
    const row = (name, tagline, cards, label, delta, win) => `
      <div class="rhand ${win ? 'win' : ''}">
        <div class="who">${esc(name)}${tagline ? `<small>${tagline}</small>` : ''}</div>
        <div class="cards">${cards.map((c) => cardHTML(c)).join('')}</div>
        <div class="pts">${esc(label || '')}${delta == null ? '' : `<span class="d ${delta > 0 ? 'plus' : delta < 0 ? 'minus' : ''}">${signed(delta)}</span>`}</div>
      </div>`;
    let html = r.board.length ? row('Стіл', '', r.board, '', null, false) : '';
    if (r.showdown) {
      html += r.rows.filter((x) => x.cards).sort((a, b) => b.delta - a.delta)
        .map((x) => row(nameOf(x.id), `внесено ${fmt(x.total)}`, x.cards, x.label, x.delta, x.delta > 0)).join('');
      const folded = r.rows.filter((x) => x.folded).map((x) => nameOf(x.id));
      if (folded.length) html += `<p class="muted small" style="text-align:center">Спасували: ${esc(folded.join(', '))}</p>`;
    } else {
      const w = r.rows.find((x) => x.delta > 0);
      html += w ? `<p style="text-align:center"><b>${esc(nameOf(w.id))}</b> забирає банк ${signed(w.delta)}</p>` : '';
      html += '<p class="muted small" style="text-align:center">Усі інші спасували, карти не відкривали.</p>';
    }
    $('resultHands').innerHTML = html;
    $('sheetJoin').classList.add('hidden');
    $('fairHash').textContent = h?.seedHash || '—';
    $('fairSeed').textContent = r.seed || '—';
    $('result').classList.remove('hidden');
    if (first) haptic(d > 0 ? 'success' : d < 0 ? 'error' : 'warning');
  }

  // ---------- «Дурак» table ----------
  const D_ROLE = { attack: 'Перетягніть карту на стіл', throwin: 'Підкидайте або «Бито»', defend: 'Перетягніть карту на атакуючу' };
  state.dsel = [];

  function renderDurak() {
    const t = state.table;
    const h = t.hand;
    const me = t.meId;
    const hp = new Map((h?.players || []).map((p) => [p.id, p]));
    const result = t.result || null;
    const rowMap = new Map((result?.rows || []).map((x) => [x.id, x]));
    const mp = hp.get(me);
    const myTurn = !!h?.legal;

    const idx = Math.max(0, t.seats.findIndex((s) => s.id === me));
    const order = [...t.seats.slice(idx), ...t.seats.slice(0, idx)];
    const opps = order.filter((s) => s.id !== me);
    const pos = POS[Math.min(5, opps.length)] || [];
    const felt = $('felt');
    felt.querySelectorAll('.seat').forEach((el) => el.remove());
    opps.forEach((s, i) => {
      const p = hp.get(s.id);
      const [x, y] = pos[i] || [50, 50];
      const el = document.createElement('div');
      const isTurn = !!h && !result && h.turnId === s.id;
      const row = rowMap.get(s.id);
      el.dataset.id = s.id;
      el.className = `seat ${s.isBot ? 'bot' : ''} ${isTurn ? 'turn' : ''} ${p && !p.out && h.defId === s.id ? 'def' : ''} ${p && !p.out && h.mainId === s.id ? 'att' : ''} ${p?.out ? 'out' : ''} ${row?.delta > 0 ? 'winner' : ''}`;
      el.style.left = x + '%';
      el.style.top = y + '%';
      let tag = '';
      if (result && row) tag = row.id === result.durakId ? `Дурак ${signed(row.delta)}` : result.type === 'draw' ? 'Нічия' : `${row.place}-й ${signed(row.delta)}`;
      else if (p?.out) tag = `Вийшов ${p.place}-м`;
      else if (p && h.defId === s.id) tag = 'Захист';
      else if (p && h.mainId === s.id) tag = 'Атака';
      el.innerHTML = `
        <div class="ava">${avaInner(s)}<div class="ring"></div></div>
        ${p && !p.out ? `<div class="dcount">${p.count}</div>` : ''}
        <div class="nm">${esc(s.name)}</div>
        <div class="st">${fmt(p ? p.stack : s.stack)}</div>
        <div class="cards">${p && !p.out && p.count ? cardHTML(null, 'sm') : ''}</div>
        ${tag ? `<div class="tag">${esc(tag)}</div>` : ''}`;
      felt.appendChild(el);
    });

    // table cards + deck
    const und = h && !result ? h.table.filter((x) => !x.d).length : 0;
    $('dTable').innerHTML = h && !result ? h.table.map((x) => `
      <div class="d-pair ${x.d ? '' : 'und'}" data-a="${x.a}">
        ${cardHTML(x.a).replace('<div class="card', `<div class="card`)}${x.d ? cardHTML(x.d, 'top') : ''}
      </div>`).join('') : '';
    if (h) {
      const red = h.trump === 'H' || h.trump === 'D' ? 'red' : '';
      $('dDeck').innerHTML = `Козир <b class="${red}">${SUIT[h.trump]}</b> · ${h.deckCount ? `колода ${h.deckCount}` : 'колоди немає'}`;
    } else $('dDeck').innerHTML = '';

    // centre status
    let status = '';
    if (t.phase === 'waiting') status = t.seats.length < 2 ? 'Чекаємо гравців…' : 'Чекаємо…';
    else if (t.phase === 'countdown') status = 'Роздача…';
    else if (t.phase === 'playing' && h) {
      const turnSeat = t.seats.find((x) => x.id === h.turnId);
      if (myTurn) status = `Ваш хід<div class="round-info">${D_ROLE[h.legal.role] || ''}</div>`;
      else status = turnSeat ? `Хід: ${esc(turnSeat.name)}` : '';
      if (!mp) status += '<div class="round-info">Ви зіграєте наступну партію</div>';
    } else if (t.phase === 'result' && result) {
      const row = rowMap.get(me);
      status = !row ? 'Партію завершено' : result.type === 'draw' ? 'Нічия' : row.id === result.durakId ? 'Ви дурак' : `Ви виграли ${fmt(row.delta)}`;
    }
    $('status').innerHTML = status;

    // me
    const mySeat = t.seats.find((x) => x.id === me);
    $('meName').textContent = state.user?.name || '';
    const role = !h || result || !mp || mp.out ? '' : h.defId === me ? ' · захист' : h.mainId === me ? ' · атака' : '';
    $('meName').textContent = (state.user?.name || '') + role;
    $('meStack').textContent = `Фішки за столом: ${fmt(mp ? mp.stack : mySeat?.stack || 0)}${mp?.out ? ` · вийшли ${mp.place}-м` : ''}`;
    $('me').classList.toggle('folded', !!mp?.out);
    const hand = mp?.cards || [];
    state.dsel = state.dsel.filter((c) => hand.includes(c));
    if (!myTurn) state.dsel = [];
    const sorted = [...hand].sort((a, b) => dVal(a, h?.trump) - dVal(b, h?.trump));
    $('meCards').innerHTML = sorted.map((c) => cardHTML(c, state.dsel.includes(c) ? 'sel' : '').replace('<div class="card', `<div data-c="${c}" class="card`)).join('');
    $('meScore').classList.add('hidden');
    $('tableTitle').textContent = `Дурак · ${t.private ? 'приватний' : t.name.split(' · ')[0]} · ${t.mode === 'perevodnoy' ? 'перев.' : 'підкид.'}`;
    $('invite').classList.toggle('hidden', !t.private);
    if (t.private) $('tableCode').textContent = t.code;
    $('addBotBtn').disabled = t.seats.length >= 6;

    // buttons
    const lg = h?.legal;
    const box = $('actionsDurak');
    box.classList.remove('hidden');
    $('dAttack').textContent = 'Ходити';
    box.classList.toggle('waiting', !lg);
    const att = !!lg && lg.role !== 'defend';
    const show = {
      dAttack: att, dDone: att && lg.canDone,
      dTake: !!lg && lg.canTake, dTransfer: !!lg && lg.canTake && t.mode === 'perevodnoy' && lg.canTransfer,
    };
    let visible = 0;
    for (const [id, on] of Object.entries(show)) { $(id).classList.toggle('off', !on); if (on) visible++; }
    if (!lg) { for (const id of ['dTake', 'dAttack']) $(id).classList.remove('off'); visible = 2; $('dTake').classList.remove('off'); }
    box.style.gridTemplateColumns = visible === 1 ? '1fr' : '1fr 1fr';
    if (lg && newDurakTurn(h)) haptic('warning');

    if (t.phase === 'result' && result) renderDurakResult(result, h);
    else $('result').classList.add('hidden');
  }


  // ---------- «Бура» table (layout shared with «Дурак») ----------
  const BURA_ORDER = ['6', '7', '8', '9', 'J', 'Q', 'K', '10', 'A'];
  const buraVal = (c, trump) => BURA_ORDER.indexOf(c.slice(0, -1)) + (c.slice(-1) === trump ? 20 : 0);
  const cardsWord = (n) => (n === 1 ? 'карту' : n < 5 ? 'карти' : 'карт');

  function renderBura() {
    const t = state.table;
    const h = t.hand;
    const me = t.meId;
    const hp = new Map((h?.players || []).map((p) => [p.id, p]));
    const result = t.result || null;
    const rowMap = new Map((result?.rows || []).map((x) => [x.id, x]));
    const mp = hp.get(me);
    const lg = h?.legal;

    const felt = $('felt');
    felt.querySelectorAll('.seat').forEach((el) => el.remove());
    const opp = t.seats.find((s) => s.id !== me);
    if (opp) {
      const p = hp.get(opp.id);
      const row = rowMap.get(opp.id);
      const el = document.createElement('div');
      const isTurn = !!h && !result && h.turnId === opp.id;
      el.dataset.id = opp.id;
      el.className = `seat ${opp.isBot ? 'bot' : ''} ${isTurn ? 'turn' : ''} ${row?.delta > 0 ? 'winner' : ''}`;
      el.style.left = '50%';
      el.style.top = '14%';
      let tag = '';
      if (result && row) tag = `${row.pts} оч. ${signed(row.delta)}`;
      else if (p && h.leaderId === opp.id) tag = 'Веде';
      el.innerHTML = `
        <div class="ava">${avaInner(opp)}<div class="ring"></div></div>
        ${p ? `<div class="dcount">${p.count}</div><div class="btricks">${p.tricks} вз.</div>` : ''}
        <div class="nm">${esc(opp.name)}</div>
        <div class="st">${fmt(p ? p.stack : opp.stack)}</div>
        <div class="cards">${p && p.count ? cardHTML(null, 'sm') : ''}</div>
        ${tag ? `<div class="tag">${esc(tag)}</div>` : ''}`;
      felt.appendChild(el);
    }

    // the trick on the table: the lead being answered, or the one that has just been taken
    let pairs = '';
    if (h && !result) {
      if (h.trick) {
        pairs = h.trick.lead.map((c) => `<div class="d-pair">${cardHTML(c)}</div>`).join('');
      } else if (h.last) {
        const L = h.last;
        pairs = L.lead.map((c, i) => `<div class="d-pair ${L.winnerId === L.leadId ? 'won' : ''}">${cardHTML(c)}${
          L.resp ? cardHTML(L.resp[i], 'top') : i < L.respCount ? cardHTML(null, 'top') : ''}</div>`).join('');
      }
    } else if (h && result && h.last) {
      const L = h.last;
      pairs = L.lead.map((c, i) => `<div class="d-pair">${cardHTML(c)}${L.resp ? cardHTML(L.resp[i], 'top') : ''}</div>`).join('');
    }
    $('dTable').innerHTML = pairs;
    if (h) {
      const red = h.trump === 'H' || h.trump === 'D' ? 'red' : '';
      $('dDeck').innerHTML = `Козир <b class="${red}">${SUIT[h.trump]}</b> · ${h.deckCount ? `колода ${h.deckCount}` : 'колоди немає'}`;
    } else $('dDeck').innerHTML = '';

    // centre status
    let status = '';
    if (t.phase === 'waiting') status = t.seats.length < 2 ? 'Чекаємо гравця…' : 'Чекаємо…';
    else if (t.phase === 'countdown') status = 'Роздача…';
    else if (t.phase === 'playing' && h) {
      const turnSeat = t.seats.find((x) => x.id === h.turnId);
      if (lg) {
        status = lg.role === 'lead'
          ? 'Ваш хід<div class="round-info">Оберіть 1–3 карти однієї масті</div>'
          : `Ваша відповідь<div class="round-info">Побийте або киньте ${lg.need} ${cardsWord(lg.need)} закрито</div>`;
      } else status = turnSeat ? `Хід: ${esc(turnSeat.name)}` : '';
      if (h.last && !h.trick) {
        const L = h.last;
        const mine = L.winnerId === me;
        status += `<div class="bura-note">${mine ? 'Взятка ваша' : 'Взятка суперника'}${L.pts != null ? ` · +${L.pts}` : ''}${!L.beat && L.leadId === me && !L.resp ? ' · карти закриті' : ''}</div>`;
      }
    } else if (t.phase === 'result' && result) {
      const row = rowMap.get(me);
      status = !row ? 'Партію завершено' : result.type === 'draw' ? 'Нічия' : row.delta > 0 ? `Ви виграли ${fmt(row.delta)}` : `Ви програли ${fmt(-row.delta)}`;
    }
    $('status').innerHTML = status;

    // me
    const mySeat = t.seats.find((x) => x.id === me);
    $('meName').textContent = (state.user?.name || '') + (mp && h.leaderId === me && !result ? ' · веде' : '');
    $('meStack').textContent = `Фішки за столом: ${fmt(mp ? mp.stack : mySeat?.stack || 0)}${mp && mp.pts != null ? ` · ваші очки: ${mp.pts}/31` : ''}`;
    $('me').classList.remove('folded');
    const hand = mp?.cards || [];
    state.dsel = state.dsel.filter((c) => hand.includes(c));
    if (!lg) state.dsel = [];
    const sorted = [...hand].sort((a, b) => buraVal(a, h?.trump) - buraVal(b, h?.trump));
    $('meCards').innerHTML = sorted.map((c) => cardHTML(c, state.dsel.includes(c) ? 'sel' : '').replace('<div class="card', `<div data-c="${c}" class="card`)).join('');
    $('meScore').classList.add('hidden');
    $('tableTitle').textContent = `Бура · ${t.private ? 'приватний' : t.name.split(' · ')[0]}`;
    $('invite').classList.toggle('hidden', !t.private);
    if (t.private) $('tableCode').textContent = t.code;
    $('addBotBtn').disabled = t.seats.length >= 2;

    // one button: lead or answer
    const box = $('actionsDurak');
    box.classList.remove('hidden');
    box.classList.toggle('waiting', !lg);
    for (const id of ['dTake', 'dDone', 'dTransfer']) $(id).classList.add('off');
    $('dAttack').classList.remove('off');
    $('dAttack').textContent = lg?.role === 'respond' ? 'Відповісти' : 'Ходити';
    box.style.gridTemplateColumns = '1fr';
    if (lg && newBuraTurn(h)) haptic('warning');

    if (t.phase === 'result' && result) renderBuraResult(result, h);
    else $('result').classList.add('hidden');
  }

  let lastBTurn = null;
  function newBuraTurn(h) {
    const key = `${h.seedHash}:${h.turnId}:${h.deckCount}:${h.trick ? 1 : 0}`;
    const fresh = key !== lastBTurn;
    lastBTurn = key;
    return fresh;
  }

  let lastBResultKey = null;
  function renderBuraResult(r, h) {
    const key = 'b' + r.seed;
    if (key === lastBResultKey && !$('result').classList.contains('hidden')) return;
    const first = key !== lastBResultKey;
    lastBResultKey = key;
    const me = state.table.meId;
    const mine = r.rows.find((x) => x.id === me);
    const combo = r.type === 'combo' ? `«${r.combo}»! ` : '';
    let title;
    if (r.type === 'draw') title = 'Нічия, ставки повернуто';
    else if (!mine) title = `${combo}Виграє ${esc(nameOf(r.winnerId))}`;
    else if (mine.delta > 0) title = `${combo}Ви виграли ${fmt(mine.delta)}!`;
    else title = `${combo}Ви програли ${fmt(-mine.delta)}`;
    $('resultTitle').innerHTML = title;
    $('resultHands').innerHTML = [...r.rows].sort((a, b) => b.pts - a.pts).map((x) => `
      <div class="rhand ${x.delta > 0 ? 'win' : ''}">
        <div class="who">${esc(nameOf(x.id))}<small>${x.pts} оч. · ${x.tricks} вз.</small></div>
        <div class="cards">${x.cards.map((c) => cardHTML(c)).join('')}</div>
        <div class="pts"><span class="d ${x.delta > 0 ? 'plus' : x.delta < 0 ? 'minus' : ''}">${signed(x.delta)}</span></div>
      </div>`).join('');
    $('sheetJoin').classList.add('hidden');
    $('fairHash').textContent = h?.seedHash || '—';
    $('fairSeed').textContent = r.seed || '—';
    $('result').classList.remove('hidden');
    if (first) {
      haptic(mine && mine.delta > 0 ? 'success' : mine && mine.delta < 0 ? 'error' : 'warning');
      if (mine && mine.delta > 0) setTimeout(() => window.PiramidaSfx?.play('win'), 450);
      else if (mine && mine.delta < 0) setTimeout(() => window.PiramidaSfx?.play('lose'), 450);
    }
  }

  const dVal = (c, trump) => ['6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'].indexOf(c.slice(0, -1)) + (c.slice(-1) === trump ? 20 : 0);

  let lastDTurn = null;
  function newDurakTurn(h) {
    const key = h.seedHash + ':' + h.turnId + ':' + h.table.length + ':' + h.phase;
    const fresh = key !== lastDTurn;
    lastDTurn = key;
    return fresh;
  }

  function dUpdateSel() {
    document.querySelectorAll('#meCards .card').forEach((el) => el.classList.toggle('sel', state.dsel.includes(el.dataset.c)));
  }

  $('meCards').addEventListener('click', (e) => {
    const t = state.table;
    const el = e.target.closest('.card[data-c]');
    if (!el || (t?.game !== 'durak' && t?.game !== 'bura') || !t.hand?.legal || Date.now() - dragEnd < 400) return;
    const c = el.dataset.c;
    const role = t.hand.legal.role;
    tap();
    if (t.game === 'bura') {
      const lg = t.hand.legal;
      const suit = (x) => x.slice(-1);
      if (state.dsel.includes(c)) state.dsel = state.dsel.filter((x) => x !== c);
      else if (lg.role === 'lead') {
        // a lead is one suit, up to three cards: a card of another suit starts a new selection
        state.dsel = state.dsel.length && suit(state.dsel[0]) !== suit(c) ? [c] : [...state.dsel, c].slice(-lg.max);
      } else state.dsel = [...state.dsel, c].slice(-lg.need);
      return dUpdateSel();
    }
    if (role === 'defend') state.dsel = state.dsel[0] === c ? [] : [c];
    else state.dsel = state.dsel.includes(c) ? state.dsel.filter((x) => x !== c) : [...state.dsel, c];
    dUpdateSel();
  });

  // Drag a card from the hand onto the table: attack / throw in, or beat the attacking card
  // (the nearest unbeaten one). In «перевідний» dropping away from the cards transfers.
  let drag = null;
  let dragEnd = 0;
  const feltBox = () => $('felt').getBoundingClientRect();
  const inBox = (r, x, y, pad = 0) => x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad;

  function dragMove(x, y) {
    drag.ghost.style.left = x + 'px';
    drag.ghost.style.top = y + 'px';
    $('felt').classList.toggle('drop-over', inBox(feltBox(), x, y, 10));
  }

  function dropCard(c, x, y) {
    const t = state.table;
    const lg = t?.hand?.legal;
    if (!lg) return;
    if (lg.role === 'defend') {
      const pairs = [...document.querySelectorAll('#dTable .d-pair.und')];
      if (!pairs.length) return toast('Немає чого бити');
      let best = null;
      for (const el of pairs) {
        const r = el.getBoundingClientRect();
        const d = Math.hypot(r.left + r.width / 2 - x, r.top + r.height / 2 - y);
        if (!best || d < best.d) best = { el, d };
      }
      if (t.mode === 'perevodnoy' && lg.canTransfer && best.d > 60) {
        send({ t: 'act', type: 'transfer', card: c });
      } else {
        send({ t: 'act', type: 'defend', card: c, target: best.el.dataset.a });
      }
    } else {
      send({ t: 'act', type: 'attack', cards: state.dsel.includes(c) ? [...state.dsel] : [c] });
    }
    state.dsel = [];
    dUpdateSel();
  }

  $('meCards').addEventListener('pointerdown', (e) => {
    const el = e.target.closest('.card[data-c]');
    const t = state.table;
    if (!el || t?.game !== 'durak' || !t.hand?.legal || (e.pointerType === 'mouse' && e.button !== 0)) return;
    drag = { c: el.dataset.c, el, id: e.pointerId, x0: e.clientX, y0: e.clientY, ghost: null };
  });
  window.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    if (!drag.ghost) {
      if (Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 10) return;
      const g = drag.el.cloneNode(true);
      g.classList.remove('sel');
      g.classList.add('drag-ghost');
      g.style.setProperty('--card-w', drag.el.offsetWidth + 'px');
      document.body.appendChild(g);
      drag.ghost = g;
      drag.el.classList.add('dragging');
      $('felt').classList.add('drop-ready');
      tap();
    }
    e.preventDefault();
    dragMove(e.clientX, e.clientY);
  }, { passive: false });
  const dragStop = (e, drop) => {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    if (!d.ghost) return; // it was a plain tap: the click handler takes over
    d.ghost.remove();
    d.el.classList.remove('dragging');
    $('felt').classList.remove('drop-ready', 'drop-over');
    dragEnd = Date.now();
    if (drop && inBox(feltBox(), e.clientX, e.clientY, 10)) dropCard(d.c, e.clientX, e.clientY);
  };
  window.addEventListener('pointerup', (e) => dragStop(e, true));
  window.addEventListener('pointercancel', (e) => dragStop(e, false));

  $('dTable').addEventListener('click', (e) => {
    const t = state.table;
    const el = e.target.closest('.d-pair.und');
    if (!el || t?.game !== 'durak' || t.hand?.legal?.role !== 'defend') return;
    if (state.dsel.length !== 1) return toast('Спочатку оберіть карту з руки');
    tap();
    send({ t: 'act', type: 'defend', card: state.dsel[0], target: el.dataset.a });
    state.dsel = [];
  });

  $('dAttack').addEventListener('click', () => {
    if (!state.dsel.length) return toast('Оберіть карти, якими ходите');
    const bl = state.table?.game === 'bura' ? state.table.hand?.legal : null;
    if (bl) {
      if (bl.role === 'respond' && state.dsel.length !== bl.need) return toast(`Потрібно ${bl.need} ${bl.need === 1 ? 'карту' : 'карти'}`);
      tap();
      send({ t: 'act', type: bl.role, cards: state.dsel });
      state.dsel = [];
      return;
    }
    tap();
    send({ t: 'act', type: 'attack', cards: state.dsel });
    state.dsel = [];
  });
  $('dDone').addEventListener('click', () => { tap(); send({ t: 'act', type: 'done' }); });
  $('dTake').addEventListener('click', () => { tap(); send({ t: 'act', type: 'take' }); state.dsel = []; });
  $('dTransfer').addEventListener('click', () => {
    if (state.dsel.length !== 1) return toast('Оберіть одну карту того ж номіналу');
    tap();
    send({ t: 'act', type: 'transfer', card: state.dsel[0] });
    state.dsel = [];
  });

  let lastDResultKey = null;
  function renderDurakResult(r, h) {
    const key = 'd' + r.seed;
    if (key === lastDResultKey && !$('result').classList.contains('hidden')) return;
    const first = key !== lastDResultKey;
    lastDResultKey = key;
    const me = state.table.meId;
    const mine = r.rows.find((x) => x.id === me);
    let title;
    if (!mine) title = r.type === 'draw' ? 'Нічия' : `Дурак: ${esc(nameOf(r.durakId))}`;
    else if (r.type === 'draw') title = 'Нічия, ставки повернуто';
    else if (mine.id === r.durakId) title = `Ви дурак: ${signed(mine.delta)}`;
    else title = `Ви виграли ${fmt(mine.delta)}!`;
    $('resultTitle').innerHTML = title;
    $('resultHands').innerHTML = [...r.rows].sort((a, b) => (a.place || 99) - (b.place || 99)).map((x) => `
      <div class="rhand ${x.delta > 0 ? 'win' : ''}">
        <div class="who">${esc(nameOf(x.id))}<small>${x.id === r.durakId ? 'дурак' : x.place ? `вийшов ${x.place}-м` : ''}</small></div>
        <div class="cards">${x.cards.map((c) => cardHTML(c)).join('')}</div>
        <div class="pts"><span class="d ${x.delta > 0 ? 'plus' : x.delta < 0 ? 'minus' : ''}">${signed(x.delta)}</span></div>
      </div>`).join('');
    $('sheetJoin').classList.add('hidden');
    $('fairHash').textContent = h?.seedHash || '—';
    $('fairSeed').textContent = r.seed || '—';
    $('result').classList.remove('hidden');
    if (first) {
      haptic(mine && mine.delta > 0 ? 'success' : mine && mine.delta < 0 ? 'error' : 'warning');
      if (mine && mine.delta > 0) setTimeout(() => window.PiramidaSfx?.play('win'), 450);
      else if (mine && mine.delta < 0) setTimeout(() => window.PiramidaSfx?.play('lose'), 450);
    }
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
    else if (r.payouts && r.payouts.length > 1) {
      title = 'Банк поділено: ' + r.payouts.map((x) => `${esc(nameOf(x.id))} +${fmt(x.amount)}`).join(', ');
    } else if (r.winnerId === me) title = `Ви виграли ${fmt(r.pot)}!`;
    else title = `${esc(nameOf(r.winnerId))} виграє ${fmt(r.pot)}`;
    $('resultTitle').innerHTML = title;
    const hands = (r.reveal || []).slice().sort((a, b) => b.points - a.points);
    $('resultHands').innerHTML = hands.length
      ? hands.map((x) => `
        <div class="rhand ${x.id === r.winnerId ? 'win' : ''}">
          <div class="who">${esc(nameOf(x.id))}${x.blind ? ' <span class="small muted">(в темну)</span>' : ''}</div>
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
    const total = t.game === 'ochko' && t.hand?.phase === 'betting' ? t.betMs : t.turnMs;
    const frac = playing ? Math.min(1, rem / total) : 0;
    const myTurn = playing && (t.game === 'ochko' || t.game === 'durak' ? !!t.hand.legal : t.hand.turnId === t.meId);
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
  $('revealBtn').addEventListener('click', () => { tap(); send({ t: 'act', type: 'reveal' }); });

  // announce the outcome of a mid-hand «вскриття»
  let lastRevealKey = null;
  function announceReveal(h) {
    const r = h.lastReveal;
    if (!r) return;
    const key = h.seedHash + ':' + r.seq;
    if (key === lastRevealKey) return;
    lastRevealKey = key;
    const me = state.table.meId;
    const by = nameOf(r.byId), target = nameOf(r.targetId);
    if (r.loserId === me) { toast('Ви вибуваєте: карти слабші'); haptic('error'); }
    else if (r.byId === me || r.targetId === me) { toast(`Ви сильніші — ${r.loserId === r.byId ? by : target} вибуває`); haptic('success'); }
    else toast(`${by} вскривається з ${target} — ${nameOf(r.loserId)} вибуває`);
  }
  $('raiseBtn').addEventListener('click', () => { tap(); openRaise(); });
  $('raiseCancel').addEventListener('click', closeRaise);
  $('raiseConfirm').addEventListener('click', () => {
    tap();
    send({ t: 'act', type: 'raise', to: Number($('raiseRange').value) });
    closeRaise();
  });
  function updateRaiseVal() {
    const to = Number($('raiseRange').value);
    $('raiseVal').textContent = fmt(to);
    const t = state.table;
    const me = t?.hand?.players.find((p) => p.id === t.meId);
    if (!me) return;
    const cost = me.blind ? Math.ceil(to / 2) : to;
    $('raiseCost').textContent = `Вам це коштує ${fmt(cost)}${me.blind ? ' (в темну — вдвічі дешевше)' : ''}`;
  }
  $('raiseRange').addEventListener('input', updateRaiseVal);
  document.querySelector('.raise-quick').addEventListener('click', (e) => {
    const q = e.target.dataset.q;
    const legal = state.table?.hand?.legal;
    if (!q || !legal) return;
    const r = $('raiseRange');
    const step = Number(r.step);
    const v = q === 'min' ? legal.raiseMin : q === 'max' ? legal.raiseMax
      : Math.round((legal.raiseMin + (legal.raiseMax - legal.raiseMin) / 2) / step) * step;
    r.value = Math.max(legal.raiseMin, Math.min(legal.raiseMax, v));
    updateRaiseVal();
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
    updateRaiseVal();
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
    if (state.screen === 'solo') return window.PiramidaSolo?.leave();
    const h = state.table?.hand;
    const ochko = state.table?.game === 'ochko';
    const durak = state.table?.game === 'durak' || state.table?.game === 'bura';
    const bj = state.table?.game === 'blackjack';
    const pk = state.table?.game === 'poker';
    const inHand = pk
      ? h && state.table.phase === 'playing' && h.players.some((p) => p.id === state.table.meId && p.status !== 'folded')
      : bj
      ? h && state.table.phase === 'playing' && h.players.some((p) => p.id === state.table.meId && ['bet', 'playing', 'stand', 'blackjack'].includes(p.status))
      : durak
      ? h && state.table.phase === 'playing' && !h.result && h.players.some((p) => p.id === state.table.meId && !p.out)
      : ochko
      ? h && state.table.phase === 'playing' && h.players.some((p) => p.id === state.table.meId && ['bet', 'playing', 'natural', 'stand', 'banker'].includes(p.status))
      : h && state.table.phase === 'playing' && h.players.some((p) => p.id === state.table.meId && !p.folded);
    const go = () => send({ t: 'leave' });
    if (!inHand) return go();
    const text = pk ? 'Ви зараз у роздачі: карти будуть скинуті, а внесені фішки залишаться в банку. Вийти?' : durak ? 'Ви зараз у грі, ваше анте залишиться в банку, а за вас дограє бот. Вийти?' : ochko || bj ? 'Ви зараз у роздачі, ваша ставка залишиться в грі. Вийти?' : 'Ви зараз у роздачі. Вийти й спасувати?';
    try {
      if (tg?.showConfirm) return tg.showConfirm(text, (ok) => ok && go());
    } catch { /* old Telegram clients don't support popups */ }
    if (confirm(text)) go();
  }


  // ---------- table chat ----------
  const QUICK = ['Привіт 👋', 'Хід уже 😄', 'Гарна гра!', 'Ох…', 'Удачі 🍀', 'Дякую', '👍', '🔥', '😂', '😮'];
  const BUBBLE_MS = 5000;
  state.chat = [];
  state.chatUnread = 0;
  state.bubbles = new Map(); // userId → { text, until, fresh }
  const loadSet = (k) => { try { return new Set(JSON.parse(localStorage.getItem(k) || '[]')); } catch { return new Set(); } };
  state.muted = loadSet('piramida_muted');
  state.chatOff = (() => { try { return localStorage.getItem('piramida_chat_off') === '1'; } catch { return false; } })();
  const saveMuted = () => { try { localStorage.setItem('piramida_muted', JSON.stringify([...state.muted])); } catch { /* ignore */ } };
  const chatOpen = () => !$('chatSheet').classList.contains('hidden');

  function openChat() {
    $('chatSheet').classList.remove('hidden');
    state.chatUnread = 0;
    renderChat();
    if (!state.chatOff && !('ontouchstart' in window)) $('chatInput').focus();
  }
  function closeChat() { $('chatSheet').classList.add('hidden'); }

  function onChatMessage(m) {
    if (!m) return;
    state.chat.push(m);
    if (state.chat.length > 50) state.chat.shift();
    const mine = m.from === state.table?.meId;
    if (!state.chatOff && !state.muted.has(m.from)) {
      state.bubbles.set(m.from, { text: m.text, until: Date.now() + BUBBLE_MS, fresh: true });
      applyBubbles();
      if (!mine && !chatOpen()) state.chatUnread++;
      if (!mine) tap();
    }
    renderChat();
  }

  function applyBubbles() {
    document.querySelectorAll('.chat-bubble').forEach((el) => el.remove());
    const t = state.table;
    if (!t || state.chatOff) return;
    const now = Date.now();
    for (const [id, b] of state.bubbles) {
      if (b.until <= now) { state.bubbles.delete(id); continue; }
      const host = id === t.meId ? $('me') : document.querySelector(`#felt .seat[data-id="${CSS.escape(id)}"]`);
      if (!host) continue;
      const el = document.createElement('div');
      el.className = `chat-bubble ${b.fresh ? 'pop' : ''}`;
      el.textContent = b.text;
      host.appendChild(el);
      b.fresh = false;
      if (!b.timer) b.timer = setTimeout(() => { state.bubbles.delete(id); applyBubbles(); }, b.until - now);
    }
  }

  function renderChat() {
    const badge = $('chatBadge');
    badge.textContent = state.chatUnread > 9 ? '9+' : state.chatUnread;
    badge.classList.toggle('hidden', !state.chatUnread || state.chatOff);
    $('chatToggle').textContent = state.chatOff ? 'Увімкнути чат' : 'Вимкнути чат';
    $('chatSheet').querySelector('.chat-sheet').classList.toggle('off', state.chatOff);
    $('chatInput').disabled = state.chatOff;
    if (!chatOpen()) return;
    const me = state.table?.meId;
    const list = $('chatList');
    const stick = list.scrollTop + list.clientHeight >= list.scrollHeight - 30;
    if (state.chatOff) list.innerHTML = '<div class="empty">Чат вимкнено. Повідомлень не видно, а ви нічого не надсилаєте. Увімкнути його можна в профілі.</div>';
    else if (!state.chat.length) list.innerHTML = '<div class="empty">Поки тихо. Напишіть першим.</div>';
    else {
      list.innerHTML = state.chat.map((m) => {
        if (m.from !== me && state.muted.has(m.from)) {
          return `<div class="cm muted">🔇 ${esc(m.name)} заглушено · <button data-unmute="${esc(m.from)}">увімкнути</button></div>`;
        }
        return `<div class="cm ${m.from === me ? 'mine' : ''}">${smallAva(avatarUrl(m.from, m.name), m.name)}${m.from === me ? `<span class="who">${esc(m.name)}:</span>` : `<button class="who" data-mute="${esc(m.from)}" title="Заглушити">${esc(m.name)}:</button>`}${esc(m.text)}</div>`;
      }).join('');
    }
    if (stick) list.scrollTop = list.scrollHeight;
  }

  function sendChat(text) {
    text = String(text || '').trim();
    if (!text || state.chatOff) return;
    send({ t: 'chat', text });
  }

  $('chatQuick').innerHTML = QUICK.map((q) => `<button type="button" data-q="${esc(q)}">${esc(q)}</button>`).join('');
  $('chatQuick').addEventListener('click', (e) => { const q = e.target.closest('[data-q]')?.dataset.q; if (q) { tap(); sendChat(q); } });
  $('chatForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = $('chatInput').value;
    if (!v.trim()) return;
    tap();
    sendChat(v);
    $('chatInput').value = '';
  });
  $('chatList').addEventListener('click', (e) => {
    const mute = e.target.closest('[data-mute]')?.dataset.mute;
    const unmute = e.target.closest('[data-unmute]')?.dataset.unmute;
    if (mute) {
      state.muted.add(mute);
      toast(`${nameOf(mute)} заглушено лише для вас`);
      state.bubbles.delete(mute);
    } else if (unmute) state.muted.delete(unmute);
    else return;
    saveMuted();
    applyBubbles();
    renderChat();
  });
  $('chatBtn').addEventListener('click', () => { tap(); openChat(); });
  $('chatClose').addEventListener('click', closeChat);
  $('chatSheet').addEventListener('click', (e) => { if (e.target === $('chatSheet')) closeChat(); });
  // sound settings (profile) and interface clicks
  function renderSfx() {
    const S = window.PiramidaSfx; if (!S) return;
    $('sfxToggle').textContent = S.on ? 'Вимкнути звук' : 'Увімкнути звук';
    $('sfxVolRow').classList.toggle('off', !S.on);
    $('sfxVol').value = Math.round(S.vol * 100);
  }
  $('sfxToggle').addEventListener('click', () => { window.PiramidaSfx.setOn(!window.PiramidaSfx.on); renderSfx(); });
  $('sfxVol').addEventListener('input', (e) => window.PiramidaSfx.setVol(e.target.value / 100));
  $('sfxVol').addEventListener('change', () => window.PiramidaSfx.play('chip'));
  renderSfx();

  // responsible gaming: limits, usage and pauses (the server enforces them; this is just the form)
  // currency mode: demo chips or ⭐ (test, admins only for now); every table, solo game and balance follows it
  function renderMode(m) {
    state.mode = m.mode || 'demo';
    const st = state.mode === 'stars';
    document.body.classList.toggle('mode-stars', st);
    document.querySelectorAll('.js-bal-label').forEach((el) => { el.textContent = st ? 'Баланс ⭐ (тест)' : 'Демо-баланс'; });
    $('modeSeg').classList.toggle('hidden', !m.starsOk);
    $('depRow').classList.toggle('hidden', !m.starsOk);
    if (m.starsOk) {
      $('segDemo').textContent = fmt(m.demo);
      $('segStars').textContent = fmt(m.stars);
      document.querySelectorAll('#modeSeg [data-mode]').forEach((b) => {
        const on = b.dataset.mode === state.mode;
        b.classList.toggle('on', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
      });
    }
  }
  document.querySelectorAll('[data-dep]').forEach((b) => b.addEventListener('click', () => { tap(); send({ t: 'deposit', amount: Number(b.dataset.dep) }); }));
  $('tonBtn').addEventListener('click', () => { tap(); send({ t: 'tonInfo' }); });
  const copyText = (txt, ok) => { (navigator.clipboard?.writeText(txt) || Promise.reject()).then(() => toast(ok), () => toast(txt)); };
  function renderTon(m) {
    const box = $('tonBox');
    const rate = `${m.starsPerTon ? `1 TON ≈ ${fmt(m.starsPerTon)} ⭐ за курсом біржі` : 'Курс TON визначається в момент зарахування'}; 1 USDT = ${fmt(m.starsPerUsdt)} ⭐`;
    const link = `https://app.tonkeeper.com/transfer/${encodeURIComponent(m.address)}?text=${encodeURIComponent(m.comment)}`;
    const linkUsdt = `${link}&jetton=${encodeURIComponent(m.usdtMaster)}`;
    box.innerHTML = `<div><b>Поповнення TON або USDT (мережа TON)</b>
      <div class="muted xs">${rate}. Мінімум ${m.minTon} TON або ${m.minUsdt} USDT. Інші мережі й токени не приймаються. Коментар обов'язковий — без нього ⭐ не зарахуються. Зазвичай до хвилини.</div>
      <div class="ton-line"><span class="muted xs">Адреса</span><code>${esc(m.address)}</code><button class="btn sm ghost" data-copy="${esc(m.address)}">Копіювати</button></div>
      <div class="ton-line"><span class="muted xs">Коментар</span><code>${esc(m.comment)}</code><button class="btn sm ghost" data-copy="${esc(m.comment)}">Копіювати</button></div>
      <div class="dep-btns"><a class="btn sm gold" href="${esc(link)}" target="_blank" rel="noopener">Гаманець: TON</a><a class="btn sm gold" href="${esc(linkUsdt)}" target="_blank" rel="noopener">Гаманець: USDT</a></div></div>`;
    box.classList.remove('hidden');
  }
  $('tonBox').addEventListener('click', (e) => { const b = e.target.closest('[data-copy]'); if (b) { tap(); copyText(b.dataset.copy, 'Скопійовано'); } });
  $('modeSeg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-mode]');
    if (!b || b.dataset.mode === state.mode) return;
    tap();
    send({ t: 'mode', mode: b.dataset.mode });
  });

  function renderRgBrief(b) {
    const el = $('rgBanner');
    if (!el) return;
    el.classList.toggle('hidden', !(b && (b.pause || b.limited)));
    if (b && b.pause) el.textContent = `Пауза до ${b.pause}. Ставки й нові ігри недоступні`;
    else if (b && b.limited) el.textContent = 'Денний ліміт вичерпано. Ставки відкриються завтра';
  }
  function renderRg() {
    const r = state.rgFull; if (!r) return;
    const bar = (id, used, lim) => { $(id).style.width = lim ? `${Math.min(100, Math.round((used / lim) * 100))}%` : '0%'; $(id).parentElement.classList.toggle('full', !!lim && used >= lim); };
    $('rgLossUse').textContent = r.loss ? `Сьогодні: ${fmt(r.usedLoss)} з ${fmt(r.loss)}` : `Сьогодні: ${fmt(r.usedLoss)} · без ліміту`;
    $('rgMinsUse').textContent = r.mins ? `Сьогодні: ${r.usedMins} з ${r.mins} хв` : `Сьогодні: ${r.usedMins} хв · без ліміту`;
    bar('rgLossBar', r.usedLoss, r.loss); bar('rgMinsBar', r.usedMins, r.mins);
    for (const [k, id] of [['loss', 'rgLoss'], ['mins', 'rgMins']]) {
      if (document.activeElement !== $(id)) $(id).value = r[k] || '';
      const p = r.pend && r.pend[k];
      const el = $(id + 'Pend');
      el.classList.toggle('hidden', !p);
      if (p) el.textContent = p.v == null ? `Ліміт буде знято: ${p.when}` : `Новий ліміт ${fmt(p.v)} почне діяти: ${p.when}`;
    }
    $('rgPause').classList.toggle('hidden', !r.pause);
    if (r.pause) $('rgPause').textContent = `Пауза до ${r.pauseText}`;
    renderRgBrief({ pause: r.pause ? r.pauseText : '', limited: !r.pause && ((r.loss && r.usedLoss >= r.loss) || (r.mins && r.usedMins >= r.mins)) });
  }
  for (const [k, id] of [['loss', 'rgLoss'], ['mins', 'rgMins']]) {
    $(id + 'Save').addEventListener('click', () => {
      const v = Math.floor(Number($(id).value));
      if (!(v >= 1)) return toast('Введіть число більше нуля');
      send({ t: 'rg', op: 'set', [k]: v });
    });
    $(id + 'Off').addEventListener('click', () => send({ t: 'rg', op: 'set', [k]: null }));
  }
  document.querySelectorAll('[data-rgp]').forEach((b) => b.addEventListener('click', () => {
    if (!b.dataset.armed) {
      const old = b.textContent; b.dataset.armed = '1'; b.textContent = 'Точно?'; b.classList.add('armed');
      setTimeout(() => { delete b.dataset.armed; b.textContent = old; b.classList.remove('armed'); }, 4000);
      return;
    }
    send({ t: 'rg', op: 'pause', days: Number(b.dataset.rgp) });
    toast('Паузу ввімкнено');
  }));
  document.addEventListener('pointerdown', (e) => {
    const el = e.target.closest && e.target.closest('button, .tab, .tile, .banner, .btn');
    if (!el || el.disabled || el.id === 'sfxVol') return;
    window.PiramidaSfx?.play(el.closest('#tabbar') ? 'tab' : 'click');
  }, { passive: true });

  $('chatToggle').addEventListener('click', () => {
    state.chatOff = !state.chatOff;
    try { localStorage.setItem('piramida_chat_off', state.chatOff ? '1' : '0'); } catch { /* ignore */ }
    state.bubbles.clear();
    state.chatUnread = 0;
    applyBubbles();
    renderChat();
  });

  // ---------- blind play ----------
  $('lookBtn').addEventListener('click', () => { tap(); state.justLooked = true; send({ t: 'look' }); });

  // ---------- svara buy-in ----------
  function updateSvaraJoin(t) {
    const sv = t.svaraNext;
    const show = t.phase === 'result' && sv;
    const names = sv ? sv.ids.map((id) => esc(nameOf(id)) + (sv.origIds.includes(id) ? '' : ' (підсів)')).join(', ') : '';
    const canJoin = show && sv.canJoin;
    const text = canJoin
      ? `Свара на ${fmt(sv.pot)}. Можна увійти за пів банку: <b>${fmt(sv.joinCost)}</b>. Грають: ${names}`
      : show ? `Грають у сварі: ${names}` : '';
    for (const [box, txt, btn] of [['svaraJoin', 'svaraJoinText', 'svaraJoinBtn'], ['sheetJoin', 'sheetJoinText', 'sheetJoinBtn']]) {
      $(box).classList.toggle('hidden', !show);
      $(txt).innerHTML = text;
      $(btn).classList.toggle('hidden', !canJoin);
      $(btn).textContent = canJoin ? `Увійти в свару за ${fmt(sv.joinCost)}` : '';
    }
  }
  const joinSvara = () => { tap(); send({ t: 'joinSvara' }); };
  $('svaraJoinBtn').addEventListener('click', joinSvara);
  $('sheetJoinBtn').addEventListener('click', joinSvara);

  // ---------- private tables ----------
  let privAnte = 10;
  let privGame = state.game;
  $('privAnte').addEventListener('click', (e) => {
    const b = e.target.closest('[data-ante]');
    if (!b) return;
    privAnte = Number(b.dataset.ante);
    document.querySelectorAll('#privAnte .seg-btn').forEach((x) => x.classList.toggle('active', x === b));
  });
  $('privGame').addEventListener('click', (e) => {
    const b = e.target.closest('[data-game]');
    if (!b) return;
    privGame = b.dataset.game;
    document.querySelectorAll('#privGame .seg-btn').forEach((x) => x.classList.toggle('active', x === b));
    $('privMode').classList.toggle('hidden', privGame !== 'durak');
  });
  let privMode = 'podkidnoy';
  $('privMode').addEventListener('click', (e) => {
    const b = e.target.closest('[data-mode]');
    if (!b) return;
    privMode = b.dataset.mode;
    document.querySelectorAll('#privMode .seg-btn').forEach((x) => x.classList.toggle('active', x === b));
  });
  $('createPrivBtn').addEventListener('click', () => { tap(); send({ t: 'createPrivate', ante: privAnte, game: privGame, mode: privMode }); });
  const joinByCode = () => {
    const code = $('codeInput').value.trim();
    if (!code) return toast('Введіть код столу');
    tap();
    send({ t: 'joinCode', code });
  };
  $('joinCodeBtn').addEventListener('click', joinByCode);
  $('codeInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') joinByCode(); });

  $('inviteBtn').addEventListener('click', async () => {
    const t = state.table;
    if (!t?.private) return;
    tap();
    const link = t.inviteLink || `${location.origin}/?table=${t.code}`;
    const text = `Сідай за мій стіл у «Піраміді» — граємо в ${t.game === 'ochko' ? '21' : t.game === 'durak' ? 'дурака' : t.game === 'bura' ? 'буру' : 'сєку'}! Код: ${t.code}`;
    if (tg?.openTelegramLink && t.inviteLink) {
      tg.openTelegramLink(`https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(text)}`);
      return;
    }
    try {
      if (navigator.share) await navigator.share({ title: 'Піраміда', text, url: link });
      else { await navigator.clipboard.writeText(link); toast('Посилання скопійовано'); }
    } catch { /* user cancelled */ }
  });

  // helpers for solo.js (Plinko, Ракета, Вгору/Вниз)
  window.PiramidaApp = { $, send, toast, tap, haptic, setBalance, fmt, esc, show, state, tg, smallAva };

  connect();
})();
