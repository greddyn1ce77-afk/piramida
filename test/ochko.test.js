'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { OchkoHand, handInfo, botBet, botMove } = require('../server/ochko');
const { OchkoTable } = require('../server/ochko-table');
const { Wallet } = require('../server/wallet');

test('hand values: golden, blackjack, ordinary, bust', () => {
  assert.equal(handInfo(['AS', 'AH']).kind, 'golden');
  assert.equal(handInfo(['AS', 'KH']).kind, 'blackjack');
  assert.equal(handInfo(['AS', '10H']).kind, 'blackjack');
  assert.deepEqual(handInfo(['6S', '7H', '8D']), { kind: 'points', rank: 1, points: 21, label: '21 очко' });
  assert.equal(handInfo(['AS', '6H', '8D']).kind, 'bust'); // ace is never reduced: 25
  assert.equal(handInfo(['AS', 'AH', '6D']).kind, 'bust'); // golden only counts on the first two cards
  assert.equal(handInfo(['9S', 'QH']).points, 19);
});

// Deal order: round 1 → each bettor in turn order, then banker; round 2 the same. Then draws.
function game(deckFront, { stacks = [1000, 1000, 1000], ante = 10 } = {}) {
  const filler = ['6S', '6H', '6D', '6C', '7S', '7H', '7D', '7C', '8S', '8H', '8D', '8C'];
  const seats = ['B', 'P1', 'P2'].slice(0, stacks.length).map((id, i) => ({ id, name: id, stack: stacks[i] }));
  return new OchkoHand({ seats, bankerId: 'B', ante, deck: [...deckFront, ...filler] });
}

test('banker natural ends the hand: everyone loses, golden beats banker blackjack', () => {
  // P1, P2 get (9,9) and (AS,AH golden); banker gets AS+KD blackjack
  // round 1: P1=9S, P2=AS, B=AD ; round 2: P1=9H, P2=AH, B=KD
  const h = game(['9S', 'AS', 'AD', '9H', 'AH', 'KD']);
  h.bet('P1', 20);
  h.bet('P2', 20);
  assert.ok(h.finished);
  const r = h.result;
  assert.equal(r.rows.find((x) => x.id === 'P1').delta, -20);
  assert.equal(r.rows.find((x) => x.id === 'P2').delta, 40); // golden 2:1 beats banker blackjack
  assert.equal(r.banker.delta, -20);
});

test('banker golden: tie with player golden goes to the banker; golden beats everything else', () => {
  // P1 = AS+AH golden, banker = AD+AC golden → tie, banker wins
  const g = game(['AS', 'AD', 'AH', 'AC'], { stacks: [1000, 1000] });
  g.bet('P1', 10);
  assert.ok(g.finished);
  assert.equal(g.result.rows[0].delta, -10);
  assert.equal(g.result.banker.delta, 10);
  // P1 = AS+KH blackjack loses to banker golden
  const g2 = game(['AS', 'AD', 'KH', 'AC'], { stacks: [1000, 1000] });
  g2.bet('P1', 10);
  assert.equal(g2.result.rows[0].delta, -10);
});

test('player bust loses at once; banker plays last; compare, ties to banker', () => {
  // P1: 10S,KH=20 ; P2: 9S,QH=19 ; banker: 8S,KD... build explicitly
  // round1: P1=10S P2=9S B=8D ; round2: P1=KH P2=QH B=10D(18)
  const h = game(['10S', '9S', '8D', 'KH', 'QH', '10D', '6C']);
  h.bet('P1', 10);
  h.bet('P2', 10);
  assert.equal(h.phase, 'playing');
  assert.equal(h.turnId, 'P1');
  h.act('P1', { type: 'stand' });
  assert.equal(h.turnId, 'P2');
  h.act('P2', { type: 'hit' }); // 19 + 6 = 25 → bust (next filler card is 6S… deck order: after dealt cards comes '6C')
  assert.equal(h.get('P2').status, 'bust');
  assert.equal(h.turnId, 'B'); // banker 18 now
  h.act('B', { type: 'stand' });
  assert.ok(h.finished);
  const rows = Object.fromEntries(h.result.rows.map((x) => [x.id, x]));
  assert.equal(rows.P1.outcome, 'win'); // 20 > 18
  assert.equal(rows.P1.delta, 10);
  assert.equal(rows.P2.outcome, 'bust');
  assert.equal(rows.P2.delta, -10);
  assert.equal(h.result.banker.delta, 0);
});

