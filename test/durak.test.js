'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { DurakHand, botMove, beats } = require('../server/durak');
const { makeDeck } = require('../server/engine');

const seats = (n, stack = 1000) => Array.from({ length: n }, (_, i) => ({ id: 'p' + i, name: 'P' + i, stack }));

// a deck stacked so that hands are exactly what the test wants (deal order: round-robin 6 times)
function stacked(hands, rest = []) {
  const n = hands.length;
  const deck = [];
  for (let i = 0; i < 6; i++) for (let p = 0; p < n; p++) deck.push(hands[p][i]);
  deck.push(...rest);
  const used = new Set(deck);
  const others = makeDeck().filter((c) => !used.has(c));
  // trump card must be the last card in the deck
  return { deck: [...deck, ...others] };
}

test('beats: suit, rank and trump', () => {
  assert.ok(beats('8H', '7H', 'S'));
  assert.ok(!beats('7H', '8H', 'S'));
  assert.ok(!beats('KD', '7H', 'S'));
  assert.ok(beats('6S', 'AH', 'S'));
  assert.ok(!beats('6S', 'AS', 'S'));
  assert.ok(beats('AS', '6S', 'S'));
});

test('deal: 6 cards each, trump is the bottom card, lowest trump attacks first', () => {
  const h = new DurakHand({ seats: seats(3), ante: 10 });
  assert.equal(h.players.every((p) => p.cards.length === 6), true);
  assert.equal(h.deck.length, 36 - 18);
  assert.equal(h.trumpCard, h.deck[h.deck.length - 1]);
  const tr = h.trump;
  const mine = (p) => p.cards.filter((c) => c.endsWith(tr)).map((c) => ['6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'].indexOf(c.slice(0, -1)));
  const best = Math.min(...h.players.flatMap(mine), 99);
  if (best < 99) assert.ok(mine(h.get(h.mainId)).includes(best));
  assert.equal(h.pot, 30);
  assert.equal(h.players[0].stack, 990);
});

test('podkidnoy: attack, defend, throw in, discard, defender attacks next', () => {
  const hands = [
    ['7H', '7D', '9C', 'KC', 'QC', 'JC'],
    ['8H', '9D', '6C', 'AC', '10C', '6D'],
  ];
  // trump = last card of the deck; make it spades so nobody holds one
  const { deck } = stacked(hands, ['6H', '6S']);
  deck.splice(deck.length - 1, 1); deck.push('6S');
  const idx = deck.indexOf('6S'); if (idx !== deck.length - 1) deck.splice(idx, 1), deck.push('6S');
  const h = new DurakHand({ seats: seats(2), ante: 10, deck });
  assert.equal(h.mainId, 'p0'); // nobody has a trump → first seat
  assert.throws(() => h.attack('p1', ['8H']), /не ваш хід/);
  h.attack('p0', ['7H']);
  assert.equal(h.phase, 'defend');
  assert.throws(() => h.defend('p1', '9D', '7H'), /не б’є/);
  h.defend('p1', '8H', '7H');
  assert.equal(h.phase, 'attack'); // window for throwing in
  h.attack('p0', ['7D']); // 7 is on the table
  h.defend('p1', '9D', '7D');
  h.done('p0');
  // everything beaten and nobody adds → discard, p1 now attacks
  assert.equal(h.mainId, 'p1');
  assert.equal(h.get('p0').cards.length, 6);
  assert.equal(h.get('p1').cards.length, 6);
  assert.equal(h.discard.length, 4);
});

test('take: attackers throw in, defender takes everything', () => {
  const hands = [
    ['7H', '7D', '9C', 'KC', 'QC', 'JC'],
    ['8D', '9D', '6C', 'AC', '10C', '6D'],
    ['7C', '8C', 'AD', 'AH', '10H', '10D'],
  ];
  const { deck } = stacked(hands);
  deck.splice(deck.indexOf('6S'), 1); deck.push('6S');
  const h = new DurakHand({ seats: seats(3), ante: 10, deck });
  assert.equal(h.mainId, 'p0');
  h.attack('p0', ['7H']);
  h.take('p1');
  assert.equal(h.phase, 'throwin');
  assert.equal(h.actorId, 'p0'); // main attacker first
  h.attack('p0', ['7D']);
  assert.equal(h.actorId, 'p2'); // then the next attacker
  h.attack('p2', ['7C']);
  // p0 already has nothing else with rank 7, p2 neither → round ends
  assert.equal(h.get('p1').cards.length >= 6, true);
  assert.equal(h.mainId, 'p2'); // the player after the one who took
});

