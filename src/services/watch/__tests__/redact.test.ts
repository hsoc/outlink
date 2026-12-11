/** @jest-environment node */
import { containsCashuToken, redactForWatch, sanitizeWatchText, truncateGrapheme, WATCH_ATTACHMENT_PLACEHOLDER, WATCH_CASHU_PLACEHOLDER } from '../redact';

describe('watch redaction', () => {
  it('replaces bearer tokens and attachments instead of forwarding them', () => {
    expect(redactForWatch('here you go cashuB1qwe123')).toBe(WATCH_CASHU_PLACEHOLDER);
    expect(redactForWatch('OLC1:abc')).toBe(WATCH_CASHU_PLACEHOLDER);
    expect(redactForWatch('[attachment] secret.jpg')).toBe(WATCH_ATTACHMENT_PLACEHOLDER);
  });

  it('keeps ordinary text but strips control and bidi overrides', () => {
    expect(redactForWatch('hello\u202Eworld\u0007')).toBe('helloworld');
    expect(sanitizeWatchText('a\u202Ab')).toBe('ab');
  });

  it('truncates on a code-point boundary', () => {
    const value = 'a😀b';
    expect(truncateGrapheme(value, 2)).toBe('a');
    expect(truncateGrapheme(value, 3)).toBe('a😀');
  });

  it('detects obvious token shapes only', () => {
    expect(containsCashuToken('cashuAabc')).toBe(true);
    expect(containsCashuToken('cashu is a word')).toBe(false);
  });
});
