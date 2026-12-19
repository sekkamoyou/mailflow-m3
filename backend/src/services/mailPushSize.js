// Leave room for Web Push encryption. Check again with the per-device avatar and badge count.
export function fitMailPush(payload) {
  const tooLarge = () => Buffer.byteLength(JSON.stringify(payload)) > 3000;
  if (!tooLarge()) return;
  delete payload.messageIds;
  while (payload.messages?.length && tooLarge()) {
    payload.incomplete = true;
    payload.messages = payload.messages.slice(1);
  }
  if (!payload.messages?.length) delete payload.messages;
  // JSON escaping can cost more than UTF-8 alone (e.g. control characters).
  for (const key of ['body', 'title']) {
    while (payload[key]?.length && tooLarge()) {
      payload[key] = Array.from(payload[key]).slice(0, -16).join('');
    }
  }
}
