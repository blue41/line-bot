'use strict';

// A rolling log of recent chat text per conversation, kept independent of
// whether any given message actually addressed the bot. When the bot IS
// addressed, index.js hands the recent log to the agent as ambient context —
// so "what do you all think?" means something even though nobody said it
// directly to the bot.
//
// In memory only, same reasoning as lib/history.js: it doesn't survive a
// restart and expires on its own after a period of inactivity.

const MAX_MESSAGES = Number(process.env.RECENT_CHAT_MESSAGES || 20);
const MAX_AGE_MS = Number(process.env.RECENT_CHAT_TTL_MINUTES || 30) * 60 * 1000;

const store = new Map(); // conversationId -> [{ sender, text, at }]

function fresh(entries) {
  const now = Date.now();
  return entries.filter((m) => now - m.at <= MAX_AGE_MS);
}

function record(conversationId, sender, text) {
  if (!conversationId || !text) return;
  const entries = fresh(store.get(conversationId) || []);
  entries.push({ sender, text, at: Date.now() });
  store.set(conversationId, entries.slice(-MAX_MESSAGES));
}

/**
 * Recent messages, oldest first.
 * @param {boolean} excludeLast  drop the newest entry — pass true when the
 *   message that just addressed the bot was itself recorded here (it's
 *   already the prompt, not background context for it).
 */
function read(conversationId, { excludeLast = false } = {}) {
  let entries = fresh(store.get(conversationId) || []);
  if (excludeLast) entries = entries.slice(0, -1);
  return entries;
}

function clear(conversationId) {
  store.delete(conversationId);
}

module.exports = { record, read, clear, MAX_MESSAGES };
