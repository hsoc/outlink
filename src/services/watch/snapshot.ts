import english from '@/i18n/en.json';
import { MESSAGE_LIFETIME_MS } from '@/lib/message-retention';
import { bytes } from '@/services/bitchat/bitchat-wire';
import { locationDmNames } from '@/lib/dm-shortcuts';
import { unreadLocationMessages } from '@/lib/unread-messages';
import { displayNickname, nicknameBase, nicknameCollisions, nicknameKey } from '@/lib/nicknames';
import type { BitchatMessage } from '@/services/bitchat/bitchat-session';
import type { GroupInfo } from '@/services/bitchat/compatibility/group-runtime';
import type { GeoMessage } from '@/services/geohash/geohash-session';
import { conversationId, conversationScope, replyable } from './conversation';
import { WATCH_MAX_SNAPSHOT_BYTES } from './limits';
import { WATCH_SCHEMA, type WatchConversation, type WatchRouteState, type WatchSnapshot, type WatchSnapshotEntry } from './types';

type Peer = { id: string; name: string; lastSeen: number };
type Contact = { id: string; name: string; blocked?: boolean };
type Thread = { peer: string; head: string; keys: string[]; blocked: boolean };

export type SnapshotInput = {
  bridgeId: string;
  generatedAt: number;
  mesh: { active: boolean; peers: Peer[]; messages: BitchatMessage[]; threadMessages: BitchatMessage[]; threadPeer?: string; unread?: ReadonlyMap<string, { count: number; name: string }> };
  geo: {
    active: boolean; hash: string; connected: number; privateActive: boolean;
    messages: GeoMessage[]; privateMessages: BitchatMessage[]; privatePeers: string[];
    privateThreads: Thread[]; participants: { name: string; identity: string }[];
  };
  groups: GroupInfo[];
  activity: Record<string, number>;
  contacts: Contact[];
  blocked: ReadonlySet<string>;
};

const MAX_CONVERSATIONS = 64;
const meshBlocked = (blocked: ReadonlySet<string>, peer: string) => blocked.has('mesh:' + peer);

function geoBlocked(blocked: ReadonlySet<string>, thread: Thread | undefined, peer: string): boolean {
  const keys = thread ? [thread.peer, thread.head, ...thread.keys] : [peer];
  return keys.some(key => blocked.has('nostr:' + key));
}

function meshConversation(message: BitchatMessage): WatchConversation {
  if (message.recipient) return { kind: 'dm', transport: 'mesh', peer: message.outgoing ? message.recipient : message.peer };
  return { kind: 'public', transport: 'mesh' };
}

function geoPrivateConversation(message: BitchatMessage, area: string): Extract<WatchConversation, { kind: 'dm' }> {
  const peer = message.channelThread ?? (message.outgoing ? message.recipient : message.peer) ?? message.peer;
  return { kind: 'dm', transport: 'geo', area, peer };
}

function labelWithDiscriminator(value: string | undefined, identity: string, duplicates: ReturnType<typeof nicknameCollisions>): string {
  const base = nicknameBase(value ?? '');
  return displayNickname(base, identity, duplicates.has(nicknameKey(base)));
}

function meshDmNames(input: SnapshotInput, peers: Iterable<string>): Map<string, string> {
  const names = new Map<string, string>(), identities: { name: string; identity: string }[] = [];
  for (const contact of input.contacts) if (contact.name) { names.set(contact.id, contact.name); identities.push({ name: contact.name, identity: contact.id }); }
  for (const peer of input.mesh.peers) { if (!peer.name) continue; names.set(peer.id, peer.name); identities.push({ name: peer.name, identity: peer.id }); }
  for (const [peer, entry] of input.mesh.unread ?? []) if (!names.has(peer) && entry.name) names.set(peer, entry.name);
  for (const message of [...input.mesh.threadMessages, ...input.mesh.messages]) {
    if (message.outgoing) continue;
    const peer = message.channelThread ?? message.peer;
    if (!names.has(peer) && message.name) names.set(peer, message.name);
  }
  const duplicates = nicknameCollisions(identities), output = new Map<string, string>();
  for (const peer of peers) output.set(peer, labelWithDiscriminator(names.get(peer), peer, duplicates));
  return output;
}

function geoDmNames(input: SnapshotInput): Map<string, string> {
  const names = locationDmNames([
    ...input.geo.messages.map(message => ({ identity: message.pubkey, name: message.name })), ...input.geo.participants,
  ], input.geo.privateMessages, input.geo.privateThreads);
  const heads = new Map(input.geo.privateThreads.map(thread => [thread.peer, thread.head]));
  const duplicates = nicknameCollisions([...names].map(([identity, name]) => ({ name, identity })));
  const output = new Map<string, string>();
  for (const [id, value] of names) output.set(id, labelWithDiscriminator(value, heads.get(id) ?? id, duplicates));
  return output;
}

