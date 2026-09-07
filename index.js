require('dotenv').config();

const express = require('express');
const { middleware, messagingApi } = require('@line/bot-sdk');

const agent = require('./lib/agent');
const claude = require('./lib/claudeClient');
const conversations = require('./lib/conversations');
const stockAgent = require('./lib/stockAgent');
const { readPrompt, parseKeywords } = require('./lib/mention');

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

// Plain-text names that also count as addressing the bot, for when someone
// types "@stock-agent" instead of picking it from LINE's mention autocomplete
// (in which case the webhook carries no mention metadata to match on).
const mentionKeywords = parseKeywords(process.env.MENTION_KEYWORDS || '@stock-agent, stock-agent');

// --- App ---------------------------------------------------------------
const app = express();

app.get('/', (_req, res) => {
  res.send('LINE bot is running.');
});

// LINE's middleware needs the raw body to verify the signature, so it must
// see the request before any JSON body-parser touches /webhook. Scoping
// express.json() to /send keeps the two routes from interfering.
app.post('/webhook', middleware(config), (req, res) => {
  // Acknowledge first, work second. Answering a question can take Claude tens
  // of seconds (thinking, web search, dashboard reads) and LINE expects the
  // webhook to return promptly — holding the response open just gets the
  // delivery marked failed and retried.
  res.status(200).end();
  for (const event of req.body.events) {
    handleEvent(event).catch((err) => console.error('event failed:', err));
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

  const destination = to || conversations.mostRecentTarget(target);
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

  const channels = await Promise.all(
    conversations.sortedByRecency().map(async ([id, info]) => {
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

// --- Replying ----------------------------------------------------------
// A reply token is only good for a short window after the incoming message,
// and an answer that involved a web search can outlive it. Try the reply
// (free, and threads correctly in the chat), fall back to a push.
async function respond(event, texts) {
  const messages = texts.slice(0, 5).map((text) => ({ type: 'text', text }));
  try {
    await client.replyMessage({ replyToken: event.replyToken, messages });
    return;
  } catch (err) {
    console.warn('reply failed, pushing instead:', err.message);
  }
  const to = conversations.idOf(event.source);
  if (to) await client.pushMessage({ to, messages });
}

async function handleEvent(event) {
  conversations.remember(event.source);

  if (event.type !== 'message' || event.message.type !== 'text') {
    return;
  }

  // In a 1:1 chat every message is for the bot; in a group or room it has to
  // be an explicit @-mention, or the bot would answer other people's
  // conversations.
  const { addressed, prompt } = readPrompt(event, { keywords: mentionKeywords });
  if (!addressed) return;

  if (!agent.isConfigured()) {
    // Without a Claude credential the bot can't answer anything. In a 1:1 chat
    // the old echo behaviour is still a useful sign of life; in a group,
    // echoing a mention is just noise, so explain instead.
    const texts =
      event.source.type === 'user'
        ? [event.message.text]
        : ['I need ANTHROPIC_API_KEY set on my server before I can answer questions.'];
    return respond(event, texts);
  }

  if (!prompt) {
    return respond(event, [
      "You've got my attention — what would you like to know? " +
        'I can look at the stock-agent dashboard and search the web.',
    ]);
  }

  // A typing indicator, so a 30-second answer doesn't look like being ignored.
  // 1:1 only — LINE has no equivalent for groups.
  if (event.source.type === 'user') {
    client
      .showLoadingAnimation({ chatId: event.source.userId, loadingSeconds: 60 })
      .catch(() => {});
  }

  try {
    const answer = await agent.ask(prompt, conversations.idOf(event.source));
    return respond(event, answer);
  } catch (err) {
    console.error('agent failed:', err);
    return respond(event, [
      err instanceof agent.AIUnavailableError
        ? err.message
        : "Something went wrong on my end answering that. Try again in a moment?",
    ]);
  }
}

const port = process.env.PORT || 3000;
app.listen(port, () => {
  console.log(`LINE bot listening on port ${port}`);
  console.log(
    `  Claude: ${
      agent.isConfigured() ? `${agent.MODEL} via ${claude.describe()}` : 'not configured (echo only)'
    }`
  );
  console.log(`  stock-agent dashboard: ${stockAgent.baseUrl()}`);
});
