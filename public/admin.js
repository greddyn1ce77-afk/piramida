'use strict';
// Admin panel (only opened for Telegram ids listed in ADMIN_IDS; the server checks every request again).
(() => {
  const A = window.PiramidaApp;
  const { $, send, toast, tap, fmt, esc, show, state } = A;

  const S = { tab: 'overview', data: {}, metric: 'hands', q: '', pid: null, bcText: '', annText: null, poll: null, draft: null };
  const adm = (op, extra = {}) => send({ t: 'admin', op, ...extra });
  const body = () => $('admBody');

  const ACTION = {
    give: 'Видано фішки', take: 'Забрано фішки', ban: 'Бан', unban: 'Розбан', maint_on: 'Гру вимкнено', maint_off: 'Гру увімкнено',
    economy: 'Змінено економіку', economy_reset: 'Економіку скинуто', ann_on: 'Оголошення показано', ann_off: 'Оголошення вимкнено',
    broadcast: 'Розсилка', close_table: 'Закрито стіл', refund: 'Повернення ⭐', webhook_set: 'Вебхук платежів',
  };
  const METRICS = [['hands', 'Роздачі'], ['turnover', 'Оборот'], ['profit', 'Прибуток'], ['new', 'Нові'], ['active', 'Активні']];

  const ago = (ts) => {
    if (!ts) return '—';
    const s = Math.max(0, (Date.now() - ts) / 1000);
    if (s < 90) return 'щойно';
    if (s < 3600) return `${Math.round(s / 60)} хв тому`;
    if (s < 86400) return `${Math.round(s / 3600)} год тому`;
    return `${Math.round(s / 86400)} дн тому`;
  };
  const dt = (ts) => new Date(ts).toLocaleString('uk-UA', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const sgn = (n) => (n > 0 ? '+' : '') + fmt(n);

  // a button that needs a second tap: first tap arms it, second runs the action
  function armed(btn, label, fn) {
    if (btn.dataset.armed) { clearTimeout(btn._t); delete btn.dataset.armed; fn(); return; }
    const old = btn.textContent;
    btn.dataset.armed = '1'; btn.textContent = label; btn.classList.add('armed');
    btn._t = setTimeout(() => { delete btn.dataset.armed; btn.textContent = old; btn.classList.remove('armed'); }, 4000);
  }

  // ---------- views ----------
  function chart(days, metric) {
    const vals = days.map((d) => d[metric]);
    const max = Math.max(1, ...vals.map(Math.abs));
    const W = 320, H = 120, bw = W / days.length;
    const zero = metric === 'profit' && vals.some((v) => v < 0) ? H / 2 : H - 16;
    const scale = metric === 'profit' && vals.some((v) => v < 0) ? (H / 2 - 16) / max : (H - 30) / max;
    const bars = vals.map((v, i) => {
      const h = Math.abs(v) * scale;
      const y = v >= 0 ? zero - h : zero;
      const col = v < 0 ? '#e2574c' : 'var(--gold)';
      return `<rect x="${i * bw + 3}" y="${y}" width="${bw - 6}" height="${Math.max(h, v ? 1 : 0)}" rx="2" fill="${col}"/>` +
        (i % 2 === 1 || i === days.length - 1 ? `<text x="${i * bw + bw / 2}" y="${H - 2}" text-anchor="middle" font-size="8" fill="#9b958a">${days[i].date.slice(8)}</text>` : '');
    }).join('');
    return `<svg viewBox="0 0 ${W} ${H}" class="adm-chart"><line x1="0" x2="${W}" y1="${zero}" y2="${zero}" stroke="rgba(255,255,255,.12)"/>${bars}</svg>`;
  }

  function vOverview() {
    const o = S.data.overview;
    if (!o) return '<p class="muted center-t">Завантаження…</p>';
    const card = (n, l) => `<div class="adm-stat"><b>${fmt(n)}</b><span>${l}</span></div>`;
    const sum = o.days.reduce((s, d) => s + d[S.metric], 0);
    return `
      <div class="adm-grid">
        ${card(o.online, 'Онлайн зараз')}${card(o.users, 'Усього гравців')}
        ${card(o.newToday, 'Нові сьогодні')}${card(o.activeToday, 'Активні сьогодні')}
        ${card(o.newWeek, 'Нові за 7 днів')}${card(o.newMonth, 'Нові за 30 днів')}
        ${card(o.chips, 'Фішок у грі')}${card(o.banned, 'У бані')}
      </div>
      <div class="adm-card"><div class="muted xs">База даних: <b>${!o.db || !o.db.on ? 'вимкнена (файл)' : o.db.ok ? 'Postgres працює' : '⚠ недоступна, дані в черзі: ' + esc(o.db.error || '')}</b>${o.db && o.db.on ? ` · у черзі ${o.db.queued}` : ''}</div></div>
      <div class="adm-card">
        <div class="adm-seg" id="admMetric">${METRICS.map(([k, l]) => `<button data-m="${k}" class="${k === S.metric ? 'on' : ''}">${l}</button>`).join('')}</div>
        ${chart(o.days, S.metric)}
        <div class="muted xs">За 14 днів: <b>${sgn(sum)}</b>${S.metric === 'profit' ? ' · плюс = заробив заклад' : ''}</div>
      </div>
      <h3 class="adm-h">Ігри за 14 днів</h3>
      <div class="adm-card"><table class="adm-t"><tr><th>Гра</th><th>Роздач</th><th>Оборот</th><th>Заклад</th></tr>
        ${o.byGame.map((g) => `<tr><td>${esc(g.label)}</td><td>${fmt(g.hands)}</td><td>${fmt(g.turnover)}</td><td class="${g.profit < 0 ? 'neg' : 'pos'}">${sgn(g.profit)}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">Ще немає роздач</td></tr>'}
      </table>
      <div class="muted xs">Для столів проти людей «заклад» показує лише різницю з ботами й комісією.</div></div>
      <h3 class="adm-h">Топ виграшів (за весь час)</h3>
      <div class="adm-card">${o.topWin.map((r, i) => `<button class="adm-row" data-pl="${esc(r.id)}"><span>${i + 1}. ${esc(r.name)}</span><b class="pos">${sgn(r.net)}</b></button>`).join('') || '<span class="muted">Ще немає</span>'}</div>
      <h3 class="adm-h">Найбагатші</h3>
      <div class="adm-card">${o.topBal.map((r, i) => `<button class="adm-row" data-pl="${esc(r.id)}"><span>${i + 1}. ${esc(r.name)}</span><b>${fmt(r.balance)}</b></button>`).join('')}</div>`;
  }

  function vPlayers() {
    const list = S.data.players;
    const p = S.data.player;
    if (S.pid && p && p.id === S.pid) return vPlayer(p);
    return `
      <div class="adm-search"><input id="admQ" type="search" placeholder="Ім'я або ID" value="${esc(S.q)}" autocomplete="off"><button class="btn gold sm" id="admQGo">Знайти</button></div>
      ${list ? `<div class="muted xs">Знайдено: ${fmt(list.total)}${list.total > list.items.length ? ` · показано ${list.items.length}` : ''}</div>` : ''}
      <div class="adm-card">${(list?.items || []).map((u) => `
        <button class="adm-row" data-pl="${esc(u.id)}"><span>${u.banned ? '🚫 ' : ''}${esc(u.name)}<small>${esc(u.id)} · ${fmt(u.hands)} роздач · ${ago(u.seen)}</small></span><b>${fmt(u.balance)}</b></button>`).join('') || '<span class="muted">Нікого</span>'}</div>`;
  }

  function vPlayer(p) {
    const hist = p.history.map((h) => `<div class="adm-h-row"><span>${esc(h.game)} · ${esc(h.table || '')}<small>${dt(h.ts)}</small></span><b class="${h.delta < 0 ? 'neg' : 'pos'}">${sgn(h.delta)}</b></div>`).join('');
    return `
      <button class="btn ghost sm" id="admPBack">‹ До списку</button>
      <div class="adm-card">
        <div class="adm-pname">${p.ban ? '🚫 ' : ''}${esc(p.name)} ${p.online ? '<i class="adm-on">онлайн</i>' : ''}</div>
        <div class="muted xs">${esc(p.id)} · створено ${p.created ? dt(p.created) : '—'} · був ${ago(p.seen)}</div>
        <div class="adm-grid tight">
          <div class="adm-stat"><b>${fmt(p.balance)}</b><span>Баланс</span></div>
          <div class="adm-stat"><b class="${p.net < 0 ? 'neg' : 'pos'}">${sgn(p.net)}</b><span>Результат</span></div>
          <div class="adm-stat"><b>${fmt(p.stars || 0)} ⭐</b><span>⭐-баланс (тест)</span></div>
          <div class="adm-stat"><b>${fmt(p.stats.hands)}</b><span>Роздач</span></div>
          <div class="adm-stat"><b>${fmt(p.stats.best)}</b><span>Найбільший виграш</span></div>
        </div>
        ${p.ban ? `<div class="adm-warn">Бан: ${esc(p.ban.reason || 'без причини')} · ${dt(p.ban.ts)}</div>` : ''}
      </div>
      <h3 class="adm-h">Фішки</h3>
      ${S.pend ? `<div class="adm-card adm-confirm"><b>Підтвердіть зміну балансу</b>
        <div>${esc(S.pend.name)}: <b class="${S.pend.amount > 0 ? 'pos' : 'neg'}">${sgn(S.pend.amount)}${S.pend.cur === 'stars' ? ' ⭐' : ''}</b></div>
        <div class="muted xs">Було ${fmt(S.pend.balance)} → стане ${fmt(S.pend.after)}</div>
        <div class="muted xs">Причина: ${esc(S.pend.reason)}</div>
        <div class="adm-btns"><button class="btn gold sm" id="admAdjOk">Підтвердити</button><button class="btn dark sm" id="admAdjNo">Скасувати</button></div></div>` : ''}
      <div class="adm-card">
        <div class="adm-search"><input id="admAmt" type="number" inputmode="numeric" placeholder="Сума" ><input id="admWhy" type="text" maxlength="100" placeholder="Причина"></div>
        <div class="adm-search"><select id="admCur" aria-label="Валюта"><option value="demo">Демо-фішки</option><option value="stars">⭐ (тест)</option></select></div>
        <div class="adm-btns"><button class="btn gold sm" id="admGive">Видати</button><button class="btn dark sm" id="admTake">Забрати</button></div>
      </div>
      <h3 class="adm-h">Друзі (реферали)</h3>
      <div class="adm-card muted">${p.ref.by ? `Запросив: <b>${esc(p.ref.byName)}</b><br>` : 'Прийшов сам<br>'}Запросив друзів: <b>${p.ref.kids}</b> (грали: ${p.ref.active}) · зароблено ${fmt(p.ref.total)} · на рахунку ${fmt(p.ref.balance)}</div>
      <h3 class="adm-h">Бан</h3>
      <div class="adm-card">
        ${p.ban ? '<button class="btn dark sm" id="admUnban">Розбанити</button>'
          : '<div class="adm-search"><input id="admBanWhy" type="text" maxlength="100" placeholder="Причина (необов\'язково)"></div><button class="btn dark sm danger" id="admBan">Забанити</button><div class="muted xs">Гравця знімуть зі столу й не пустять назад.</div>'}
      </div>
      <h3 class="adm-h">Останні роздачі</h3>
      <div class="adm-card">${hist || '<span class="muted">Немає</span>'}</div>`;
  }

  function vTables() {
    const d = S.data.tables;
    if (!d) return '<p class="muted center-t">Завантаження…</p>';
    return `
      <h3 class="adm-h first">Ігри · техобслуговування</h3>
      <div class="adm-card">${d.games.map((g) => `<div class="adm-row static"><span>${esc(g.label)}${g.down ? ' <i class="adm-off">вимкнено</i>' : ''}</span><button class="btn sm ${g.down ? 'gold' : 'ghost'}" data-maint="${g.id}" data-on="${g.down ? 0 : 1}">${g.down ? 'Увімкнути' : 'Вимкнути'}</button></div>`).join('')}
      <div class="muted xs">Вимкнена гра: плитка сіра, нові гравці не сідають. Ті, хто вже грає, доїгрують раунд.</div></div>
      <h3 class="adm-h">Столи</h3>
      ${d.tables.map((t) => {
        const humans = t.seats.filter((s) => !s.bot);
        return `<div class="adm-card"><div class="adm-trow"><b>${esc(t.name)}${t.private ? ` · ${esc(t.code)}` : ''}</b><span class="muted xs">${esc(t.game)} · анте ${fmt(t.ante)}</span></div>
          <div class="muted xs">${humans.length ? humans.map((s) => `<button class="adm-link" data-pl="${esc(s.id)}">${esc(s.name)}</button> (${fmt(s.stack)})`).join(', ') : 'Людей немає'}${t.seats.length - humans.length ? ` · ботів: ${t.seats.length - humans.length}` : ''}</div>
          ${humans.length || t.private ? `<button class="btn dark sm" data-close="${esc(t.id)}">Закрити стіл</button>` : ''}</div>`;
      }).join('')}`;
  }

  const tier = (items) => {
    const tot = items.reduce((s, [, w]) => s + (Number(w) || 0), 0) || 1;
    const ev = items.reduce((s, [a, w]) => s + (Number(a) || 0) * (Number(w) || 0), 0) / tot;
    return { tot, ev };
  };

  function vEconomy() {
    const e = S.data.economy;
    if (!e) return '<p class="muted center-t">Завантаження…</p>';
    if (!S.draft) S.draft = JSON.parse(JSON.stringify(e.cfg));
    const c = S.draft;
    const { tot, ev } = tier(c.caseItems);
    const cats = { daily: 'Щоденні', weekly: 'Тижневі', game: 'Ігрові', perm: 'Постійні', friends: 'Друзі' };
    const q = e.quests.reduce((m, x) => ((m[x.cat] = m[x.cat] || []).push(x), m), {});
    return `
      <h3 class="adm-h first">Щоденний кейс</h3>
      <div class="adm-card">
        ${c.caseItems.map(([a, w], i) => `<div class="adm-erow"><input type="number" inputmode="numeric" data-ci="${i}" data-k="0" value="${a}"><span class="muted xs">приз</span><input type="number" inputmode="numeric" data-ci="${i}" data-k="1" value="${w}"><span class="muted xs">вага · ${(w / tot * 100).toFixed(1)}%</span><button class="icon-btn" data-cdel="${i}">✕</button></div>`).join('')}
        <div class="adm-btns"><button class="btn ghost sm" id="admCAdd">+ Приз</button></div>
        <div class="muted xs">Середній приз: <b>${ev.toFixed(1)}</b> фішок на відкриття. Шанс = вага / сума ваг.</div>
      </div>
      <h3 class="adm-h">Рефералка</h3>
      <div class="adm-card">
        ${[['bonus', 'Бонус за першу гру друга'], ['l1', '% зі ставок друга'], ['l2', '% друга друга'], ['minClaim', 'Мінімум для виведення']].map(([k, l]) => `<div class="adm-erow wide"><span>${l}</span><input type="number" step="any" inputmode="decimal" data-ref="${k}" value="${c.ref[k]}"></div>`).join('')}
      </div>
      <h3 class="adm-h">Нагороди завдань</h3>
      ${Object.entries(cats).map(([k, l]) => `<div class="adm-card"><div class="adm-sub">${l}</div>${(q[k] || []).map((x) => `<div class="adm-erow wide"><span>${esc(x.title)}<small>стандарт ${fmt(x.def)}</small></span><input type="number" inputmode="numeric" data-qr="${x.id}" value="${c.questRewards[x.id]}"></div>`).join('')}</div>`).join('')}
      <div class="adm-btns sticky"><button class="btn gold" id="admEcoSave">Зберегти</button><button class="btn ghost" id="admEcoReset">Стандартні</button></div>
      <div class="muted xs center-t">Діє одразу для всіх, без релізу.</div>`;
  }

  function vAnn() {
    const a = S.data.ann;
    if (!a) return '<p class="muted center-t">Завантаження…</p>';
    const text = S.annText ?? a.text;
    return `
      <div class="adm-card">
        <div>Зараз: ${a.on ? '<b class="pos">показується гравцям</b>' : '<span class="muted">вимкнено</span>'}</div>
        <textarea id="admAnn" maxlength="200" rows="3" placeholder="Текст для банера на головній (до 200 символів)">${esc(text)}</textarea>
        <div class="adm-btns"><button class="btn gold sm" id="admAnnOn">Показати гравцям</button><button class="btn ghost sm" id="admAnnOff" ${a.on ? '' : 'disabled'}>Вимкнути</button></div>
        <div class="muted xs">Гравець бачить банер зверху головної й може його закрити.</div>
      </div>`;
  }

  function vBc() {
    const p = S.data.bcPreview;
    const st = S.data.bcStatus;
    return `
      <div class="adm-card">
        <textarea id="admBcText" maxlength="1000" rows="5" placeholder="Текст повідомлення в Telegram (до 1000 символів)">${esc(S.bcText)}</textarea>
        <div class="adm-btns"><button class="btn dark sm" id="admBcPrev">Переглянути</button><button class="btn ghost sm" id="admBcTest">Тест собі</button></div>
        ${p && p.text === S.bcText.trim() ? `<div class="adm-prev"><div class="muted xs">Так побачить гравець:</div><div class="adm-msg">${esc(p.text).replace(/\n/g, '<br>')}</div>
          <div class="muted xs">Одержувачів: <b>${fmt(p.count)}</b> (лише ті, хто натиснув Start у боті й не заблокував його)</div>
          <button class="btn gold block" id="admBcSend" data-n="${p.count}" ${p.count && !st?.running ? '' : 'disabled'}>Надіслати ${fmt(p.count)} гравцям</button></div>` : '<div class="muted xs">Спершу «Переглянути» і «Тест собі» — тоді з\'явиться кнопка відправки.</div>'}
      </div>
      ${st ? `<h3 class="adm-h">Остання розсилка · ${dt(st.ts)}</h3><div class="adm-card">${st.running ? '<b>Йде надсилання…</b><br>' : '<b class="pos">Готово</b><br>'}Доставлено: <b>${fmt(st.sent)}</b> з ${fmt(st.total)} · заблокували бота: ${fmt(st.blocked)} · помилок: ${fmt(st.failed)}</div>` : ''}`;
  }

  function vLog() {
    const l = S.data.log;
    if (!l) return '<p class="muted center-t">Завантаження…</p>';
    return `<div class="adm-card">${l.items.map((e) => {
      const d = e.details || {};
      const extra = d.amount != null ? ` ${sgn(d.amount)}` : d.game ? ` · ${esc(d.game)}` : d.reason ? '' : d.text ? ` · «${esc(d.text.slice(0, 40))}»` : d.total ? ` · ${fmt(d.total)} гравців` : '';
      return `<div class="adm-log"><b>${ACTION[e.action] || esc(e.action)}${extra}</b>${e.targetName ? ` → ${esc(e.targetName)}` : ''}${d.reason ? ` <span class="muted">(${esc(d.reason)})</span>` : ''}<small>${esc(e.adminName)} · ${dt(e.ts)}</small></div>`;
    }).join('') || '<span class="muted">Порожньо</span>'}</div>`;
  }

  const KIND = { device: 'Один пристрій', burst: 'Масова реєстрація', selfref: 'Самореферал', winrate: 'Багато перемог', bigwin: 'Великий виграш' };
  function vFlags() {
    const f = S.data.flags;
    if (!f) return '<p class="muted center-t">Завантаження…</p>';
    if (!f.flags.length) return '<div class="adm-card"><span class="muted">Підозрілого не знайдено</span></div>';
    return '<p class="muted xs">Це підказки для перевірки, а не вирок: гравців вони не блокують.</p>' + f.flags.map((x) => `<div class="adm-card flag ${x.level}">
      <b>${KIND[x.kind] || esc(x.kind)}</b><div class="muted xs">${esc(x.title)}</div>
      <div class="flag-pl">${x.players.map((p) => `<button class="btn sm ghost" data-pl="${esc(p.id)}">${esc(p.name)}</button>`).join('')}</div></div>`).join('');
  }

  function tonCard(t) {
    if (!t) return '';
    if (!t.enabled) return '<div class="adm-card"><b>TON-поповнення вимкнено</b><div class="muted xs">Задайте змінну TON_ADDRESS (адреса гаманця-одержувача) на Railway.</div></div>';
    return `<div class="adm-card"><b class="${t.lastError ? 'neg' : 'pos'}">TON-поповнення ${t.lastError ? 'з помилкою: ' + esc(t.lastError) : 'працює'}</b>
      <div class="muted xs">Курс: ${t.tonUsd ? '1 TON = $' + t.tonUsd.toFixed(2) : 'ще не отримано'} · 1 ⭐ = $${t.starUsd} · мінімум ${t.minTon} TON / ${t.minUsdt} USDT · остання перевірка ${t.lastScan ? ago(t.lastScan) : '—'}</div>
      ${t.unmatched.length ? '<div class="muted xs">Не зараховано:</div>' + t.unmatched.map((u) => `<div class="adm-log"><b>${u.usdt ? u.usdt.toFixed(2) + ' USDT' : u.ton.toFixed(3) + ' TON'}</b> · ${esc(u.why)}${u.comment ? ` · «${esc(u.comment)}»` : ''}<small>${esc(u.hash.slice(0, 12))}…</small></div>`).join('') : ''}
      <div class="adm-btns"><button class="btn ghost sm" id="admTonScan">Перевірити зараз</button></div></div>`;
  }

  function vPay() {
    const w = S.data.tgInfo?.info;
    const p = S.data.payments;
    const wh = !w ? '<span class="muted">Завантаження…</span>'
      : w.ours ? `<b class="pos">Платежі підключено</b> · у черзі: ${fmt(w.pending)}${w.lastError ? `<br><span class="neg xs">Остання помилка: ${esc(w.lastError)}</span>` : ''}`
      : w.host ? `<b class="neg">На боті інший вебхук: ${esc(w.host)}</b><br><span class="muted xs">Заміна зупинить те, що його використовує.</span>`
      : '<b>Вебхука немає</b> · бот нічого не слухає';
    const btn = !w || w.ours ? '' : w.host
      ? '<button class="btn dark sm" id="admWhForce">Замінити вебхук</button>'
      : '<button class="btn gold sm" id="admWhSet">Увімкнути платежі Stars</button>';
    return `<div class="adm-card"><div>${wh}</div><div class="adm-btns">${btn}<button class="btn ghost sm" id="admWhRefresh">Оновити</button></div></div>
      ${tonCard(p?.ton)}
      <h3 class="adm-h">Платежі${p ? ` · разом ${fmt(p.total)} ⭐` : ''}</h3>
      <div class="adm-card">${p ? (p.items.map((x) => `<div class="adm-log"><b>${esc(x.name)}: +${fmt(x.amount)} ⭐${x.ton ? ` · ${x.ton.toFixed(2)} TON` : ''}${x.usdt ? ` · ${x.usdt.toFixed(2)} USDT` : ''}</b>${x.status === 'refunded' ? ' <span class="muted">(повернено)</span>' : ''}<small>${dt(x.ts)}</small>
        ${x.status === 'paid' && !x.ton && !x.usdt ? `<button class="btn sm ghost" data-refund="${esc(x.charge)}">Повернути</button>` : ''}</div>`).join('') || '<span class="muted">Платежів ще не було</span>') : '<span class="muted">Завантаження…</span>'}</div>`;
  }

  const VIEWS = { pay: vPay, overview: vOverview, players: vPlayers, tables: vTables, economy: vEconomy, ann: vAnn, bc: vBc, flags: vFlags, log: vLog };
  const LOAD = { pay: ['tgInfo', 'payments'], overview: ['overview'], players: ['players'], tables: ['tables'], economy: ['economy'], ann: ['announcement'], bc: ['bcStatus'], flags: ['flags'], log: ['log'] };

  function render() {
    // keep typing intact: don't redraw a text field the admin is editing
    body().innerHTML = VIEWS[S.tab]();
    document.querySelectorAll('#admTabs button').forEach((b) => b.classList.toggle('on', b.dataset.adm === S.tab));
  }

  function open(tab) {
    S.tab = tab;
    clearInterval(S.poll);
    S.poll = null;
    if (tab === 'economy') S.draft = null;
    if (tab === 'players' && !S.pid) adm('players', { q: S.q });
    else (LOAD[tab] || []).forEach((op) => adm(op));
    if (tab === 'bc') S.poll = setInterval(() => { if (S.data.bcStatus?.running) adm('bcStatus'); }, 2500);
    render();
  }

  function onMessage(m) {
    if (m.done) toast(m.done);
    if (m.op === 'adjustPending') { S.pend = m.pending; render(); return; }
    if (m.op === 'player') S.pend = null;
    const k = { flags: 'flags', overview: 'overview', players: 'players', player: 'player', tables: 'tables', economy: 'economy', announcement: 'ann', bcPreview: 'bcPreview', bcStatus: 'bcStatus', log: 'log', tgInfo: 'tgInfo', payments: 'payments' }[m.op];
    if (m.op === 'bcTested') { toast('Тест надіслано вам у Telegram'); S.tested = true; return; }
    if (!k) return;
    if (m.op === 'announcement') S.data.ann = m.ann;
    else if (m.op === 'bcStatus') S.data.bcStatus = m.status;
    else if (m.op === 'bcPreview') { S.data.bcPreview = m; S.data.bcStatus = m.status; }
    else { const { t, op, done, ...rest } = m; S.data[k] = m.op === 'log' || m.op === 'tables' || m.op === 'economy' || m.op === 'overview' || m.op === 'players' || m.op === 'player' ? rest : m; }
    if (m.op === 'economy') S.draft = null;
    if (m.op === 'player') { S.pid = m.id; S.tab = 'players'; }
    if (m.op === 'announcement') S.annText = null;
    if (state.screen === 'admin') {
      const typing = document.activeElement && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName);
      if (!(typing && (m.op === 'bcStatus' || m.op === 'overview'))) render();
    }
  }

  // ---------- events ----------
  $('adminOpen').addEventListener('click', () => { tap(); show('admin'); open(S.tab); window.scrollTo(0, 0); });
  $('adminBack').addEventListener('click', () => { tap(); clearInterval(S.poll); show('profile'); });
  $('admTabs').addEventListener('click', (e) => {
    const t = e.target.closest('[data-adm]')?.dataset.adm;
    if (!t) return;
    tap();
    if (t === 'players') S.pid = null;
    open(t);
  });

  body().addEventListener('input', (e) => {
    const t = e.target;
    if (t.id === 'admQ') S.q = t.value;
    if (t.id === 'admBcText') { S.bcText = t.value; S.tested = false; }
    if (t.id === 'admAnn') S.annText = t.value;
    if (t.dataset.ci !== undefined) S.draft.caseItems[+t.dataset.ci][+t.dataset.k] = Number(t.value);
    if (t.dataset.ref) S.draft.ref[t.dataset.ref] = Number(t.value);
    if (t.dataset.qr) S.draft.questRewards[t.dataset.qr] = Number(t.value);
  });
  body().addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.id === 'admQ') adm('players', { q: S.q }); });

  body().addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    tap();
    if (b.dataset.pl) { S.pid = b.dataset.pl; adm('player', { id: b.dataset.pl }); return; }
    if (b.dataset.m) { S.metric = b.dataset.m; render(); return; }
    if (b.dataset.maint) { adm('maint', { game: b.dataset.maint, on: b.dataset.on === '1' }); return; }
    if (b.dataset.refund) { armed(b, 'Точно повернути?', () => adm('refund', { charge: b.dataset.refund })); return; }
    if (b.dataset.close) { armed(b, 'Точно закрити?', () => adm('closeTable', { id: b.dataset.close })); return; }
    if (b.dataset.cdel !== undefined) { if (S.draft.caseItems.length > 2) { S.draft.caseItems.splice(+b.dataset.cdel, 1); render(); } else toast('Мінімум 2 призи'); return; }
    switch (b.id) {
      case 'admWhSet': adm('tgWebhook', { origin: location.origin }); break;
      case 'admWhForce': armed(b, 'Точно замінити?', () => adm('tgWebhook', { origin: location.origin, force: true })); break;
      case 'admTonScan': adm('tonScan'); break;
      case 'admWhRefresh': adm('tgInfo'); adm('payments'); break;
      case 'admQGo': adm('players', { q: S.q }); break;
      case 'admPBack': S.pid = null; adm('players', { q: S.q }); render(); break;
      case 'admGive': case 'admTake': {
        const n = Math.abs(Math.floor(Number($('admAmt').value)));
        if (!n) return toast('Введіть суму');
        const amount = b.id === 'admGive' ? n : -n;
        if (String($('admWhy').value).trim().length < 3) return toast('Вкажіть причину');
        adm('adjust', { id: S.pid, amount, reason: $('admWhy').value, cur: $('admCur').value });   // step 1: the server asks for confirmation
        break;
      }
      case 'admAdjOk': { const t = S.pend && S.pend.token; S.pend = null; if (t) adm('adjustConfirm', { token: t }); break; }
      case 'admAdjNo': S.pend = null; render(); break;
      case 'admBan': armed(b, 'Точно забанити?', () => adm('ban', { id: S.pid, reason: $('admBanWhy').value })); break;
      case 'admUnban': adm('unban', { id: S.pid }); break;
      case 'admCAdd': S.draft.caseItems.push([100, 100]); render(); break;
      case 'admEcoSave': adm('setEconomy', { patch: S.draft }); break;
      case 'admEcoReset': armed(b, 'Точно скинути все?', () => adm('resetEconomy')); break;
      case 'admAnnOn': adm('setAnnouncement', { text: $('admAnn').value, on: true }); break;
      case 'admAnnOff': adm('setAnnouncement', { text: $('admAnn').value, on: false }); break;
      case 'admBcPrev': S.bcText = $('admBcText').value; adm('bcPreview', { text: S.bcText }); break;
      case 'admBcTest': S.bcText = $('admBcText').value; adm('bcTest', { text: S.bcText }); break;
      case 'admBcSend':
        if (!S.tested) { toast('Спершу надішліть тест собі'); break; }
        armed(b, 'Точно надіслати всім?', () => { adm('bcSend', { text: S.bcText.trim(), confirm: Number(b.dataset.n) }); S.tested = false; });
        break;
      default:
    }
  });

  window.PiramidaAdmin = { onMessage };
})();
