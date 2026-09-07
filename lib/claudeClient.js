'use strict';

// Which credential the bot talks to Claude with.
//
// Two options, mirroring how the stock-agent repo does it (see its
// ai/client.py and CLAUDE.md):
//
//   ANTHROPIC_API_KEY       — a normal API key, billed per token.
//   CLAUDE_CODE_OAUTH_TOKEN — a Claude Code subscription token, minted with
//                             `claude setup-token`.
//
// The OAuth path has one non-obvious requirement: the Messages API only
// accepts the token when the *first* system block is exactly the Claude Code
// identity line below. Without it the request comes back as a 429
// rate_limit_error with no ratelimit headers, which looks like a quota problem
// and isn't. systemPrompt() is the only place that builds `system=`, so the
// block can't be forgotten on one call site.
//
// Check whether your Claude subscription's terms cover this kind of
// programmatic use before pointing the bot at an OAuth token.

const Anthropic = require('@anthropic-ai/sdk');

const CLAUDE_CODE_IDENTITY = "You are Claude Code, Anthropic's official CLI for Claude.";

function truthy(value) {
  return ['1', 'true', 'yes'].includes(String(value || '').toLowerCase());
}

/**
 * Prefer the OAuth token when it's the only credential present, or when
 * USE_OAUTH_TOKEN says to prefer it over an API key that's also set.
 */
function usingOAuth() {
  if (!process.env.CLAUDE_CODE_OAUTH_TOKEN) return false;
  return truthy(process.env.USE_OAUTH_TOKEN) || !process.env.ANTHROPIC_API_KEY;
}

function isConfigured() {
  return Boolean(
    process.env.ANTHROPIC_API_KEY ||
      process.env.CLAUDE_CODE_OAUTH_TOKEN ||
      process.env.ANTHROPIC_AUTH_TOKEN
  );
}

function describe() {
  if (!isConfigured()) return 'not configured';
  return usingOAuth() ? 'Claude Code OAuth token' : 'ANTHROPIC_API_KEY';
}

let cached = null;
function build() {
  if (cached) return cached;
  cached = usingOAuth()
    ? new Anthropic({ authToken: process.env.CLAUDE_CODE_OAUTH_TOKEN })
    : new Anthropic();
  return cached;
}

/**
 * The `system` value for a Messages call: the caller's prompt blocks, with the
 * Claude Code identity block in front when authenticating by OAuth.
 */
function systemPrompt(blocks) {
  const own = blocks.map((text) => ({ type: 'text', text }));
  if (!usingOAuth()) return own;
  return [{ type: 'text', text: CLAUDE_CODE_IDENTITY }, ...own];
}

module.exports = { build, systemPrompt, isConfigured, usingOAuth, describe, CLAUDE_CODE_IDENTITY };
