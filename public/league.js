'use strict';
// «Ліга»: the weekly leaderboard, the 7-day streak bonus and the achievements. The server computes everything; this draws it.
(() => {
  const A = window.PiramidaApp;
  const { $, send, toast, tap, haptic, fmt, esc, show, state, smallAva } = A;

  const L = { data: null, tab: 'board', timer: null };

  // same order as ACH in server/league.js: the badge number on the wire is the 1-based index
  const IDS = ['first_win', 'hands_100', 'hands_1000', 'wins_50', 'run_5', 'big_5000', 'x10', 'explorer', 'rank_5', 'login_7', 'marathon', 'top10'];
  const GLYPH = {
    first_win: '<path d="M7 4h10v4a5 5 0 0 1-10 0zM7 6H4v1a3 3 0 0 0 3 3M17 6h3v1a3 3 0 0 1-3 3M12 13v4M8.5 20h7"/>',
    hands_100: '<rect x="5" y="4" width="10" height="14" rx="2"/><path d="M9 20h8a2 2 0 0 0 2-2V8"/>',
    hands_1000: '<path d="M12 3.5l2.4 5 5.4.7-4 3.8 1 5.4-4.8-2.6-4.8 2.6 1-5.4-4-3.8 5.4-.7z"/>',
    wins_50: '<path d="M4 17l2-9 4 4 2-6 2 6 4-4 2 9zM5 20h14"/>',
    run_5: '<path d="M12 3c1 3 4 4.5 4 8.5a4 4 0 0 1-8 0c0-1.5.6-2.6 1.5-3.5C10 10 11.5 9 12 3zM10 18a2.2 2.2 0 0 0 4 0"/>',
    big_5000: '<circle cx="12" cy="12" r="7.5"/><path d="M12 8v8M9.5 10c0-1.2 1.2-1.8 2.5-1.8s2.5.6 2.5 1.8-1.2 1.6-2.5 2-2.5.8-2.5 2 1.2 1.8 2.5 1.8 2.5-.6 2.5-1.8"/>',
    x10: '<path d="M13 3L6 13h5l-1 8 8-11h-5z"/>',
    explorer: '<circle cx="12" cy="12" r="8.5"/><path d="M15.5 8.5l-2 5-5 2 2-5z"/>',
    rank_5: '<path d="M12 3l7 6-7 12-7-12z"/><path d="M5 9h14M9 9l3 12 3-12"/>',
    login_7: '<rect x="4" y="5.5" width="16" height="14" rx="2.5"/><path d="M4 10h16M8 3.5v4M16 3.5v4M9 15l2 2 4-4"/>',
    marathon: '<circle cx="12" cy="13" r="7"/><path d="M12 9.5V13l2.5 2M10 3h4"/>',
    top10: '<path d="M4 18h16M6 18V11M12 18V6M18 18v-8"/>',
  };
  const badge = (id, done = true, size = 44) => `<span class="ach-b ${done ? 'on' : 'off'}" style="--s:${size}px"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${GLYPH[id] || ''}</svg></span>`;
  const badgeByNo = (n) => (n >= 1 && IDS[n - 1] ? badge(IDS[n - 1], true, 16) : '');

  const pad = (n) => String(n).padStart(2, '0');
  function clock(ms) {
    const s = Math.max(0, Math.ceil(ms / 1000));
    const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600);
    return d > 0 ? `${d} дн. ${h} год` : `${pad(h)}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
  }

  function open() {
    L.data = null;
    send({ t: 'league' });
    renderTabs();
    $('lgBody').innerHTML = '<p class="muted center-t">Завантаження…</p>';
    show('league');
    window.scrollTo(0, 0);
  }

  function renderTabs() {
    document.querySelectorAll('#lgTabs [data-lg]').forEach((b) => b.classList.toggle('active', b.dataset.lg === L.tab));
  }

  function renderBoard(d) {
    const b = d.board, me = b.me;
    const prizeRows = b.top.map((r) => `<div class="lg-row ${r.me ? 'me' : ''}">
        <span class="lg-pos p${r.pos}">${r.pos}</span>
        ${smallAva(r.ava, r.name)}
        <span class="lg-name">${esc(r.name)}<small class="muted">Ранг ${r.lv}</small></span>
        <span class="lg-net">+${fmt(r.net)}</span>
        <span class="lg-prize"><span class="chip"></span>${fmt(r.prize)}</span></div>`).join('');
    const mine = me.excluded ? '<div class="lg-me muted">Ви в адмінській ролі, у рейтингу не берете участі</div>'
      : `<div class="lg-me"><div><b>${me.pos ? `Ви на ${me.pos}-му місці` : 'Вас ще немає в рейтингу'}</b>
        <div class="muted xs">Результат тижня: ${me.net > 0 ? '+' : ''}${fmt(me.net)} · роздач ${me.hands}/${b.minHands}</div></div>
        ${me.eligible ? '' : '<div class="lg-need">Зіграйте ще ' + Math.max(0, b.minHands - me.hands) + '</div>'}</div>`;
    const last = b.last && b.last.winners.length ? `<h2 class="h-section">Минулий тиждень</h2><div class="q-card">${b.last.winners.slice(0, 3).map((w, i) => `<div class="lg-row"><span class="lg-pos p${i + 1}">${i + 1}</span>${smallAva(w.ava, w.name)}<span class="lg-name">${esc(w.name)}</span><span class="lg-net">+${fmt(w.net)}</span><span class="lg-prize"><span class="chip"></span>${fmt(w.prize)}</span></div>`).join('')}</div>` : '';
    const note = b.note ? `<div class="lg-note">Минулого тижня ви посіли ${b.note.pos}-е місце: <b>+${fmt(b.note.prize)}</b> фішок уже на балансі</div>` : '';
    return `${note}
      <div class="lg-head"><div><div class="muted xs">До кінця тижня</div><b class="lg-clock" data-ms="${b.weekMs}" data-at="${Date.now()}">${clock(b.weekMs)}</b></div>
        <div class="muted xs lg-rule">Рейтинг за чистим виграшем. Щоб потрапити в призи, зіграйте щонайменше ${b.minHands} роздач</div></div>
      ${mine}
      <h2 class="h-section">Топ-10 тижня</h2>
      <div class="q-card">${prizeRows || '<p class="muted center-t lg-empty">Поки що ніхто не в плюсі. Зіграйте й станьте першим</p>'}</div>
      ${last}`;
  }

  function renderStreak(d) {
    const s = d.streak;
    const days = s.rewards.map((r, i) => {
      const n = i + 1;
      const done = s.claimed ? n <= s.n : n <= s.n;
      const cur = !s.claimed && n === s.n + 1;
      return `<div class="sk-day ${done ? 'done' : ''} ${cur ? 'cur' : ''}"><span class="sk-n">День ${n}</span><span class="chip"></span><b>${fmt(r)}</b>${done ? '<i class="sk-ok">✓</i>' : ''}</div>`;
    }).join('');
    return `<div class="sk-card"><div class="muted small">Заходьте щодня й забирайте бонус. Пропуск дня скидає серію</div>
      <div class="sk-grid">${days}</div>
      <button class="btn gold block" id="skClaim" ${s.claimed ? 'disabled' : ''}>${s.claimed ? 'Сьогодні вже забрано' : `Забрати ${fmt(s.rewards[s.n])}`}</button>
      ${s.claimed ? '<div class="muted xs center-t sk-foot">Наступний бонус буде завтра</div>' : ''}</div>`;
  }

  function renderAch(d) {
    const done = d.ach.filter((a) => a.done).length;
    return `<div class="muted small ach-sum">Відкрито ${done} з ${d.ach.length}. Останній відкритий бейдж видно біля вашого імені за столом</div>
      <div class="ach-grid">${d.ach.map((a) => `<div class="ach ${a.done ? 'done' : ''}">${badge(a.id, !!a.done, 52)}
        <b>${esc(a.title)}</b><span class="muted xs">${esc(a.desc)}</span>
        ${a.done ? '<span class="ach-ok">Відкрито</span>' : `<span class="q-bar"><i style="width:${Math.round((a.prog / a.goal) * 100)}%"></i></span><span class="muted xs">${fmt(a.prog)}/${fmt(a.goal)}</span>`}</div>`).join('')}</div>`;
  }

  function render() {
    const d = L.data;
    if (!d) return;
    $('lgBody').innerHTML = L.tab === 'board' ? renderBoard(d) : L.tab === 'streak' ? renderStreak(d) : renderAch(d);
    renderTabs();
    if (L.tab === 'board' && d.board.note) send({ t: 'leagueAck' });
  }

  function renderHome(lg) {
    const el = $('bnLeagueTag');
    if (el) el.classList.toggle('hidden', !(lg && lg.streak));
  }

  function onMessage(m) {
    if (m.t === 'league') {
      L.data = m;
      if (m.claimed) { toast(`+${fmt(m.claimed.reward)} фішок · день ${m.claimed.n}`); haptic('success'); window.PiramidaSfx?.play('win'); renderHome({ streak: false }); }
      render();
    } else if (m.t === 'ach') {
      toast(`Нове досягнення: ${m.items.map((i) => i.title).join(', ')}`);
      haptic('success');
      window.PiramidaSfx?.play('rank');
    } else if (m.t === 'lgPrize') {
      toast(`Ліга тижня: ${m.pos}-е місце, +${fmt(m.prize)} фішок`);
      haptic('success');
    }
  }

  $('lgTabs').addEventListener('click', (e) => {
    const t = e.target.closest('[data-lg]')?.dataset.lg;
    if (!t) return;
    tap();
    L.tab = t;
    render();
  });
  $('lgBody').addEventListener('click', (e) => {
    if (e.target.closest('#skClaim')) { tap(); send({ t: 'streakClaim' }); }
  });
  $('lgBack').addEventListener('click', () => { tap(); show(state.tab); });
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-go="league"]')) { tap(); open(); }
  });
  setInterval(() => {   // the week clock
    document.querySelectorAll('.lg-clock').forEach((el) => { el.textContent = clock(Number(el.dataset.ms) - (Date.now() - Number(el.dataset.at))); });
  }, 1000);

  window.PiramidaLeague = { onMessage, renderHome, badgeByNo, badge, IDS };
})();
