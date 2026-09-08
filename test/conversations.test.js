'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');

const { idOf } = require('../lib/conversations');

test('idOf resolves a group source to the groupId even when userId is also present', () => {
  // This is the real shape LINE sends for a message inside a group: source
  // carries both groupId and the sender's own userId. Picking the wrong one
  // here is exactly the bug that misrouted /send and the "Thinking…" push to
  // an individual instead of the group.
  const source = { type: 'group', groupId: 'C1', userId: 'U1' };
  assert.equal(idOf(source), 'C1');
});

test('idOf resolves a group source with no userId (e.g. the join event)', () => {
  assert.equal(idOf({ type: 'group', groupId: 'C1' }), 'C1');
});

test('idOf resolves a room source to the roomId even when userId is also present', () => {
  const source = { type: 'room', roomId: 'R1', userId: 'U1' };
  assert.equal(idOf(source), 'R1');
});

test('idOf resolves a user (1:1) source to the userId', () => {
  assert.equal(idOf({ type: 'user', userId: 'U1' }), 'U1');
});

test('idOf returns null for a falsy or empty source', () => {
  assert.equal(idOf(null), null);
  assert.equal(idOf(undefined), null);
  assert.equal(idOf({}), null);
});
