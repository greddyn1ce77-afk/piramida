'use strict';
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const { WebSocketServer } = require('ws');
const { validateInitData } = require('./auth');
const { Wallet } = require('./wallet');
const { PgStore } = require('./store');
const { Table } = require('./table');
const { OchkoTable } = require('./ochko-table');
const { DurakTable } = require('./durak-table');
const { BuraTable } = require('./bura-table');
const { BlackjackTable } = require('./blackjack-table');
const { PokerTable } = require('./poker-table');
const { SoloHub, GAMES: SOLO_GAMES, PIT_GAMES } = require('./solo');
const { Meta } = require('./meta');
const { Admin } = require('./admin');
const { ResponsibleGaming } = require('./rg');
const { League } = require('./league');
const { Payments } = require('./payments');
const { TonDeposits } = require('./ton');
const { cleanPhoto } = require('./auth');
const { xpOf, rankOf } = require('./rank');

const PORT = Number(process.env.PORT) || 3000;
const BOT_TOKEN = process.env.BOT_TOKEN || '';
const DEV_MODE = process.env.DEV_MODE === '1';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const APP_SHORT_NAME = process.env.APP_SHORT_NAME || ''; // set if the Mini App was created via /newapp
let botUsername = process.env.BOT_USERNAME || '';

const MIN_CLIENT_VERSION = 12;
const PRIVATE_ANTES = [10, 50, 200];
const MAX_PRIVATE_TABLES = 300;
const PRIVATE_EMPTY_TTL_MS = 10 * 60 * 1000;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

if (!BOT_TOKEN && !DEV_MODE) {
  console.warn('BOT_TOKEN is not set and DEV_MODE is off — nobody will be able to log in.');
}

const store = process.env.DATABASE_URL ? new PgStore(process.env.DATABASE_URL, { ssl: process.env.PGSSL === '1' }) : null;
const wallet = new Wallet(path.join(DATA_DIR, 'wallet.json'), { store });
const rg = new ResponsibleGaming(wallet);   // daily limits, time limit, self-exclusion
wallet.guard = (id) => rg.check(id);
wallet.blocked = (id) => rg.blocked(id);
const meta = new Meta({ wallet }); // tasks, daily case, referrals, LIVE strip (listens to wallet.recordHand)
const clients = new Map(); // userId -> { ws, user, tableId }

// Telegram Bot API: the admin broadcast only. A user that never pressed Start (or blocked the bot) gets { blocked: true }.
async function tgSend(chatId, text) {
  if (!BOT_TOKEN) return { ok: false, error: 'BOT_TOKEN не задано' };
  const body = { chat_id: chatId, text, disable_web_page_preview: true };
  const link = botUsername ? inviteLinkFor('') : null;
  if (link) body.reply_markup = { inline_keyboard: [[{ text: '🎮 Грати', url: link.replace(/\?startapp=$/, '') }]] };
  try {
    const r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const j = await r.json();
    if (j.ok) return { ok: true };
    return { ok: false, blocked: j.error_code === 403 || /chat not found|user is deactivated/i.test(j.description || ''), retry: j.parameters?.retry_after, error: j.description };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

// Telegram Bot API call that returns the result or throws the Telegram error text (the token never leaves this function)
async function tgApi(method, body) {
  if (!BOT_TOKEN) throw new Error('BOT_TOKEN не задано');
  const r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}),
    signal: AbortSignal.timeout(8000),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error(j.description || `Telegram ${r.status}`);
  return j.result;
}
const WEBHOOK_SECRET = process.env.TG_WEBHOOK_SECRET || (BOT_TOKEN ? crypto.createHash('sha256').update('wh:' + BOT_TOKEN).digest('hex').slice(0, 48) : '');

// the admin panel: ADMIN_IDS="728154755,123456" (Telegram ids, comma separated)
const admin = new Admin({ wallet, meta, file: path.join(DATA_DIR, 'admin.json'), adminIds: process.env.ADMIN_IDS, tgSend });
// weekly league, login streak and achievements
const league = new League({
  wallet, file: path.join(DATA_DIR, 'league.json'),
  emit: (userId, msg) => { const c = clients.get(userId); if (!c) return false; send(c.ws, msg); return true; },
  exclude: (id) => !!admin.isBanned(id) || admin.isAdmin(id),
});
{ // statistics and the league ride on the same hook as the tasks
  const prev = wallet.onHand;
  wallet.onHand = (id, entry) => { if (prev) prev(id, entry); admin.onHand(id, entry); league.onHand(id, entry); };
}

