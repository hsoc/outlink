import { bitchatService } from '@/services/bitchat/bitchat.service';
import { geohashService } from '@/services/geohash/geohash.service';
import { workspaceStore } from '@/services/history/workspace';
import type { WatchConversation } from '@/services/watch/types';

const CASHU = /^(?:cashu:)?cashu[AB]|^OLC1:/i;

/**
 * The single text send path for the composer and the watch bridge. Service
 * validation (blocking, size, route, identity) stays authoritative.
 */
export async function sendToConversation(conversation: WatchConversation, text: string): Promise<void> {
  if (CASHU.test(text.trim())) throw new Error('Use Cashu transfers for tokens');
  switch (conversation.kind) {
    case 'public':
      if (conversation.transport === 'mesh') await bitchatService.send(text, undefined, workspaceStore.getState().nearbyOnly);
      else await geohashService.send(text);
      return;
    case 'dm':
      if (conversation.transport === 'mesh') await bitchatService.send(text, conversation.peer);
      else await geohashService.sendPrivate(conversation.peer, text);
      return;
    case 'group':
      await bitchatService.sendGroup(conversation.group, text);
      return;
  }
}
