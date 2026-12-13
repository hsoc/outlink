/** @jest-environment node */
import { buildSnapshot, type SnapshotInput } from '../snapshot';
import type { BitchatMessage } from '@/services/bitchat/bitchat-session';

const peer = 'a'.repeat(16);
const other = 'b'.repeat(16);

function message(overrides: Partial<BitchatMessage> = {}): BitchatMessage {
  return {
    id: 'm1', peer, name: 'Alice', content: 'hello', timestamp: 1_000, outgoing: false,
    delivery: 'delivered', ...overrides,
  };
}

function input(overrides: Partial<SnapshotInput> = {}): SnapshotInput {
  return {
    bridgeId: 'bridge',
    generatedAt: 10_000,
    mesh: { active: true, peers: [{ id: peer, name: 'Alice', lastSeen: 5_000 }], messages: [], threadMessages: [] },
    geo: { active: false, hash: '', connected: 0, privateActive: false, messages: [], privateMessages: [], privatePeers: [], privateThreads: [], participants: [] },
    groups: [],
    activity: {},
    contacts: [],
    blocked: new Set(),
    ...overrides,
  };
}

describe('watch snapshot', () => {
  it('publishes metadata only and orders by recent activity', () => {
    const snapshot = buildSnapshot(input({
      mesh: {
        active: true,
        peers: [{ id: peer, name: 'Alice', lastSeen: 5_000 }],
        messages: [message({ id: 'public', recipient: undefined, timestamp: 2_000 }), message({ id: 'dm', recipient: peer, timestamp: 4_000 })],
        threadMessages: [],
        unread: new Map([[peer, { count: 3, name: 'Alice' }]]),
      },
    }));
    expect(snapshot.conversations.map(entry => entry.id)).toEqual([`mesh:dm:${peer}`, 'mesh:public']);
    expect(snapshot.conversations[0].unread).toBe(3);
    expect(snapshot.conversations[0].replyable).toBe(true);
    expect(snapshot.conversations[1].replyable).toBe(false);
    expect(JSON.stringify(snapshot)).not.toContain('hello');
    expect(snapshot.conversations[0].expiresAt).toBe(4_000 + 6 * 60 * 60 * 1000);
  });

  it('omits blocked senders and paused routes', () => {
    const snapshot = buildSnapshot(input({
      blocked: new Set(['mesh:' + other]),
      mesh: {
        active: false,
        peers: [{ id: other, name: 'Bob', lastSeen: 5_000 }],
        messages: [message({ id: 'dm', peer: other, recipient: other, timestamp: 4_000 })],
        threadMessages: [],
      },
    }));
    expect(snapshot.conversations.some(entry => entry.id === `mesh:dm:${other}`)).toBe(false);
  });

  it('bounds the serialized snapshot by UTF-8 bytes for multilingual labels', () => {
    const peers = Array.from({ length: 64 }, (_, index) => ({
      id: index.toString(16).padStart(16, '0'),
      name: '表示名'.repeat(21),
      lastSeen: 5_000,
    }));
    const snapshot = buildSnapshot(input({ mesh: { active: true, peers, messages: [], threadMessages: [] } }));
    expect(Buffer.byteLength(JSON.stringify(snapshot), 'utf8')).toBeLessThanOrEqual(32 * 1024);
  });

  it('caps at 64 conversations and drops expired activity', () => {
    const messages = Array.from({ length: 70 }, (_, index) => message({ id: `m${index}`, peer: `p${index}`, recipient: `p${index}`, timestamp: 1_000 + index }));
    const snapshot = buildSnapshot(input({ mesh: { active: true, peers: [], messages, threadMessages: [] } }));
    expect(snapshot.conversations).toHaveLength(64);
    const stale = buildSnapshot(input({ generatedAt: 1_000 + 6 * 60 * 60 * 1000 + 1, mesh: { active: false, peers: [], messages: [message()], threadMessages: [] } }));
    expect(stale.conversations.some(entry => entry.id === 'mesh:public')).toBe(false);
  });
});
