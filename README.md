# line-bot

A minimal LINE Messaging API bot. It runs a webhook server that receives
messages sent to your LINE Official Account and echoes them back. Use it as
a starting point for a real bot, or as the backend a LINE MCP server talks
to.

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
URL when that happens.

## 4. Try it

Scan the QR code on the channel's Messaging API tab with the LINE app (or
search for the bot's basic ID, e.g. `@599hczyc`), add it as a friend, then
send it a message — it will echo the text back.

## Project structure

```
index.js         Express server + webhook handler (echo bot logic)
.env.example      Template for required environment variables
package.json      Dependencies (@line/bot-sdk, express, dotenv)
```

## Extending it

All bot logic lives in `handleEvent()` in [index.js](index.js). To do more
than echo, branch on `event.message.text` to handle commands, or see the
[Messaging API reference](https://developers.line.biz/en/reference/messaging-api/)
for other message types (images, buttons, flex messages, etc).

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
3. Webhook replies (the echo) work in groups the same as 1:1 automatically
   — no extra code needed for that direction.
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
