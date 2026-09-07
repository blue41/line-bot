'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');

const { splitForLine } = require('../lib/agent');
const history = require('../lib/history');

test('a short reply is one message', () => {
  assert.deepEqual(splitForLine('AAPL is at 231.40, up 0.8% today.'), [
    'AAPL is at 231.40, up 0.8% today.',
  ]);
});

test('a long reply is split at a paragraph break, not mid-word', () => {
  const first = 'a'.repeat(60);
  const second = 'b'.repeat(60);
  const chunks = splitForLine(`${first}\n\n${second}`, 100);
  assert.deepEqual(chunks, [first, second]);
});

test('unbreakable text is still split rather than dropped', () => {
  const chunks = splitForLine('x'.repeat(250), 100);
  assert.equal(chunks.length, 3);
  assert.equal(chunks.join('').length, 250);
});

test('history round-trips per conversation and never starts on an assistant turn', () => {
  history.clear('G1');
  assert.deepEqual(history.read('G1'), []);

  const messages = [];
  for (let i = 0; i < history.MAX_TURNS + 4; i++) {
    messages.push({ role: 'user', content: `q${i}` });
    messages.push({ role: 'assistant', content: `a${i}` });
  }
  history.write('G1', messages);

  const kept = history.read('G1');
  assert.equal(kept.length, history.MAX_TURNS * 2);
  assert.equal(kept[0].role, 'user');
  assert.deepEqual(history.read('G2'), []); // scoped per conversation
});
