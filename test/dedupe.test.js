'use strict';

const assert = require('node:assert/strict');
const { test, beforeEach } = require('node:test');

const dedupe = require('../lib/dedupe');

beforeEach(() => dedupe.clear());

test('the first claim on a key wins and repeats are refused', () => {
  assert.equal(dedupe.claim('a', 60_000), true);
  assert.equal(dedupe.claim('a', 60_000), false);
  assert.equal(dedupe.claim('a', 60_000), false);
});

test('different keys do not interfere', () => {
  assert.equal(dedupe.claim('a', 60_000), true);
  assert.equal(dedupe.claim('b', 60_000), true);
});

test('a claim expires once its TTL has passed', async () => {
  assert.equal(dedupe.claim('a', 1), true);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(dedupe.claim('a', 1), true);
});

test('releasing a claim lets the same key through again', () => {
  assert.equal(dedupe.claim('a', 60_000), true);
  dedupe.release('a');
  assert.equal(dedupe.claim('a', 60_000), true);
});

test('a zero TTL disables deduplication entirely', () => {
  assert.equal(dedupe.claim('a', 0), true);
  assert.equal(dedupe.claim('a', 0), true);
});

test('an empty key is never deduplicated', () => {
  assert.equal(dedupe.claim('', 60_000), true);
  assert.equal(dedupe.claim('', 60_000), true);
  assert.equal(dedupe.claim(undefined, 60_000), true);
});
