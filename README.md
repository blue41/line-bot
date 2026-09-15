# line-bot

A LINE Messaging API bot that answers questions. It runs a webhook server
that receives messages sent to your LINE Official Account and replies with
Claude — grounded in live web search and in the state of the
[stock-agent](https://github.com/blue41/stock-agent) paper-trading dashboard
running on the same machine.

In a 1:1 chat it answers everything you send it. In a group chat it stays
quiet until someone **@-mentions** it, then answers the room.

## How it works

LINE doesn't expose an API for personal LINE accounts — bots only work
through a **LINE Official Account**, which has its own inbox that users
message. Your server receives events via a webhook (`POST /webhook`) and
replies using the Messaging API.

```
LINE user  -->  LINE Official Account  -->  webhook (this server)  -->  reply
```

## 1. Create the LINE Official Account and enable the Messaging API

LINE no longer lets you create Messaging API channels directly in the
Developers Console. The flow is: Official Account Manager first, then the
Developers Console for the token.

1. Sign in to the [LINE Developers Console](https://developers.line.biz/console/).
   You need a **LINE Business ID** (it will prompt you to create one — you
   can sign up with a LINE account or an email address).
2. Create a **Provider** (an internal grouping label; not shown to users).
   Note: names containing `line` are rejected as reserved.
3. Under the provider, click **Create a Messaging API channel** — this now
   redirects you to the **LINE Official Account Manager** to create the
   account first. It requires **SMS phone verification**.
4. Fill in the Official Account form. **Account name** is the bot's public
   display name (what people see in their friend list).
5. In the Official Account Manager, go to **Settings → Messaging API** and
   click **Enable Messaging API**. Select your provider from step 2 and
   accept the Messaging API terms. (The provider link is permanent.) The
   Privacy Policy / Terms of Use URLs are optional — leave them blank.
6. That page now shows the **Channel ID** and **Channel secret** — the
   secret is `CHANNEL_SECRET`.
7. Still in the Official Account Manager, go to **Settings → Response
   settings** and set:
   - **Webhooks** → ON (off by default — the bot receives nothing otherwise)
   - **Greeting message** → OFF
   - **Auto-response messages** → OFF
   (These are LINE's canned replies; leave them on and they'll collide with
   the bot's own replies.)
8. Back in the [Developers Console](https://developers.line.biz/console/),
   open the channel → **Messaging API** tab → **Channel access token
   (long-lived)** → **Issue**. That value is `CHANNEL_ACCESS_TOKEN`.

## 2. Install and configure

```bash
npm install
cp .env.example .env
```

Edit `.env` and fill in the two values from step 1:

```
CHANNEL_ACCESS_TOKEN=...
CHANNEL_SECRET=...
PORT=3000
```

## 3. Run it locally

```bash
npm start
```

This starts the webhook server on `http://localhost:3000`. LINE requires an
HTTPS URL it can reach, so expose your local server with a tunnel, e.g.
[ngrok](https://ngrok.com/):

```bash
ngrok http 3000
```

Take the `https://...ngrok-free.app` URL ngrok prints and set it as the
**Webhook URL** (either in the Official Account Manager's Messaging API page
or the Developers Console's Messaging API tab), with `/webhook` appended:

```
https://abcd1234.ngrok-free.app/webhook
```

Click **Verify** in the Developers Console to confirm LINE can reach your
server. A successful verify shows up in the ngrok inspector
(`http://127.0.0.1:4040`) as `POST /webhook -> 200` from
`LineBotWebhook/2.0`. A `401` means the `CHANNEL_SECRET` is wrong.

Note: free ngrok URLs change every time ngrok restarts — update the webhook
URL when that happens. That is the *inbound* direction (LINE reaching the
bot) and it is a manual step in the LINE console. The *outbound* direction —
something calling `POST /send` through the tunnel — re-points itself: see
`ops/RUNBOOK.md` in the companion stock-agent repo, which also supervises
this server with launchd (`ai.aifund.line-bot`) so a crash doesn't take the
notifications down silently.

## 4. Try it

Scan the QR code on the channel's Messaging API tab with the LINE app (or
search for the bot's basic ID, e.g. `@599hczyc`), add it as a friend, then
send it a message. With a Claude credential configured (see below) it
answers; without one it falls back to echoing your text, which is still a
useful sign that the webhook is wired up correctly.

## Answering @-mentions with Claude

This is the part that makes it more than an echo server. When a message is
addressed to the bot it asks Claude for an answer, with two sources of
grounding: **the web**, and **the stock-agent dashboard running on the same
machine**.

### What counts as being addressed

- **1:1 chat** — every message. There's nobody else in the conversation.
- **Group or room** — only an explicit `@`-mention. LINE marks a mention of
  the bot with `isSelf: true` in the webhook payload, and the bot cuts the
  `@name` out before reading the question, so "@Stock Agent how's AAPL?"
  arrives as "how's AAPL?". Everything else said in the group is ignored —
  a bot that answers every message is a bot that gets removed from the group.
- As a fallback, a message *starting* with one of `MENTION_KEYWORDS` also
  counts. LINE only sends mention metadata when the sender picks the bot from
  the autocomplete; typing `@stock-agent` as plain text produces none.

### What it can see

**The dashboard — on demand, not automatically.** The stock-agent
integration lives in its own module,
[lib/tools/stockAgentTools.js](lib/tools/stockAgentTools.js), as two tools
Claude can call:

- `stock_agent_overview` — every account, its portfolios, live-valued
  positions, queued orders, and market state, composed from several calls
  to the stock-agent server (`STOCK_AGENT_URL`, default
  `http://localhost:8642`). Nothing about the dashboard is pre-loaded into
  the prompt — a question with nothing to do with the portfolios costs zero
  round-trips to stock-agent.
- `stock_agent_read` — a specific allowlisted path, for anything the
  overview doesn't cover: a quote, price history, a performance window, the
  journal, a fund's trade rationale.

That access is **read-only, GET, and allowlisted** (see
`READ_ONLY_PATHS` in [lib/stockAgent.js](lib/stockAgent.js)). This is
deliberate: anyone who can post in a group the bot has joined can steer what
it asks for, so the bot may *look at* the simulator and never change it.
There is no path from a chat message to a trade.

If the dashboard is down, the tool call comes back as an error the model
can act on — it says so and answers what it can from the web, rather than
inventing numbers.

**The web.** Claude has the hosted `web_search` tool, so it can answer about
things that happened today. Cap it with `WEB_SEARCH_MAX_USES`, or set that to
`0` to take the bot off the internet entirely.

### Credentials

One of these in `.env`:

```
ANTHROPIC_API_KEY=sk-ant-...          # a normal API key
CLAUDE_CODE_OAUTH_TOKEN=...           # or `claude setup-token`
```

The OAuth token is a Claude Code **subscription** credential, minted with
`claude setup-token` — the same option stock-agent offers for its analyst.
Two things to know before using it:

- The Messages API only accepts it when the *first* system block is exactly
  `You are Claude Code, Anthropic's official CLI for Claude.`; without that
  the request fails as a spurious `429 rate_limit_error`. The bot always
  builds `system` through `claudeClient.systemPrompt()`, which prepends it.
- Consider whether your subscription's terms cover this kind of programmatic
  use before turning it on.

If both are set the API key wins, unless `USE_OAUTH_TOKEN=1`. If the hosted
web-search tool turns out not to be available on your credential, the bot
drops it and answers from the dashboard rather than failing.

With neither set, the bot degrades to echoing in 1:1 chats and says it isn't
configured when mentioned in a group.

### Other knobs

| Variable | Default | What it does |
| --- | --- | --- |
| `CLAUDE_MODEL` | `claude-opus-5` | Model used for replies |
| `CLAUDE_REPLY_EFFORT` | `medium` | `low`…`max`. A chat reply is latency-sensitive; most questions here are lookups, not hard reasoning |
| `WEB_SEARCH_MAX_USES` | `5` | Searches per answer; `0` disables internet access |
| `HISTORY_TURNS` | `8` | Exchanges remembered per conversation, so "and MSFT?" works |
| `HISTORY_TTL_MINUTES` | `60` | How long that memory lasts |
| `MENTION_KEYWORDS` | `@stock-agent, stock-agent` | Plain-text mention fallbacks |
| `STOCK_AGENT_URL` | `http://localhost:8642` | Where the dashboard is |
| `STOCK_AGENT_TOKEN` | — | Only needed to read a token-protected account's journal |
| `ANNOUNCE_THINKING` | `1` | Push a "🤔 Thinking…" message in a group/room while working; `0` disables it |
| `SEND_DEDUPE_MINUTES` | `10` | How long `/send` treats an identical push as a retry rather than a new message; `0` disables the guard |

Chat memory is in-process only — it is deliberately never written to disk. A
growing on-disk transcript of everything said in a group chat is a liability
nobody asked for.

### A note on timing

An answer involving web search can take tens of seconds, so the webhook
acknowledges LINE immediately and does the work afterwards; otherwise LINE
marks the delivery failed and retries it. The reply is sent with
`replyMessage` when the reply token is still valid and falls back to
`pushMessage` when it isn't — worth knowing, because pushed messages count
against the free tier's 200/month and replies don't.

While that work is happening, something tells the user the bot hasn't gone
quiet:

- **1:1 chat** — LINE's native typing/loading animation (`showLoadingAnimation`).
- **Group or room** — LINE has no equivalent there; requesting the animation
  for a group id is a hard error, not a no-op. The fallback is a pushed
  "🤔 Thinking…" message, sent while the reply token is held in reserve for
  the real answer — so the interim message is the only extra push cost per
  question, not two. Turn it off with `ANNOUNCE_THINKING=0` if the quota
  matters more than the UX.

## Project structure

```
index.js              Express server, webhook handler, /send and /channels
lib/mention.js        Is this message addressed to the bot, and what was asked?
lib/agent.js          The Claude call: web search + dashboard reads -> a reply
lib/claudeClient.js   API key vs. Claude Code OAuth token
lib/stockAgent.js     Read-only client for the local stock-agent dashboard
lib/conversations.js  Remembering which chats the bot has seen (for /send)
lib/dedupe.js         Duplicate suppression for /send retries and redelivered events
lib/history.js        Short-term per-conversation chat memory
test/                 node --test unit tests (npm test)
.env.example          Template for the environment variables
package.json          Dependencies (@line/bot-sdk, @anthropic-ai/sdk, express, dotenv)
```

Run the tests with:

```bash
npm test
```

## Extending it

Routing lives in `handleEvent()` in [index.js](index.js); what the bot
actually *says* lives in the `SYSTEM` prompt and tool definitions in
[lib/agent.js](lib/agent.js). To handle other message types (images, buttons,
flex messages), see the
[Messaging API reference](https://developers.line.biz/en/reference/messaging-api/).

## Sending a message from your own code (POST /send)

`replyMessage` (what the webhook uses) only works within a short window
after an incoming message, tied to that message's `replyToken`. To have the
bot say something *you* trigger — from a script, a cron job, another
service — use LINE's `pushMessage` instead, which can send to a user at any
time. This is wired up as an HTTP endpoint:

```bash
curl -X POST http://localhost:3000/send \
  -H "Content-Type: application/json" \
  -H "x-api-key: $API_SECRET" \
  -d '{"message": "Hello from an API call"}'
```

Set `API_SECRET` in `.env` (generate one with `openssl rand -hex 32`) — the
endpoint rejects any request without a matching `x-api-key` header.

**`pushMessage` needs a destination id, and there's no way to look one up** —
it only appears as `event.source` on an incoming webhook event (`userId` for
a 1:1 chat, `groupId` for a group chat, `roomId` for a multi-person chat).
So the server remembers every conversation the bot has seen a message from,
in `data/conversations.json` (gitignored — it's user data), and `/send`
defaults to whichever one was active most recently. Practically: **message
the bot at least once from wherever you want it to reply** — a DM, or the
group chat you've added it to — before calling `/send`.

To target something other than "whatever was most recent", pass either:
- `"to": "<id>"` — an exact userId/groupId/roomId, or
- `"target": "group"` (or `"user"` / `"room"`) — the most recently active
  conversation of that kind specifically. Useful once the bot is in both a
  group and DMs with you, so a background job reliably hits the group.

### Duplicate pushes

LINE's `pushMessage` is not idempotent, and neither are the things that call
`/send`: a scheduler whose HTTP request times out *after* LINE accepted the
push retries it, an overlapping cron fires the same job twice, an agent
re-runs a step. Every one of those posts the same text into the chat again —
which is what a long report (a daily briefing, say) appearing two or three
times in a row actually is.

So `/send` deduplicates. A message identical to one pushed to the same
destination within the last `SEND_DEDUPE_MINUTES` (default 10) is not sent
again; the endpoint answers `200` with `duplicate: true` so a retrying caller
stops retrying instead of escalating:

```json
{ "ok": true, "to": "C1234…", "duplicate": true }
```

A push LINE *rejects* is not remembered — nothing reached the chat, so
retrying it is a real send, not a duplicate.

Two ways to steer it, when matching on the message text isn't what you want:

- `"key": "brief-2026-09-08"` in the body (or an `x-idempotency-key` header)
  names the logical message. Retries then collapse even if the wording
  differs between attempts — the right thing for a report regenerated on each
  try.
- `"force": true` sends unconditionally, for when repeating yourself is the
  point.

Redelivered webhook events are covered too: LINE guarantees at-least-once
delivery, so an event whose ack it didn't receive comes back with the same
`webhookEventId`, and answering it twice would post the same reply twice.
Those ids are remembered for 10 minutes and repeats are dropped.

### Using it in a group chat

By default, an Official Account can't be added to group chats at all. Turn
this on first:

1. [Developers Console](https://developers.line.biz/console/) → your
   channel → **Messaging API** tab → **LINE Official Account features** →
   **Allow bot to join group chats** → Edit → enable it (in the Official
   Account Manager page it links to).
2. Add the bot to the group chat as a member, the normal LINE way. LINE
   sends a `join` webhook event the instant this happens — before anyone
   sends a message — and that's enough for the server to learn the group's
   id (there's no need to also send a message, though a message registers
   it too if you missed the join event, e.g. the server was down).
3. In a group the bot answers only when someone `@`-mentions it (see
   *Answering @-mentions with Claude* above); it stays silent otherwise.
4. Now `POST /send` (with no `to`/`target`, or `"target": "group"`) posts
   into the group.

### Seeing what channels it knows about (GET /channels)

There's no LINE API to list every group/chat a bot has ever been added
to — the server only knows about ones it's actually seen an event from
(recorded in `data/conversations.json`). To inspect that list:

```bash
curl http://localhost:3000/channels -H "x-api-key: $API_SECRET"
```

Returns each known conversation's id, type (`user`/`group`/`room`), when
first/last seen, and — for users and groups — its display name, fetched
live from LINE (`getProfile` / `getGroupSummary`). Rooms have no name in
LINE's API. A name can come back missing if the bot has since been removed
from that group.

Note the free tier's 200 messages/month cap applies to *pushed* messages
(replies to incoming messages don't count the same way) — see Costs below.

## Costs

Free to start — the Developers Console, Official Account creation, and the
Messaging API itself have no cost. Every Official Account gets a free tier
of 200 messages/month. Paid plans are only needed for higher-volume
broadcast pushes; replying to incoming messages (webhook replies) doesn't
count against that limit the same way. A low-traffic personal bot stays
free.

## Connecting this to Claude via MCP

LINE publishes an official MCP server
([line/line-bot-mcp-server](https://github.com/line/line-bot-mcp-server))
that lets an MCP client (e.g. Claude Desktop) send/manage messages through
this same Official Account, using the same `CHANNEL_ACCESS_TOKEN`. It's a
separate process from this webhook server — this repo handles *incoming*
messages, the MCP server handles Claude *sending* messages out.
