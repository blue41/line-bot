'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');

const { pushErrorResponse, upstreamStatus } = require('../lib/pushError');

test('LINE\'s monthly-quota 429 is answered as 429, not 502', () => {
  const err = Object.assign(new Error('Request failed'), {
    status: 429,
    body: '{"message":"You have reached your monthly limit."}',
  });
  const { status, body } = pushErrorResponse(err);
  assert.equal(status, 429);
  assert.equal(body.lineStatus, 429);
  assert.equal(body.lineMessage, 'You have reached your monthly limit.');
  assert.equal(body.error, 'Failed to push message via LINE API.');
});

test('a rejected payload comes back as LINE\'s own 400', () => {
  const err = Object.assign(new Error('Bad Request'), {
    status: 400,
    body: { message: 'The property, messages[0].text, is not valid' },
  });
  const { status, body } = pushErrorResponse(err);
  assert.equal(status, 400);
  assert.equal(body.lineMessage, 'The property, messages[0].text, is not valid');
});

test('no upstream status at all still means 502', () => {
  const { status, body } = pushErrorResponse(new Error('socket hang up'));
  assert.equal(status, 502);
  assert.equal(body.lineStatus, null);
  assert.equal(body.lineMessage, null);
});

test('an implausible status is not passed through to the caller', () => {
  for (const status of [0, 200, 99, 600, '429', null, undefined, NaN]) {
    assert.equal(upstreamStatus({ status }), 502, `status ${String(status)}`);
  }
});

test('an unparseable body is surfaced verbatim', () => {
  const err = Object.assign(new Error('x'), { status: 500, body: 'upstream exploded' });
  assert.equal(pushErrorResponse(err).body.lineMessage, 'upstream exploded');
});