/** Build the metadata-only index the watch renders. It never contains message bodies. */
export function buildSnapshot(input: SnapshotInput): WatchSnapshot {
  const { generatedAt } = input;
  const latest = new Map<string, number>(), unread = new Map<string, number>();

  for (const message of input.mesh.messages) {
    const conversation = meshConversation(message);
    if (conversation.kind === 'dm' && meshBlocked(input.blocked, conversation.peer)) continue;
    latest.set(conversationId(conversation), Math.max(latest.get(conversationId(conversation)) ?? 0, message.timestamp));
  }
  for (const message of input.geo.messages) {
    const id = conversationId({ kind: 'public', transport: 'geo', area: input.geo.hash });
    latest.set(id, Math.max(latest.get(id) ?? 0, message.timestamp));
  }
  for (const message of input.geo.privateMessages) {
    const conversation = geoPrivateConversation(message, input.geo.hash);
    const thread = input.geo.privateThreads.find(entry => entry.peer === conversation.peer);
    if (geoBlocked(input.blocked, thread, conversation.peer)) continue;
    const id = conversationId(conversation);
    latest.set(id, Math.max(latest.get(id) ?? 0, message.timestamp));
  }
  for (const [peer, entry] of unreadLocationMessages(input.geo.privateMessages, input.geo.privateThreads))
    unread.set(conversationId({ kind: 'dm', transport: 'geo', area: input.geo.hash, peer }), entry.count);
  for (const [peer, entry] of input.mesh.unread ?? [])
    unread.set(conversationId({ kind: 'dm', transport: 'mesh', peer }), entry.count);

  const entries: WatchSnapshotEntry[] = [];
  const add = (conversation: WatchConversation, label: string, options: { activity?: number; state: WatchRouteState }) => {
    const id = conversationId(conversation);
    if (entries.some(entry => entry.id === id)) return;
    const activity = Math.max(options.activity ?? 0, latest.get(id) ?? 0, input.activity[conversationScope(conversation)] ?? 0);
    const expiresAt = (activity || generatedAt) + MESSAGE_LIFETIME_MS;
    if (expiresAt <= generatedAt) return;
    entries.push({ id, conversation, label, unread: unread.get(id) ?? 0, activity, expiresAt, replyable: replyable(conversation), state: options.state });
  };

  const meshState: WatchRouteState = input.mesh.active ? 'ready' : 'paused';
  const meshPublicScope = conversationScope({ kind: 'public', transport: 'mesh' });
  if (input.mesh.active || input.mesh.messages.some(message => !message.recipient) || input.activity[meshPublicScope])
    add({ kind: 'public', transport: 'mesh' }, english.bitchat.public, { state: meshState });

  const meshPeers = new Set<string>([
    ...(input.mesh.threadPeer ? [input.mesh.threadPeer] : []),
    ...(input.mesh.unread?.keys() ?? []),
    ...input.mesh.peers.filter(peer => peer.lastSeen > 0).map(peer => peer.id),
    ...input.contacts.filter(contact => !contact.blocked).map(contact => contact.id),
  ]);
  for (const message of input.mesh.messages) {
    if (!message.recipient) continue;
    const peer = message.outgoing ? message.recipient : message.peer;
    if (!meshBlocked(input.blocked, peer)) meshPeers.add(peer);
  }
  const meshNames = meshDmNames(input, meshPeers);
  for (const peer of meshPeers) {
    if (meshBlocked(input.blocked, peer)) continue;
    const contact = input.contacts.find(entry => entry.id === peer);
    add({ kind: 'dm', transport: 'mesh', peer }, meshNames.get(peer) ?? peer.slice(0, 8), { state: meshState === 'ready' && (!contact || !contact.blocked) ? 'ready' : 'paused' });
  }

  for (const group of input.groups) {
    if (group.status !== 'joined') continue;
    const conversation: WatchConversation = { kind: 'group', transport: 'mesh', group: group.id };
    const id = conversationId(conversation);
    if (!latest.has(id) && !input.activity[conversationScope(conversation)]) continue;
    add(conversation, group.name, { state: meshState });
  }

  const geoPublic: WatchConversation = { kind: 'public', transport: 'geo', area: input.geo.hash };
  if (input.geo.hash && (input.geo.active || input.geo.messages.length > 0 || input.activity[conversationScope(geoPublic)]))
    add(geoPublic, `#${input.geo.hash}`, { state: input.geo.active && input.geo.connected > 0 ? 'ready' : 'paused' });

  const geoThreads = new Map(input.geo.privateThreads.map(thread => [thread.peer, thread]));
  const geoPeers = new Set<string>([...input.geo.privateThreads.map(thread => thread.peer), ...input.geo.privatePeers]);
  for (const entry of unreadLocationMessages(input.geo.privateMessages, input.geo.privateThreads).keys()) geoPeers.add(entry);
  const geoNames = geoDmNames(input);
  for (const peer of geoPeers) {
    const thread = geoThreads.get(peer);
    if (geoBlocked(input.blocked, thread, peer)) continue;
    add({ kind: 'dm', transport: 'geo', area: input.geo.hash, peer }, geoNames.get(peer) ?? peer.slice(0, 8), {
      state: input.geo.privateActive && !thread?.blocked ? 'ready' : 'paused',
    });
  }

  entries.sort((left, right) => right.activity - left.activity || left.label.localeCompare(right.label));
  const snapshot: WatchSnapshot = { schema: WATCH_SCHEMA, bridgeId: input.bridgeId, generatedAt, conversations: entries.slice(0, MAX_CONVERSATIONS) };
  // Labels and identifiers can contain multibyte text. Drop the least recent
  // entries until the serialized snapshot fits the wire budget.
  while (snapshot.conversations.length && bytes(JSON.stringify(snapshot)).length > WATCH_MAX_SNAPSHOT_BYTES) snapshot.conversations.pop();
  return snapshot;
}
