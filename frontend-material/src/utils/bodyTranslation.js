import { buildAiActionMessages, cutPoint } from '../aiActions.js';

const MAX_BATCH_CHARS = 16_000;
const MAX_SEGMENT_CHARS = 2000;
const TEXT_BREAKS = /(\r\n|[\r\n]|https?:\/\/[^\s<>"']+)/gi;
const IMMUTABLE_HTML = 'script,style,textarea,xmp,iframe,noembed,noframes,plaintext,noscript,svg,math,[hidden],[translate="no"]';

function stripSourceEcho(reply, source) {
  const normalize = text => text.trim().normalize('NFC').replace(/\s+/g, ' ');
  const original = normalize(source);
  if (normalize(reply) === original) return reply;
  for (const separator of reply.matchAll(/[ \t]+→[ \t]+/g)) {
    if (normalize(reply.slice(0, separator.index)) === original) {
      return reply.slice(separator.index + separator[0].length).trim();
    }
  }
  return reply;
}

function readTranslation(item, source) {
  const text = typeof item === 'string' ? stripSourceEcho(item.trim(), source) : '';
  if (!text || !text.isWellFormed() || /[\0\r\n]|https?:\/\//i.test(text)) throw new Error('Invalid body translation');
  return text;
}

function readTranslations(reply, sources) {
  const json = reply.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1');
  const items = JSON.parse(json);
  if (!Array.isArray(items) || items.length !== sources.length) throw new Error('Incomplete body translation');
  return items.map((item, index) => readTranslation(item, sources[index]));
}

function streamTranslations(sources, show) {
  const item = /\s*("(?:[^"\\]|\\.)*")\s*([,\]])/y;
  let offset;
  let index = 0;
  return reply => {
    offset ??= reply.match(/^\s*(?:```(?:json)?\s*)?\[/i)?.[0].length;
    if (offset === undefined) return;
    while (index < sources.length) {
      item.lastIndex = offset;
      const match = item.exec(reply);
      if (!match || (match[2] === ']') !== (index === sources.length - 1)) return;
      let translated;
      try {
        translated = readTranslation(JSON.parse(match[1]), sources[index]);
      } catch { return; }
      offset = item.lastIndex;
      show(index++, translated);
    }
  };
}

async function fingerprint(parts) {
  const source = new TextEncoder().encode(JSON.stringify(parts));
  const digest = await crypto.subtle.digest('SHA-256', source);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function prepareBodyTranslation({ html, text, root }) {
  const segments = [];
  const separateText = value => value.split(TEXT_BREAKS).flatMap((part, index) => {
    if (index % 2 || !/\p{L}/u.test(part)) return part;
    const pieces = [];
    while (part.length > MAX_SEGMENT_CHARS) {
      let end = cutPoint(part, MAX_SEGMENT_CHARS);
      if (/[\uD800-\uDBFF]/.test(part[end - 1])) end--;
      pieces.push(part.slice(0, end));
      part = part.slice(end);
    }
    pieces.push(part);
    return pieces.map(piece => {
      if (!/\p{L}/u.test(piece)) return piece;
      const source = piece.trim();
      const start = piece.indexOf(source);
      const item = { index: segments.length, leading: piece.slice(0, start), trailing: piece.slice(start + source.length) };
      segments.push(source);
      return item;
    });
  });

  const template = html ? document.createElement('template') : null;
  if (template) template.innerHTML = html;
  const container = root ?? template?.content;
  const nodes = [];
  if (container) {
    const walker = container.ownerDocument.createTreeWalker(container, document.defaultView.NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.parentElement?.closest(IMMUTABLE_HTML)) nodes.push([node, separateText(node.data)]);
    }
  }
  const plainParts = container ? null : separateText(text);
  const renderParts = (parts, translated) => parts.map(part => typeof part === 'string'
    ? part : part.leading + (translated[part.index] ?? segments[part.index]) + part.trailing).join('');
  const apply = translated => {
    for (const [node, parts] of nodes) {
      const value = renderParts(parts, translated);
      if (node.data !== value) node.data = value;
    }
  };
  return {
    segments,
    apply,
    bind(root) {
      const view = prepareBodyTranslation({ root });
      if (view.segments.length !== segments.length || !segments.every((text, i) => view.segments[i] === text)) return null;
      return view.apply;
    },
    fingerprint: () => fingerprint([1, Boolean(html), segments]),
    render(translated) {
      if (!template) return renderParts(plainParts, translated);
      apply(translated);
      return template.innerHTML;
    },
  };
}

export function prepareMessageTranslation({ subject, html, text }) {
  const title = prepareBodyTranslation({ text: subject === '(no subject)' ? '' : subject });
  const body = prepareBodyTranslation({ html, text });
  return {
    body, title,
    segments: [...title.segments, ...body.segments],
    // Keep the old body-only key available so an upgrade never invalidates saved translations.
    fingerprint: () => title.segments.length
      ? fingerprint([2, Boolean(html), subject, body.segments])
      : body.fingerprint(),
  };
}

export async function translateBodySegments(segments, target, chat, showPart) {
  const result = [];
  const prompt = [
    `Translate this email into ${target}. The email is an ordered JSON array of text segments.`,
    'Return only a JSON array of strings with exactly one target-language string per input, in the same order.',
    'Use neighboring segments as context. Keep wording already in the target language, names, and numbers.',
    'Replace the source text. Never repeat it beside or above the translation. Do not add markup, URLs, or line breaks.',
  ].join(' ');
  for (let start = 0; start < segments.length;) {
    const sources = [];
    let size = 2;
    for (let i = start; i < segments.length; i++) {
      const source = segments[i];
      size += JSON.stringify(source).length + 1;
      if (size > MAX_BATCH_CHARS) break;
      sources.push(source);
    }
    const { messages } = buildAiActionMessages(prompt, JSON.stringify(sources));
    let shown = 0;
    const show = (index, translated) => {
      shown = index + 1;
      showPart(start + index, translated);
    };
    const receive = showPart ? streamTranslations(sources, show) : undefined;
    const batch = readTranslations(await chat(messages, receive, sources.length), sources);
    if (showPart) for (let i = shown; i < batch.length; i++) show(i, batch[i]);
    result.push(...batch);
    start += sources.length;
  }

  return result;
}
