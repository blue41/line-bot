'use strict';

// Suppress work the bot has already done once.
//
// Two paths put the *same* message into a chat twice, and neither is under
// the bot's control:
//
//   - LINE delivers webhook events at least once. If an ack is lost in
//     transit the same event comes back with the same `webhookEventId`, and
//     the bot answers the question a second time.
//   - POST /send is driven by scripts, cron jobs and agents. A caller whose
//     request times out after LINE already accepted the push retries it, and
//     an overlapping schedule fires the same briefing twice. LINE's
//     pushMessage has no idempotency of its own, so every retry is a new
//     message in the group.
//
// A claim reserves a key for a TTL window: the first caller gets it, anyone
// repeating within the window is told to stand down. In memory and expiring,
// for the same reason as lib/history.js — the window only has to outlive a
// retry, and losing it on restart is harmless.

const DEFAULT_TTL_MS = 10 * 60 * 1000;

const store = new Map(); // key -> expiry timestamp (ms)

function sweep(now) {
  for (const [key, expiresAt] of store) {
    if (expiresAt <= now) store.delete(key);
  }
}

/**
 * Reserve a key. Returns true if it was free (the caller should go ahead and
 * do the work), false if an unexpired claim already exists (a duplicate).
 *
 * A ttlMs of 0 disables deduplication — every call claims successfully.
 */
function claim(key, ttlMs = DEFAULT_TTL_MS) {
  if (!key || !ttlMs) return true;

  const now = Date.now();
  sweep(now);
  if (store.has(key)) return false;

  store.set(key, now + ttlMs);
  return true;
}

// Give a claim back, for when the work it guarded failed and a retry *should*
// be allowed to go through (e.g. LINE rejected the push — nothing was
// delivered, so the caller retrying is the right outcome, not a duplicate).
function release(key) {
  store.delete(key);
}

function clear() {
  store.clear();
}

module.exports = { claim, release, clear, DEFAULT_TTL_MS };
