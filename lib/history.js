'use strict';

// Short-term memory, so "and how about MSFT?" means something.
//
// Kept in process, per conversation id (a user, group, or room). It's
// deliberately not persisted: chat context going stale across a restart is a
// small annoyance, whereas a growing on-disk transcript of everything anyone
// says in a group chat is a liability nobody asked for.

const MAX_TURNS = Number(process.env.HISTORY_TURNS || 8); // user+assistant pairs
const MAX_AGE_MS = Number(process.env.HISTORY_TTL_MINUTES || 60) * 60 * 1000;

const store = new Map(); // id -> { updatedAt, messages }

function read(id) {
  const entry = store.get(id);
  if (!entry) return [];
  if (Date.now() - entry.updatedAt > MAX_AGE_MS) {
    store.delete(id);
    return [];
  }
  return entry.messages;
}

function write(id, messages) {
  // Trim from the front, but never leave a leading assistant turn — the API
  // requires the first message to be a user turn.
  let trimmed = messages.slice(-MAX_TURNS * 2);
  while (trimmed.length && trimmed[0].role !== 'user') trimmed = trimmed.slice(1);
  store.set(id, { updatedAt: Date.now(), messages: trimmed });
}

function clear(id) {
  store.delete(id);
}

module.exports = { read, write, clear, MAX_TURNS };
