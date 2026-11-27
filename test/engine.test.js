'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { scoreHand, shuffledDeck, seedHash, Hand, makeDeck } = require('../server/engine');

const pts = (cards) => scoreHand(cards).points;

test('suit sums', () => {
  assert.equal(pts(['AS', 'KS', '10S']), 31);
  assert.equal(pts(['AS', 'KH', '9D']), 11);
  assert.equal(pts(['6H', '8H', '9D']), 14);
  assert.equal(pts(['QD', 'JD', '6C']), 20);
});

test('special combinations', () => {
  assert.equal(pts(['6S', '6H', '6D']), 34);
  assert.equal(pts(['AS', 'AH', 'AD']), 33);
  assert.equal(pts(['AS', 'AH', '8D']), 22);
  assert.equal(pts(['KS', 'KH', 'KD']), 30);
  assert.equal(scoreHand(['6S', '6H', '6D']).label, 'Три шістки');
});

test('joker 7♣ takes the best value', () => {
  assert.equal(pts(['7C', '6S', '6H']), 34);       // completes three sixes
  assert.equal(pts(['7C', 'AS', 'AH']), 33);       // three aces
  assert.equal(pts(['7C', 'AS', 'KS']), 31);       // flush of 31
  assert.equal(pts(['7C', '8H', '9D']), 20);       // ace-of-hearts/diamonds → 11+9
  assert.equal(pts(['7C', 'AD', 'KH']), 22);       // second ace beats 21
});

test('labels use correct Ukrainian plurals', () => {
  assert.equal(scoreHand(['AS', 'KS', '10S']).label, '31 очко');
  assert.equal(scoreHand(['AS', 'KS', '6H']).label, '21 очко');
  assert.equal(scoreHand(['QS', 'JS', '6H']).label, '20 очок');
  assert.equal(scoreHand(['QS', 'JS', '6H']).label, '20 очок');
  assert.equal(scoreHand(['6S', '8H', '9D']).label, '9 очок');
  assert.equal(scoreHand(['6S', '7S', '9D']).label, '13 очок');
  assert.equal(scoreHand(['QS', '6S', '7H']).label, '16 очок');
  assert.equal(scoreHand(['QS', '6S', '8H']).label, '16 очок');
  assert.equal(scoreHand(['10S', '6S', '8D']).label, '16 очок');
  assert.equal(scoreHand(['QS', 'JS', '7H']).label, '20 очок');
  assert.equal(scoreHand(['10S', '7S', '6S']).label, '23 очки');
});

test('shuffle is deterministic per seed and a full permutation', () => {
  const a = shuffledDeck('abc');
  assert.deepEqual(a, shuffledDeck('abc'));
  assert.notDeepEqual(a, shuffledDeck('abd'));
  assert.deepEqual([...a].sort(), makeDeck().sort());
  assert.equal(seedHash('abc').length, 64);
});

function seats(n, stack = 1000) {
  return Array.from({ length: n }, (_, i) => ({ id: 'p' + i, name: 'P' + i, stack }));
}
const open = (o) => new Hand({ ante: 10, startBlind: false, ...o });
const chips = (h) => h.players.reduce((a, p) => a + p.stack, 0) + (h.result?.type === 'svara' || !h.finished ? h.pot : 0);

// find a seed whose deal satisfies a predicate on the score of each player's hand
function seedWhere(n, pred) {
  for (let i = 0; i < 50000; i++) {
    const d = shuffledDeck('x' + i);
    const pts = Array.from({ length: n }, (_, k) => scoreHand(d.slice(k * 3, k * 3 + 3)).points);
    if (pred(pts)) return 'x' + i;
  }
  throw new Error('no seed');
}

test('everyone folds to one player → that player takes the pot', () => {
  const h = open({ seats: seats(3), seed: 's1' });
  assert.equal(h.pot, 30);
  h.act('p0', { type: 'call' });
  h.act('p1', { type: 'fold' });
  h.act('p2', { type: 'fold' });
  assert.equal(h.result.type, 'win');
  assert.equal(h.result.winnerId, 'p0');
  assert.equal(h.players[0].stack, 1000 - 10 - 10 + 40);
});

test('no automatic showdown: circles go on, each call puts the stake in again', () => {
  const h = open({ seats: seats(2), seed: 's2' });
  h.act('p0', { type: 'call' });
  h.act('p1', { type: 'call' });
  assert.equal(h.finished, false);
  assert.equal(h.circle, 2);
  h.act('p0', { type: 'raise', to: 30 });
  h.act('p1', { type: 'call' });
  h.act('p0', { type: 'call' });
  assert.equal(h.finished, false);
  assert.equal(h.pot, 20 + 10 + 10 + 30 + 30 + 30);
  assert.equal(h.circle, 3);
});

