'use strict';
// Home extras (banners, LIVE strip), «Завдання», «Друзі» and the daily case. Everything is computed by the server; this file draws it.
(() => {
  const A = window.PiramidaApp;
  const { $, send, toast, tap, haptic, fmt, esc, show, state, tg, smallAva } = A;

  const M = { quests: null, friends: null, kase: null, rt: 'info', spinning: false, last: null, timer: null };

  const CATS = [
    ['daily', 'Щоденні', 'dayMs'],
    ['weekly', 'Тижневі', 'weekMs'],
    ['game', 'Ігрові · тиждень', 'weekMs'],
    ['perm', 'Постійні', null],
    ['friends', 'Друзі', null],
  ];
  const CAT_ICON = {
    daily: '<path d="M12 4v8l5 3" /><circle cx="12" cy="12" r="8.5"/>',
    weekly: '<rect x="4" y="5.5" width="16" height="14" rx="2.5"/><path d="M4 10h16M8 3.5v4M16 3.5v4"/>',
    game: '<path d="M7 9h10a4 4 0 0 1 4 4v1.5a2.5 2.5 0 0 1-4.3 1.7L15 14.5H9l-1.7 1.7A2.5 2.5 0 0 1 3 14.5V13a4 4 0 0 1 4-4z"/><path d="M8 11.5v2M7 12.5h2"/>',
    perm: '<path d="M12 3.5l2.5 5.3 5.8.8-4.2 4.1 1 5.8L12 16.8 6.9 19.5l1-5.8L3.7 9.6l5.8-.8z"/>',
    friends: '<circle cx="9" cy="8.5" r="3.5"/><path d="M2.8 19.5c.6-3.4 3-5 6.2-5s5.6 1.6 6.2 5z"/><path d="M15.5 5.3a3.4 3.4 0 0 1 0 6.4M17.5 14.9c2.2.5 3.4 2 3.7 4.6"/>',
  };
  const icon = (cat) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${CAT_ICON[cat]}</svg>`;

  const pad = (n) => String(n).padStart(2, '0');
  function clock(ms) {
    const s = Math.max(0, Math.ceil(ms / 1000));
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    if (d > 0) return `${d} дн. ${h} год`;
    return `${pad(h)}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
  }

  // ---------- home ----------
  function renderHome(meta) {
    if (!meta) return;
    const tag = $('bnCaseTag');
    tag.classList.toggle('hidden', !meta.caseReady);
    const qt = $('bnQuestTag');
    qt.classList.toggle('hidden', !meta.ready);
    qt.textContent = meta.ready ? `${meta.ready} готово` : '';
    $('questDot').classList.toggle('hidden', !meta.ready);
    const live = meta.live || [];
    $('liveWrap').classList.toggle('hidden', !live.length);
    $('liveStrip').innerHTML = live.map((w) => `
      <div class="live-item"><span class="li-name">${smallAva(w.ava, w.name)}${esc(w.name)}</span><span class="li-win">+${fmt(w.win)}</span><span class="li-game">${esc(w.game)}</span></div>`).join('');
  }

  document.addEventListener('click', (e) => {
    const go = e.target.closest('[data-go]')?.dataset.go;
    if (!go) return;
    tap();
    if (go === 'case') openCase();
    else if (go === 'quests' || go === 'friends') {
      state.tab = go;
      send({ t: go });
      show(go);
      window.scrollTo(0, 0);
    }
  });

  // ---------- tasks ----------
  function renderQuests() {
    const q = M.quests;
    if (!q) return;
    const html = CATS.map(([cat, title, timerKey]) => {
      const items = q.items.filter((i) => i.cat === cat);
      if (!items.length) return '';
      const timer = timerKey ? `<span class="q-timer" data-ms="${q[timerKey]}" data-at="${Date.now()}">${clock(q[timerKey])}</span>` : '';
      const ready = items.filter((i) => i.state === 'ready').length;
      return `<div class="q-head"><h2 class="h-section">${title} <span class="q-count">${ready ? `${ready}/` : ''}${items.length}</span></h2>${timer}</div>
        <div class="q-card">${items.map(questRow).join('')}</div>`;
    }).join('');
    $('questList').innerHTML = html;
  }

  function questRow(i) {
    const pct = Math.round((i.prog / i.goal) * 100);
    const btn = i.state === 'ready' ? `<button class="btn gold sm" data-claim="${i.id}">Забрати</button>`
      : i.state === 'done' ? '<button class="btn sm ghost" disabled>Виконано</button>'
      : `<button class="btn sm ${i.cat === 'friends' ? 'teal' : 'ghost'}" data-do="${i.id}">${i.cat === 'friends' ? 'Запросити' : 'Почати'}</button>`;
    const prog = i.goal > 1 ? `<div class="q-bar"><i style="width:${pct}%"></i></div><span class="q-num">${fmt(i.prog)}/${fmt(i.goal)}</span>` : '';
    return `<div class="q-row ${i.state}">
      <div class="q-ico ${i.cat}">${icon(i.cat)}</div>
      <div class="q-main">
        <div class="q-title">${esc(i.title)}</div>
        <div class="q-desc">${esc(i.desc || '')}</div>
        <div class="q-line"><span class="q-reward"><span class="chip"></span>${fmt(i.reward)}</span>${prog}</div>
      </div>${btn}</div>`;
  }

  $('questList').addEventListener('click', (e) => {
    const claim = e.target.closest('[data-claim]')?.dataset.claim;
    if (claim) { tap(); send({ t: 'questClaim', id: claim }); return; }
    const id = e.target.closest('[data-do]')?.dataset.do;
    if (!id) return;
    tap();
    const item = M.quests?.items.find((i) => i.id === id);
    startQuest(item);
  });

  const SOLO_FOR = { g_slots: 'slots', g_rocket: 'rocket', g_trade: 'trade' };
  const TABLE_FOR = { g_poker: 'poker', g_bura: 'bura', g_durak: 'durak', g_bj: 'blackjack' };
  function startQuest(item) {
    if (!item) return;
    if (item.cat === 'friends') { state.tab = 'friends'; send({ t: 'friends' }); return show('friends'); }
    if (item.id === 'd_case') return openCase();
    state.tab = 'lobby';
    show('lobby');
    window.scrollTo(0, 0);
    const solo = SOLO_FOR[item.id];
    const table = TABLE_FOR[item.id];
    if (solo) document.querySelector(`[data-solo="${solo}"]`)?.click();
    else if (table) document.querySelector(`#gameTiles [data-game="${table}"]`)?.click();
  }

  setInterval(() => {
    document.querySelectorAll('.q-timer').forEach((el) => {
      el.textContent = clock(Number(el.dataset.ms) - (Date.now() - Number(el.dataset.at)));
    });
    const w = $('caseOpen');
    if (M.kase && !M.kase.available && state.screen === 'case') {
      const left = M.kase.waitMs - (Date.now() - M.kase.at);
      w.textContent = left > 0 ? `Доступний через ${clock(left)}` : 'Оновлюю…';
      if (left <= 0) { M.kase.at = Date.now() + 1e9; send({ t: 'case' }); }
    }
  }, 1000);

  // ---------- daily case ----------
  function openCase() {
    M.last = null;
    $('caseWin').classList.add('hidden');
    $('reelTrack').style.transition = 'none';
    $('reelTrack').style.transform = 'translateX(0)';
    send({ t: 'case' });
    show('case');
    window.scrollTo(0, 0);
  }
  $('caseBack').addEventListener('click', () => { tap(); show(state.tab); });

  const CASE_TIER = (a) => (a >= 3000 ? 'epic' : a >= 1000 ? 'rare' : a >= 300 ? 'good' : '');
  const caseCard = (it) => `<div class="rc ${CASE_TIER(it.amount)}"><span class="chip"></span><b>${fmt(it.amount)}</b></div>`;

  function renderCase() {
    const k = M.kase;
    if (!k) return;
    $('caseGrid').innerHTML = k.items.map((it) => `<div class="cg ${CASE_TIER(it.amount)}"><span class="cg-ch">Шанс <b>${it.chance}%</b></span>${caseCard(it)}</div>`).join('');
    $('caseHash').textContent = k.hash;
    if (!M.spinning) {
      const btn = $('caseOpen');
      btn.disabled = !k.available;
      btn.textContent = k.available ? 'Відкрити безкоштовно' : `Доступний через ${clock(k.waitMs)}`;
      if (!M.last) {
        $('caseSeedRow').classList.add('hidden');
        $('caseCheck').classList.add('hidden');
        $('caseCheckRes').textContent = '';
        fillReel(null);
      }
    }
  }

  // the strip: random items, the winning one lands under the marker
  const WIN_AT = 32;
  function fillReel(win) {
    const items = M.kase.items;
    const track = $('reelTrack');
    const total = 40;
    const cells = [];
    for (let i = 0; i < total; i++) cells.push(i === WIN_AT && win != null ? items[win] : items[Math.floor(Math.random() * items.length)]);
    track.innerHTML = cells.map(caseCard).join('');
    track.style.transition = 'none';
    track.style.transform = 'translateX(0)';
  }

  $('caseOpen').addEventListener('click', () => {
    if (M.spinning || !M.kase?.available) return;
    tap();
    M.spinning = true;
    $('caseOpen').disabled = true;
    $('caseWin').classList.add('hidden');
    send({ t: 'caseOpen' });
  });

  function spinTo(res) {
    fillReel(res.index);
    const track = $('reelTrack');
    const cell = track.children[WIN_AT];
    const box = $('reel').clientWidth;
    const target = cell.offsetLeft + cell.offsetWidth / 2 - box / 2 + (Math.random() - 0.5) * cell.offsetWidth * 0.3;
    void track.offsetWidth;
    track.style.transition = 'transform 4.2s cubic-bezier(.12,.7,.1,1)';
    track.style.transform = `translateX(${-target}px)`;
    let n = 0;
    const tick = setInterval(() => { if (++n < 24) haptic('light'); else clearInterval(tick); }, 150);
    setTimeout(() => {
      clearInterval(tick);
      M.spinning = false;
      M.last = res;
      M.kase = { ...M.kase, ...res.next, at: Date.now() };
      $('caseWin').innerHTML = `Ви отримали <b><span class="chip"></span>+${fmt(res.amount)}</b>`;
      $('caseWin').classList.remove('hidden');
      haptic('success');
      A.setBalance(res.balance);
      $('caseSeed').textContent = res.seed;
      $('caseSeedRow').classList.remove('hidden');
      $('caseCheck').classList.remove('hidden');
      $('caseHash').textContent = res.hash;
      const btn = $('caseOpen');
      btn.disabled = true;
      btn.textContent = `Доступний через ${clock(res.next.waitMs)}`;
      $('caseGrid').querySelectorAll('.cg').forEach((el, i) => el.classList.toggle('hit', i === res.index));
      send({ t: 'lobby' });
    }, 4400);
  }

  // sha256(seed) must equal the commitment; the roll is HMAC-SHA256(seed, "0") → first 4 bytes → modulo 10000 (rejection-sampled)
  async function verifyCase() {
    const r = M.last;
    if (!r) return;
    const enc = new TextEncoder();
    const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
    const h = hex(await crypto.subtle.digest('SHA-256', enc.encode(r.seed)));
    const key = await crypto.subtle.importKey('raw', enc.encode(r.seed), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const max = 10000;
    const limit = Math.floor(0x100000000 / max) * max;
    let roll = null;
    for (let c = 0; roll == null && c < 8; c++) {
      const b = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(String(c))));
      for (let o = 0; o + 4 <= b.length && roll == null; o += 4) {
        const x = ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
        if (x < limit) roll = x % max;
      }
    }
    const ok = h === r.hash && roll === r.roll;
    $('caseCheckRes').textContent = ok ? `✓ Хеш збігається, число ${roll} із ${max}. Результат чесний.` : '✗ Не збігається';
  }
  $('caseCheck').addEventListener('click', verifyCase);

  // ---------- friends ----------
  function refLink() {
    const f = M.friends;
    if (f?.link) return f.link;
    return `${location.origin}/?ref=r_${state.user?.id || ''}`;
  }

  function renderFriends() {
    const f = M.friends;
    if (!f) return;
    $('refBal').textContent = fmt(f.refBalance);
    $('refMin').textContent = `Мінімум для виведення — ${fmt(f.min)}`;
    $('refClaim').disabled = f.refBalance < f.min;
    document.querySelectorAll('#refTabs .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.rt === M.rt));
    const r = f.rules;
    if (M.rt === 'info') {
      $('refBody').innerHTML = `
        <h2 class="h-section">Відсотки</h2>
        <div class="q-card ref-rules">
          <div class="rr"><div class="rr-n">1</div><div><b>Друг</b><div class="muted small">Перша гра друга: <b>+${fmt(r.bonus)}</b></div><div class="muted small">Зі ставок друга: <b>${r.l1}%</b></div></div></div>
          <div class="rr"><div class="rr-n">2</div><div><b>Друг друга</b><div class="muted small">Зі ставок: <b>${r.l2}%</b></div></div></div>
        </div>
        <h2 class="h-section">Як це працює</h2>
        <div class="q-card ref-steps">
          <div class="rs"><i>1</i><div><b>Запросіть друга</b><p>Надішліть своє посилання. Рефералом стане новий гравець, який уперше відкриє гру за ним.</p></div></div>
          <div class="rs"><i>2</i><div><b>Отримуйте відсоток</b><p>Друг грає, а відсоток падає на ваш реферальний баланс. Фішки додає гра, у друга нічого не віднімається.</p></div></div>
          <div class="rs"><i>3</i><div><b>Другий рівень</b><p>Друзі ваших друзів теж приносять вам відсоток.</p></div></div>
          <div class="rs"><i>4</i><div><b>Забирайте</b><p>Від ${fmt(f.min)} фішок реферальний баланс можна перевести на основний кнопкою «Забрати».</p></div></div>
        </div>`;
    } else if (M.rt === 'list') {
      $('refBody').innerHTML = f.kids.length ? `<div class="q-card">${f.kids.map((k) => `
        <div class="q-row"><div class="q-ico friends ava-box">${k.ava ? `<img src="${esc(k.ava)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}${icon('friends')}</div>
          <div class="q-main"><div class="q-title">${esc(k.name)}</div><div class="q-desc">${k.q ? 'Грає' : 'Ще не зіграв першу роздачу'}</div></div>
          <div class="q-reward big"><span class="chip"></span>${fmt(k.earned)}</div></div>`).join('')}</div>`
        : '<div class="empty"><svg><use href="#i-mark"/></svg><div>Запросіть першого друга за посиланням</div></div>';
    } else {
      const s = f.stats;
      $('refBody').innerHTML = `<div class="stats-row ref-stats">
        <div class="stat"><div class="v">${fmt(s.invited)}</div><div class="k">Запрошено</div></div>
        <div class="stat"><div class="v">${fmt(s.active)}</div><div class="k">Грають</div></div>
        <div class="stat"><div class="v">${fmt(s.level2)}</div><div class="k">Другий рівень</div></div>
        <div class="stat"><div class="v">${fmt(s.total)}</div><div class="k">Зароблено всього</div></div>
        <div class="stat"><div class="v">${fmt(s.fromBets)}</div><div class="k">Зі ставок</div></div>
      </div>`;
    }
  }

  $('refTabs').addEventListener('click', (e) => {
    const rt = e.target.closest('[data-rt]')?.dataset.rt;
    if (!rt) return;
    tap();
    M.rt = rt;
    renderFriends();
  });
  $('refClaim').addEventListener('click', () => { tap(); send({ t: 'refClaim' }); });
  $('refCopy').addEventListener('click', async () => {
    tap();
    try { await navigator.clipboard.writeText(refLink()); toast('Посилання скопійовано'); }
    catch { window.prompt('Скопіюйте посилання', refLink()); }
  });
  $('refShare').addEventListener('click', () => {
    tap();
    const text = 'Заходь у Піраміду: карткові ігри й міні-ігри на ігрові фішки';
    const link = refLink();
    if (tg?.openTelegramLink) tg.openTelegramLink(`https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(text)}`);
    else if (navigator.share) navigator.share({ text, url: link }).catch(() => {});
    else navigator.clipboard?.writeText(link).then(() => toast('Посилання скопійовано'));
  });

  // ---------- messages ----------
  function onMessage(m) {
    switch (m.t) {
      case 'quests':
        M.quests = m;
        renderQuests();
        if (m.claimed) { toast(`+${fmt(m.claimed)} фішок`); haptic('success'); send({ t: 'lobby' }); }
        break;
      case 'friends':
        M.friends = m;
        renderFriends();
        if (m.claimed) { toast(`+${fmt(m.claimed)} фішок`); haptic('success'); }
        break;
      case 'case':
        if (M.spinning) break;
        M.kase = { ...m, at: Date.now() };
        renderCase();
        break;
      case 'caseResult':
        spinTo(m);
        break;
    }
  }

  window.PiramidaMeta = { onMessage, renderHome };
})();

// animated mini-game tiles (Piramida Motion: transparent canvas, pauses off-screen / in a background tab / with reduced motion)
(() => {
  if (!window.PiramidaMotion) return;
  document.querySelectorAll('canvas[data-motion]').forEach((cv) => {
    try { window.PiramidaMotion.mount(cv, cv.dataset.motion); } catch (e) { console.error('motion', e.message); }
  });
})();

// the dunes video: runs only when it is visible (not at a table, not in a background tab, not with reduced motion)
(() => {
  const v = document.getElementById('bgVideo');
  if (!v) return;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  function sync() {
    const want = !document.body.classList.contains('at-table') && !document.hidden && !reduce.matches;
    if (want) v.play().catch(() => {});          // Low Power Mode etc.: the poster stays
    else v.pause();
  }
  document.addEventListener('visibilitychange', sync);
  reduce.addEventListener?.('change', sync);
  window.PiramidaBg = { sync };
  sync();
})();
