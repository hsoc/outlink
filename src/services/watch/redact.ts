/**
 * Everything that leaves the phone for the watch passes through here.
 * Redaction is deliberately independent of rendering so it can be unit tested.
 */

export const WATCH_PREVIEW_LIMIT = 80;
export const WATCH_TEXT_LIMIT = 4096;
export const WATCH_CASHU_PLACEHOLDER = '[Cashu token — open on phone]';
export const WATCH_ATTACHMENT_PLACEHOLDER = '[Attachment — open on phone]';

const BIDI = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/** Cashu tokens are bearer material and must never be mirrored. */
export function containsCashuToken(value: string): boolean {
  return /(?:^|[^A-Za-z0-9])(?:OLC1:|(?:cashu:)?cashu[AB][0-9A-Za-z])/.test(value);
}

/** Attachments never become message bodies today; keep the guard for forward safety. */
export function containsAttachmentMarker(value: string): boolean {
  return /\[(?:attachment|voice note|voice-note)\]|^outlink\.(?:jpg|png|webp|m4a)\b/i.test(value);
}

export function sanitizeWatchText(value: string): string {
  return value.replace(BIDI, '').replace(CONTROL, ' ');
}

/**
 * Truncate without splitting a surrogate pair or a combining sequence. Hermes
 * may not ship Intl.Segmenter, so fall back to code points.
 */
export function truncateGrapheme(value: string, max: number): string {
  if (value.length <= max) return value;
  const segmenter = (Intl as unknown as { Segmenter?: new (locale?: string, options?: { granularity: string }) => { segment(input: string): Iterable<{ segment: string }> } }).Segmenter;
  if (segmenter) {
    let output = '';
    try {
      for (const { segment } of new segmenter(undefined, { granularity: 'grapheme' }).segment(value)) {
        if (output.length + segment.length > max) break;
        output += segment;
      }
      return output;
    } catch { /* Fall through to code points. */ }
  }
  let output = '';
  for (const point of Array.from(value)) {
    if (output.length + point.length > max) break;
    output += point;
  }
  return output;
}

/** Redact and sanitize one message body for the watch. */
export function redactForWatch(content: string, limit = WATCH_TEXT_LIMIT): string {
  if (containsCashuToken(content)) return WATCH_CASHU_PLACEHOLDER;
  if (containsAttachmentMarker(content)) return WATCH_ATTACHMENT_PLACEHOLDER;
  return truncateGrapheme(sanitizeWatchText(content).trim(), limit);
}

export function previewForWatch(content: string): string {
  return redactForWatch(content, WATCH_PREVIEW_LIMIT);
}
