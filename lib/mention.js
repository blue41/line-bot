'use strict';

// Deciding whether a message is addressed to the bot.
//
// In a 1:1 chat every message is for the bot — there's nobody else to talk to.
// In a group or room it must be an explicit @-mention, otherwise the bot would
// answer every side conversation. LINE marks a mention of the bot itself with
// `isSelf: true` in `message.mention.mentionees`; each mentionee carries the
// UTF-16 `index`/`length` of its "@name" run in the text, which is what lets us
// cut the mention out and leave the actual question behind.

// Fallback triggers for the case where LINE sends no mention metadata — the
// user typed "@stock-agent" as plain text rather than picking the bot from the
// mention autocomplete, so there are no mentionees to match on.
function parseKeywords(raw) {
  return String(raw || '')
    .split(',')
    .map((k) => k.trim().toLowerCase())
    .filter(Boolean);
}

function selfMentionees(event) {
  const mentionees = event?.message?.mention?.mentionees;
  if (!Array.isArray(mentionees)) return [];
  return mentionees.filter((m) => m && m.isSelf === true);
}

// Remove the "@bot" runs from the text. Splicing back-to-front keeps the
// indexes of the not-yet-removed mentions valid.
function stripMentions(text, mentionees) {
  let out = text;
  const ordered = [...mentionees]
    .filter((m) => Number.isInteger(m.index) && Number.isInteger(m.length))
    .sort((a, b) => b.index - a.index);
  for (const m of ordered) {
    out = out.slice(0, m.index) + out.slice(m.index + m.length);
  }
  return out;
}

function stripLeadingKeyword(text, keywords) {
  const lowered = text.toLowerCase();
  for (const keyword of keywords) {
    if (lowered.startsWith(keyword)) {
      // Drop a separator the user typed after the name ("@bot: how's AAPL?").
      return text.slice(keyword.length).replace(/^[\s,:;–—-]+/, '');
    }
  }
  return null;
}

/**
 * Work out whether `event` is a prompt for the bot, and what was actually asked.
 *
 * @returns {{addressed: boolean, prompt: string, reason: string}}
 *   `reason` is why it was (or wasn't) addressed — useful in logs when a
 *   mention in a group mysteriously goes unanswered.
 */
function readPrompt(event, { keywords = [] } = {}) {
  const text = event?.message?.text;
  if (typeof text !== 'string') {
    return { addressed: false, prompt: '', reason: 'not-a-text-message' };
  }

  const sourceType = event?.source?.type;
  if (sourceType === 'user') {
    return { addressed: true, prompt: text.trim(), reason: 'direct-message' };
  }

  const selves = selfMentionees(event);
  if (selves.length) {
    return {
      addressed: true,
      prompt: stripMentions(text, selves).trim(),
      reason: 'mentioned',
    };
  }

  const stripped = stripLeadingKeyword(text.trimStart(), keywords);
  if (stripped !== null) {
    return { addressed: true, prompt: stripped.trim(), reason: 'keyword' };
  }

  return { addressed: false, prompt: '', reason: 'not-addressed' };
}

module.exports = { readPrompt, parseKeywords };
