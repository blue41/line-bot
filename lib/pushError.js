'use strict';

// What /send tells its caller when LINE refuses the push.
//
// It used to answer 502 for every failure, which made a monthly-quota 429
// indistinguishable from a tunnel hiccup: notify.py reads 502 as transient and
// retried three times, so one dead push cost three API calls. Pass LINE's own
// status through, and keep 502 for the case where there is no upstream status
// at all (a socket error, a client-side throw).

function upstreamStatus(err) {
  const status = err && err.status;
  return Number.isInteger(status) && status >= 400 && status <= 599 ? status : 502;
}

// bot-sdk hands LINE's body back as a raw JSON string ('{"message":"..."}');
// unwrap it so lineMessage carries the sentence, not the JSON.
function lineMessageOf(err) {
  let body = err && err.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      /* keep the raw string */
    }
  }
  const message = typeof body === 'string' ? body : body && body.message;
  return message || null;
}

function pushErrorResponse(err) {
  return {
    status: upstreamStatus(err),
    body: {
      error: 'Failed to push message via LINE API.',
      lineStatus: (err && err.status) || null,
      lineMessage: lineMessageOf(err),
    },
  };
}

module.exports = { upstreamStatus, lineMessageOf, pushErrorResponse };
