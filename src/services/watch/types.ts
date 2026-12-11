/** Wire types shared by the phone bridge and the Wear OS companion. */

export const WATCH_SCHEMA = 1;
export const WATCH_SNAPSHOT_PATH = '/outlink/snapshot';
export const WATCH_EVENT_PATH = '/outlink/event';
export const WATCH_RPC_PATH = '/outlink/rpc';
export const WATCH_WIPE_PATH = '/outlink/wipe';
export const WATCH_PHONE_CAPABILITY = 'outlink_phone';
export const WATCH_WATCH_CAPABILITY = 'outlink_watch';

/** The watch mirrors conversations; it never owns transport identities. */
export type WatchConversation =
  | { kind: 'public'; transport: 'mesh' }
  | { kind: 'dm'; transport: 'mesh'; peer: string }
  | { kind: 'group'; transport: 'mesh'; group: string }
  | { kind: 'public'; transport: 'geo'; area: string }
  | { kind: 'dm'; transport: 'geo'; area: string; peer: string };

export type WatchRouteState = 'ready' | 'paused';

export type WatchSnapshotEntry = {
  id: string;
  conversation: WatchConversation;
  label: string;
  unread: number;
  activity: number;
  expiresAt: number;
  replyable: boolean;
  state: WatchRouteState;
};

export type WatchSnapshot = {
  schema: typeof WATCH_SCHEMA;
  bridgeId: string;
  generatedAt: number;
  conversations: WatchSnapshotEntry[];
};

export type WatchDelivery = 'queued' | 'sending' | 'sent' | 'delivered' | 'read' | 'failed';

export type WatchThreadMessage = {
  id: string;
  sender: string;
  text: string;
  timestamp: number;
  outgoing: boolean;
  delivery?: WatchDelivery;
};

export type WatchThread = {
  conversation: WatchConversation;
  messages: WatchThreadMessage[];
  generatedAt: number;
};

/** Live event bodies. The bridge adds `schema` and `bridgeId` before sending. */
export type WatchEvent =
  | { type: 'message'; conversation: WatchConversation; message: WatchThreadMessage; activity: number }
  | { type: 'unread'; conversation: WatchConversation; unread: number; activity: number }
  | { type: 'state'; conversation: WatchConversation; state: WatchRouteState }
  | { type: 'alert'; conversation: WatchConversation; messageId: string; sender: string; text: string; timestamp: number; kind: 'public' | 'private' }
  | { type: 'delivery'; conversation: WatchConversation; commandId?: string; messageId: string; status: WatchDelivery; reason?: string };

export type WatchCommandType = 'send' | 'thread.get' | 'focus' | 'blur' | 'refresh' | 'resync';

export type WatchCommand = {
  schema: typeof WATCH_SCHEMA;
  bridgeId: string;
  id: string;
  type: WatchCommandType;
  conversation?: WatchConversation;
  text?: string;
  createdAt: number;
};

export type WatchCommandResponse =
  | { schema: typeof WATCH_SCHEMA; bridgeId: string; id: string; ok: true; thread?: WatchThread; snapshot?: WatchSnapshot }
  | { schema: typeof WATCH_SCHEMA; bridgeId: string; id: string; ok: false; reason: WatchRejectReason };

export type WatchRejectReason =
  | 'disabled'
  | 'phone-app-inactive'
  | 'invalid'
  | 'unsupported'
  | 'not-found'
  | 'blocked'
  | 'empty'
  | 'too-long'
  | 'route-unavailable'
  | 'conversation-unavailable'
  | 'rate-limited'
  | 'busy'
  | 'send-failed'
  | 'timeout';

export type WatchWipe = {
  schema: typeof WATCH_SCHEMA;
  bridgeId: string;
  nonce: string;
  reason: 'identity-wipe' | 'disabled';
};