test('tie goes to the banker; banker bust pays everyone still in', () => {
  // P1 = 10S+8H=18, banker = 9D+9C=18 → banker wins tie
  let h = game(['10S', '9D', '8H', '9C'], { stacks: [1000, 1000] });
  h.bet('P1', 10);
  h.act('P1', { type: 'stand' });
  h.act('B', { type: 'stand' });
  assert.equal(h.result.rows[0].delta, -10);
  // banker 9D+9C=18 hits 10 → bust; P1 18 wins
  h = game(['10S', '9D', '8H', '9C', 'KD'], { stacks: [1000, 1000] });
  h.bet('P1', 10);
  h.act('P1', { type: 'stand' });
  h.act('B', { type: 'hit' });
  assert.equal(h.result.rows[0].delta, 10);
  assert.equal(h.result.banker.delta, -10);
});

test('blackjack pays 3:2, auto-stand at 21, natural skips the turn', () => {
  // P1 = AS+KH blackjack; banker 10D+7C=17 stands → P1 wins 15
  const h = game(['AS', '10D', 'KH', '7C'], { stacks: [1000, 1000] });
  h.bet('P1', 10);
  assert.equal(h.get('P1').status, 'natural');
  assert.equal(h.turnId, 'B'); // players have nothing to do
  h.act('B', { type: 'stand' });
  assert.equal(h.result.rows[0].delta, 15);
  // 21 by drawing: 6+7=13, +8=21 → stands automatically
  const g = game(['6S', '10D', '7H', '9C', '8D'], { stacks: [1000, 1000] });
  g.bet('P1', 10);
  g.act('P1', { type: 'hit' });
  assert.equal(g.get('P1').status, 'stand');
  assert.equal(g.turnId, 'B');
});

test('banker pool caps payouts, chips are conserved', () => {
  // banker has only 30 left; two golden players bet 10 each (2:1 = 20 each) but the pool is 30
  const h = game(['AS', 'AH', '10D', 'AC', 'AD', '9C'], { stacks: [30, 1000, 1000], ante: 10 });
  const before = h.players.reduce((s, p) => s + p.stack, 0);
  h.bet('P1', 10);
  h.bet('P2', 10);
  h.act('B', { type: 'stand' });
  const after = h.players.reduce((s, p) => s + p.stack, 0);
  assert.equal(after, before);
  assert.ok(h.get('B').stack >= 0);
});

test('bet validation and sit-out', () => {
  const h = game(['9S', '9D', '9H', '9C'], { stacks: [1000, 1000] });
  assert.throws(() => h.bet('P1', 15));
  assert.throws(() => h.bet('P1', 5));
  assert.throws(() => h.bet('B', 10));
  h.skip('P1');
  assert.ok(h.finished);
  assert.equal(h.result.type, 'cancel');
});

test('fuzz: 6000 random hands never create or lose chips', () => {
  for (let i = 0; i < 6000; i++) {
    const n = 2 + (i % 5);
    const stacks = Array.from({ length: n }, () => 20 + Math.floor(Math.random() * 60) * 10);
    const seats = stacks.map((s, k) => ({ id: 'p' + k, name: 'p' + k, stack: s }));
    const h = new OchkoHand({ seats, bankerId: 'p' + (i % n), ante: 10 });
    const total = stacks.reduce((a, b) => a + b, 0);
    for (const p of h.order) {
      if (p.status !== 'betting') continue;
      if (Math.random() < 0.15) h.skip(p.id);
      else h.bet(p.id, h.minBet + 10 * Math.floor(Math.random() * ((h.maxFor(p) - h.minBet) / 10 + 1)));
    }
    if (h.phase === 'betting') h.closeBetting();
    let guard = 0;
    while (!h.finished && guard++ < 100) {
      const id = h.turnId;
      const r = Math.random();
      try { h.act(id, { type: r < 0.5 ? 'hit' : 'stand' }); } catch { h.forceAct(id); }
    }
    assert.ok(h.finished, 'hand finishes');
    assert.equal(h.players.reduce((s, p) => s + p.stack, 0), total, 'chips conserved');
    assert.ok(h.players.every((p) => p.stack >= 0));
    if (h.result.type === 'settled') {
      const net = h.result.rows.reduce((s, x) => s + x.delta, 0) + h.result.banker.delta;
      assert.equal(net, 0, 'row deltas net to zero');
    }
  }
});

