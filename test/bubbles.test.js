'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');

const {
  MAX_BUBBLE_CHARS,
  MAX_BUBBLES,
  TRUNCATION_NOTE,
  splitIntoBubbles,
  messagesError,
} = require('../lib/bubbles');

const line = (n, ch = 'x') => ch.repeat(n);

test('a short message passes through byte-identical as one bubble', () => {
  const text = 'Account: AI Fund (BALANCED)\n\nline two\n  indented\n';
  assert.deepEqual(splitIntoBubbles(text), [text]);
});

test('a leading blank line survives the split', () => {
  assert.deepEqual(splitIntoBubbles('\nabc'), ['\nabc']);
});

test('exactly 5000 chars stays one bubble; 5001 becomes two', () => {
  assert.equal(splitIntoBubbles(line(MAX_BUBBLE_CHARS)).length, 1);
  const two = splitIntoBubbles(line(MAX_BUBBLE_CHARS + 1));
  assert.equal(two.length, 2);
  assert.deepEqual(two.map((b) => b.length), [MAX_BUBBLE_CHARS, 1]);
});

test('splits on line boundaries, never mid-line, and loses nothing', () => {
  const paragraph = `${line(3000, 'a')}\n${line(3000, 'b')}\n${line(3000, 'c')}`;
  const bubbles = splitIntoBubbles(paragraph);
  assert.deepEqual(bubbles, [line(3000, 'a'), line(3000, 'b'), line(3000, 'c')]);
  assert.equal(bubbles.join('\n'), paragraph);
});

test('a 12,300-char fleet digest becomes 3 bubbles, each within the cap', () => {
  // The measured post-market shape: 8 blocks (4 funds x wrap+retro) of ~1540
  // chars, each a few lines long.
  const block = (i) =>
    [`-- fund ${i} --`, line(500, 'w'), line(500, 'r'), line(510, 'n')].join('\n');
  const digest = Array.from({ length: 8 }, (_, i) => block(i)).join('\n\n');
  assert.ok(digest.length > 12000 && digest.length < 12600, `got ${digest.length}`);

  const bubbles = splitIntoBubbles(digest);
  assert.equal(bubbles.length, 3);
  for (const b of bubbles) assert.ok(b.length <= MAX_BUBBLE_CHARS, `bubble ${b.length}`);
  assert.equal(bubbles.join('\n'), digest); // every line delivered
});

test('past 5 bubbles the 5th is truncated with a note, not silently dropped', () => {
  const bubbles = splitIntoBubbles(Array(7).fill(line(4500)).join('\n'));
  assert.equal(bubbles.length, MAX_BUBBLES);
  const last = bubbles[MAX_BUBBLES - 1];
  assert.ok(last.endsWith(TRUNCATION_NOTE));
  assert.ok(last.length <= MAX_BUBBLE_CHARS);
});

test('a short 5th bubble keeps its content and only gains the note', () => {
  const bubbles = splitIntoBubbles([
    line(4000, 'a'),
    line(4000, 'b'),
    line(4000, 'c'),
    line(4000, 'd'),
    `${line(10, 'e')}\n${line(4000, 'f')}`,
  ], { maxChars: 4000 });
  assert.equal(bubbles.length, MAX_BUBBLES);
  assert.equal(bubbles[4], line(10, 'e') + TRUNCATION_NOTE);
});

test('a pre-split messages[] array is kept as given, one bubble each', () => {
  assert.deepEqual(splitIntoBubbles(['one', 'two', 'three']), ['one', 'two', 'three']);
});

test('an oversized element of messages[] is still split', () => {
  const bubbles = splitIntoBubbles(['short', `${line(4000)}\n${line(4000)}`]);
  assert.deepEqual(bubbles.map((b) => b.length), [5, 4000, 4000]);
});

test('empty and whitespace-only inputs yield no bubbles', () => {
  assert.deepEqual(splitIntoBubbles(''), []);
  assert.deepEqual(splitIntoBubbles(['', '']), []);
});

test('messagesError accepts an absent field and 1-5 non-empty strings', () => {
  assert.equal(messagesError(undefined), null);
  assert.equal(messagesError(null), null);
  assert.equal(messagesError(['a']), null);
  assert.equal(messagesError(['a', 'b', 'c', 'd', 'e']), null);
});

test('messagesError rejects the wrong shape, an empty array, >5, and non-strings', () => {
  for (const bad of [[], 'not an array', {}, ['a', 'b', 'c', 'd', 'e', 'f'], ['a', ''], ['a', 7], ['a', null]]) {
    assert.match(messagesError(bad), /^"messages" must be an array of 1-5 non-empty strings\.$/,
      `expected a rejection for ${JSON.stringify(bad)}`);
  }
});
