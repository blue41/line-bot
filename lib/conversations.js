'use strict';

// Known conversations.
//
// pushMessage() needs a destination id, and there's no lookup for one — the
// only way to learn it is from event.source on an incoming event:
//   type "user"  -> source.userId   (a 1:1 chat)
//   type "group" -> source.groupId  (a group chat)
//   type "room"  -> source.roomId   (a multi-person chat, non-group)
// We remember every id that's messaged the bot (of any type) so /send has
// somewhere to push to. Persisted to disk so it survives a restart.

const fs = require('fs');
const path = require('path');

const STATE_FILE = path.join(__dirname, '..', 'data', 'conversations.json');

function load() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function idOf(source) {
  if (!source) return null;
  return source.userId || source.groupId || source.roomId || null;
}

function remember(source) {
  const id = idOf(source);
  if (!id) return;

  const conversations = load();
  const now = new Date().toISOString();
  const existing = conversations[id];
  conversations[id] = {
    type: source.type, // "user" | "group" | "room"
    firstSeen: existing ? existing.firstSeen : now,
    lastSeen: now,
  };
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(conversations, null, 2));
}

// Most recently active conversation, optionally filtered to one type
// ("user" | "group" | "room").
function mostRecentTarget(type) {
  const entries = Object.entries(load())
    .filter(([, v]) => !type || v.type === type)
    .sort((a, b) => new Date(b[1].lastSeen) - new Date(a[1].lastSeen));
  return entries.length ? entries[0][0] : null;
}

function sortedByRecency() {
  return Object.entries(load()).sort(
    (a, b) => new Date(b[1].lastSeen) - new Date(a[1].lastSeen)
  );
}

module.exports = { load, remember, mostRecentTarget, sortedByRecency, idOf, STATE_FILE };
