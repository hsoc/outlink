import { randomBytes } from '@noble/hashes/utils.js';
import { platform } from '@/platform';
import { sendToConversation } from '@/services/chat/send';
import { bitchatSessionStore, meshGroupsStore } from '@/services/bitchat/bitchat.service';
import { contactsStore } from '@/services/bitchat/compatibility/contacts';
import { geohashStore } from '@/services/geohash/geohash.service';
import { sessionIntent } from '@/services/history/lifecycle';
import { blockedUsers, blockedUsersStore } from '@/services/moderation/blocked-users';
import { conversationActivityStore } from '@/services/mentions/conversation-activity';
import { createCommandRouter } from './commands';
import { conversationId } from './conversation';
import { watchEvents } from './events';
import { buildSnapshot } from './snapshot';
import { buildThread, type ThreadSources } from './thread';
import { WATCH_SCHEMA, type WatchConversation, type WatchEvent, type WatchSnapshot, type WatchThread, type WatchWipe } from './types';

export const WATCH_PREFERENCE = 'mobile.watchCompanion';
export const WATCH_BRIDGE_KEY = 'watch.bridgeId';
const DEBOUNCE_MS = 500;

type SnapshotSignature = string;

function createId(): string {
  return bytesToHex(randomBytes(16));
}

const bytesToHex = (value: Uint8Array): string => Array.from(value, byte => byte.toString(16).padStart(2, '0')).join('');

/**
 * The watch bridge. It observes the phone's existing stores, publishes a
 * metadata-only snapshot and forwards validated commands to the same send path
 * the composer uses. It never opens a transport or owns identity material.
 */
export class WatchBridge {
  private bridgeId = '';
  private running = false;
  private timer?: ReturnType<typeof setTimeout>;
  private signature: SnapshotSignature = '';
  private unsubscribe: (() => void)[] = [];
  private detachCommands?: () => void;
  private focused = new Set<string>();
  private router?: ReturnType<typeof createCommandRouter>;
  /** Serializes durable writes so a wipe cannot be overtaken by a publish. */
  private writes: Promise<unknown> = Promise.resolve();

  async enabled(): Promise<boolean> {
    return await platform.preferences.getItem(WATCH_PREFERENCE) === 'true';
  }

  async configure(enabled: boolean): Promise<boolean> {
    const epoch = sessionIntent();
    if (enabled && !platform.watch.supported()) return false;
    await platform.preferences.setItem(WATCH_PREFERENCE, String(enabled));
    if (epoch !== sessionIntent()) return false;
    if (enabled) await this.start();
    else await this.stop({ reason: 'disabled' });
    return true;
  }

  async start(): Promise<void> {
    // Answer watch commands even when mirroring is off, so the watch gets a
    // truthful `disabled` instead of waiting for the native timeout.
    this.attachCommands();
    if (this.running) return;
    if (!platform.watch.supported() || !await this.enabled()) {
      // A crash between persisting `disabled` and retiring the id leaves both a
      // stored key and a live DataItem behind; clear them on the next launch.
      if (await platform.secureStorage.getItem(WATCH_BRIDGE_KEY).catch(() => null)) await this.stop();
      return;
    }
    const epoch = sessionIntent();
    let id = await platform.secureStorage.getItem(WATCH_BRIDGE_KEY);
    if (!id) { id = createId(); await platform.secureStorage.setItem(WATCH_BRIDGE_KEY, id); }
    if (epoch !== sessionIntent()) return;
    this.bridgeId = id;
    this.running = true;
    this.signature = '';
    this.router = createCommandRouter({
      bridgeId: () => this.bridgeId,
      resolve: conversation => this.resolve(conversation),
      send: (conversation, text) => sendToConversation(conversation, text),
      thread: conversation => this.thread(conversation),
      focus: conversation => { this.focused.add(conversationId(conversation)); },
      blur: conversation => { this.focused.delete(conversationId(conversation)); },
      snapshot: () => this.snapshot(),
    });
    watchEvents.setSink(event => this.publishEvent(event));
    this.subscribe();
    this.schedule();
  }

