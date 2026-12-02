'use strict';
const test = require('node:test');
const { after } = test;
const assert = require('node:assert');
const { Table, CHAT_MAX, CHAT_GAP_MS } = require('../server/table');

const made = [];
after(() => made.forEach((t) => t.destroy()));
const wallet = { balance: () => 10000, take: (id, n) => n, give() {}, recordHand() {} };
function mk() {
  const got = [];
  const t = new Table({ id: 't', name: 't', ante: 10, wallet, onChange() {}, onChat: (_t, e) => got.push(e), autoBots: false });
  made.push(t);
  t.join({ id: 'a', name: 'Аня' });
  t.join({ id: 'b', name: 'Богдан' });
  return { t, got };
}

test('chat: seated player posts, text is cleaned, others get it via onChat', () => {
  const { t, got } = mk();
  const e = t.chat('a', '  привіт\n\n  усім ​ ');
  assert.equal(e.text, 'привіт усім');
  assert.equal(e.name, 'Аня');
  assert.equal(got.length, 1);
  assert.equal(t.chatLog.length, 1);
});

test('chat: empty ignored, too long and non-seated rejected', () => {
  const { t } = mk();
  assert.equal(t.chat('a', '   \n '), null);
  assert.throws(() => t.chat('a', 'x'.repeat(CHAT_MAX + 1)), /задовге/);
  assert.doesNotThrow(() => t.chat('a', '😀'.repeat(CHAT_MAX)));
  assert.throws(() => t.chat('zzz', 'hi'), /за столом/);
});

test('chat: rate limit per player, other players unaffected, passes after the gap', () => {
  const { t } = mk();
  t.chat('a', 'one');
  assert.throws(() => t.chat('a', 'two'), /швидко/);
  assert.doesNotThrow(() => t.chat('b', 'hi'));
  t.chatLast.set('a', Date.now() - CHAT_GAP_MS - 1);
  assert.doesNotThrow(() => t.chat('a', 'two'));
});

test('chat: log keeps the last 50 and is wiped when the table empties', () => {
  const { t } = mk();
  for (let i = 0; i < 60; i++) { t.chatLast.clear(); t.chat('a', 'm' + i); }
  assert.equal(t.chatLog.length, 50);
  assert.equal(t.chatLog.at(-1).text, 'm59');
  t.seats.forEach((s) => { s.leaving = true; });
  t._removeLeavers();
  assert.equal(t.chatLog.length, 0);
});