const TABLE_DEFS = [
  { id: 'seka10', game: 'seka', name: 'Новачки', ante: 10 },
  { id: 'seka50', game: 'seka', name: 'Середній', ante: 50 },
  { id: 'seka200', game: 'seka', name: 'Хайролери', ante: 200 },
  { id: 'ochko10', game: 'ochko', name: 'Новачки', ante: 10 },
  { id: 'ochko50', game: 'ochko', name: 'Середній', ante: 50 },
  { id: 'ochko200', game: 'ochko', name: 'Хайролери', ante: 200 },
  { id: 'poker10', game: 'poker', name: 'Новачки', ante: 10 },
  { id: 'poker50', game: 'poker', name: 'Середній', ante: 50 },
  { id: 'poker200', game: 'poker', name: 'Хайролери', ante: 200 },
  { id: 'bj10', game: 'blackjack', name: 'Новачки', ante: 10 },
  { id: 'bj50', game: 'blackjack', name: 'Середній', ante: 50 },
  { id: 'bj200', game: 'blackjack', name: 'Хайролери', ante: 200 },
  { id: 'bura10', game: 'bura', name: 'Новачки', ante: 10 },
  { id: 'bura50', game: 'bura', name: 'Середній', ante: 50 },
  { id: 'bura200', game: 'bura', name: 'Хайролери', ante: 200 },
  { id: 'durak10', game: 'durak', mode: 'podkidnoy', name: 'Новачки · підкидний', ante: 10 },
  { id: 'durak50', game: 'durak', mode: 'podkidnoy', name: 'Середній · підкидний', ante: 50 },
  { id: 'durak200', game: 'durak', mode: 'podkidnoy', name: 'Хайролери · підкидний', ante: 200 },
  { id: 'durakp10', game: 'durak', mode: 'perevodnoy', name: 'Новачки · перевідний', ante: 10 },
  { id: 'durakp50', game: 'durak', mode: 'perevodnoy', name: 'Середній · перевідний', ante: 50 },
  { id: 'durakp200', game: 'durak', mode: 'perevodnoy', name: 'Хайролери · перевідний', ante: 200 },
];
const GAMES = { seka: Table, ochko: OchkoTable, durak: DurakTable, bura: BuraTable, blackjack: BlackjackTable, poker: PokerTable };

// ⭐ (Telegram Stars) is a second currency with its own tables and solo games: a round is always played and paid in one currency.
// TEST MODE: only admins can switch to it until the legal and Telegram checks are done (STARS_PUBLIC=1 opens it to everybody).
const stars = wallet.stars;
stars.guard = (id) => rg.check(id, 'stars');
stars.blocked = (id) => rg.blocked(id, 'stars');
const starsAllowed = (id) => process.env.STARS_PUBLIC === '1' || admin.isAdmin(id);
const payments = new Payments({
  wallet, api: tgApi, secret: crypto.createHash('sha256').update('pay:' + (BOT_TOKEN || 'dev')).digest('hex'),
  allowed: starsAllowed, log: (...a) => admin.log(...a),
  onDeposit: (id, amount) => {
    const c = clients.get(id);
    if (!c) return;
    send(c.ws, { t: 'deposited', amount });
    if (!c.tableId) send(c.ws, lobbyPayload(id));
  },
});
// TON deposits stay off until TON_ADDRESS (the receiving wallet) is set; STAR_USD = what one ⭐ costs a player in USD
const ton = new TonDeposits({
  payments, address: process.env.TON_ADDRESS || '', apiKey: process.env.TONCENTER_API_KEY || '',
  starUsd: Number(process.env.STAR_USD) || 0.02, minTon: Number(process.env.TON_MIN) || 0.1, minUsdt: Number(process.env.USDT_MIN) || 0.1,
});

const tables = new Map(
  TABLE_DEFS.map((d) => [d.id, new GAMES[d.game]({ ...d, wallet, onChange: broadcastTable, onChat: broadcastChat,
    ...(process.env.BOT_FAST ? { botDelayMs: [150, 300] } : {}) })]), // BOT_FAST: quick bots for UI tests
);

const STARS_ANTES = { 10: 1, 50: 10, 200: 50 };
for (const d of TABLE_DEFS) {
  const t = new GAMES[d.game]({ ...d, ante: STARS_ANTES[d.ante], id: `${d.id}_s`, wallet: stars, onChange: broadcastTable, onChat: broadcastChat,
    ...(process.env.BOT_FAST ? { botDelayMs: [150, 300] } : {}) });
  t.cur = 'stars';
  tables.set(t.id, t);
}

// solo games against the house (Plinko, Ракета, Вгору/Вниз and the table-style games); rounds live on server timers
const soloEmit = (userId, msg) => {
  const c = clients.get(userId);
  if (!c) return false;
  send(c.ws, msg);
  return true;
};
const solo = new SoloHub({ wallet, emit: soloEmit });
// ⭐ mode: lower stakes for the test (bets 1–500 ⭐, table antes 1 / 10 / 50)
const STARS_BETS = { min: 1, max: 500 };
const soloStars = new SoloHub({ wallet: stars, emit: soloEmit, betMin: STARS_BETS.min, betMax: STARS_BETS.max });
const soloOf = (c) => (c.mode === 'stars' ? soloStars : solo);

