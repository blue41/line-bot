'use strict';

// Turning a non-text LINE message (image, file, location, sticker, video,
// audio) into something the agent can answer.
//
// LINE gives no caption field on media messages, so there's no user-typed
// text to go with an attachment — we synthesize a short instruction instead
// and hand it to the agent as the "prompt".
//
// Two outcomes:
//   { ok: true,  text, media }  — feed straight into agent.ask({ text, media })
//   { ok: false, message }      — nothing we can do; send this back as-is

const TEXT_EXTENSIONS = new Set(['.txt', '.md', '.csv', '.tsv', '.json', '.log']);
const IMAGE_MEDIA_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);

// Conservative local guards against huge payloads — not documented API
// limits, just a sane ceiling before we spend a Claude call on something too
// big to be worth it. Adjust if legitimate uploads start hitting them.
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_DOCUMENT_BYTES = 15 * 1024 * 1024;
const MAX_TEXT_FILE_CHARS = 50000;

function extensionOf(fileName) {
  const match = /\.[^./]+$/.exec(fileName || '');
  return match ? match[0].toLowerCase() : '';
}

function sizeHuman(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

async function fetchContent(blobClient, messageId) {
  const { httpResponse, body: stream } = await blobClient.getMessageContentWithHttpInfo(messageId);
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return {
    buffer: Buffer.concat(chunks),
    contentType: httpResponse.headers.get('content-type') || '',
  };
}

async function describeImage(blobClient, event) {
  const { buffer, contentType } = await fetchContent(blobClient, event.message.id);
  if (buffer.length > MAX_IMAGE_BYTES) {
    return {
      ok: false,
      message: `That image is ${sizeHuman(buffer.length)} — a bit large for me. Try sending a smaller or cropped version.`,
    };
  }
  const mediaType = IMAGE_MEDIA_TYPES.has(contentType) ? contentType : 'image/jpeg';
  return {
    ok: true,
    text: 'The user sent this image. Answer based on what it shows.',
    media: [{ type: 'image', mediaType, data: buffer.toString('base64'), label: 'an image' }],
  };
}

async function describeFile(blobClient, event) {
  const { fileName } = event.message;
  const ext = extensionOf(fileName);
  const { buffer, contentType } = await fetchContent(blobClient, event.message.id);

  if (ext === '.pdf' || contentType === 'application/pdf') {
    if (buffer.length > MAX_DOCUMENT_BYTES) {
      return {
        ok: false,
        message: `"${fileName}" is ${sizeHuman(buffer.length)} — too large for me to read. Try a shorter PDF.`,
      };
    }
    return {
      ok: true,
      text: `The user sent the PDF "${fileName}". Answer based on what's in it.`,
      media: [{ type: 'document', mediaType: 'application/pdf', data: buffer.toString('base64'), label: 'a PDF' }],
    };
  }

  if (TEXT_EXTENSIONS.has(ext)) {
    let text = buffer.toString('utf8');
    let truncated = '';
    if (text.length > MAX_TEXT_FILE_CHARS) {
      text = text.slice(0, MAX_TEXT_FILE_CHARS);
      truncated = '\n\n[truncated — ask for a specific part if you need more]';
    }
    return {
      ok: true,
      text: `Contents of the file "${fileName}":\n\n${text}${truncated}\n\nAnswer based on the file above.`,
      media: [],
    };
  }

  return {
    ok: false,
    message:
      `I can't read "${fileName}" yet — I can handle images, PDFs, and plain text ` +
      'files (.txt, .csv, .json, .md). Try exporting it as one of those, or paste the text directly.',
  };
}

function describeLocation(event) {
  const { title, address, latitude, longitude } = event.message;
  const label = title ? `"${title}"` : 'a location';
  return {
    ok: true,
    text: `The user shared ${label} — ${address} (${latitude}, ${longitude}). Answer based on that, if it's relevant.`,
    media: [],
  };
}

function describeSticker(event) {
  const { keywords, text } = event.message;
  const mood = Array.isArray(keywords) && keywords.length ? keywords.slice(0, 5).join(', ') : null;
  let sentence = 'The user sent a sticker';
  if (mood) sentence += ` (conveying: ${mood})`;
  if (text) sentence += ` with the text "${text}"`;
  sentence += '. Respond naturally to it.';
  return { ok: true, text: sentence, media: [] };
}

/**
 * A text message can quote an earlier one (LINE's "reply" feature) — in a
 * group that's the only way to attach an image/PDF to an @-mention, since
 * mentions only exist on text. LINE's content API will hand back the quoted
 * message's bytes for any message id regardless of what kind of message it
 * was, so we fetch first and branch on the returned content-type rather than
 * needing to have already seen (and remembered) the original event.
 *
 * @param {object} blobClient
 * @param {string} quotedMessageId
 * @returns {Promise<
 *   {available: true, media: {type: 'image'|'document', mediaType: string, data: string, label: string}} |
 *   {available: false, note?: string}
 * >}
 */
async function describeQuoted(blobClient, quotedMessageId) {
  let buffer, contentType;
  try {
    ({ buffer, contentType } = await fetchContent(blobClient, quotedMessageId));
  } catch (err) {
    // Most often this just means the quoted message had no fetchable content
    // (it was text, a location, a sticker, ...) — not worth logging as an error.
    return { available: false };
  }

  if (contentType.startsWith('image/')) {
    if (buffer.length > MAX_IMAGE_BYTES) {
      return { available: false, note: `The image you quoted is ${sizeHuman(buffer.length)} — too large for me to look at.` };
    }
    const mediaType = IMAGE_MEDIA_TYPES.has(contentType) ? contentType : 'image/jpeg';
    return {
      available: true,
      media: { type: 'image', mediaType, data: buffer.toString('base64'), label: 'a quoted image' },
    };
  }
  if (contentType === 'application/pdf') {
    if (buffer.length > MAX_DOCUMENT_BYTES) {
      return { available: false, note: `The PDF you quoted is ${sizeHuman(buffer.length)} — too large for me to read.` };
    }
    return {
      available: true,
      media: { type: 'document', mediaType: 'application/pdf', data: buffer.toString('base64'), label: 'a quoted PDF' },
    };
  }
  if (contentType.startsWith('video/')) {
    return { available: false, note: "I can't watch the video you quoted, sorry." };
  }
  if (contentType.startsWith('audio/')) {
    return { available: false, note: "I can't listen to the audio you quoted, sorry." };
  }
  return { available: false, note: "I couldn't make sense of the file you quoted, so I'm answering from your text alone." };
}

/**
 * @param {object} event      the LINE webhook message event (not type "text")
 * @param {object} blobClient a MessagingApiBlobClient, for fetching binary content
 * @returns {Promise<{ok: true, text: string, media: Array} | {ok: false, message: string}>}
 */
async function describe(event, blobClient) {
  const type = event.message.type;
  try {
    if (type === 'image') return await describeImage(blobClient, event);
    if (type === 'file') return await describeFile(blobClient, event);
    if (type === 'location') return describeLocation(event);
    if (type === 'sticker') return describeSticker(event);
    if (type === 'video') {
      return {
        ok: false,
        message: "I can't watch videos yet — describe what's in it, or send a screenshot instead.",
      };
    }
    if (type === 'audio') {
      return {
        ok: false,
        message: "I can't listen to audio yet — type it out, or send a screenshot instead.",
      };
    }
  } catch (err) {
    console.error(`fetching ${type} attachment failed:`, err);
    return { ok: false, message: `I couldn't fetch that ${type} — try sending it again.` };
  }
  return { ok: false, message: "I don't know what to do with that yet." };
}

module.exports = { describe, describeQuoted };
