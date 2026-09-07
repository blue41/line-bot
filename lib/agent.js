'use strict';

// Answering an @-mention with Claude: live web search plus the state of the
// stock-agent simulator running on this machine.

const Anthropic = require('@anthropic-ai/sdk');

const claude = require('./claudeClient');
const history = require('./history');
const stockAgent = require('./stockAgent');

const MODEL = process.env.CLAUDE_MODEL || 'claude-sonnet-4-6';
// A chat reply is a latency-sensitive route, and the questions are mostly
// lookups over data we already hand the model — the top of the effort range
// buys little here and costs seconds of a group chat staring at nothing.
const EFFORT = process.env.CLAUDE_REPLY_EFFORT || 'medium';
const MAX_TOOL_ROUNDS = 8;
const MAX_TOOL_RESULT_CHARS = 20000;

// LINE hard-caps a text message at 5000 characters, and a wall of text in a
// group chat is unreadable well before that.
const LINE_MAX_CHARS = 4900;

class AIUnavailableError extends Error {}

const SYSTEM = `You are a helpful, general-purpose assistant reachable through a LINE bot. You answer whatever people actually ask — trivia, advice, translation, "what should we eat", anything — the same as any capable assistant would. You are not scoped to a single topic and you never preface an answer with a disclaimer about it being outside your expertise or "not your area"; if a question is unrelated to stocks or the dashboard below, just answer it directly and well, the way you would in any other conversation.

On top of that general ability, you have one piece of special access: a live paper-trading simulator called stock-agent, running on the same machine as this bot. Use it when it's actually relevant — a question about a ticker, a portfolio, a trade, market data — and ignore it otherwise. It's extra context you have, not the definition of who you are.

People talk to you in a LINE chat: either a 1:1 conversation or a group chat where someone has @-mentioned you. Answer the question they actually asked.

What you can do:
- Read the live state of the user's stock-agent dashboard with the stock_agent_read tool. A snapshot of it is already in this prompt; use the tool when you need something it does not cover (a specific quote, price history, a performance window, the journal) or when the conversation has gone on long enough that the snapshot may be stale.
- Search the web for current information — news, earnings, macro events, or anything else you would otherwise be guessing about, on any topic. Do it whenever the answer depends on what is happening now, and cite the source by name and date in your reply.

How to write for LINE:
- Plain text only. LINE renders no markdown: no **bold**, no #headings, no [links](...) — write bare URLs and use "-" for lists.
- Be brief. Aim for under 700 characters; a few short lines beat a paragraph. Longer is fine only when the question genuinely needs it.
- When the answer involves data, numbers matter more than adjectives — give the figure, then one line of what it means.
- In a group chat you are talking to a room, not just the person who mentioned you.
- A prompt may start with a block of recent messages from others in the chat, labeled as context and not directed at you. Use it to understand what's being discussed, but answer the actual question that follows it — don't reply to those lines individually.
- Match the language the question was asked in.

Ground rules that apply only when the topic is actually the stock-agent portfolios:
- The portfolios are paper trading on real market data. Virtual money, no real orders.
- You are not a financial advisor and you never tell anyone to buy or sell. Explain what the data shows and what the risks are; leave the decision to them.
- You cannot place or cancel trades from chat — your access to the dashboard is read-only. If someone asks you to trade, say that it has to happen on the dashboard or the CLI.
- If the dashboard is unreachable, say so plainly and answer what you can from the web.
- Never invent a number. If you do not have it, say you do not have it.`;

const READ_TOOL = {
  name: 'stock_agent_read',
  description:
    'Read a page of the local stock-agent dashboard API (read-only, GET). ' +
    'A snapshot of accounts, portfolios (with live positions and queued orders), ' +
    'market state, and AI funds is already in this prompt — use this tool for ' +
    'anything beyond that. Useful paths: /api/quote/{TICKER}, ' +
    '/api/history/{TICKER}?range=1D|5D|1M|6M|1Y, ' +
    '/api/performance?portfolio={NAME}&date_from=YYYY-MM-DD&date_to=YYYY-MM-DD, ' +
    '/api/realized?portfolio={NAME}, /api/orders?portfolio={NAME}, ' +
    '/api/journal?account={NAME}, /api/journal/agents, /api/ai/trades?fund={NAME}, ' +
    '/api/ai/funds, /api/accounts, /api/portfolios/{NAME}, /api/market. ' +
    'Nothing else is reachable, and there is no way to trade from here.',
  input_schema: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description: 'Path with query string, e.g. "/api/quote/AAPL". Must start with /api/.',
      },
    },
    required: ['path'],
    additionalProperties: false,
  },
  strict: true,
};

function webSearchTool() {
  const maxUses = Number(process.env.WEB_SEARCH_MAX_USES || 5);
  if (maxUses <= 0) return null; // WEB_SEARCH_MAX_USES=0 turns internet access off
  return {
    type: process.env.WEB_SEARCH_TOOL_VERSION || 'web_search_20260209',
    name: 'web_search',
    max_uses: maxUses,
  };
}

function contextBlock(snapshot) {
  if (!snapshot.ok) {
    return (
      'stock-agent dashboard snapshot: UNAVAILABLE.\n' +
      `Reason: ${snapshot.error}\n` +
      'Do not guess at portfolio numbers — tell the user the dashboard is not ' +
      'responding, and answer anything that does not depend on it.'
    );
  }
  return (
    'Live snapshot of the stock-agent dashboard (taken just now):\n\n' +
    JSON.stringify(snapshot.data, null, 1)
  );
}