test('hidden cards: others never see my cards before the end', () => {
  const h = game(['9S', '8S', '8D', '9H', '7H', '7D']);
  h.bet('P1', 10);
  h.bet('P2', 10);
  const v = h.view('P1');
  assert.deepEqual(v.players.find((p) => p.id === 'P2').cards, [null, null]);
  assert.deepEqual(v.players.find((p) => p.id === 'B').cards, [null, null]);
  assert.ok(v.players.find((p) => p.id === 'P1').cards.every(Boolean));
});

test('table conserves chips over many hands with humans, bots and walkers', async () => {
  const wallet = new Wallet(null);
  const users = ['a', 'b', 'c'].map((id) => ({ id, name: id.toUpperCase() }));
  let hands = 0, acting = false;
  const table = new OchkoTable({
    id: 'o', name: 'O', ante: 10, wallet, autoBots: false, turnMs: 30, betMs: 40, startDelayMs: 1, resultMs: 1,
    botDelayMs: [1, 2],
    onChange: (t) => {
      if (acting || t.phase !== 'playing' || !t.hand || t.hand.finished) return;
      acting = true;
      setImmediate(() => {
        acting = false;
        const h = t.hand;
        if (!h || h.finished) return;
        for (const u of users) {
          const legal = h.view(u.id).legal;
          if (!legal) continue;
          try {
            if (legal.canBet) t.act(u.id, Math.random() < 0.1 ? { type: 'skip' } : { type: 'bet', amount: legal.minBet });
            else t.act(u.id, { type: Math.random() < 0.5 ? 'hit' : 'stand' });
          } catch { /* state moved on */ }
          return;
        }
      });
    },
  });
  for (const u of users) table.join(u);
  table.addBot();
  // the chips on the table (stacks + bets) must be the same before and after every hand
  let handSum = 0;
  const origStart = table._startHand.bind(table);
  table._startHand = () => {
    origStart();
    if (table.hand) handSum = table.hand.players.reduce((s, p) => s + p.stack, 0);
  };
  const origFinish = table._finishResult.bind(table);
  table._finishResult = () => {
    hands++;
    const h = table.hand;
    assert.equal(h.players.reduce((s, p) => s + p.stack, 0), handSum, `chip leak in hand ${hands}`); // bets are paid out by now
    for (const x of h.players) assert.equal(table.seatOf(x.id)?.stack ?? x.stack, x.stack);
    return origFinish();
  };
  await new Promise((resolve) => {
    const check = setInterval(() => {
      if (hands === 40) table.leave('c');
      if (hands >= 120) { clearInterval(check); resolve(); }
    }, 5);
  });
  table.destroy();
  assert.ok(hands >= 120);
  // everything a human owns is in the wallet or at the table; leavers got their chips back
  assert.ok(wallet.balance('c') > 0);
});

test('bot helpers stay in range', () => {
  const h = game(['9S', '9D', '9H', '9C'], { stacks: [1000, 1000] });
  for (let i = 0; i < 50; i++) {
    const b = botBet(h, h.get('P1'), Math.random);
    assert.ok(b >= h.minBet && b <= h.maxFor(h.get('P1')) && b % 10 === 0);
  }
  h.bet('P1', 10);
  assert.equal(botMove(h, 'B', () => 0.5), 'stand'); // banker has 18: stands
});
