'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');

const { readPrompt, parseKeywords } = require('../lib/mention');

const KEYWORDS = parseKeywords('@stock-agent, stock-agent');

function groupEvent(text, mentionees) {
  return {
    type: 'message',
    source: { type: 'group', groupId: 'G1' },
    message: { type: 'text', text, ...(mentionees ? { mention: { mentionees } } : {}) },
  };
}

test('a 1:1 message is always addressed to the bot', () => {
  const event = {
    type: 'message',
    source: { type: 'user', userId: 'U1' },
    message: { type: 'text', text: '  how is my portfolio?  ' },
  };
  assert.deepEqual(readPrompt(event, { keywords: KEYWORDS }), {
    addressed: true,
    prompt: 'how is my portfolio?',
    reason: 'direct-message',
  });
});

test('an unmentioned group message is ignored', () => {
  const result = readPrompt(groupEvent('did anyone watch the game'), { keywords: KEYWORDS });
  assert.equal(result.addressed, false);
});

test('a self-mention is addressed, with the @name cut out', () => {
  const event = groupEvent('@Stock Agent how is AAPL doing?', [
    { type: 'user', index: 0, length: 12, userId: 'BOT', isSelf: true },
  ]);
  const result = readPrompt(event, { keywords: KEYWORDS });
  assert.equal(result.addressed, true);
  assert.equal(result.prompt, 'how is AAPL doing?');
});

test('a mention of someone else is left in the text', () => {
  const event = groupEvent('@Bot ask @alice about MSFT', [
    { type: 'user', index: 0, length: 4, userId: 'BOT', isSelf: true },
    { type: 'user', index: 9, length: 6, userId: 'U2' },
  ]);
  assert.equal(readPrompt(event, { keywords: KEYWORDS }).prompt, 'ask @alice about MSFT');
});

test('mentioning others without the bot is not addressed', () => {
  const event = groupEvent('hey @alice look at this', [
    { type: 'user', index: 4, length: 6, userId: 'U2' },
  ]);
  assert.equal(readPrompt(event, { keywords: KEYWORDS }).addressed, false);
});

test('a trailing mention is stripped too', () => {
  const event = groupEvent('what about NVDA @Bot', [
    { type: 'user', index: 16, length: 4, userId: 'BOT', isSelf: true },
  ]);
  assert.equal(readPrompt(event, { keywords: KEYWORDS }).prompt, 'what about NVDA');
});

test('a typed name falls back to the keyword trigger', () => {
  const result = readPrompt(groupEvent('@stock-agent: what is the VIX?'), {
    keywords: KEYWORDS,
  });
  assert.equal(result.addressed, true);
  assert.equal(result.prompt, 'what is the VIX?');
  assert.equal(result.reason, 'keyword');
});

test('a bare mention with no question is still addressed', () => {
  const event = groupEvent('@Bot', [
    { type: 'user', index: 0, length: 4, userId: 'BOT', isSelf: true },
  ]);
  assert.deepEqual(readPrompt(event, { keywords: KEYWORDS }), {
    addressed: true,
    prompt: '',
    reason: 'mentioned',
  });
});

test('non-text messages are ignored', () => {
  const event = { type: 'message', source: { type: 'user' }, message: { type: 'sticker' } };
  assert.equal(readPrompt(event, { keywords: KEYWORDS }).addressed, false);
});
