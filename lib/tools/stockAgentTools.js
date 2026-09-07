'use strict';

// Tool definitions and dispatch for stock-agent dashboard access.
//
// Kept as its own bucket, separate from the general conversation loop in
// lib/agent.js, so that a domain like this — its own tools, its own tests,
// its own failure modes — can grow without agent.js becoming the place
// every integration lives. General conversation needs none of this; it
// costs the model nothing until it actually decides a question is about
// the portfolios.
//
// Two tools:
//   stock_agent_overview — no input. A composed snapshot of accounts, each
//     portfolio's live-valued positions and queued orders, market state,
//     and which AI funds are running. This is the equivalent of what used
//     to be force-injected into every single prompt; now the model calls
//     it, and only pays for the round-trip when a question is actually
//     about the portfolios.
//   stock_agent_read — a specific allowlisted path, for anything the
//     overview doesn't cover (a quote, price history, a performance
//     window, the journal, a fund's trade rationale).

const stockAgent = require('../stockAgent');

const MAX_TOOL_RESULT_CHARS = 20000;

const OVERVIEW_TOOL = {
  name: 'stock_agent_overview',
  description:
    'Get the current state of the stock-agent paper-trading simulator: every ' +
    "account, each portfolio's live-valued positions and queued orders, " +
    'market state, and which AI funds are running. Call this first for any ' +
    'question about the portfolios — it is a starting point, not a ' +
    'replacement for stock_agent_read when you need something more specific ' +
    '(a quote, price history, the journal, a fund\'s trade rationale).',
  input_schema: { type: 'object', properties: {}, additionalProperties: false },
  strict: true,
};

const READ_TOOL = {
  name: 'stock_agent_read',
  description:
    'Read a page of the local stock-agent dashboard API (read-only, GET), ' +
    'for anything stock_agent_overview does not cover. Useful paths: ' +
    '/api/quote/{TICKER}, /api/history/{TICKER}?range=1D|5D|1M|6M|1Y, ' +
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

const TOOLS = [OVERVIEW_TOOL, READ_TOOL];
const NAMES = new Set(TOOLS.map((t) => t.name));

function isStockAgentTool(name) {
  return NAMES.has(name);
}

function truncate(text) {
  if (text.length <= MAX_TOOL_RESULT_CHARS) return text;
  return (
    text.slice(0, MAX_TOOL_RESULT_CHARS) +
    `\n\n[truncated at ${MAX_TOOL_RESULT_CHARS} characters — ask for a narrower path]`
  );
}

/**
 * Run one stock_agent_* tool_use block, returning an Anthropic tool_result
 * block. Never throws — a failure comes back as `is_error: true` so the
 * model can recover (fix the path, or tell the user the dashboard is down)
 * rather than the whole reply failing.
 */
async function run(block) {
  try {
    if (block.name === 'stock_agent_overview') {
      const snapshot = await stockAgent.snapshot();
      if (!snapshot.ok) {
        return {
          type: 'tool_result',
          tool_use_id: block.id,
          content:
            `stock-agent dashboard is unreachable: ${snapshot.error}\n` +
            'Do not guess at portfolio numbers — tell the user the dashboard is not responding.',
          is_error: true,
        };
      }
      return {
        type: 'tool_result',
        tool_use_id: block.id,
        content: truncate(JSON.stringify(snapshot.data)),
      };
    }

    if (block.name === 'stock_agent_read') {
      const data = await stockAgent.get(block.input.path);
      return {
        type: 'tool_result',
        tool_use_id: block.id,
        content: truncate(JSON.stringify(data)),
      };
    }

    return {
      type: 'tool_result',
      tool_use_id: block.id,
      content: `Unknown stock-agent tool: ${block.name}`,
      is_error: true,
    };
  } catch (err) {
    return { type: 'tool_result', tool_use_id: block.id, content: err.message, is_error: true };
  }
}

module.exports = { TOOLS, isStockAgentTool, run };
