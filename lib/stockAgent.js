'use strict';

// Read-only client for the stock-agent dashboard running on the same machine.
//
// Everything here is GET, and only against the allowlist below. That is a
// deliberate limit rather than an oversight: anyone who can post in a LINE
// group the bot has joined can steer these calls, so the bot is allowed to
// *look at* the simulator and never to change it. Trading stays on the
// dashboard and the CLI, where a human is the one clicking.

const DEFAULT_BASE_URL = 'http://localhost:8642';

// Each entry is matched against the path (query string excluded).
const READ_ONLY_PATHS = [
  /^\/api\/settings$/,
  /^\/api\/market$/,
  /^\/api\/accounts$/,
  /^\/api\/portfolios$/,
  /^\/api\/portfolios\/[^/]+$/,
  /^\/api\/orders$/,
  /^\/api\/quote\/[^/]+$/,
  /^\/api\/history\/[^/]+$/,
  /^\/api\/performance$/,
  /^\/api\/realized$/,
  /^\/api\/journal$/,
  /^\/api\/journal\/agents$/,
  /^\/api\/ai\/funds$/,
  /^\/api\/ai\/trades$/,
  /^\/api\/ai\/status$/,
];

class StockAgentError extends Error {}

function baseUrl() {
  return (process.env.STOCK_AGENT_URL || DEFAULT_BASE_URL).replace(/\/+$/, '');
}

function isAllowed(pathAndQuery) {
  let url;
  try {
    // Resolved against a dummy origin so a relative path parses; this also
    // normalizes "/api/../etc" and rejects an absolute URL pointing elsewhere.
    url = new URL(pathAndQuery, 'http://stock-agent.local');
  } catch {
    return false;
  }
  if (url.origin !== 'http://stock-agent.local') return false;
  return READ_ONLY_PATHS.some((re) => re.test(url.pathname));
}

async function get(pathAndQuery, { timeoutMs = 15000 } = {}) {
  if (!isAllowed(pathAndQuery)) {
    throw new StockAgentError(
      `Path not allowed: ${pathAndQuery}. Readable paths: ${READ_ONLY_PATHS.map(
        (re) => re.source
      ).join(', ')}`
    );
  }

  const headers = { Accept: 'application/json' };
  // Only needed for endpoints on a token-protected account (journal reads).
  if (process.env.STOCK_AGENT_TOKEN) {
    headers.Authorization = `Bearer ${process.env.STOCK_AGENT_TOKEN}`;
  }

  let res;
  try {
    res = await fetch(baseUrl() + pathAndQuery, {
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new StockAgentError(
      `Could not reach the stock-agent dashboard at ${baseUrl()} (${err.message}). ` +
        'Is ./start.sh running?'
    );
  }

  const body = await res.text();
  if (!res.ok) {
    throw new StockAgentError(`${res.status} from ${pathAndQuery}: ${body.slice(0, 300)}`);
  }
  try {
    return JSON.parse(body);
  } catch {
    throw new StockAgentError(`Non-JSON response from ${pathAndQuery}.`);
  }
}

/**
 * The whole simulator in one call, for grounding a reply.
 *
 * stock-agent's web app has no single "/api/context" endpoint that returns
 * everything at once — this composes the equivalent from the pieces that do
 * exist: every account, each portfolio's live-valued positions and queued
 * orders, market state, and which AI funds are running. Deeper things
 * (a specific quote, price history, a performance window, the journal, a
 * fund's recent trade rationale) are left for the model to fetch on demand
 * via stock_agent_read rather than pulled in here, to keep what's injected
 * into every prompt reasonably sized.
 *
 * Never throws: a dead dashboard should cost the bot its portfolio context,
 * not its ability to answer. The caller gets `{ ok: false, error }` and says
 * so in the prompt.
 */
async function snapshot() {
  try {
    const [accounts, portfolioList, market, aiFunds] = await Promise.all([
      get('/api/accounts'),
      get('/api/portfolios'),
      get('/api/market'),
      get('/api/ai/funds'),
    ]);

    const portfolios = await Promise.all(
      portfolioList.map(async ({ name }) => {
        const [detail, orders] = await Promise.all([
          get(`/api/portfolios/${encodeURIComponent(name)}`),
          get(`/api/orders?portfolio=${encodeURIComponent(name)}`),
        ]);
        return { ...detail, queued_orders: orders };
      })
    );

    return { ok: true, data: { accounts, portfolios, market, ai_funds: aiFunds } };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

module.exports = { get, snapshot, isAllowed, baseUrl, READ_ONLY_PATHS, StockAgentError };
