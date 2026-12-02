'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Table } = require('../server/table');
const { Wallet } = require('../server/wallet');

// Plays many hands with random human actions and checks that chips are never created or lost.
test('table conserves chips over many random hands (incl. svara and leaving)', async () => {
  const wallet = new Wallet(null);
  const users = ['a', 'b', 'c', 'd'].map((id) => ({ id, name: id.toUpperCase() }));
  const total = () => users.reduce((s, u) => s + wallet.balance(u.id), 0)
    + table.seats.reduce((s, x) => s + x.stack, 0)
    + (table.hand && !table.hand.finished ? table.hand.pot - 0 : 0);

  let hands = 0, svaras = 0, svaraJoins = 0, acting = false;
  const table = new Table({
    id: 't', name: 'T', ante: 10, wallet, autoBots: false,
    turnMs: 50, startDelayMs: 1, resultMs: 1, svaraJoinMs: 1, botDelayMs: [1, 2],
    onChange: (t) => {
      if (t.phase === 'result' && t.svara) {
        for (const u of users) if (t.canJoinSvara(u.id) && Math.random() < 0.3) { svaraJoins++; t.joinSvara(u.id); }
        return;
      }
      if (acting || t.phase !== 'playing' || !t.hand || t.hand.finished) return;
      for (const u of users) if (Math.random() < 0.2) t.hand.look(u.id);
      const cur = t.hand.currentPlayer();
      const legal = t.hand.legalActions(cur.id);
      const r = Math.random();
      acting = true;
      setImmediate(() => {
        acting = false;
        if (t.hand?.currentPlayer()?.id !== cur.id) return;
        try {
          if (r < 0.12) t.act(cur.id, { type: 'fold' });
          else if (r < 0.3 && legal.canReveal) t.act(cur.id, { type: 'reveal' });
          else if (r < 0.35 && legal.canRaise) t.act(cur.id, { type: 'raise', to: legal.raiseMin });
          else t.act(cur.id, { type: 'call' });
        } catch (e) { /* state moved on */ }
      });
    },
  });

  // history: every finished hand's per-player deltas must sum to zero (all players are human here)
  let historyBatches = 0;
  const origRecord = table._recordHistory.bind(table);
  table._recordHistory = (result, hand) => {
    const batch = [];
    const rec = wallet.recordHand.bind(wallet);
    wallet.recordHand = (id, e) => { batch.push(e); rec(id, e); };
    origRecord(result, hand);
    wallet.recordHand = rec;
    if (batch.length) {
      historyBatches++;
      assert.equal(batch.reduce((x, e) => x + e.delta, 0), 0, 'history deltas must net to zero');
      assert.ok(batch.some((e) => e.won), 'someone won');
    }
  };

  const start = users.length * 1000;
  for (const u of users) table.join(u);
  const origFinish = table._finishResult.bind(table);
  table._finishResult = () => {
    hands++;
    if (table.lastResult?.type === 'svara') svaras++;
    // chips in seats + wallet + carried svara pot must equal the starting total
    const carried = table.lastResult?.type === 'svara' ? table.lastResult.pot : 0;
    const sum = users.reduce((s, u) => s + wallet.balance(u.id), 0) + table.seats.reduce((s, x) => s + x.stack, 0) + carried;
    assert.equal(sum, start, `chip leak after hand ${hands}`);
    return origFinish();
  };

  await new Promise((resolve) => {
    const check = setInterval(() => {
      if (hands === 60) table.leave('d');
      if (hands === 199) assert.ok(historyBatches > 50, 'hands were recorded');         // someone walks away mid-session
      if (hands >= 200) { clearInterval(check); resolve(); }
    }, 5);
  });
  table.destroy();
  assert.ok(hands >= 200);
  assert.ok(total() > 0);
  console.log(`  played ${hands} hands, ${svaras} svaras, ${svaraJoins} svara buy-ins`);
});

test('svara buy-in: costs half the pot, only for players outside the tie', () => {
  const wallet = new Wallet(null);
  const t = new Table({ id: 'x', name: 'X', ante: 10, wallet, autoBots: false, startDelayMs: 1e9 });
  for (const id of ['a', 'b', 'c']) t.join({ id, name: id });
  t.phase = 'result';
  t.svara = { ids: ['a', 'b'], origIds: ['a', 'b'], pot: 101, joinCost: 51 };
  assert.equal(t.canJoinSvara('a'), false);
  assert.equal(t.canJoinSvara('c'), true);
  const before = t.seatOf('c').stack;
  t.joinSvara('c');
  assert.equal(t.seatOf('c').stack, before - 51);
  assert.equal(t.svara.pot, 152);
  assert.deepEqual(t.svara.ids, ['a', 'b', 'c']);
  assert.throws(() => t.joinSvara('c'), /не можна/);
  t.destroy();
});

test('wallet stores only well-formed look & feel prefs', () => {
  const { Wallet } = require('../server/wallet');
  const w = new Wallet(require('path').join(require('os').tmpdir(), `w-${Date.now()}-${Math.random()}.json`));
  assert.equal(w.prefs('u'), null);
  const saved = w.setPrefs('u', { theme: 'ruby', felt: 'green', back: '<script>', face: 'ivory', junk: 'x' });
  assert.deepEqual(saved, { theme: 'ruby', felt: 'green', face: 'ivory' });
  assert.deepEqual(w.prefs('u'), saved);
});
