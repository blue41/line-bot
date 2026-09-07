'use strict';

const assert = require('node:assert/strict');
const { test, beforeEach } = require('node:test');

const claude = require('../lib/claudeClient');

beforeEach(() => {
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
  delete process.env.USE_OAUTH_TOKEN;
});

test('no credential means not configured', () => {
  assert.equal(claude.isConfigured(), false);
});

test('an API key alone uses the API key', () => {
  process.env.ANTHROPIC_API_KEY = 'sk-ant-test';
  assert.equal(claude.isConfigured(), true);
  assert.equal(claude.usingOAuth(), false);
  assert.deepEqual(claude.systemPrompt(['rules']), [{ type: 'text', text: 'rules' }]);
});

test('an OAuth token alone uses OAuth, with the Claude Code identity first', () => {
  process.env.CLAUDE_CODE_OAUTH_TOKEN = 'oauth-test';
  assert.equal(claude.usingOAuth(), true);
  // The API rejects an OAuth token (as a confusing 429) unless this exact
  // block leads the system prompt.
  assert.deepEqual(claude.systemPrompt(['rules', 'context']), [
    { type: 'text', text: claude.CLAUDE_CODE_IDENTITY },
    { type: 'text', text: 'rules' },
    { type: 'text', text: 'context' },
  ]);
});

test('with both set, the API key wins unless USE_OAUTH_TOKEN says otherwise', () => {
  process.env.ANTHROPIC_API_KEY = 'sk-ant-test';
  process.env.CLAUDE_CODE_OAUTH_TOKEN = 'oauth-test';
  assert.equal(claude.usingOAuth(), false);

  process.env.USE_OAUTH_TOKEN = '1';
  assert.equal(claude.usingOAuth(), true);
});
