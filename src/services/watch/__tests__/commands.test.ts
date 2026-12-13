/** @jest-environment node */
import { createCommandRouter, type CommandDeps } from '../commands';
import { WATCH_MAX_SNAPSHOT_BYTES, WATCH_MAX_THREAD_BYTES } from '../limits';
import { WATCH_SCHEMA, type WatchConversation, type WatchSnapshotEntry, type WatchThread } from '../types';

const bridgeId = 'bridge-1';
const dm: WatchConversation = { kind: 'dm', transport: 'mesh', peer: 'a'.repeat(16) };
const thread: WatchThread = { conversation: dm, messages: [], generatedAt: 1 };

function deps(overrides: Partial<CommandDeps> = {}): CommandDeps {
  return {
    bridgeId: () => bridgeId,
    resolve: () => 'ready',
    send: jest.fn(async () => {}),
    thread: () => thread,
    focus: jest.fn(),
    blur: jest.fn(),
    snapshot: () => ({ schema: WATCH_SCHEMA, bridgeId, generatedAt: 1, conversations: [] }),
    now: () => 1_000,
    ...overrides,
  };
}

const command = (overrides: Record<string, unknown> = {}) => JSON.stringify({
  schema: WATCH_SCHEMA, bridgeId, id: 'cmd-1', type: 'send', conversation: dm, text: 'hello', createdAt: 1_000,
  ...overrides,
});

describe('watch command router', () => {
  it('routes a validated reply through the shared send path', async () => {
    const send = jest.fn(async () => {});
    const router = createCommandRouter(deps({ send }));
    const response = JSON.parse(await router.handle('node', command()));
    expect(send).toHaveBeenCalledWith(dm, 'hello');
    expect(response).toMatchObject({ ok: true, bridgeId, id: 'cmd-1' });
  });

  it('rejects a stale bridge id and malformed envelopes', async () => {
    const router = createCommandRouter(deps());
    expect(JSON.parse(await router.handle('node', command({ bridgeId: 'other' })))).toMatchObject({ ok: false, reason: 'invalid' });
    expect(JSON.parse(await router.handle('node', '{'))).toMatchObject({ ok: false, reason: 'invalid' });
    expect(JSON.parse(await router.handle('node', command({ type: 'unknown' })))).toMatchObject({ ok: false, reason: 'invalid' });
  });

  it('deduplicates retries by command id', async () => {
    const send = jest.fn(async () => {});
    const router = createCommandRouter(deps({ send }));
    const first = await router.handle('node', command());
    const second = await router.handle('node', command());
    expect(second).toBe(first);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('rejects empty, oversized, Cashu and group-command text', async () => {
    const router = createCommandRouter(deps());
    expect(JSON.parse(await router.handle('node', command({ id: 'a', text: '   ' })))).toMatchObject({ reason: 'empty' });
    expect(JSON.parse(await router.handle('node', command({ id: 'b', text: 'x'.repeat(256) })))).toMatchObject({ reason: 'too-long' });
    expect(JSON.parse(await router.handle('node', command({ id: 'c', text: 'cashuAabc' })))).toMatchObject({ reason: 'unsupported' });
    expect(JSON.parse(await router.handle('node', command({ id: 'd', text: '/group create x' })))).toMatchObject({ reason: 'unsupported' });
  });

  it('reports route and conversation state before sending', async () => {
    const paused = createCommandRouter(deps({ resolve: () => 'paused' }));
    expect(JSON.parse(await paused.handle('node', command()))).toMatchObject({ reason: 'route-unavailable' });
    const blocked = createCommandRouter(deps({ resolve: () => 'blocked' }));
    expect(JSON.parse(await blocked.handle('node', command()))).toMatchObject({ reason: 'blocked' });
    const missing = createCommandRouter(deps({ resolve: () => 'missing' }));
    expect(JSON.parse(await missing.handle('node', command()))).toMatchObject({ reason: 'not-found' });
  });

  it('serves a bounded thread and a refresh snapshot', async () => {
    const router = createCommandRouter(deps());
    expect(JSON.parse(await router.handle('node', command({ id: 'thread', type: 'thread.get', text: undefined })))).toMatchObject({ ok: true, thread });
    expect(JSON.parse(await router.handle('node', command({ id: 'refresh', type: 'refresh', conversation: undefined })))).toMatchObject({ ok: true, snapshot: expect.objectContaining({ schema: WATCH_SCHEMA }) });
  });

  it('rate-limits one node to twenty commands a minute', async () => {
    let now = 1_000;
    const router = createCommandRouter(deps({ now: () => now }));
    for (let index = 0; index < 20; ++index)
      expect(JSON.parse(await router.handle('node', command({ id: `ok-${index}`, type: 'refresh', conversation: undefined })))).toMatchObject({ ok: true });
    expect(JSON.parse(await router.handle('node', command({ id: 'blocked', type: 'refresh', conversation: undefined })))).toMatchObject({ reason: 'rate-limited' });
    now += 60_000;
    expect(JSON.parse(await router.handle('node', command({ id: 'later', type: 'refresh', conversation: undefined })))).toMatchObject({ ok: true });
  });

  it('rejects sends to public channels even when the route is ready', async () => {
    const send = jest.fn(async () => {});
    const router = createCommandRouter(deps({ send }));
    for (const conversation of [
      { kind: 'public', transport: 'mesh' },
      { kind: 'public', transport: 'geo', area: 'u4p' },
    ]) {
      const response = JSON.parse(await router.handle('node', command({ id: `public-${conversation.transport}`, conversation })));
      expect(response).toMatchObject({ ok: false, reason: 'unsupported' });
    }
    expect(send).not.toHaveBeenCalled();
  });

  it('fits multilingual thread responses inside the UTF-8 budget', async () => {
    const messages = Array.from({ length: 50 }, (_, index) => ({
      id: `m${index}`, sender: '送信者', text: '漢字かな交じり文'.repeat(400), timestamp: index, outgoing: false,
    }));
    const large: WatchThread = { conversation: dm, messages, generatedAt: 1 };
    const router = createCommandRouter(deps({ thread: () => large }));
    const raw = await router.handle('node', command({ id: 'thread', type: 'thread.get', text: undefined }));
    const response = JSON.parse(raw);
    expect(response.ok).toBe(true);
    expect(response.thread.messages.length).toBeGreaterThan(0);
    expect(response.thread.messages.length).toBeLessThan(messages.length);
    expect(Buffer.byteLength(raw, 'utf8')).toBeLessThanOrEqual(WATCH_MAX_THREAD_BYTES);
  });

  it('fits snapshot responses inside the snapshot budget', async () => {
    const conversations: WatchSnapshotEntry[] = Array.from({ length: 64 }, (_, index) => ({
      id: `mesh:dm:${String(index).padStart(16, '0')}`,
      conversation: { kind: 'dm', transport: 'mesh', peer: String(index).padStart(16, '0') } as WatchConversation,
      label: '表示名'.repeat(80), unread: 0, activity: index, expiresAt: 10_000, replyable: true, state: 'ready',
    }));
    const router = createCommandRouter(deps({
      snapshot: () => ({ schema: WATCH_SCHEMA, bridgeId, generatedAt: 1, conversations }),
    }));
    const raw = await router.handle('node', command({ id: 'refresh', type: 'refresh', conversation: undefined }));
    const response = JSON.parse(raw);
    expect(response.ok).toBe(true);
    expect(response.snapshot.conversations.length).toBeLessThan(conversations.length);
    expect(Buffer.byteLength(raw, 'utf8')).toBeLessThanOrEqual(WATCH_MAX_SNAPSHOT_BYTES);
  });
});
