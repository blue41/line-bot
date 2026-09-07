require('dotenv').config();

const fs = require('fs');
const path = require('path');
const express = require('express');
const { middleware, messagingApi } = require('@line/bot-sdk');

const config = {
  channelAccessToken: process.env.CHANNEL_ACCESS_TOKEN,
  channelSecret: process.env.CHANNEL_SECRET,
};

if (!config.channelAccessToken || !config.channelSecret) {
  console.error('Missing CHANNEL_ACCESS_TOKEN or CHANNEL_SECRET. Copy .env.example to .env and fill them in.');
  process.exit(1);
}

const client = new messagingApi.MessagingApiClient({
  channelAccessToken: config.channelAccessToken,
});

// --- Known conversations -----------------------------------------------
// pushMessage() needs a destination id, and there's no lookup for one — the
// only way to learn it is from event.source on an incoming message:
//   type "user"  -> source.userId   (a 1:1 chat)
//   type "group" -> source.groupId  (a group chat)
//   type "room"  -> source.roomId   (a multi-person chat, non-group)
// We remember every id that's messaged the bot (of any type) so /send has
// somewhere to push to. Persisted to disk so it survives a restart.
const STATE_FILE = path.join(__dirname, 'data', 'conversations.json');

function loadConversations() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function rememberSource(source) {
  if (!source) return;
  const id = source.userId || source.groupId || source.roomId;
  if (!id) return;

  const conversations = loadConversations();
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
  const conversations = loadConversations();
  const entries = Object.entries(conversations)
    .filter(([, v]) => !type || v.type === type)
    .sort((a, b) => new Date(b[1].lastSeen) - new Date(a[1].lastSeen));
  return entries.length ? entries[0][0] : null;
}

// --- App ---------------------------------------------------------------
const app = express();

app.get('/', (_req, res) => {
  res.send('LINE bot is running.');
});

// LINE's middleware needs the raw body to verify the signature, so it must
// see the request before any JSON body-parser touches /webhook. Scoping
// express.json() to /send keeps the two routes from interfering.
app.post('/webhook', middleware(config), async (req, res) => {
  try {
    await Promise.all(req.body.events.map(handleEvent));
    res.status(200).end();
  } catch (err) {
    console.error(err);
    res.status(500).end();
  }
});

app.post('/send', express.json(), async (req, res) => {
  const expected = process.env.API_SECRET;
  if (!expected) {
    return res.status(500).json({ error: 'API_SECRET is not configured on the server.' });
  }
  if (req.get('x-api-key') !== expected) {
    return res.status(401).json({ error: 'Missing or invalid x-api-key header.' });
  }

  const { message, to, target } = req.body || {};
  if (!message || typeof message !== 'string') {
    return res.status(400).json({ error: '"message" (string) is required in the JSON body.' });
  }
  if (target && !['user', 'group', 'room'].includes(target)) {
    return res.status(400).json({ error: '"target" must be one of "user", "group", "room" if given.' });
  }

  const destination = to || mostRecentTarget(target);
  if (!destination) {
    return res.status(400).json({
      error: target
        ? `No known ${target} conversation yet. Send the bot a message from that ${target} first, or pass "to" explicitly.`
        : 'No known recipient. Message the bot (or add it to a group chat and message there) at least once first, or pass "to" explicitly.',
    });
  }

  try {
    await client.pushMessage({
      to: destination,
      messages: [{ type: 'text', text: message }],
    });
    res.json({ ok: true, to: destination });
  } catch (err) {
    console.error(err);
    res.status(502).json({ error: 'Failed to push message via LINE API.' });
  }
});

app.get('/channels', async (req, res) => {
  const expected = process.env.API_SECRET;
  if (!expected) {
    return res.status(500).json({ error: 'API_SECRET is not configured on the server.' });
  }
  if (req.get('x-api-key') !== expected) {
    return res.status(401).json({ error: 'Missing or invalid x-api-key header.' });
  }

  const conversations = loadConversations();
  const entries = Object.entries(conversations).sort(
    (a, b) => new Date(b[1].lastSeen) - new Date(a[1].lastSeen)
  );

  const channels = await Promise.all(
    entries.map(async ([id, info]) => {
      const channel = { id, ...info };
      try {
        if (info.type === 'group') {
          const summary = await client.getGroupSummary(id);
          channel.name = summary.groupName;
        } else if (info.type === 'user') {
          const profile = await client.getProfile(id);
          channel.name = profile.displayName;
        }
        // "room" (multi-person, non-group chat) has no name/summary API in LINE.
      } catch {
        // The bot may have since been removed from a group/room, or the
        // profile may be unavailable — leave channel.name unset rather than
        // failing the whole request.
      }
      return channel;
    })
  );

  res.json({ channels });
});

async function handleEvent(event) {
  rememberSource(event.source);

  if (event.type !== 'message' || event.message.type !== 'text') {
    return;
  }

  // Only echo in a 1:1 chat. In a group/room, replying to every message
  // someone else sends is noise for the other members — the bot should
  // stay silent there until POST /send deliberately pushes something.
  if (!event.source || event.source.type !== 'user') {
    return;
  }

  return client.replyMessage({
    replyToken: event.replyToken,
    messages: [{ type: 'text', text: event.message.text }],
  });
}

const port = process.env.PORT || 3000;
app.listen(port, () => {
  console.log(`LINE bot listening on port ${port}`);
});
