require('dotenv').config();

const express = require('express');
const { middleware, messagingApi } = require('@line/bot-sdk');

const agent = require('./lib/agent');
const attachments = require('./lib/attachments');
const claude = require('./lib/claudeClient');
const conversations = require('./lib/conversations');
const recentMessages = require('./lib/recentMessages');
const senderNames = require('./lib/senderNames');
const stockAgent = require('./lib/stockAgent');
const { readPrompt, parseKeywords } = require('./lib/mention');
const { splitIntoBubbles, messagesError, MAX_BUBBLES } = require('./lib/bubbles');
const { pushErrorResponse } = require('./lib/pushError');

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
// Separate client for fetching binary content (images, files, ...) — LINE
// splits that onto its own "blob" API from the regular messaging one.
const blobClient = new messagingApi.MessagingApiBlobClient({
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

  // Two shapes, same push: "message" (one string, as before) or "messages"
  // (up to 5 strings, one bubble each). Either way the text is split on line
  // boundaries into 5000-char bubbles and delivered in ONE pushMessage call —
  // see lib/bubbles.js for the limits and the truncation rule.
  const { message, messages, to, target } = req.body || {};
  const badMessages = messagesError(messages);
  if (badMessages) {
    return res.status(400).json({ error: badMessages });
  }
  const required = `"message" (string) or "messages" (array of up to ${MAX_BUBBLES} strings) is required in the JSON body.`;
  if (messages === undefined || messages === null) {
    if (!message || typeof message !== 'string') {
      return res.status(400).json({ error: required });
    }
  }
  const bubbles = splitIntoBubbles(messages || [message]);
  if (!bubbles.length) {
    return res.status(400).json({ error: required });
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
      messages: bubbles.map((text) => ({ type: 'text', text })),
    });
    res.json({ ok: true, to: destination, bubbles: bubbles.length });
  } catch (err) {
    console.error(err);
    // Answer with LINE's own status (429 for the monthly quota, 400 for a
    // rejected payload, ...) and keep its status/message in the body — callers
    // (notify.py) tell faults apart by both, and the old blanket 502 made a
    // permanent quota failure look like a retryable tunnel hiccup.
    const { status, body } = pushErrorResponse(err);
    res.status(status).json(body);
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

// Message types beyond plain text that we can turn into something the agent
// can look at — see lib/attachments.js for what happens to each.
const ATTACHMENT_TYPES = new Set(['image', 'file', 'video', 'audio', 'location', 'sticker']);

async function handleEvent(event) {
  conversations.remember(event.source);

  if (event.type !== 'message') return;
  if (event.message.type === 'text') return handleTextMessage(event);
  if (ATTACHMENT_TYPES.has(event.message.type)) return handleAttachment(event);
}

// Recent-messages line for the agent prompt — empty string if there's
// nothing to show.
function formatRecentContext(recent) {
  if (!recent.length) return '';
  const lines = recent.map((m) => `${m.sender}: ${m.text}`).join('\n');
  return `Recent messages in this chat, for context only — not directed at you:\n${lines}`;
}

async function handleTextMessage(event) {
  const conversationId = conversations.idOf(event.source);

  // Keep a short rolling log of what's said in a group or room, addressed or
  // not, so answering an @-mention can refer back to it ("what do you all
  // think?"). Skipped for 1:1 chats — every message there is already
  // addressed, so there's nothing ambient worth remembering separately.
  if (event.source.type !== 'user') {
    const sender = await senderNames.of(client, event.source);
    recentMessages.record(conversationId, sender, event.message.text);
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

  // Replying (quoting) a past message and @-mentioning the bot is how a
  // group attaches an image/PDF to a question — mentions only exist on text,
  // so this is the only way to combine the two there. Works in a 1:1 too.
  const quotedId = event.message.quotedMessageId;

  if (!prompt && !quotedId) {
    return respond(event, [
      "You've got my attention — what would you like to know? " +
        'I can look at the stock-agent dashboard and search the web.',
    ]);
  }

  announceWorking(event);

  let text = prompt;
  const media = [];
  if (quotedId) {
    const quoted = await attachments.describeQuoted(blobClient, quotedId);
    if (quoted.available) {
      media.push(quoted.media);
      text =
        prompt ||
        'The user quoted this and mentioned you with no other question — describe or analyze it helpfully.';
    } else if (quoted.note) {
      text = prompt ? `${prompt}\n\n(${quoted.note})` : quoted.note;
    }
  }

  // The message that just addressed the bot was itself recorded above —
  // exclude it here since it's already the prompt, not background for it.
  const context =
    event.source.type !== 'user'
      ? formatRecentContext(recentMessages.read(conversationId, { excludeLast: true }))
      : '';

  const input = {
    text: context ? `${context}\n\n${text}` : text,
    media,
    historyText: prompt || text,
  };

  try {
    const answer = await agent.ask(input, conversationId);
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

async function handleAttachment(event) {
  // An attachment (image, file, location, sticker, ...) carries no text and
  // LINE gives it no mention metadata, so there's no way to tell it's meant
  // for the bot in a group or room — only answer these in a 1:1 chat.
  if (event.source.type !== 'user') return;

  if (!agent.isConfigured()) {
    return respond(event, [
      'I need ANTHROPIC_API_KEY or CLAUDE_CODE_OAUTH_TOKEN set on my server before I can look at attachments.',
    ]);
  }

  announceWorking(event);

  const described = await attachments.describe(event, blobClient);
  if (!described.ok) {
    return respond(event, [described.message]);
  }

  try {
    const answer = await agent.ask(
      { text: described.text, media: described.media },
      conversations.idOf(event.source)
    );
    return respond(event, answer);
  } catch (err) {
    console.error('agent failed on attachment:', err);
    return respond(event, [
      err instanceof agent.AIUnavailableError
        ? err.message
        : 'Something went wrong on my end looking at that. Try again in a moment?',
    ]);
  }
}

// A signal that a (possibly tens-of-seconds) answer is coming, so it doesn't
// look like the bot is ignoring the question.
//
// LINE's typing/loading animation is a 1:1-chat-only feature — requesting it
// for a group or room id is a hard 400 from the API, not a silent no-op. A
// group has no native equivalent, so the fallback there is a short pushed
// text message instead. That costs one message against the free tier's
// 200/month push quota per addressed group question — see the "A note on
// timing" section in the README — so it's a knob (ANNOUNCE_THINKING),
// default on since a low-traffic group is the expected use.
const THINKING_TEXT = '🤔 Thinking…';

function announceWorking(event) {
  if (event.source.type === 'user') {
    client
      .showLoadingAnimation({ chatId: event.source.userId, loadingSeconds: 60 })
      .catch(() => {});
    return;
  }

  if (process.env.ANNOUNCE_THINKING === '0') return;
  const to = conversations.idOf(event.source);
  if (!to) return;
  client
    .pushMessage({ to, messages: [{ type: 'text', text: THINKING_TEXT }] })
    .catch((err) => console.warn('could not push the thinking message:', err.message));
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
