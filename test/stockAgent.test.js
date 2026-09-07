'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');

const { isAllowed } = require('../lib/stockAgent');

test('read-only dashboard paths are allowed', () => {
  for (const path of [
    '/api/context',
    '/api/context?trades=25',
    '/api/market',
    '/api/accounts',
    '/api/portfolios',
    '/api/portfolios/AI%20Fund',
    '/api/quote/AAPL',
    '/api/history/MSFT?range=1M',
    '/api/performance?portfolio=main&date_from=2026-01-01',
    '/api/journal?account=me',
    '/api/ai/trades?fund=AI%20Trader',
  ]) {
    assert.equal(isAllowed(path), true, `expected ${path} to be allowed`);
  }
});

test('anything that could change state is refused', () => {
  // The bot answers group chats, so whoever is in the group steers these
  // calls. Reading is fine; trading is not.
  for (const path of [
    '/api/trade',
    '/api/orders/12',
    '/api/ai/run',
    '/api/analyze',
    '/api/journal/summarize',
    '/api/accounts/me/rename',
    '/api/dev/tick',
  ]) {
    assert.equal(isAllowed(path), false, `expected ${path} to be refused`);
  }
});

test('traversal and absolute URLs cannot escape the allowlist', () => {
  assert.equal(isAllowed('/api/../api/trade'), false);
  assert.equal(isAllowed('/api/quote/../../api/trade'), false);
  assert.equal(isAllowed('http://example.com/api/context'), false);
  assert.equal(isAllowed('//example.com/api/context'), false);
  assert.equal(isAllowed(''), false);
});