  private teardown(): void {
    this.running = false;
    if (this.timer) { clearTimeout(this.timer); this.timer = undefined; }
    for (const unsubscribe of this.unsubscribe) unsubscribe();
    this.unsubscribe = [];
    watchEvents.setSink(undefined);
    this.router = undefined;
    this.focused.clear();
    this.signature = '';
  }

  /** Kept for the process lifetime: a disabled bridge still answers commands. */
  private attachCommands(): void {
    if (this.detachCommands || !platform.watch.supported()) return;
    this.detachCommands = platform.watch.onCommand(event => { void this.command(event); });
  }

  async stop(options: { reason?: WatchWipe['reason'] } = {}): Promise<void> {
    const wasRunning = this.running;
    this.teardown();
    // A crash between writing the preference and retiring the id can leave a
    // stored id with no live bridge; still clear the durable DataItem.
    if (!wasRunning && !await platform.secureStorage.getItem(WATCH_BRIDGE_KEY).catch(() => null)) return;
    await this.retire(options.reason ?? 'disabled');
  }

  /** Called before local erasure; retires the bridge even if it was not started. */
  async wipe(): Promise<void> {
    this.teardown();
    await this.retire('identity-wipe').catch(() => {});
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.writes.then(operation, operation);
    this.writes = result.then(() => undefined, () => undefined);
    return result;
  }

  /** Delete every DataItem and retire the id so an offline watch clears on reconnect. */
  private async retire(reason: WatchWipe['reason']): Promise<void> {
    const id = this.bridgeId || await platform.secureStorage.getItem(WATCH_BRIDGE_KEY).catch(() => null) || '';
    this.bridgeId = id;
    if (platform.watch.supported()) {
      try {
        await this.enqueue(async () => {
          await platform.watch.clear();
          if (id) await platform.watch.wipe(JSON.stringify({ schema: WATCH_SCHEMA, bridgeId: id, nonce: createId(), reason } satisfies WatchWipe));
        });
      } catch { /* Best effort: the DataItem deletion is the durable clear. */ }
    }
    await platform.secureStorage.deleteItem(WATCH_BRIDGE_KEY).catch(() => {});
    this.bridgeId = '';
  }

  private subscribe(): void {
    const emit = () => this.schedule();
    this.unsubscribe.push(
      bitchatSessionStore.subscribe(emit),
      meshGroupsStore.subscribe(emit),
      geohashStore.subscribe(emit),
      conversationActivityStore.subscribe(emit),
      contactsStore.subscribe(emit),
      blockedUsersStore.subscribe(emit),
      platform.watch.onAvailability(available => { if (available) this.schedule(); }),
    );
  }

