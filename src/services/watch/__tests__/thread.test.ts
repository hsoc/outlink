/** @jest-environment node */
import { buildThread, type ThreadSources } from '../thread';
import type { BitchatMessage } from '@/services/bitchat/bitchat-session';
import { WATCH_MAX_THREAD_BYTES } from '../limits';
import { WATCH_ATTACHMENT_PLACEHOLDER, WATCH_CASHU_PLACEHOLDER } from '../redact';

const peer = 'a'.repeat(16);

function message(overrides: Partial<BitchatMessage> = {}): BitchatMessage {
  return { id: 'm', peer, name: 'Alice', content: 'hello', timestamp: 1_000, outgoing: false, delivery: 'delivered', ...overrides };
}

function sources(overrides: Partial<ThreadSources> = {}): ThreadSources {
  return {
    area: 'u4p',
    mesh: { messages: [], threadMessages: [] },
    geo: { messages: [], privateMessages: [], privateThreads: [] },
    groups: [],
    blocked: new Set(),
    ...overrides,
  };
}

describe('watch thread builder', () => {
  it('redacts tokens and attachments before serialization', () => {
    const now = 2_000;
    const thread = buildThread({ kind: 'dm', transport: 'mesh', peer }, sources({
      mesh: { messages: [], threadPeer: peer, threadMessages: [message({ id: 'cashu', recipient: peer, content: 'cashuAabc' }), message({ id: 'file', recipient: peer, content: '[attachment] x.jpg' })] },
    }), now);
    expect(thread.messages.map(item => item.text)).toEqual([WATCH_CASHU_PLACEHOLDER, WATCH_ATTACHMENT_PLACEHOLDER]);
  });

  it('keeps a multilingual page inside the UTF-8 byte budget', () => {
    const now = 10 * 60 * 60 * 1000;
    const messages = Array.from({ length: 50 }, (_, index) => message({
      id: `m${index}`, recipient: peer, timestamp: now - index, content: '漢字かな交じり文'.repeat(500),
    }));
    const thread = buildThread({ kind: 'dm', transport: 'mesh', peer }, sources({ mesh: { messages: [], threadPeer: peer, threadMessages: messages } }), now);
    expect(thread.messages.length).toBeGreaterThan(0);
    expect(thread.messages.length).toBeLessThan(50);
    expect(Buffer.byteLength(JSON.stringify(thread.messages), 'utf8')).toBeLessThanOrEqual(WATCH_MAX_THREAD_BYTES);
  });

  it('keeps only the newest fifty messages and drops expired ones', () => {
    const now = 10 * 60 * 60 * 1000;
    const messages = Array.from({ length: 60 }, (_, index) => message({ id: `m${index}`, recipient: peer, timestamp: now - index * 1_000 }));
    messages.push(message({ id: 'expired', recipient: peer, timestamp: 1_000 }));
    const thread = buildThread({ kind: 'dm', transport: 'mesh', peer }, sources({ mesh: { messages: [], threadPeer: peer, threadMessages: messages } }), now);
    expect(thread.messages).toHaveLength(50);
    expect(thread.messages.some(item => item.id === 'expired')).toBe(false);
  });

  it('filters blocked senders and reads only the requested conversation', () => {
    const thread = buildThread({ kind: 'dm', transport: 'mesh', peer }, sources({
      blocked: new Set(['mesh:' + peer]),
      mesh: { messages: [], threadPeer: peer, threadMessages: [message({ recipient: peer })] },
    }), 2_000);
    expect(thread.messages).toHaveLength(0);
  });

  it('maps a geo rotation alias to one private thread', () => {
    const head = 'b'.repeat(64);
    const thread = buildThread({ kind: 'dm', transport: 'geo', area: 'u4p', peer: head }, sources({
      geo: {
        messages: [],
        privateMessages: [message({ id: 'geo', peer: 'c'.repeat(64), channelThread: head, recipient: undefined })],
        privateThreads: [{ peer: head, head, keys: [] }],
      },
    }), 2_000);
    expect(thread.messages.map(item => item.id)).toEqual(['geo']);
  });
});
