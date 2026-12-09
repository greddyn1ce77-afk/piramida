'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { BuraHand, botMove, beats, covers, comboOf, HAND } = require('../server/bura');
const { BuraTable } = require('../server/bura-table');
const { Wallet } = require('../server/wallet');
const { makeDeck } = require('../server/engine');

const seats = [{ id: 'a', name: 'A', stack: 1000 }, { id: 'b', name: 'B', stack: 1000 }];

// a deck where the deal gives exactly these hands (a, b alternate), `rest` follows, the trump card is last
function stacked(a, b, rest = [], trumpCard = '6S') {
  const head = [];
  for (let i = 0; i < HAND; i++) head.push(a[i], b[i]);
  const used = new Set([...head, ...rest, trumpCard]);
  const others = makeDeck().filter((c) => !used.has(c));
  return [...head, ...rest, ...others, trumpCard];
}

test('beats: strength order puts 10 above K and A on top; trumps beat plain cards', () => {
  assert.ok(beats('10H', 'KH', 'S'));
  assert.ok(beats('AH', '10H', 'S'));
  assert.ok(!beats('KH', '10H', 'S'));
  assert.ok(beats('6S', 'AH', 'S'));
  assert.ok(!beats('6S', 'AS', 'S'));
  assert.ok(!beats('AD', '6H', 'S')); // another plain suit never beats
});

test('covers: every led card needs its own beater', () => {
  assert.ok(covers(['7H', '8H'], ['9H', 'KH'], 'S'));
  assert.ok(!covers(['7H', 'AH'], ['KH', 'QH'], 'S'));
  assert.ok(covers(['KH', 'AH'], ['6S', '7S'], 'S'));          // trumps over plain
  assert.ok(!covers(['7S', '9S'], ['8S', '6S'], 'S'));          // 6 beats nothing
  assert.ok(!covers(['7H'], ['8H', '9H'], 'S'));                // wrong count
});

test('combos: Москва > Бура > Молодка, only for three cards', () => {
  assert.equal(comboOf(['AH', 'AD', 'AC'], 'S').key, 'moskva');
  assert.equal(comboOf(['AS', 'AD', 'AC'], 'S').key, 'moskva');
  assert.equal(comboOf(['6S', '9S', 'KS'], 'S').key, 'bura');
  assert.equal(comboOf(['6H', '9H', 'KH'], 'S').key, 'molodka');
  assert.equal(comboOf(['6H', '9D', 'KH'], 'S'), null);
  assert.equal(comboOf(['6H', '9H'], 'S'), null);
});

test('deal: 3 cards each, trump is the bottom card, ante is in the pot', () => {
  const h = new BuraHand({ seats, ante: 10 });
  assert.ok(h.players.every((p) => p.cards.length === 3));
  assert.equal(h.deck.length, 30);
  assert.equal(h.trumpCard, h.deck[h.deck.length - 1]);
  assert.equal(h.pot, 20);
  assert.equal(h.players[0].stack, 990);
});

test('trick: the leader wins when the answer does not beat, points move, winner draws first and leads', () => {
  const deck = stacked(['AH', '7D', '8C'], ['9H', '6D', '7C'], ['KD', 'QD', '10C', 'JC']);
  const h = new BuraHand({ seats, ante: 10, deck, firstId: 'a' });
  assert.equal(h.trump, 'S');
  h.act('a', { type: 'lead', cards: ['AH'] });
  assert.equal(h.actorId, 'b');
  assert.throws(() => h.act('b', { type: 'respond', cards: ['9H', '6D'] }), /1 картою/);
  h.act('b', { type: 'respond', cards: ['9H'] });   // 9H does not beat AH
  const a = h.get('a');
  assert.equal(a.pts, 11);
  assert.equal(h.last.winnerId, 'a');
  assert.equal(h.last.beat, false);
  assert.equal(h.actorId, 'a');
  assert.equal(a.cards.length, 3);
  assert.equal(h.get('b').cards.length, 3);
  assert.deepEqual(a.cards.slice(-1), ['KD']);       // the winner drew first
});

test('trick: a higher card or a trump beats, the responder takes the points and leads', () => {
  const deck = stacked(['7H', '8D', '9C'], ['KH', '6S', '7C'], ['AD', 'AC', 'JC', 'QC']);
  const h = new BuraHand({ seats, ante: 10, deck, firstId: 'a' });
  h.act('a', { type: 'lead', cards: ['7H'] });
  h.act('b', { type: 'respond', cards: ['KH'] });
  assert.equal(h.last.beat, true);
  assert.equal(h.last.winnerId, 'b');
  assert.equal(h.get('b').pts, 4);
  assert.equal(h.actorId, 'b');
  h.act('b', { type: 'lead', cards: ['6S'] });
  h.act('a', { type: 'respond', cards: ['8D'] });
  assert.equal(h.last.winnerId, 'b');
});

test('lead validation: one suit, up to three cards, own cards only', () => {
  const deck = stacked(['7H', '8H', '9C'], ['KH', '6D', '7C']);
  const h = new BuraHand({ seats, ante: 10, deck, firstId: 'a' });
  assert.throws(() => h.act('b', { type: 'lead', cards: ['KH'] }), /не ваш/);
  assert.throws(() => h.act('a', { type: 'lead', cards: ['7H', '9C'] }), /однієї масті/);
  assert.throws(() => h.act('a', { type: 'lead', cards: ['KH'] }), /Немає/);
  assert.throws(() => h.act('a', { type: 'lead', cards: ['7H', '7H'] }), /Немає/);
  h.act('a', { type: 'lead', cards: ['7H', '8H'] });
  assert.throws(() => h.act('b', { type: 'respond', cards: ['KH'] }), /2 картами/);
});