function send(ws, msg) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

function leagueMsg(id) {
  return { t: 'league', board: league.board(id), streak: league.streak(id), ach: league.achievements(id), balance: wallet.balance(id) };
}

function lobbyPayload(userId) {
  const mode = clients.get(userId)?.mode || 'demo';
  return {
    t: 'lobby',
    mode,
    starsOk: starsAllowed(userId),
    stars: starsAllowed(userId) ? stars.balance(userId) : 0,
    demo: wallet.balance(userId),
    balance: mode === 'stars' ? stars.balance(userId) : wallet.balance(userId),
    bonus: wallet.bonusStatus(userId),
    stats: wallet.stats(userId),
    rank: rankOf(xpOf(wallet.users.get(userId))),
    prefs: wallet.prefs(userId),
    rg: rg.brief(userId, mode),
    meta: { ready: meta.readyCount(userId), caseReady: meta.caseStatus(userId).available, live: meta.liveFeed(10) },
    lg: { streak: !league.streak(userId).claimed },
    ann: admin.publicAnnouncement(),
    maint: admin.maintList(),
    tables: [...tables.values()].filter((t) => !t.isPrivate && (t.cur || 'demo') === mode).map((t) => t.summary()),
  };
}

// profile pictures of the people seated at a table (bots get theirs from the client by name)
function avatarsAt(t) {
  const av = {};
  for (const s of t.seats) {
    if (s.isBot) continue;
    const p = wallet.users.get(s.id)?.photo;
    if (p) av[s.id] = p;
  }
  return av;
}

// rank level of every human at the table (bots have none: the frame is only for real players)
function ranksAt(t) {
  const lv = {};
  for (const s of t.seats) if (!s.isBot) lv[s.id] = rankOf(xpOf(wallet.users.get(s.id))).lv;
  return lv;
}

// the latest achievement badge of every human at the table (0 = none)
function badgesAt(t) {
  const bd = {};
  for (const s of t.seats) if (!s.isBot) bd[s.id] = league.badge(s.id);
  return bd;
}

function tableMsg(t, userId) {
  return { t: 'table', table: t.view(userId), cur: t.cur || 'demo', balance: t.wallet.balance(userId), av: avatarsAt(t), lv: ranksAt(t), bd: badgesAt(t) };
}

function broadcastTable(table) {
  for (const c of clients.values()) {
    if (c.tableId === table.id) {
      send(c.ws, tableMsg(table, c.user.id));
    } else if (!c.tableId) {
      send(c.ws, lobbyPayload(c.user.id));
    }
  }
}

function broadcastChat(table, entry) {
  for (const c of clients.values()) if (c.tableId === table.id) send(c.ws, { t: 'chat', m: entry });
}

// ---------- private tables ----------
function newCode() {
  for (;;) {
    let code = '';
    for (let i = 0; i < 6; i++) code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
    if (!tables.has('p_' + code)) return code;
  }
}

function inviteLinkFor(code) {
  if (!botUsername) return null; // client falls back to its own URL (?table=CODE)
  return APP_SHORT_NAME
    ? `https://t.me/${botUsername}/${APP_SHORT_NAME}?startapp=${code}`
    : `https://t.me/${botUsername}?startapp=${code}`;
}

function createPrivateTable(user, ante, game = 'seka', mode = 'podkidnoy') {
  ante = Number(ante);
  if (!GAMES[game]) throw new Error('Невідома гра');
  if (!PRIVATE_ANTES.includes(ante)) throw new Error('Невірне анте');
  const own = [...tables.values()].find((t) => t.isPrivate && t.ownerId === user.id && t.seats.length > 0);
  if (own) throw new Error(`У вас уже є приватний стіл ${own.code}`);
  if ([...tables.values()].filter((t) => t.isPrivate).length >= MAX_PRIVATE_TABLES) {
    throw new Error('Забагато приватних столів, спробуйте пізніше');
  }
  const code = newCode();
  const t = new GAMES[game]({
    id: 'p_' + code, game, mode, name: `Приватний стіл ${code}`, ante, wallet, onChange: broadcastTable, onChat: broadcastChat,
    autoBots: false, isPrivate: true, code, inviteLink: inviteLinkFor(code),
  });
  t.ownerId = user.id;
  tables.set(t.id, t);
  return t;
}