  private schedule(): void {
    if (!this.running) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = undefined; void this.publishSnapshot(); }, DEBOUNCE_MS);
  }

  private snapshot(): WatchSnapshot {
    const mesh = bitchatSessionStore.getState();
    const geo = geohashStore.getState();
    const groups = meshGroupsStore.getState();
    const activityState = conversationActivityStore.getState();
    return buildSnapshot({
      bridgeId: this.bridgeId,
      generatedAt: Date.now(),
      mesh: { active: mesh.active, peers: mesh.peers, messages: mesh.messages, threadMessages: mesh.threadMessages, threadPeer: mesh.threadPeer, unread: mesh.unread },
      geo: {
        active: geo.active, hash: geo.hash, connected: geo.connected, privateActive: geo.privateActive,
        messages: geo.messages, privateMessages: geo.privateMessages, privatePeers: geo.privatePeers,
        privateThreads: geo.privateThreads, participants: geo.participants,
      },
      groups: groups.groups,
      activity: activityState.unread,
      contacts: contactsStore.getState().contacts.map(contact => ({ id: contact.id, name: contact.name, blocked: contact.blocked })),
      blocked: new Set(blockedUsersStore.getState().users.map(user => user.key)),
    });
  }

  private async publishSnapshot(): Promise<void> {
    if (!this.running) return;
    const snapshot = this.snapshot();
    const signature = JSON.stringify({ ...snapshot, generatedAt: 0 });
    if (signature === this.signature) return;
    this.signature = signature;
    if (!this.running) return;
    // Queue behind any earlier publish; a later retire queues its clear after
    // this write, so old bridge data cannot land after the wipe.
    try { await this.enqueue(() => platform.watch.publish(JSON.stringify(snapshot))); }
    catch { if (this.running) this.signature = ''; }
  }

  private async publishEvent(event: WatchEvent): Promise<void> {
    if (!this.running || event.type === 'alert' && this.focused.has(conversationId(event.conversation))) return;
    const envelope = { schema: WATCH_SCHEMA, bridgeId: this.bridgeId, ...event };
    try { await platform.watch.send(JSON.stringify(envelope)); } catch { /* Ephemeral events are best effort. */ }
    if (event.type !== 'alert') this.schedule();
  }

  private async command(event: { requestId: string; nodeId: string; data: string }): Promise<void> {
    let response: string;
    if (!this.running || !this.router) {
      response = JSON.stringify({ schema: WATCH_SCHEMA, bridgeId: '', id: 'unknown', ok: false, reason: 'disabled' });
    } else {
      response = JSON.stringify({ schema: WATCH_SCHEMA, bridgeId: this.bridgeId, id: 'unknown', ok: false, reason: 'phone-app-inactive' });
      try { response = await this.router.handle(event.nodeId, event.data); } catch { /* Answer with the fallback. */ }
    }
    try { await platform.watch.respond(event.requestId, response); } catch { /* The node may have gone away. */ }
  }

  private resolve(conversation: WatchConversation): 'ready' | 'paused' | 'missing' | 'blocked' {
    const mesh = bitchatSessionStore.getState(), geo = geohashStore.getState();
    switch (conversation.kind) {
      case 'public':
        if (conversation.transport === 'mesh') return mesh.active ? 'ready' : 'paused';
        if (!geo.hash || conversation.area !== geo.hash) return 'missing';
        return geo.active && geo.connected > 0 ? 'ready' : 'paused';
      case 'group': {
        const group = meshGroupsStore.getState().groups.find(entry => entry.id === conversation.group);
        if (!group || group.status !== 'joined') return 'missing';
        return mesh.active ? 'ready' : 'paused';
      }
      case 'dm': {
        if (conversation.transport === 'mesh') {
          if (blockedUsers.has('mesh:' + conversation.peer)) return 'blocked';
          const known = mesh.peers.some(peer => peer.id === conversation.peer) ||
            mesh.messages.some(message => (message.outgoing ? message.recipient : message.peer) === conversation.peer);
          if (!known) return 'missing';
          return mesh.active ? 'ready' : 'paused';
        }
        if (!geo.hash || conversation.area !== geo.hash) return 'missing';
        if (blockedUsers.has('nostr:' + conversation.peer)) return 'blocked';
        const thread = geo.privateThreads.find(entry => entry.peer === conversation.peer || entry.head === conversation.peer || entry.keys.includes(conversation.peer));
        if (thread?.blocked) return 'blocked';
        if (!thread && !geo.privatePeers.includes(conversation.peer)) return 'missing';
        return geo.privateActive ? 'ready' : 'paused';
      }
    }
  }

  private thread(conversation: WatchConversation): WatchThread | undefined {
    const sources: ThreadSources = {
      area: geohashStore.getState().hash,
      mesh: bitchatSessionStore.getState(),
      geo: geohashStore.getState(),
      groups: meshGroupsStore.getState().messages,
      blocked: new Set(blockedUsersStore.getState().users.map(user => user.key)),
    };
    return buildThread(conversation, sources);
  }
}

export const watchBridge = new WatchBridge();
