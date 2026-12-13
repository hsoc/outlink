import { messageIsFresh } from '@/lib/message-retention';
import { bytes } from '@/services/bitchat/bitchat-wire';
import type { BitchatMessage } from '@/services/bitchat/bitchat-session';
import type { GroupMessage } from '@/services/bitchat/compatibility/group-runtime';
import type { GeoMessage } from '@/services/geohash/geohash-session';
import { buildThreadLimit, WATCH_MAX_THREAD_MESSAGES } from './limits';
import { redactForWatch } from './redact';
import type { WatchConversation, WatchDelivery, WatchThread, WatchThreadMessage } from './types';

type Thread = { peer: string; head: string; keys: string[] };

export type ThreadSources = {
  area: string;
  mesh: { messages: BitchatMessage[]; threadMessages: BitchatMessage[]; threadPeer?: string };
  geo: { messages: GeoMessage[]; privateMessages: BitchatMessage[]; privateThreads: Thread[] };
  groups: GroupMessage[];
  blocked: ReadonlySet<string>;
};

/** The watch delivery union is a subset of the phone's; keep only known values. */
function watchDelivery(delivery: string | undefined): WatchDelivery | undefined {
  return delivery === 'queued' || delivery === 'sending' || delivery === 'sent' || delivery === 'delivered' ||
    delivery === 'read' || delivery === 'failed' ? delivery : undefined;
}

export function toWatchMessage(message: BitchatMessage | GeoMessage | GroupMessage): WatchThreadMessage {
  const delivery = 'delivery' in message ? watchDelivery(message.delivery) : undefined;
  return {
    id: message.id,
    sender: message.senderLabel ?? message.name,
    text: redactForWatch(message.content),
    timestamp: message.timestamp,
    outgoing: message.outgoing,
    ...(delivery ? { delivery } : {}),
  };
}

function meshAllowed(message: BitchatMessage, blocked: ReadonlySet<string>): boolean {
  return !blocked.has('mesh:' + message.peer) && !(message.bridge && blocked.has('nostr:' + message.bridge.pubkey));
}

function geoAllowed(message: BitchatMessage, blocked: ReadonlySet<string>): boolean {
  return !blocked.has('nostr:' + message.peer);
}

function groupAllowed(message: GroupMessage, blocked: ReadonlySet<string>): boolean {
  return !blocked.has('mesh:' + message.sender.slice(0, 16));
}

function aliasesFor(threads: Thread[], peer: string): Set<string> {
  const thread = threads.find(entry => entry.peer === peer || entry.head === peer || entry.keys.includes(peer));
  return new Set(thread ? [thread.peer, thread.head, ...thread.keys, peer] : [peer]);
}

function sizeOf(message: WatchThreadMessage): number {
  // Count UTF-8 bytes, not UTF-16 code units: multilingual previews must stay
  // inside the wire budget.
  return bytes(JSON.stringify(message)).length + 1;
}

function bounded(messages: WatchThreadMessage[], now: number): WatchThreadMessage[] {
  const limit = buildThreadLimit();
  const fresh = messages.filter(message => messageIsFresh(message, now)).sort((left, right) => left.timestamp - right.timestamp || left.id.localeCompare(right.id));
  const page = fresh.slice(-WATCH_MAX_THREAD_MESSAGES);
  let size = 0, start = page.length;
  while (start > 0) {
    size += sizeOf(page[start - 1]);
    if (size > limit) break;
    --start;
  }
  return page.slice(start);
}

/** Build a bounded thread page from the phone's live windows, never from full history. */
export function buildThread(conversation: WatchConversation, sources: ThreadSources, now = Date.now()): WatchThread {
  let messages: WatchThreadMessage[] = [];
  switch (conversation.kind) {
    case 'public':
      messages = (conversation.transport === 'mesh'
        ? sources.mesh.messages.filter(message => !message.recipient && meshAllowed(message, sources.blocked))
        : sources.geo.messages.filter(message => !sources.blocked.has('nostr:' + message.pubkey))
      ).map(toWatchMessage);
      break;
    case 'group':
      messages = sources.groups.filter(message => message.group === conversation.group && groupAllowed(message, sources.blocked)).map(toWatchMessage);
      break;
    case 'dm': {
      if (conversation.transport === 'mesh') {
        const source = sources.mesh.threadPeer === conversation.peer ? sources.mesh.threadMessages : sources.mesh.messages;
        messages = source.filter(message => (message.outgoing ? message.recipient : message.peer) === conversation.peer && meshAllowed(message, sources.blocked)).map(toWatchMessage);
      } else {
        const aliases = aliasesFor(sources.geo.privateThreads, conversation.peer);
        messages = sources.geo.privateMessages
          .filter(message => (aliases.has(message.channelThread ?? message.peer) || (message.recipient !== undefined && aliases.has(message.recipient))) && geoAllowed(message, sources.blocked))
          .map(toWatchMessage);
      }
      break;
    }
  }
  return { conversation, messages: bounded(messages, now), generatedAt: now };
}