function findByCode(code) {
  const norm = String(code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  return tables.get('p_' + norm) || null;
}

// remove private tables that stayed empty for a while
setInterval(() => {
  const now = Date.now();
  for (const t of tables.values()) {
    if (!t.isPrivate) continue;
    if (t.seats.length > 0) { t.emptySince = null; continue; }
    if (!t.emptySince) t.emptySince = now;
    else if (now - t.emptySince > PRIVATE_EMPTY_TTL_MS) { t.destroy(); tables.delete(t.id); }
  }
}, 60 * 1000).unref();

function joinTable(c, t) {
  if ((t.cur || 'demo') !== (c.mode || 'demo')) throw new Error('Цей стіл в іншому режимі. Змініть режим у профілі');
  if (admin.isDown(t.game) && !t.seatOf(c.user.id)) throw new Error('Ця гра на технічному обслуговуванні. Спробуйте пізніше.');
  if (c.tableId && c.tableId !== t.id) leaveTable(c);
  t.join(c.user);
  c.tableId = t.id;
  send(c.ws, tableMsg(t, c.user.id));
  send(c.ws, { t: 'chatLog', log: t.chatLog });
}

function currentTable(c) {
  const t = tables.get(c.tableId);
  if (!t) throw new Error('Ви не за столом');
  return t;
}

function leaveTable(c) {
  if (!c.tableId) return;
  const t = tables.get(c.tableId);
  c.tableId = null;
  if (t) t.leave(c.user.id);
}

function handleSolo(c, msg) {
  const id = c.user.id;
  if (admin.isDown(msg.game) && msg.op !== 'leave') throw new Error('Ця гра на технічному обслуговуванні. Спробуйте пізніше.');
  if (c.tableId) leaveTable(c); // solo games and a seat at a table don't mix
  const solo = soloOf(c);   // the hub of the current currency
  if (msg.game === 'rocket') return void solo.rocketOp(id, c.user.name, msg);
  if (msg.op === 'state' && SOLO_GAMES[msg.game]) return send(c.ws, solo.snapshot(id));
  if (PIT_GAMES.includes(msg.game)) return void solo.pit(id, msg);
  const op = `${msg.game}.${msg.op}`;
  switch (op) {
    case 'plinko.bet':
      return void solo.plinko(id, { bet: msg.bet, risk: msg.risk, rows: msg.rows });
    case 'crash.bet':
      return void solo.crashStart(id, { bet: msg.bet, auto: msg.auto });
    case 'crash.cashout':
      return void solo.crashCashout(id);
    case 'trade.open':
      return void solo.tradeStart(id, { bet: msg.bet, dir: msg.dir, lev: msg.lev, tp: msg.tp });
    case 'trade.close':
      return void solo.tradeClose(id);
    default:
      throw new Error('unknown message');
  }
}

function pushLobbies() {
  for (const c of clients.values()) if (!c.tableId) send(c.ws, lobbyPayload(c.user.id));
}

// throw a player out: seat, solo round, socket. Used by bans.
function kick(userId, msg) {
  const c = clients.get(userId);
  if (!c) return;
  leaveTable(c);
  solo.release(userId);
  soloStars.release(userId);
  send(c.ws, msg);
  clients.delete(userId);
  clearTimeout(c.dropTimer);
  c.ws.close(4004, 'banned');
}

function tableInfo(t) {
  return {
    id: t.id, game: t.game, name: t.name, ante: t.ante, private: !!t.isPrivate, code: t.code || null, phase: t.phase || null,
    seats: t.seats.map((s) => ({ id: s.id, name: s.name, bot: !!s.isBot, stack: Math.round(s.stack || 0) })),
  };
}

// what the admin may see about the bot's webhook (never the secret; only the host of the url)
function webhookView(i) {
  let host = '';
  try { host = i.url ? new URL(i.url).host : ''; } catch { host = '?'; }
  const ours = !!i.url && i.url.endsWith('/tg/webhook');
  return { host, ours, pending: i.pending_update_count || 0, lastError: i.last_error_message || '', lastErrorTs: (i.last_error_date || 0) * 1000, allowed: i.allowed_updates || [] };
}

function handleAdmin(c, msg) {
  const me = c.user.id;
  const reply = (op, data = {}) => send(c.ws, { t: 'admin', op, ...data });
  const playerView = (id) => admin.player(id, clients.has(id));
  switch (msg.op) {
    case 'overview':
      return reply('overview', admin.overview(clients.size));
    case 'players':
      return reply('players', admin.search(msg.q));
    case 'player':
      return reply('player', playerView(String(msg.id)));
    case 'adjust':   // step 1 of 2: validate and ask for confirmation, nothing is changed yet
      return reply('adjustPending', { pending: admin.prepareAdjust(me, String(msg.id), msg.amount, msg.reason, msg.cur) });
    case 'adjustConfirm': {   // step 2 of 2
      const r = admin.confirmAdjust(me, String(msg.token));
      const target = clients.get(r.id);
      if (target && !target.tableId) send(target.ws, lobbyPayload(r.id));
      return reply('player', { ...playerView(r.id), done: `${r.amount > 0 ? '+' : ''}${r.amount}` });
    }
    case 'flags':
      return reply('flags', { flags: admin.flags() });
    case 'ban': {
      const id = String(msg.id);
      admin.ban(me, id, msg.reason);
      kick(id, { t: 'banned', reason: admin.isBanned(id)?.reason || '' });
      return reply('player', { ...playerView(id), done: 'Забанено' });
    }
    case 'unban': {
      const id = String(msg.id);
      admin.unban(me, id);
      return reply('player', { ...playerView(id), done: 'Розбанено' });
    }
    case 'tables':
      return reply('tables', {
        tables: [...tables.values()].filter((t) => t.humans.length > 0 || t.isPrivate).map(tableInfo)
          .concat([...tables.values()].filter((t) => !t.isPrivate && t.humans.length === 0).map(tableInfo)),
        games: admin.games(),
      });
    case 'closeTable': {
      const t = tables.get(String(msg.id));
      if (!t) throw new Error('Стіл не знайдено');
      for (const s of t.humans) {
        const pc = clients.get(s.id);
        if (pc && pc.tableId === t.id) {
          leaveTable(pc);
          send(pc.ws, { t: 'error', message: 'Стіл закрито адміністратором' });
          send(pc.ws, lobbyPayload(s.id));
        } else t.leave(s.id);
      }
      if (t.isPrivate) { t.destroy(); tables.delete(t.id); }
      admin.log(me, 'close_table', null, { table: t.id, name: t.name });
      return handleAdmin(c, { op: 'tables' });
    }
    case 'maint':
      admin.setMaint(me, String(msg.game), !!msg.on);
      pushLobbies();
      return handleAdmin(c, { op: 'tables' });
    case 'economy':
      return reply('economy', admin.economy());
    case 'setEconomy':
      admin.setEconomy(me, msg.patch);
      return reply('economy', { ...admin.economy(), done: 'Збережено' });
    case 'resetEconomy':
      admin.resetEconomy(me);
      return reply('economy', { ...admin.economy(), done: 'Скинуто до стандартних' });
    case 'announcement':
      return reply('announcement', { ann: admin.announcement() });
    case 'setAnnouncement':
      admin.setAnnouncement(me, msg.text, !!msg.on);
      pushLobbies();
      return reply('announcement', { ann: admin.announcement(), done: msg.on ? 'Оголошення показано гравцям' : 'Оголошення вимкнено' });
    case 'bcPreview':
      return reply('bcPreview', { ...admin.bcPreview(msg.text), status: admin.bcStatus() });
    case 'bcTest':
      return admin.bcTest(me, msg.text).then(() => reply('bcTested')).catch((e) => send(c.ws, { t: 'error', message: e.message }));
    case 'bcSend':
      return reply('bcStatus', { status: admin.bcStart(me, msg.text, msg.confirm) });
    case 'bcStatus':
      return reply('bcStatus', { status: admin.bcStatus() });
    case 'payments':
      return reply('payments', { ...payments.list(), ton: ton.status() });
    case 'tonScan':
      return ton.scan().then((r) => reply('payments', { ...payments.list(), ton: ton.status(), done: r.credited ? `Зараховано переказів: ${r.credited}` : 'Нових переказів немає' }));
    case 'tgInfo':
      return tgApi('getWebhookInfo').then((i) => reply('tgInfo', { info: webhookView(i) })).catch((e) => send(c.ws, { t: 'error', message: e.message }));
    case 'tgWebhook': {   // an explicit, admin-only switch: nothing touches the bot's webhook until this is pressed
      const base = process.env.PUBLIC_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : String(msg.origin || ''));
      if (!/^https:\/\/[a-z0-9.-]+$/i.test(base)) throw new Error('Не вдалося визначити https-адресу застосунку');
      const url = base + '/tg/webhook';
      return (async () => {
        const cur = await tgApi('getWebhookInfo');
        if (cur.url && cur.url !== url && !msg.force) throw new Error(`На боті вже стоїть інший вебхук (${new URL(cur.url).host}). Заміна зупинить його роботу — підтвердіть її окремо.`);
        await tgApi('setWebhook', { url, secret_token: WEBHOOK_SECRET, allowed_updates: ['message', 'pre_checkout_query'], drop_pending_updates: false });
        admin.log(me, 'webhook_set', null, { host: new URL(url).host, replaced: cur.url ? new URL(cur.url).host : '' });
        reply('tgInfo', { info: webhookView(await tgApi('getWebhookInfo')), done: 'Вебхук для платежів увімкнено' });
      })().catch((e) => send(c.ws, { t: 'error', message: e.message }));
    }
    case 'refund':
      return payments.refund(me, String(msg.charge))
        .then((r) => {
          const t = clients.get(r.id);
          if (t && !t.tableId) send(t.ws, lobbyPayload(r.id));
          reply('payments', { ...payments.list(), ton: ton.status(), done: `Повернено ${r.amount} ⭐` });
        })
        .catch((e) => send(c.ws, { t: 'error', message: e.message }));
    case 'log':
      return reply('log', { items: admin.logList(100) });
    default:
      throw new Error('unknown message');
  }
}