test('31 points end the deal at once and the winner takes the pot', () => {
  // a leads three aces-worth of points over a few tricks: AH(11)+AD... use big cards
  const deck = stacked(['AH', 'AD', '10C'], ['6D', '6C', '7D'], ['AC', 'KS', '10H', '10D']);
  const h = new BuraHand({ seats, ante: 10, deck, firstId: 'a' });
  h.act('a', { type: 'lead', cards: ['AH'] });
  h.act('b', { type: 'respond', cards: ['6D'] });    // a: 11
  h.act('a', { type: 'lead', cards: ['AD'] });
  h.act('b', { type: 'respond', cards: ['6C'] });    // a: 22
  h.act('a', { type: 'lead', cards: ['10C'] });
  h.act('b', { type: 'respond', cards: ['7D'] });    // a: 32
  assert.ok(h.finished);
  assert.equal(h.result.type, 'win');
  assert.equal(h.result.winnerId, 'a');
  assert.equal(h.get('a').stack, 1010);
  assert.equal(h.get('b').stack, 990);
  assert.equal(h.result.rows.find((r) => r.id === 'a').delta, 10);
});

test('combo at the deal wins at once; the better combo beats the worse one', () => {
  const bura = new BuraHand({ seats, ante: 10, deck: stacked(['6S', '9S', 'KS'], ['7H', '8D', '9C']) });
  assert.ok(bura.finished);
  assert.equal(bura.result.type, 'combo');
  assert.equal(bura.result.combo, 'Бура');
  assert.equal(bura.result.winnerId, 'a');
  const both = new BuraHand({ seats, ante: 10, deck: stacked(['6S', '9S', 'KS'], ['AH', 'AD', 'AC']) });
  assert.equal(both.result.combo, 'Москва');
  assert.equal(both.result.winnerId, 'b');
  const molodka = new BuraHand({ seats, ante: 10, deck: stacked(['6H', '9H', 'KH'], ['7D', '10D', 'QD']) });
  assert.equal(molodka.result.winnerId, 'b'); // equal combos: more points in hand
  const tie = new BuraHand({ seats, ante: 10, deck: stacked(['7H', '9H', 'KH'], ['7D', '9D', 'KD']) });
  assert.ok(!tie.finished);
});

test('view hides the opponent hand and points, and face-down answers', () => {
  const deck = stacked(['AH', '7D', '8C'], ['9H', '6D', '7C'], ['KD', 'QD', '10C', 'JC']);
  const h = new BuraHand({ seats, ante: 10, deck, firstId: 'a' });
  h.act('a', { type: 'lead', cards: ['AH'] });
  h.act('b', { type: 'respond', cards: ['9H'] });
  const va = h.view('a');
  assert.equal(va.players.find((p) => p.id === 'b').cards, null);
  assert.equal(va.players.find((p) => p.id === 'b').pts, null);
  assert.equal(va.players.find((p) => p.id === 'a').pts, 11);
  assert.equal(va.last.resp, null);       // the leader does not see face-down cards
  assert.equal(va.last.respCount, 1);
  assert.deepEqual(h.view('b').last.resp, ['9H']);
  assert.equal(va.legal.role, 'lead');
  assert.equal(h.view('b').legal, null);
});

test('forceAct always makes a legal move', () => {
  for (let i = 0; i < 200; i++) {
    const h = new BuraHand({ seats, ante: 10 });
    for (let n = 0; n < 60 && !h.finished; n++) h.forceAct(h.actorId);
    assert.ok(h.finished);
  }
});

test('bot vs bot: every deal ends, chips are conserved, points of a finished deal add up', () => {
  let combos = 0;
  for (let i = 0; i < 400; i++) {
    const h = new BuraHand({ seats, ante: 10 });
    let steps = 0;
    while (!h.finished && steps++ < 100) h.act(h.actorId, botMove(h, h.actorId));
    assert.ok(h.finished, 'deal finished');
    assert.equal(h.get('a').stack + h.get('b').stack, 2000);
    if (h.result.type === 'combo') combos++;
    else {
      const w = h.result.rows.find((r) => r.id === h.result.winnerId);
      assert.ok(w.pts >= 31);
    }
  }
  assert.ok(combos < 100); // combos stay a minority (about 5% of deals)
});

test('table: a lone player gets one bot, hands play out and chips are conserved', async () => {
  const wallet = new Wallet(null);
  const stacks = () => table.seats.reduce((s, x) => s + x.stack, 0);
  let hands = 0;
  let drift = 0;
  const table = new BuraTable({
    id: 't', name: 'T', ante: 10, wallet, startDelayMs: 1, resultMs: 1, botDelayMs: [1, 2],
    onChange: (t) => { if (t.phase === 'result') { hands++; if (stacks() !== 1000) drift++; } },
  });
  try {
  table.join({ id: 'u', name: 'U' });
  await new Promise((r) => setTimeout(r, 1700));
  assert.equal(table.seats.length, 2);
  assert.ok(table.seats.some((s) => s.isBot));
  // the human always plays the bot's own heuristic
  for (let i = 0; i < 3000 && hands < 8; i++) {
    await new Promise((r) => setTimeout(r, 2));
    const h = table.hand;
    if (table.phase === 'playing' && h && !h.finished && h.actorId === 'u') {
      const { botMove: bm } = require('../server/bura');
      try { table.act('u', bm(h, 'u')); } catch { /* moved on */ }
    }
  }
  assert.ok(hands >= 8);
  assert.equal(drift, 0); // two 500-chip stacks: a finished deal never creates or loses chips
  table.leave('u');
  } finally { table.destroy(); }
});