test('cannot reveal before the previous player has acted; then final showdown between two', () => {
  const seed = seedWhere(2, ([a, b]) => a > b);
  const h = open({ seats: seats(2), seed });
  assert.equal(h.legalActions('p0').canReveal, false);
  h.act('p0', { type: 'call' });
  assert.equal(h.legalActions('p1').canReveal, true);
  h.act('p1', { type: 'reveal' });          // pays 10, compares with p0
  assert.equal(h.result.type, 'win');
  assert.equal(h.result.winnerId, 'p0');
  assert.equal(h.result.pot, 40);
  assert.equal(h.result.reveal.length, 2);
  assert.equal(chips(h), 2000);
});

test('tie in the final reveal → svara', () => {
  const seed = seedWhere(2, ([a, b]) => a === b);
  const h = open({ seats: seats(2), seed });
  h.act('p0', { type: 'call' });
  h.act('p1', { type: 'reveal' });
  assert.equal(h.result.type, 'svara');
  assert.deepEqual(h.result.svaraIds.sort(), ['p0', 'p1']);
  assert.equal(chips(h), 2000);
});

test('reveal with three players: loser is out, nobody sees anyone else\'s cards, hand continues', () => {
  const seed = seedWhere(3, ([a, b]) => a > b);
  const h = open({ seats: seats(3), seed });
  h.act('p0', { type: 'call' });
  h.act('p1', { type: 'reveal' });           // p1 vs p0, p0 stronger → p1 out
  assert.equal(h.finished, false);
  assert.equal(h.players[1].folded, true);
  assert.equal(h.lastReveal.loserId, 'p1');
  assert.equal(h.view('p1').players[0].cards, null, 'the player who dropped out must not see the winner');
  assert.equal(h.view('p0').players[1].cards, null, 'the winner does not see the loser either');
  assert.equal(h.view('p2').players[0].cards, null);
  assert.equal(h.currentPlayer().id, 'p2');
});

test('tie in a mid-hand reveal → the one who asked loses', () => {
  const seed = seedWhere(3, ([a, b]) => a === b);
  const h = open({ seats: seats(3), seed });
  h.act('p0', { type: 'call' });
  h.act('p1', { type: 'reveal' });
  assert.equal(h.players[1].folded, true);
  assert.equal(h.players[0].folded, false);
});

test('blind player pays half and does not see own cards until looking', () => {
  const h = new Hand({ seats: seats(2), ante: 10, seed: 'b1' });
  let v = h.view('p0');
  assert.equal(v.players[0].cards, null, 'blind player must not receive own cards');
  assert.equal(v.legal.callCost, 5);
  h.act('p0', { type: 'raise', to: 40 });          // blind raise to stake 40 costs 20
  assert.equal(h.players[0].contrib, 20);
  h.look('p1');
  v = h.view('p1');
  assert.ok(v.players[1].cards);
  assert.equal(v.legal.callCost, 40);
});

test('opponents cards are hidden from others', () => {
  const h = open({ seats: seats(2), seed: 's4' });
  const v = h.view('p0');
  assert.ok(v.players[0].cards);
  assert.equal(v.players[1].cards, null);
});

test('short stack goes all-in; side pots settle the rest fairly', () => {
  // p0 has little; p1 and p2 keep betting after p0 is all-in
  const h = open({ seats: [{ id: 'p0', stack: 30 }, { id: 'p1', stack: 1000 }, { id: 'p2', stack: 1000 }], seed: 'side1' });
  h.act('p0', { type: 'call' });            // 10 → 10 left
  h.act('p1', { type: 'raise', to: 50 });
  h.act('p2', { type: 'call' });
  assert.equal(h.legalActions('p0').short, true);
  h.act('p0', { type: 'call' });            // all-in with 10
  assert.equal(h.players[0].allIn, true);
  assert.equal(h.currentPlayer().id, 'p1');
  h.act('p1', { type: 'call' });
  h.act('p2', { type: 'reveal' });           // p2 vs p1 (p0 is skipped as all-in? no — previous active is p1)
  assert.ok(h.finished);
  assert.equal(chips(h), 2030);
  // p0 can never win more than 3 × its own total
  const p0won = (h.result.payouts.find((x) => x.id === 'p0') || { amount: 0 }).amount;
  assert.ok(p0won <= 30 * 3);
});

test('random games always conserve chips', () => {
  for (let g = 0; g < 400; g++) {
    const st = [200 + (g % 7) * 37, 1000, 60 + (g % 5) * 13];
    const h = new Hand({ seats: st.map((stack, i) => ({ id: 'p' + i, stack })), ante: 10, seed: 'r' + g, startBlind: g % 2 === 0 });
    let guard = 0;
    while (!h.finished && guard++ < 500) {
      const p = h.currentPlayer();
      if (Math.random() < 0.2) h.look(p.id);
      const l = h.legalActions(p.id);
      const r = Math.random();
      if (r < 0.1) h.act(p.id, { type: 'fold' });
      else if (r < 0.3 && l.canReveal) h.act(p.id, { type: 'reveal' });
      else if (r < 0.45 && l.canRaise) h.act(p.id, { type: 'raise', to: l.raiseMin });
      else h.act(p.id, { type: 'call' });
    }
    assert.ok(h.finished, 'game ends');
    assert.equal(chips(h), st.reduce((a, b) => a + b, 0), 'chips conserved in game ' + g);
  }
});