const DEMO_ONLY = new Set(['bonus', 'league', 'streakClaim', 'leagueAck', 'quests', 'questClaim', 'case', 'caseOpen', 'friends', 'refClaim', 'createPrivate']);

function handle(c, msg) {
  if (admin.isBanned(c.user.id)) throw new Error('Акаунт заблоковано');
  // no free chips for real value: the rewards exist only in the demo currency
  if (c.mode === 'stars' && DEMO_ONLY.has(msg.t)) throw new Error('Недоступно в ⭐-режимі');
  switch (msg.t) {
    case 'mode': {
      const mode = msg.mode === 'stars' ? 'stars' : 'demo';
      if (mode === 'stars' && !starsAllowed(c.user.id)) throw new Error('⭐-режим поки що в тестуванні');
      if (mode !== c.mode) {
        if (c.tableId || soloOf(c).busy(c.user.id)) throw new Error('Спершу завершіть гру, потім змінюйте режим');
        c.mode = mode;
      }
      return send(c.ws, lobbyPayload(c.user.id));
    }
    case 'tonInfo':   // where to send TON and what it is worth
      if (!starsAllowed(c.user.id)) throw new Error('Поповнення ⭐ поки що в тестуванні');
      if (!/^tg\d+$/.test(c.user.id)) throw new Error('Поповнення працює лише з акаунта Telegram');
      if (!ton.enabled) throw new Error('Поповнення TON ще не налаштоване');
      return ton.tonUsd().catch(() => null).then(() => send(c.ws, { t: 'tonInfo', ...ton.info(c.user.id.slice(2)) }));
    case 'deposit':   // ⭐ top-up: returns an invoice link that the Mini App opens with Telegram.WebApp.openInvoice
      if (!starsAllowed(c.user.id)) throw new Error('Поповнення ⭐ поки що в тестуванні');
      return payments.createInvoice(c.user.id, msg.amount)
        .then((link) => send(c.ws, { t: 'invoice', link, amount: Number(msg.amount) }))
        .catch((e) => send(c.ws, { t: 'error', message: e.message }));
    case 'admin':
      if (!admin.isAdmin(c.user.id)) throw new Error('Немає доступу');
      return handleAdmin(c, msg);
    case 'lobby':
      return send(c.ws, lobbyPayload(c.user.id));
    case 'join': {
      const t = tables.get(msg.tableId);
      if (!t || t.isPrivate) throw new Error('Стіл не знайдено');
      return joinTable(c, t);
    }
    case 'joinCode': {
      const t = findByCode(msg.code);
      if (!t) throw new Error('Стіл з таким кодом не знайдено');
      return joinTable(c, t);
    }
    case 'createPrivate':
      return joinTable(c, createPrivateTable(c.user, msg.ante, msg.game, msg.mode));
    case 'look':
      return currentTable(c).look(c.user.id);
    case 'joinSvara':
      return currentTable(c).joinSvara(c.user.id);
    case 'leave':
      leaveTable(c);
      return send(c.ws, lobbyPayload(c.user.id));
    case 'act':
      return currentTable(c).act(c.user.id, { type: msg.type, to: msg.to, amount: msg.amount, card: msg.card, cards: msg.cards, target: msg.target });
    case 'chat':
      return void currentTable(c).chat(c.user.id, msg.text);
    case 'solo':
      return handleSolo(c, msg);
    case 'addBot':
      return currentTable(c).addBot();
    case 'history':
      return send(c.ws, { t: 'history', items: wallet.history(c.user.id), stats: wallet.stats(c.user.id) });
    case 'prefs':
      wallet.setPrefs(c.user.id, msg.prefs);
      return;
    case 'rg': {
      const id = c.user.id;
      if (msg.op === 'set') rg.set(id, { ...('loss' in msg ? { loss: msg.loss } : {}), ...('mins' in msg ? { mins: msg.mins } : {}) });
      else if (msg.op === 'pause') {
        rg.pause(id, msg.days);
        if (c.tableId) { leaveTable(c); send(c.ws, lobbyPayload(id)); }
      }
      return send(c.ws, { t: 'rg', ...rg.state(id, c.mode) });
    }
    case 'bonus':
      if (!wallet.claimBonus(c.user.id)) throw new Error('Бонус зараз недоступний');
      return send(c.ws, lobbyPayload(c.user.id));
    case 'league':
      return send(c.ws, leagueMsg(c.user.id));
    case 'streakClaim': {
      const r = league.claimStreak(c.user.id);
      return send(c.ws, { ...leagueMsg(c.user.id), claimed: r });
    }
    case 'leagueAck':
      league.ackNote(c.user.id);
      return;
    case 'quests':
      return send(c.ws, { t: 'quests', ...meta.quests(c.user.id), balance: wallet.balance(c.user.id) });
    case 'questClaim': {
      const reward = meta.claimQuest(c.user.id, String(msg.id));
      return send(c.ws, { t: 'quests', ...meta.quests(c.user.id), balance: wallet.balance(c.user.id), claimed: reward });
    }
    case 'case':
      return send(c.ws, { t: 'case', ...meta.caseStatus(c.user.id), balance: wallet.balance(c.user.id) });
    case 'caseOpen': {
      const res = meta.caseOpen(c.user.id);
      return send(c.ws, { t: 'caseResult', ...res, next: meta.caseStatus(c.user.id), balance: wallet.balance(c.user.id) });
    }
    case 'friends':
      return send(c.ws, { t: 'friends', ...meta.friends(c.user.id), link: inviteLinkFor('r_' + c.user.id), balance: wallet.balance(c.user.id) });
    case 'refClaim': {
      const amount = meta.claimRef(c.user.id);
      return send(c.ws, { t: 'friends', ...meta.friends(c.user.id), link: inviteLinkFor('r_' + c.user.id), balance: wallet.balance(c.user.id), claimed: amount });
    }
    default:
      throw new Error('unknown message');
  }
}

