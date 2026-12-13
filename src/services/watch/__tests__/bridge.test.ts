/** @jest-environment node */
import { platform } from '@/platform';
import type { WatchCommandEvent } from '@/platform/ports/watch';
import { WATCH_BRIDGE_KEY, WATCH_PREFERENCE, WatchBridge } from '../bridge';

jest.mock('@/platform', () => {
  const preferences = new Map<string, string>();
  const secure = new Map<string, string>();
  return {
    platform: {
      preferences: {
        getItem: jest.fn(async (key: string) => preferences.get(key) ?? null),
        setItem: jest.fn(async (key: string, value: string) => { preferences.set(key, value); }),
      },
      secureStorage: {
        getItem: jest.fn(async (key: string) => secure.get(key) ?? null),
        setItem: jest.fn(async (key: string, value: string) => { secure.set(key, value); }),
        deleteItem: jest.fn(async (key: string) => { secure.delete(key); }),
      },
      watch: {
        supported: jest.fn(() => true),
        publish: jest.fn(async () => {}),
        send: jest.fn(async () => {}),
        clear: jest.fn(async () => {}),
        wipe: jest.fn(async () => {}),
        respond: jest.fn(async () => {}),
        onCommand: jest.fn(() => () => {}),
        onAvailability: jest.fn(() => () => {}),
      },
    },
  };
});

jest.mock('@/services/chat/send', () => ({ sendToConversation: jest.fn(async () => {}) }));
jest.mock('@/services/history/lifecycle', () => ({ sessionIntent: () => 1 }));
jest.mock('@/services/moderation/blocked-users', () => ({
  blockedUsers: { has: jest.fn(() => false) },
  blockedUsersStore: { getState: () => ({ users: [] }), subscribe: () => () => {} },
}));

jest.mock('@/services/bitchat/bitchat.service', () => {
  const { createStore } = jest.requireActual('zustand/vanilla');
  return {
    bitchatSessionStore: createStore(() => ({
      active: true, peers: [], messages: [], threadMessages: [], threadPeer: undefined, unread: new Map(),
    })),
    meshGroupsStore: createStore(() => ({ groups: [], messages: [] })),
  };
});

jest.mock('@/services/geohash/geohash.service', () => {
  const { createStore } = jest.requireActual('zustand/vanilla');
  return {
    geohashStore: createStore(() => ({
      active: false, hash: '', connected: 0, privateActive: false,
      messages: [], privateMessages: [], privatePeers: [], privateThreads: [], participants: [],
    })),
  };
});

jest.mock('@/services/bitchat/compatibility/contacts', () => {
  const { createStore } = jest.requireActual('zustand/vanilla');
  return { contactsStore: createStore(() => ({ contacts: [] })) };
});

jest.mock('@/services/mentions/conversation-activity', () => {
  const { createStore } = jest.requireActual('zustand/vanilla');
  return { conversationActivityStore: createStore(() => ({ unread: {} })) };
});

const watch = () => jest.mocked(platform.watch);

async function flush(): Promise<void> {
  for (let index = 0; index < 12; ++index) await Promise.resolve();
}

async function startEnabled(): Promise<WatchBridge> {
  await platform.preferences.setItem(WATCH_PREFERENCE, 'true');
  const bridge = new WatchBridge();
  await bridge.start();
  return bridge;
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  watch().supported.mockReturnValue(true);
  watch().publish.mockResolvedValue(undefined);
  watch().send.mockResolvedValue(undefined);
  watch().clear.mockResolvedValue(undefined);
  watch().wipe.mockResolvedValue(undefined);
  watch().respond.mockResolvedValue(undefined);
  watch().onCommand.mockReturnValue(() => {});
  watch().onAvailability.mockReturnValue(() => {});
});

afterEach(() => { jest.useRealTimers(); });

it('queues a retire behind an in-flight publish so old data cannot land after the wipe', async () => {
  let release!: () => void;
  watch().publish.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
  const bridge = await startEnabled();
  const id = await platform.secureStorage.getItem(WATCH_BRIDGE_KEY);
  expect(id).toBeTruthy();

  await jest.advanceTimersByTimeAsync(500);
  while (!release) await Promise.resolve();

  const stopping = bridge.stop();
  await flush();
  expect(watch().clear).not.toHaveBeenCalled();

  release();
  await stopping;
  expect(watch().clear).toHaveBeenCalledTimes(1);
  expect(watch().wipe).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(watch().wipe.mock.calls[0][0]))).toMatchObject({
    schema: 1, bridgeId: id, reason: 'disabled',
  });
  expect(await platform.secureStorage.getItem(WATCH_BRIDGE_KEY)).toBeNull();

  await jest.advanceTimersByTimeAsync(5_000);
  expect(watch().publish).toHaveBeenCalledTimes(1);
});

it('retires each bridge id once across repeated enable/disable cycles', async () => {
  const bridge = await startEnabled();
  const first = await platform.secureStorage.getItem(WATCH_BRIDGE_KEY);
  await bridge.stop();

  await bridge.start();
  const second = await platform.secureStorage.getItem(WATCH_BRIDGE_KEY);
  await bridge.stop();

  expect(first).toBeTruthy();
  expect(second).toBeTruthy();
  expect(second).not.toBe(first);
  expect(watch().clear).toHaveBeenCalledTimes(2);
  expect(watch().wipe).toHaveBeenCalledTimes(2);
  expect(watch().wipe.mock.calls.map(([raw]) => JSON.parse(String(raw)).bridgeId)).toEqual([first, second]);
});

it('clears a stored id left behind by an interrupted disable on the next launch', async () => {
  await platform.preferences.setItem(WATCH_PREFERENCE, 'false');
  await platform.secureStorage.setItem(WATCH_BRIDGE_KEY, 'orphan-bridge');
  const bridge = new WatchBridge();
  await bridge.start();

  expect(watch().clear).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(watch().wipe.mock.calls[0][0]))).toMatchObject({ bridgeId: 'orphan-bridge', reason: 'disabled' });
  expect(await platform.secureStorage.getItem(WATCH_BRIDGE_KEY)).toBeNull();
});

it('retires the stored id even when the offline native clear fails', async () => {
  const bridge = await startEnabled();
  const first = await platform.secureStorage.getItem(WATCH_BRIDGE_KEY);
  watch().clear.mockRejectedValueOnce(new Error('offline'));

  await bridge.stop();
  expect(await platform.secureStorage.getItem(WATCH_BRIDGE_KEY)).toBeNull();

  await bridge.start();
  const second = await platform.secureStorage.getItem(WATCH_BRIDGE_KEY);
  expect(second).toBeTruthy();
  expect(second).not.toBe(first);
});

it('answers watch commands with disabled while mirroring is off', async () => {
  await platform.preferences.setItem(WATCH_PREFERENCE, 'false');
  let handler: ((event: WatchCommandEvent) => void) | undefined;
  watch().onCommand.mockImplementation(callback => { handler = callback; return () => {}; });
  const bridge = new WatchBridge();
  await bridge.start();
  expect(handler).toBeDefined();

  handler!({ requestId: 'r1', nodeId: 'node', path: '/outlink/rpc', data: JSON.stringify({ schema: 1, bridgeId: 'x', id: 'c1', type: 'refresh', createdAt: 1 }) });
  await flush();
  expect(JSON.parse(String(watch().respond.mock.calls[0][1]))).toMatchObject({ ok: false, reason: 'disabled' });
});
