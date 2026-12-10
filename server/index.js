'use strict';
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const { WebSocketServer } = require('ws');
const { validateInitData } = require('./auth');
const { Wallet } = require('./wallet');
const { Table } = require('./table');
const { OchkoTable } = require('./ochko-table');
const { DurakTable } = require('./durak-table');
const { BuraTable } = require('./bura-table');
const { BlackjackTable } = require('./blackjack-table');
const { PokerTable } = require('./poker-table');
const { SoloHub, GAMES: SOLO_GAMES, PIT_GAMES } = require('./solo');
const { Meta } = require('./meta');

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

const wallet = new Wallet(path.join(DATA_DIR, 'wallet.json'));
const meta = new Meta({ wallet }); // tasks, daily case, referrals, LIVE strip (listens to wallet.recordHand)
const clients = new Map(); // userId -> { ws, user, tableId }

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

const tables = new Map(
  TABLE_DEFS.map((d) => [d.id, new GAMES[d.game]({ ...d, wallet, onChange: broadcastTable, onChat: broadcastChat,
    ...(process.env.BOT_FAST ? { botDelayMs: [150, 300] } : {}) })]), // BOT_FAST: quick bots for UI tests
);

// solo games against the house (Plinko, Ракета, Вгору/Вниз and the table-style games); rounds live on server timers
const solo = new SoloHub({
  wallet,
  emit: (userId, msg) => {
    const c = clients.get(userId);
    if (!c) return false;
    send(c.ws, msg);
    return true;
  },
});

function send(ws, msg) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

function lobbyPayload(userId) {
  return {
    t: 'lobby',
    balance: wallet.balance(userId),
    bonus: wallet.bonusStatus(userId),
    stats: wallet.stats(userId),
    prefs: wallet.prefs(userId),
    meta: { ready: meta.readyCount(userId), caseReady: meta.caseStatus(userId).available, live: meta.liveFeed(10) },
    tables: [...tables.values()].filter((t) => !t.isPrivate).map((t) => t.summary()),
  };
}

function broadcastTable(table) {
  for (const c of clients.values()) {
    if (c.tableId === table.id) {
      send(c.ws, { t: 'table', table: table.view(c.user.id), balance: wallet.balance(c.user.id) });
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
  if (c.tableId && c.tableId !== t.id) leaveTable(c);
  t.join(c.user);
  c.tableId = t.id;
  send(c.ws, { t: 'table', table: t.view(c.user.id), balance: wallet.balance(c.user.id) });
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
  if (c.tableId) leaveTable(c); // solo games and a seat at a table don't mix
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

function handle(c, msg) {
  switch (msg.t) {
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
    case 'bonus':
      if (!wallet.claimBonus(c.user.id)) throw new Error('Бонус зараз недоступний');
      return send(c.ws, lobbyPayload(c.user.id));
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

wss.on('connection', (ws) => {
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
        user = { id: 'dev' + String(msg.dev.id).slice(0, 32), name: String(msg.dev.name || 'Dev').slice(0, 32) };
      }
      if (!user) {
        send(ws, { t: 'error', message: 'Не вдалося авторизуватися через Telegram' });
        return ws.close(4003, 'unauthorized');
      }
      clearTimeout(authTimeout);
      const isNew = !wallet.users.has(user.id);
      wallet.get(user.id);
      wallet.setName(user.id, user.name);
      if (isNew && msg.ref) meta.attach(user.id, String(msg.ref).replace(/^r_/, '')); // opened through an invite link
      const prev = clients.get(user.id);
      if (prev) {
        // same user opened the app again: take over the session, keep the seat
        clearTimeout(prev.dropTimer);
        prev.ws.removeAllListeners('close');
        prev.ws.close(4000, 'replaced');
        c = { ws, user, tableId: prev.tableId };
      } else {
        c = { ws, user, tableId: null };
      }
      clients.set(user.id, c);
      send(ws, { t: 'hello', user, devMode: DEV_MODE });
      if ((Number(msg.v) || 0) < MIN_CLIENT_VERSION) {
        // a cached old client: it can't show blind cards etc. — ask to reopen
        send(ws, { t: 'error', message: 'Вийшла нова версія гри. Закрийте її повністю і відкрийте знову.' });
      }
      if (c.tableId) {
        send(ws, { t: 'table', table: tables.get(c.tableId).view(user.id), balance: wallet.balance(user.id) });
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
        clients.delete(gone.user.id);
        solo.release(gone.user.id);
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

server.listen(PORT, () => console.log(`Piramida server on :${PORT}${DEV_MODE ? ' (DEV_MODE)' : ''}`));

module.exports = { server, tables, wallet, solo, meta };