// ---------- HTTP + WS ----------
const app = express();
app.disable('x-powered-by');
app.get('/health', (_req, res) => res.json({ ok: true }));
// Telegram → us: only payment events matter here (pre_checkout_query, successful_payment); everything else is acknowledged and ignored.
app.post('/tg/webhook', express.json({ limit: '100kb' }), async (req, res) => {
  const got = String(req.get('x-telegram-bot-api-secret-token') || '');
  if (!WEBHOOK_SECRET || got.length !== WEBHOOK_SECRET.length || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(WEBHOOK_SECRET))) return res.sendStatus(403);
  const u = req.body || {};
  try {
    if (u.pre_checkout_query) {
      const q = u.pre_checkout_query;
      const r = payments.preCheckout(q);
      await tgApi('answerPreCheckoutQuery', r.ok ? { pre_checkout_query_id: q.id, ok: true } : { pre_checkout_query_id: q.id, ok: false, error_message: r.error });
    } else if (u.message?.successful_payment) {
      payments.paid(u.message.from, u.message.successful_payment);
    }
    res.sendStatus(200);
  } catch (e) {
    console.error('tg webhook failed:', e.message);
    // a failed credit must be retried by Telegram (the charge id makes a retry safe); a failed answer cannot be fixed by a retry
    res.sendStatus(u.message?.successful_payment ? 500 : 200);
  }
});
// Never let Telegram's webview keep a stale client: index.html is always revalidated and
// points to versioned app.js/style.css, so every deploy is picked up on the next open.
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const BUILD = (process.env.RAILWAY_GIT_COMMIT_SHA || String(Date.now())).slice(0, 10);
const indexHtml = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8')
  .replace('href="style.css"', `href="style.css?v=${BUILD}"`)
  .replace('src="app.js"', `src="app.js?v=${BUILD}"`)
  .replace('src="solo.js"', `src="solo.js?v=${BUILD}"`)
  .replace('src="pit.js"', `src="pit.js?v=${BUILD}"`)
  .replace('src="rocket.js"', `src="rocket.js?v=${BUILD}"`)
  .replace('src="meta.js"', `src="meta.js?v=${BUILD}"`)
  .replace('src="league.js"', `src="league.js?v=${BUILD}"`)
  .replace('src="admin.js"', `src="admin.js?v=${BUILD}"`)
  .replace('src="fx.js"', `src="fx.js?v=${BUILD}"`)
  .replace('src="sfx.js"', `src="sfx.js?v=${BUILD}"`)
  .replace('src="piramida-motion.js"', `src="piramida-motion.js?v=${BUILD}"`);
