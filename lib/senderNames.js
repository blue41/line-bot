'use strict';

// Best-effort display name for whoever sent a message, so a group's ambient
// chat log (see lib/recentMessages.js) reads as "Alice: ..." rather than a
// wall of anonymous lines. Cached per user id — a name won't change mid
// conversation, and this saves hitting the profile API on every message.

const cache = new Map(); // userId -> displayName

async function of(client, source) {
  const userId = source && source.userId;
  if (!userId) return 'someone';
  if (cache.has(userId)) return cache.get(userId);

  let name = 'someone';
  try {
    let profile;
    if (source.type === 'group') profile = await client.getGroupMemberProfile(source.groupId, userId);
    else if (source.type === 'room') profile = await client.getRoomMemberProfile(source.roomId, userId);
    else profile = await client.getProfile(userId);
    name = profile.displayName || name;
  } catch {
    // The bot may lack permission for this lookup, or the member has since
    // left — fall back rather than fail the whole request over a name.
  }
  cache.set(userId, name);
  return name;
}

module.exports = { of };
