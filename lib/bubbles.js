'use strict';

// LINE's push API takes up to 5 message objects in one call, and a text
// message is capped at 5000 characters. One push of the whole fleet's digest
// runs past both limits, so /send splits the text instead of letting LINE
// reject it: whole lines are packed into bubbles, and only a single line
// longer than the cap is ever cut mid-line.
//
// Counting against the monthly quota is what the split is for: 5 bubbles in
// one pushMessage call still cost 5 delivered messages, but they cost one API
// call and arrive as one notification — and, more to the point, the
// alternative (one /send per fund per kind) costs 12.
const MAX_BUBBLE_CHARS = 5000;
const MAX_BUBBLES = 5;
const TRUNCATION_NOTE = '\n…(truncated)';

function hardSplit(line, maxChars) {
  const pieces = [];
  for (let i = 0; i < line.length; i += maxChars) pieces.push(line.slice(i, i + maxChars));
  return pieces;
}

// Pack one text into bubbles on line boundaries. `current === null` means no
// bubble is open yet — distinct from an open bubble that is still the empty
// string, which is how a leading blank line survives the round trip (a short
// message must come back byte-identical).
function splitText(text, maxChars) {
  const bubbles = [];
  let current = null;
  const flush = () => {
    if (current !== null) bubbles.push(current);
    current = null;
  };

  for (const line of String(text).split('\n')) {
    if (line.length > maxChars) {
      flush();
      const pieces = hardSplit(line, maxChars);
      bubbles.push(...pieces.slice(0, -1));
      current = pieces[pieces.length - 1];
      continue;
    }
    const candidate = current === null ? line : `${current}\n${line}`;
    if (candidate.length <= maxChars) {
      current = candidate;
      continue;
    }
    flush();
    current = line;
  }
  flush();
  return bubbles;
}

// Beyond the 5th bubble the content cannot be delivered at all, so say so in
// the chat rather than trailing off: the 5th keeps as much as fits alongside a
// short note.
function capBubbles(bubbles, maxBubbles, maxChars) {
  if (bubbles.length <= maxBubbles) return bubbles;
  const kept = bubbles.slice(0, maxBubbles);
  const room = maxChars - TRUNCATION_NOTE.length;
  const last = kept[maxBubbles - 1];
  kept[maxBubbles - 1] = (last.length > room ? last.slice(0, room) : last) + TRUNCATION_NOTE;
  return kept;
}

// input: a string, or an array of strings already split by the caller (each of
// which is still subject to the 5000-char cap).
function splitIntoBubbles(input, { maxChars = MAX_BUBBLE_CHARS, maxBubbles = MAX_BUBBLES } = {}) {
  const texts = Array.isArray(input) ? input : [input];
  const bubbles = [];
  for (const text of texts) bubbles.push(...splitText(text, maxChars));
  // LINE rejects an empty text message; an empty bubble carries nothing anyway.
  return capBubbles(bubbles.filter((b) => b !== ''), maxBubbles, maxChars);
}

// Returns an error string for a bad "messages" field, or null when it is
// absent or valid.
function messagesError(messages) {
  if (messages === undefined || messages === null) return null;
  if (
    !Array.isArray(messages) ||
    messages.length < 1 ||
    messages.length > MAX_BUBBLES ||
    !messages.every((m) => typeof m === 'string' && m.length > 0)
  ) {
    return `"messages" must be an array of 1-${MAX_BUBBLES} non-empty strings.`;
  }
  return null;
}

module.exports = {
  MAX_BUBBLE_CHARS,
  MAX_BUBBLES,
  TRUNCATION_NOTE,
  splitIntoBubbles,
  messagesError,
};