const sendIndex = (_req, res) => {
  res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.type('html').send(indexHtml);
};
app.get(['/', '/index.html'], sendIndex);
app.use(express.static(PUBLIC_DIR, {
  index: false,
  setHeaders: (res, file) => res.set('Cache-Control', /[\\/]bg[\\/]/.test(file) ? 'public, max-age=86400' : 'no-cache'), // the background video is big and rarely changes
}));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 16 * 1024 });

wss.on('connection', (ws, req) => {
  let c = null;
  const authTimeout = setTimeout(() => !c && ws.close(4001, 'auth timeout'), 10000);

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (!c) {
      if (msg.t !== 'auth') return;
      let user = validateInitData(msg.initData, BOT_TOKEN);
      if (!user && DEV_MODE && msg.dev?.id) {
        user = { id: 'dev' + String(msg.dev.id).slice(0, 32), name: String(msg.dev.name || 'Dev').slice(0, 32), photo: cleanPhoto(msg.dev.photo) };
      }
      if (!user) {
        send(ws, { t: 'error', message: 'Не вдалося авторизуватися через Telegram' });
        return ws.close(4003, 'unauthorized');
      }
      clearTimeout(authTimeout);
      const ban = admin.isBanned(user.id);
      if (ban) {
        send(ws, { t: 'banned', reason: ban.reason || '' });
        return ws.close(4004, 'banned');
      }
      const isNew = !wallet.users.has(user.id);
      wallet.get(user.id);
      wallet.setName(user.id, user.name);
      wallet.setPhoto(user.id, user.photo);
      if (isNew && msg.ref) meta.attach(user.id, String(msg.ref).replace(/^r_/, '')); // opened through an invite link
      if (isNew) admin.onNew(user.id); else admin.touch(user.id);
      const prev = clients.get(user.id);
      if (prev) {
        // same user opened the app again: take over the session, keep the seat
        clearTimeout(prev.dropTimer);
        prev.ws.removeAllListeners('close');
        prev.ws.close(4000, 'replaced');
        c = { ws, user, tableId: prev.tableId, mode: prev.mode || 'demo' };
      } else {
        c = { ws, user, tableId: null, mode: 'demo' };
      }
      clients.set(user.id, c);
      rg.open(user.id);
      admin.fingerprint(user.id, req);
      send(ws, { t: 'hello', user, devMode: DEV_MODE, isAdmin: admin.isAdmin(user.id) });
      if ((Number(msg.v) || 0) < MIN_CLIENT_VERSION) {
        // a cached old client: it can't show blind cards etc. — ask to reopen
        send(ws, { t: 'error', message: 'Вийшла нова версія гри. Закрийте її повністю і відкрийте знову.' });
      }
      if (c.tableId) {
        send(ws, tableMsg(tables.get(c.tableId), user.id));
        send(ws, { t: 'chatLog', log: tables.get(c.tableId).chatLog });
      }
      else send(ws, lobbyPayload(user.id));
      return;
    }
    try {
      handle(c, msg);
    } catch (e) {
      send(ws, { t: 'error', message: e.message });
    }
  });

  ws.on('close', () => {
    clearTimeout(authTimeout);
    if (!c) return;
    if (clients.get(c.user.id) !== c) return;
    // grace period: phones drop sockets when the app is minimised
    const gone = c;
    gone.dropTimer = setTimeout(() => {
      if (clients.get(gone.user.id) === gone) {
        leaveTable(gone);
        rg.close(gone.user.id);
        clients.delete(gone.user.id);
        solo.release(gone.user.id);
        soloStars.release(gone.user.id);
      }
    }, 20000);
  });
});

