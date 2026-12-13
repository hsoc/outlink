/** @jest-environment node */
import { bitchatService } from '@/services/bitchat/bitchat.service';
import { geohashService } from '@/services/geohash/geohash.service';
import { workspaceStore } from '@/services/history/workspace';
import { sendToConversation } from '../send';

jest.mock('@/services/bitchat/bitchat.service', () => ({
  bitchatService: { send: jest.fn(async () => {}), sendGroup: jest.fn(async () => {}) },
}));
jest.mock('@/services/geohash/geohash.service', () => ({
  geohashService: { send: jest.fn(async () => {}), sendPrivate: jest.fn(async () => {}) },
}));
jest.mock('@/services/history/workspace', () => ({
  workspaceStore: { getState: jest.fn(() => ({ nearbyOnly: true })) },
}));

beforeEach(() => jest.clearAllMocks());

it('routes every conversation shape to the existing service calls', async () => {
  await sendToConversation({ kind: 'public', transport: 'mesh' }, 'nearby');
  expect(bitchatService.send).toHaveBeenLastCalledWith('nearby', undefined, true);

  await sendToConversation({ kind: 'dm', transport: 'mesh', peer: 'a'.repeat(16) }, 'dm');
  expect(bitchatService.send).toHaveBeenLastCalledWith('dm', 'a'.repeat(16));

  await sendToConversation({ kind: 'group', transport: 'mesh', group: 'group-id' }, 'group');
  expect(bitchatService.sendGroup).toHaveBeenLastCalledWith('group-id', 'group');

  await sendToConversation({ kind: 'public', transport: 'geo', area: '9q8yy' }, 'area');
  expect(geohashService.send).toHaveBeenLastCalledWith('area');

  await sendToConversation({ kind: 'dm', transport: 'geo', area: '9q8yy', peer: 'b'.repeat(64) }, 'geo dm');
  expect(geohashService.sendPrivate).toHaveBeenLastCalledWith('b'.repeat(64), 'geo dm');

  expect(workspaceStore.getState).toHaveBeenCalled();
});

it('rejects Cashu bearer tokens before any transport call', async () => {
  for (const text of ['cashuAabc', 'cashu:cashuBabc', 'OLC1:abc', '  cashuAabc  ']) {
    await expect(sendToConversation({ kind: 'dm', transport: 'mesh', peer: 'a'.repeat(16) }, text))
      .rejects.toThrow('Use Cashu transfers for tokens');
  }
  expect(bitchatService.send).not.toHaveBeenCalled();
  expect(geohashService.sendPrivate).not.toHaveBeenCalled();
});

it('passes the current nearby-only preference on every nearby send', async () => {
  (workspaceStore.getState as jest.Mock).mockReturnValueOnce({ nearbyOnly: false });
  await sendToConversation({ kind: 'public', transport: 'mesh' }, 'room');
  expect(bitchatService.send).toHaveBeenLastCalledWith('room', undefined, false);
});
