import iconv from 'iconv-lite';

const UTF8 = new TextDecoder();
const STRICT_UTF8 = new TextDecoder('utf-8', { fatal: true });
const KOREAN_ALIASES = new Set(['cp949', 'ms949', 'uhc', 'x-windows-949']);

export function decodeMailCharset(bytes, charset, fallback = UTF8) {
  const label = (charset || 'utf-8').toLowerCase().trim().replace(/^['"]|['"]$/g, '');
  let decoder, declaredKorean;
  try {
    const preferred = !label || label === 'ascii' || label === 'us-ascii' ? 'utf-8' : label;
    decoder = preferred === 'utf-8' ? STRICT_UTF8
      : new TextDecoder(KOREAN_ALIASES.has(preferred) ? 'euc-kr' : preferred, { fatal: true });
    if (decoder.encoding !== 'euc-kr') return decoder.decode(bytes);
    // Node's ICU EUC-KR decoder doesn't cover all CP949 extension characters.
    declaredKorean = iconv.decode(bytes, 'cp949');
    if (!declaredKorean.includes('\uFFFD')) return declaredKorean;
  } catch { /* invalid or unsupported declaration */ }

  if (decoder !== STRICT_UTF8) {
    try { return STRICT_UTF8.decode(bytes); } catch { /* try the legacy Korean encoding */ }
  }
  const korean = declaredKorean ?? iconv.decode(bytes, 'cp949');
  // shortcut: require a Hangul run before guessing CP949, revisit if mail from other encodings is misdetected.
  if (!korean.includes('\uFFFD') && /[가-힣]{2}/.test(korean)) return korean;

  if (declaredKorean !== undefined) return declaredKorean;
  return (decoder ? new TextDecoder(decoder.encoding) : fallback).decode(bytes);
}

export function decodeQuotedPrintableToBuffer(input) {
  const cleaned = input.toString('latin1').replace(/=\r?\n/g, '');
  const bytes = [];
  let i = 0;
  while (i < cleaned.length) {
    if (cleaned[i] === '=' && i + 2 < cleaned.length) {
      const hex = cleaned.slice(i + 1, i + 3);
      if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
        bytes.push(parseInt(hex, 16));
        i += 3;
        continue;
      }
    }
    bytes.push(cleaned.charCodeAt(i));
    i++;
  }
  return Buffer.from(bytes);
}

export function decodeMailText(payload, encoding, charset) {
  const enc = (encoding || '').toLowerCase().trim();
  let bytes = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  if (enc === 'base64') {
    bytes = Buffer.from(bytes.toString('ascii'), 'base64');
  } else if (enc === 'quoted-printable'
    || (enc === 'quoted-printabl' && !bytes.some(byte => byte >= 0x80))) {
    // The truncated label is also sent with a literal 8-bit body.
    bytes = decodeQuotedPrintableToBuffer(bytes);
  }
  return decodeMailCharset(bytes, charset);
}