// keep connections alive behind proxies
setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 30000);
wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
});

// learn the bot's @username for invite links
async function loadBotUsername() {
  if (botUsername || !BOT_TOKEN) return;
  try {
    const r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/getMe`);
    const j = await r.json();
    if (j.ok) {
      botUsername = j.result.username;
      for (const t of tables.values()) if (t.isPrivate) t.inviteLink = inviteLinkFor(t.code);
      console.log(`Bot username: @${botUsername}`);
    }
  } catch (e) {
    console.warn('getMe failed:', e.message);
  }
}
loadBotUsername();

const listen = () => server.listen(PORT, () => { console.log(`Piramida server on :${PORT}${DEV_MODE ? ' (DEV_MODE)' : ''}`); ton.start(); });
if (!store) listen();
else {
  // load balances from Postgres before the first player connects; if the database stays down the game
  // starts from the JSON backup (written on every change) and the database catches up when it returns
  (async () => {
    for (let i = 1; i <= 5; i++) {
      try { await wallet.init(); break; } catch (e) {
        console.error(`wallet: database init failed (${i}/5): ${e.message}`);
        if (i < 5) await new Promise((r) => setTimeout(r, 2000 * i));
        else { console.error('wallet: starting from the JSON backup, database will catch up'); wallet._all = true; wallet._schedule(5000); }
      }
    }
    listen();
  })();
}

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, async () => {
    try { admin.flush(); } catch { /* best effort */ }
    try { await Promise.race([wallet.close(), new Promise((r) => setTimeout(r, 4000))]); } catch { /* best effort */ }
    process.exit(0);
  });
}

module.exports = { server, tables, wallet, solo, meta, admin };
