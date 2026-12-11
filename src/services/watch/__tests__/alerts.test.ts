/** @jest-environment node */
import { watchAlerts } from '../alerts';
import { watchEvents } from '../events';
import { WATCH_ATTACHMENT_PLACEHOLDER, WATCH_CASHU_PLACEHOLDER } from '../redact';
import type { WatchConversation, WatchEvent } from '../types';

const conversation: WatchConversation = { kind: 'dm', transport: 'mesh', peer: '0011223344556677' };

describe('watch alerts', () => {
  const seen: WatchEvent[] = [];
  beforeEach(() => {
    seen.length = 0;
    watchEvents.setSink(event => seen.push(event));
  });
  afterEach(() => watchEvents.setSink(undefined));

  it('mirrors a sanitized alert with a bounded sender label', () => {
    expect(watchAlerts.mirroring()).toBe(true);
    watchAlerts.received(conversation, 'm1', `  bad\u202Esender  `, 'hello\u0007 there', 1_000, 'private');
    expect(seen).toEqual([{
      type: 'alert', conversation, messageId: 'm1', sender: 'badsender',
      text: 'hello  there', timestamp: 1_000, kind: 'private',
    }]);
  });

  it('replaces bearer material instead of previewing it', () => {
    watchAlerts.received(conversation, 'm2', 'alice', 'token cashuB1secret', 2_000, 'private');
    watchAlerts.received(conversation, 'm3', 'alice', '[attachment] photo.jpg', 3_000, 'public');
    expect(seen.map(event => event.type === 'alert' ? event.text : '')).toEqual([
      WATCH_CASHU_PLACEHOLDER, WATCH_ATTACHMENT_PLACEHOLDER,
    ]);
  });

  it('drops empty previews and stops mirroring when the bridge detaches', () => {
    watchEvents.setSink(undefined);
    expect(watchAlerts.mirroring()).toBe(false);
    watchAlerts.received(conversation, 'm4', 'alice', 'still delivered', 4_000, 'private');
    expect(seen).toEqual([]);
  });
});
