'use strict';
const http = require('http');
const path = require('path');
const express = require('express');
const { WebSocketServer } = require('ws');
const { validateInitData } = require('./auth');
const { Wallet } = require('./wallet');
const { Table } = require('./table');

const PORT = Number(process.env.PORT) || 3000;
const BOT_TOKEN = process.env.BOT_TOKEN || '';
const DEV_MODE = process.env.DEV_MODE === '1';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');

if (!BOT_TOKEN && !DEV_MODE) {
  console.warn('BOT_TOKEN is not set and DEV_MODE is off — nobody will be able to log in.');
}

const wallet = new Wallet(path.join(DATA_DIR, 'wallet.json'));
const clients = new Map(); // userId -> { ws, user, tableId }

const TABLE_DEFS = [
  { id: 'seka10', game: 'seka', name: 'Новачки', ante: 10 },
  { id: 'seka50', game: 'seka', name: 'Середній', ante: 50 },
  { id: 'seka200', game: 'seka', name: 'Хайролери', ante: 200 },
];

const tables = new Map(
  TABLE_DEFS.map((d) => [d.id, new Table({ ...d, wallet, onChange: broadcastTable })]),
);

function send(ws, msg) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

function lobbyPayload(userId) {
  return {
    t: 'lobby',
    balance: wallet.balance(userId),
    bonus: wallet.bonusStatus(userId),
    tables: [...tables.values()].map((t) => t.summary()),
  };
}

function broadcastTable(table) {
  for (const c of clients.values()) {
    if (c.tableId === table.id) {
      send(c.ws, { t: 'table', table: table.view(c.user.id) });
    } else if (!c.tableId) {
      send(c.ws, lobbyPayload(c.user.id));
    }
  }
}

function leaveTable(c) {
  if (!c.tableId) return;
  const t = tables.get(c.tableId);
  c.tableId = null;
  if (t) t.leave(c.user.id);
}

function handle(c, msg) {
  switch (msg.t) {
    case 'lobby':
      return send(c.ws, lobbyPayload(c.user.id));
    case 'join': {
      const t = tables.get(msg.tableId);
      if (!t) throw new Error('Стіл не знайдено');
      if (c.tableId && c.tableId !== t.id) leaveTable(c);
      t.join(c.user);
      c.tableId = t.id;
      return send(c.ws, { t: 'table', table: t.view(c.user.id) });
    }
    case 'leave':
      leaveTable(c);
      return send(c.ws, lobbyPayload(c.user.id));
    case 'act': {
      const t = tables.get(c.tableId);
      if (!t) throw new Error('Ви не за столом');
      return t.act(c.user.id, { type: msg.type, to: msg.to });
    }
    case 'addBot': {
      const t = tables.get(c.tableId);
      if (!t) throw new Error('Ви не за столом');
      return t.addBot();
    }
    case 'bonus':
      if (!wallet.claimBonus(c.user.id)) throw new Error('Бонус зараз недоступний');
      return send(c.ws, lobbyPayload(c.user.id));
    default:
      throw new Error('unknown message');
  }
}

// ---------- HTTP + WS ----------
const app = express();
app.disable('x-powered-by');
app.get('/health', (_req, res) => res.json({ ok: true }));
app.use(express.static(path.join(__dirname, '..', 'public'), { maxAge: '1h' }));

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
      if (c.tableId) send(ws, { t: 'table', table: tables.get(c.tableId).view(user.id) });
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

server.listen(PORT, () => console.log(`Piramida server on :${PORT}${DEV_MODE ? ' (DEV_MODE)' : ''}`));

module.exports = { server, tables, wallet };
