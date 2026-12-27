'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Wallet, START_BALANCE } = require('../server/wallet');

// in-memory stand-in for PgStore, with failure injection
class FakeStore {
  constructor() { this.users = new Map(); this.ledger = []; this.fail = false; this.commits = 0; }
  async init() {}
  async loadUsers() { return [...this.users].map(([id, r]) => ({ id, balance: r.balance, data: r.data })); }
  async commit(users, ledger) {
    if (this.fail) throw new Error('db down');
    this.commits++;
    for (const u of users) this.users.set(u.id, { balance: u.balance, data: JSON.parse(JSON.stringify(u.data)) });
    this.ledger.push(...ledger.map((l) => ({ ...l })));
  }
}
const mk = (store) => new Wallet(null, { store, flushMs: 5 });
const sumFor = (store, id) => store.ledger.filter((l) => l.id === id).reduce((s, l) => s + l.delta, 0);

test('ledger: every take/give is recorded with its reason and reconciles with the balance', async () => {
  const store = new FakeStore(), w = mk(store);
  await w.init();
  w.get('a');
  w.take('a', 300, 'buy_in');
  w.give('a', 120, 'cash_out');
  w.claimBonus('a');                 // not available (balance high) → no entry
  await w.flush();
  assert.equal(store.users.get('a').balance, START_BALANCE - 300 + 120);
  assert.deepEqual(store.ledger.map((l) => l.reason), ['open', 'buy_in', 'cash_out']);
  assert.equal(sumFor(store, 'a'), store.users.get('a').balance);
  const last = store.ledger[store.ledger.length - 1];
  assert.equal(last.after, store.users.get('a').balance);
});

test('ledger: a balance change outside take/give becomes an adjust row', async () => {
  const store = new FakeStore(), w = mk(store);
  await w.init();
  w.give('b', 50, 'quest');
  await w.flush();
  w.get('b').balance += 777;         // a rogue mutation
  w._save('b');
  await w.flush();
  const adj = store.ledger.filter((l) => l.reason === 'adjust');
  assert.equal(adj.length, 1);
  assert.equal(adj[0].delta, 777);
  assert.equal(sumFor(store, 'b'), store.users.get('b').balance);
});

test('ledger: take() cannot go below zero and logs only what was taken', async () => {
  const store = new FakeStore(), w = mk(store);
  await w.init();
  w.get('c').balance = 40;
  w._save('c');
  await w.flush();
  assert.equal(w.take('c', 100, 'solo_bet'), 40);
  await w.flush();
  const bet = store.ledger.filter((l) => l.reason === 'solo_bet');
  assert.deepEqual(bet.map((l) => l.delta), [-40]);
  assert.equal(sumFor(store, 'c'), 0);
});

test('database down: the game keeps working, the queue is kept and caught up later', async () => {
  const store = new FakeStore(), w = mk(store);
  await w.init();
  w.get('d');
  await w.flush();
  store.fail = true;
  w.take('d', 100, 'rocket_bet');
  w.give('d', 250, 'rocket_win');
  await w.flush();
  assert.equal(w.balance('d'), START_BALANCE + 150);        // memory is the truth while the db is down
  assert.ok(w.dbStatus().error);
  assert.equal(store.users.get('d').balance, START_BALANCE); // nothing lost, nothing written
  store.fail = false;
  await w.flush();
  assert.equal(w.dbStatus().error, null);
  assert.equal(store.users.get('d').balance, START_BALANCE + 150);
  assert.deepEqual(store.ledger.filter((l) => l.id === 'd').map((l) => l.reason), ['open', 'rocket_bet', 'rocket_win']);
  assert.equal(sumFor(store, 'd'), START_BALANCE + 150);
});

test('restart: the database wins and keeps profile data', async () => {
  const store = new FakeStore(), w1 = mk(store);
  await w1.init();
  w1.setName('e', 'Олена');
  w1.give('e', 10, 'quest');
  w1.recordHand('e', { ts: 1, game: 'poker', table: 't', private: false, ante: 20, delta: 30, won: true });
  await w1.flush();
  const w2 = mk(store);
  await w2.init();
  assert.equal(w2.balance('e'), START_BALANCE + 10);
  assert.equal(w2.get('e').name, 'Олена');
  assert.equal(w2.stats('e').hands, 1);
  assert.equal(w2.get('e').turn, 20);
  const before = store.ledger.length;
  await w2.flush();
  assert.equal(store.ledger.length, before, 'reloading writes no ledger rows');
});

test('first run: an empty database is seeded from the existing users as import rows', async () => {
  const store = new FakeStore(), w = mk(store);
  w.users.set('old', { balance: 4321, lastBonus: 0, created: 1, name: 'Старий' });
  await w.init();
  assert.equal(store.users.get('old').balance, 4321);
  assert.deepEqual(store.ledger.map((l) => [l.id, l.delta, l.reason]), [['old', 4321, 'import']]);
});

test('no store: wallet behaves as before', async () => {
  const w = new Wallet(null);
  w.give('x', 5);
  assert.equal(w.balance('x'), START_BALANCE + 5);
  await w.init(); await w.flush(); await w.close();
});