test('perevodnoy: transfer only with the same rank, only before anything is beaten', () => {
  const hands = [
    ['7H', '9C', 'KC', 'QC', 'JC', 'AC'],
    ['7D', '8D', '6C', 'AD', '10C', '6D'],
    ['8H', '9D', '9H', 'KD', '10D', '10H'],
  ];
  const { deck } = stacked(hands);
  deck.splice(deck.indexOf('6S'), 1); deck.push('6S');
  const h = new DurakHand({ seats: seats(3), ante: 10, mode: 'perevodnoy', deck });
  h.attack('p0', ['7H']);
  assert.equal(h.canTransfer(), true);
  assert.throws(() => h.transfer('p1', '8D'), /не можна/);
  h.transfer('p1', '7D');
  assert.equal(h.defId, 'p2');
  assert.equal(h.mainId, 'p1');
  assert.equal(h.table.length, 2);
  // podkidnoy never allows it
  const g = new DurakHand({ seats: seats(3), ante: 10, mode: 'podkidnoy', deck });
  g.attack('p0', ['7H']);
  assert.equal(g.canTransfer(), false);
  assert.throws(() => g.transfer('p1', '7D'), /не можна/);
});

test('limits: at most 6 cards and never more unbeaten than the defender holds', () => {
  const h = new DurakHand({ seats: seats(2), ante: 10 });
  const m = h.get(h.mainId);
  const d = h.get(h.defId);
  d.cards = d.cards.slice(0, 2);
  const byRank = {};
  for (const c of m.cards) (byRank[c.slice(0, -1)] ||= []).push(c);
  m.cards = ['7H', '7D', '7C', '7S', '8H', '9H'];
  assert.throws(() => h.attack(m.id, ['7H', '7D', '7C']), /Забагато/);
  h.attack(m.id, ['7H', '7D']);
});

test('settlement: fool pays ante, others share it, remainder to the first out; draw refunds', () => {
  const h = new DurakHand({ seats: seats(4), ante: 10 }); // share = 3, remainder 1
  h.outOrder = ['p2', 'p1', 'p0'];
  h.players.forEach((p) => { p.stack = 990; });
  h._settle(h.get('p3'));
  const d = Object.fromEntries(h.result.rows.map((r) => [r.id, r.delta]));
  assert.deepEqual(d, { p0: 3, p1: 3, p2: 4, p3: -10 });
  assert.equal(h.players.reduce((s, p) => s + p.stack, 0), 4000 - 0);
  const g = new DurakHand({ seats: seats(3), ante: 10 });
  g._settle(null);
  assert.equal(g.result.type, 'draw');
  assert.equal(g.players.reduce((s, p) => s + p.stack, 0), 3000);
});

test('fuzz: bots always finish, chips and cards are conserved', () => {
  let games = 0, fools = 0, draws = 0;
  for (let i = 0; i < 1500; i++) {
    const n = 2 + (i % 5);
    const mode = i % 2 ? 'perevodnoy' : 'podkidnoy';
    const ante = [10, 50, 200][i % 3];
    const h = new DurakHand({ seats: seats(n, 1000), ante, mode });
    let steps = 0;
    while (!h.finished) {
      assert.ok(++steps < 3000, 'game did not finish');
      const id = h.actorId;
      assert.ok(id, 'someone must be on turn');
      // sometimes the clock runs out
      if (Math.random() < 0.05) h.forceAct(id);
      else {
        const mv = botMove(h, id);
        try { h.act(id, mv); } catch (e) { assert.fail(`bot made an illegal move ${JSON.stringify(mv)}: ${e.message}`); }
      }
      const inHands = h.players.reduce((s, p) => s + p.cards.length, 0);
      const onTable = h.table.reduce((s, x) => s + (x.d ? 2 : 1), 0);
      assert.equal(inHands + onTable + h.deck.length + h.discard.length, 36);
    }
    const total = h.players.reduce((s, p) => s + p.stack, 0);
    assert.equal(total, n * 1000);
    assert.ok(h.players.every((p) => p.stack >= 0));
    assert.equal(h.result.rows.reduce((s, r) => s + r.delta, 0), 0);
    games++; if (h.result.type === 'durak') fools++; else draws++;
  }
  assert.equal(games, 1500);
  assert.ok(fools > 1000);
});

test('view hides other hands until the end', () => {
  const h = new DurakHand({ seats: seats(3), ante: 10 });
  const v = h.view('p0');
  assert.ok(v.players.find((p) => p.id === 'p0').cards.length === 6);
  assert.equal(v.players.find((p) => p.id === 'p1').cards, null);
  assert.equal(v.legal === null || typeof v.legal === 'object', true);
});
