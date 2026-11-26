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

test('everyone folds to one player → that player takes the pot', () => {
  const h = new Hand({ seats: seats(3), ante: 10, seed: 's1', startBlind: false });
  assert.equal(h.pot, 30);
  h.act('p0', { type: 'call' });
  h.act('p1', { type: 'fold' });
  h.act('p2', { type: 'fold' });
  assert.equal(h.result.type, 'win');
  assert.equal(h.result.winnerId, 'p0');
  assert.equal(h.players[0].stack, 1000 - 10 - 10 + 40);
});

test('raise reopens action, then showdown', () => {
  const h = new Hand({ seats: seats(2), ante: 10, seed: 's2', startBlind: false });
  h.act('p0', { type: 'call' });            // contrib 10
  h.act('p1', { type: 'raise', to: 50 });   // contrib 50
  assert.equal(h.finished, false);
  assert.equal(h.currentPlayer().id, 'p0');
  h.act('p0', { type: 'call' });
  assert.ok(h.finished);
  assert.equal(h.pot, 20 + 100);
  const total = h.players.reduce((a, p) => a + p.stack, 0) + (h.result.type === 'svara' ? h.pot : 0);
  assert.equal(total, 2000); // chips conserved
});

test('cannot act out of turn or raise above the cap', () => {
  const h = new Hand({ seats: [{ id: 'a', stack: 1000 }, { id: 'b', stack: 60 }], ante: 10, seed: 's3', startBlind: false });
  assert.throws(() => h.act('b', { type: 'call' }), /not your turn/);
  assert.equal(h.cap, 50);
  assert.throws(() => h.act('a', { type: 'raise', to: 60 }), /bad raise/);
  h.act('a', { type: 'raise', to: 50 });
  assert.equal(h.legalActions('b').canRaise, false);
});

test('opponents cards are hidden until showdown', () => {
  const h = new Hand({ seats: seats(2), ante: 10, seed: 's4', startBlind: false });
  const v = h.view('p0');
  assert.ok(v.players[0].cards);
  assert.equal(v.players[1].cards, null);
  assert.equal(v.result, null);
});

test('tie produces svara with the pot carried over', () => {
  // find a seed where both players tie
  let seed = null;
  for (let i = 0; i < 20000 && !seed; i++) {
    const d = shuffledDeck('t' + i);
    if (scoreHand(d.slice(0, 3)).points === scoreHand(d.slice(3, 6)).points) seed = 't' + i;
  }
  assert.ok(seed, 'found a tying seed');
  const h = new Hand({ seats: seats(2), ante: 10, seed, startBlind: false });
  h.act('p0', { type: 'call' });
  h.act('p1', { type: 'call' });
  assert.equal(h.result.type, 'svara');
  assert.deepEqual(h.result.svaraIds, ['p0', 'p1']);
  const re = new Hand({
    seats: h.players.map((p) => ({ id: p.id, stack: p.stack })),
    ante: 10, carryPot: h.result.pot, isSvara: true, seed: 'again',
  });
  assert.equal(re.pot, 40);
});

test('blind player pays half and does not see own cards until looking', () => {
  const h = new Hand({ seats: seats(2), ante: 10, seed: 'b1' }); // everyone starts blind
  let v = h.view('p0');
  assert.equal(v.players[0].blind, true);
  assert.equal(v.players[0].cards, null, 'blind player must not receive own cards');
  assert.equal(v.players[0].score, null);
  assert.equal(v.legal.toCall, 5);                 // half of the 10 bet
  h.act('p0', { type: 'raise', to: 40 });          // blind raise to level 40 costs 20
  assert.equal(h.players[0].contrib, 20);
  h.look('p1');                                    // p1 looks — now pays full price
  v = h.view('p1');
  assert.ok(v.players[1].cards);
  assert.equal(v.legal.toCall, 40);
  h.act('p1', { type: 'call' });
  assert.ok(h.finished);
  assert.equal(h.pot, 20 + 20 + 40);
});

test('looking mid-hand switches to full price for the rest of the bet', () => {
  const h = new Hand({ seats: seats(2), ante: 10, seed: 'b2' });
  h.act('p0', { type: 'call' });                   // blind: level 10 for 5 chips
  h.look('p1');
  h.act('p1', { type: 'raise', to: 30 });          // open: 30 chips
  h.look('p0');
  assert.equal(h.legalActions('p0').toCall, 20);   // 30-10 at full price
  h.act('p0', { type: 'call' });
  assert.equal(h.players[0].contrib, 25);
  assert.equal(h.players[1].contrib, 30);
});

test('look outside of turn is allowed and is a no-op once finished', () => {
  const h = new Hand({ seats: seats(3), ante: 10, seed: 'b3' });
  h.look('p2');
  assert.equal(h.players[2].blind, false);
  h.act('p0', { type: 'fold' });
  h.act('p1', { type: 'fold' });
  assert.ok(h.finished);
  h.look('p0');
  assert.equal(h.players[0].blind, true);
});