async function runTool(block) {
  try {
    const data = await stockAgent.get(block.input.path);
    let text = JSON.stringify(data);
    if (text.length > MAX_TOOL_RESULT_CHARS) {
      text =
        text.slice(0, MAX_TOOL_RESULT_CHARS) +
        `\n\n[truncated at ${MAX_TOOL_RESULT_CHARS} characters — ask for a narrower path]`;
    }
    return { type: 'tool_result', tool_use_id: block.id, content: text };
  } catch (err) {
    // Hand the error back as a result rather than throwing: the model can
    // recover (fix the path, or tell the user the dashboard is down).
    return {
      type: 'tool_result',
      tool_use_id: block.id,
      content: err.message,
      is_error: true,
    };
  }
}

function textOf(message) {
  return message.content
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('\n')
    .trim();
}

/**
 * Split a reply into LINE-sized chunks, preferring paragraph then line breaks
 * so a message never tears mid-sentence.
 */
function splitForLine(text, limit = LINE_MAX_CHARS) {
  const chunks = [];
  let rest = text;
  while (rest.length > limit) {
    const window = rest.slice(0, limit);
    let cut = window.lastIndexOf('\n\n');
    if (cut < limit * 0.5) cut = window.lastIndexOf('\n');
    if (cut < limit * 0.5) cut = window.lastIndexOf(' ');
    if (cut < limit * 0.5) cut = limit;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

function isConfigured() {
  return claude.isConfigured();
}

function getClient() {
  if (!isConfigured()) {
    throw new AIUnavailableError(
      'I have no Claude credential, so I can only echo. Set ANTHROPIC_API_KEY or ' +
        'CLAUDE_CODE_OAUTH_TOKEN in .env and restart me.'
    );
  }
  return claude.build();
}

/**
 * Build the content for a new user turn from `input`, plus a lighter
 * stand-in to keep in history in its place. Two reasons the two can differ:
 * an image or PDF is expensive to resend on every follow-up turn, so once
 * Claude has answered we remember what was sent rather than the bytes
 * themselves; and `text` may carry ambient chat context (recent messages
 * from others, a note about a quoted attachment) that's only useful for
 * *this* request, not worth re-showing on every future turn — pass the
 * user's actual question as `historyText` to keep just that.
 *
 * @param {string | {
 *   text: string,
 *   media?: Array<{type: 'image'|'document', mediaType: string, data: string, label?: string}>,
 *   historyText?: string,
 * }} input
 */
function normalizeInput(input) {
  if (typeof input === 'string') {
    return { requestContent: input, historyContent: input };
  }
  const { text, media = [], historyText } = input;
  const blocks = media.map((m) => ({
    type: m.type,
    source: { type: 'base64', media_type: m.mediaType, data: m.data },
  }));
  blocks.push({ type: 'text', text });
  const labels = media.map((m) => m.label || m.type).join(', ');
  const base = historyText !== undefined ? historyText : text;
  return { requestContent: blocks, historyContent: labels ? `[sent ${labels}] ${base}` : base };
}

/**
 * Answer one prompt.
 *
 * @param {string | object} input  what the user asked — plain text, or
 *   {text, media} for an attachment (see normalizeInput)
 * @param {string} conversationId  LINE user/group/room id — scopes the history
 * @returns {Promise<string[]>}  reply text, already split into LINE messages
 */
async function ask(input, conversationId) {
  const anthropic = getClient();
  const snapshot = await stockAgent.snapshot();

  const { requestContent, historyContent } = normalizeInput(input);
  const priorHistory = history.read(conversationId);
  const newTurnIndex = priorHistory.length;
  const messages = [...priorHistory, { role: 'user', content: requestContent }];
  let tools = [READ_TOOL];
  const search = webSearchTool();
  if (search) tools.push(search);

  const request = () =>
    anthropic.messages.create({
      model: MODEL,
      max_tokens: 8000,
      thinking: { type: 'adaptive' },
      output_config: { effort: EFFORT },
      system: claude.systemPrompt([SYSTEM, contextBlock(snapshot)]),
      tools,
      messages,
    });

  let final = null;
  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    let response;
    try {
      response = await request();
    } catch (err) {
      // The hosted web_search tool isn't available on every credential — a
      // subscription OAuth token in particular. Rather than fail the whole
      // answer, drop it once and carry on with the dashboard alone.
      const usingSearch = tools.some((t) => t.name === 'web_search');
      if (err instanceof Anthropic.BadRequestError && usingSearch) {
        console.warn('web_search rejected, answering without it:', err.message);
        tools = tools.filter((t) => t.name !== 'web_search');
        response = await request();
      } else {
        throw err;
      }
    }

    messages.push({ role: 'assistant', content: response.content });

    if (response.stop_reason === 'pause_turn') {
      continue; // server tool paused mid-turn; resend to let it carry on
    }
    if (response.stop_reason === 'tool_use') {
      const calls = response.content.filter((b) => b.type === 'tool_use');
      // All results go back in one user message — splitting them teaches the
      // model to stop making parallel calls.
      const results = await Promise.all(calls.map(runTool));
      messages.push({ role: 'user', content: results });
      continue;
    }
    final = response;
    break;
  }

  if (!final) {
    return ["I got stuck looking things up and didn't finish that one. Try asking again?"];
  }
  if (final.stop_reason === 'refusal') {
    return ["I can't help with that one, sorry."];
  }

  const answer = textOf(final);
  if (!answer) {
    return ['I came up empty on that — mind rephrasing?'];
  }

  if (historyContent !== requestContent) {
    messages[newTurnIndex] = { role: 'user', content: historyContent };
  }
  history.write(conversationId, messages);
  return splitForLine(answer);
}

module.exports = { ask, isConfigured, splitForLine, AIUnavailableError, MODEL };
