import { bytes } from '@/services/bitchat/bitchat-wire';
import { parseConversation } from './conversation';
import {
  WATCH_DEDUPE_MS, WATCH_MAX_COMMANDS_IN_FLIGHT, WATCH_MAX_COMMANDS_PER_MINUTE, WATCH_MAX_COMMAND_BYTES,
  WATCH_MAX_REPLY_BYTES, WATCH_MAX_SNAPSHOT_BYTES, WATCH_MAX_THREAD_BYTES,
} from './limits';
import {
  WATCH_SCHEMA, type WatchCommand, type WatchCommandResponse, type WatchCommandType, type WatchConversation,
  type WatchRejectReason, type WatchSnapshot, type WatchThread,
} from './types';

export type ConversationState = 'ready' | 'paused' | 'missing' | 'blocked';

export type CommandDeps = {
  bridgeId(): string;
  resolve(conversation: WatchConversation): ConversationState;
  send(conversation: WatchConversation, text: string): Promise<void>;
  thread(conversation: WatchConversation): WatchThread | undefined;
  focus(conversation: WatchConversation): void;
  blur(conversation: WatchConversation): void;
  snapshot(): WatchSnapshot;
  now?(): number;
};

const COMMAND_TYPES: ReadonlySet<WatchCommandType> = new Set(['send', 'thread.get', 'focus', 'blur', 'refresh', 'resync']);
const CASHU = /(?:^|[^A-Za-z0-9])(?:OLC1:|(?:cashu:)?cashu[AB][0-9A-Za-z])/;
const GROUP_COMMAND = /^\/group(?:\s|$)/i;
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

function sanitizeReply(text: string): string {
  return text.replace(CONTROL, '').trim();
}

function reasonFor(error: unknown): WatchRejectReason {
  const message = error instanceof Error ? error.message : '';
  if (/blocked/i.test(message)) return 'blocked';
  if (/deleted|being deleted/i.test(message)) return 'conversation-unavailable';
  if (/must fit 255|too long/i.test(message)) return 'too-long';
  if (/stopped|not a group member|join|no location channel|unavailable|recipient|enable internet/i.test(message)) return 'route-unavailable';
  return 'send-failed';
}

function parse(raw: string): WatchCommand | undefined {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return undefined; }
  if (!value || typeof value !== 'object') return undefined;
  const input = value as Record<string, unknown>;
  if (input.schema !== WATCH_SCHEMA) return undefined;
  if (typeof input.id !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(input.id)) return undefined;
  if (typeof input.type !== 'string' || !COMMAND_TYPES.has(input.type as WatchCommandType)) return undefined;
  if (typeof input.createdAt !== 'number' || !Number.isFinite(input.createdAt)) return undefined;
  return {
    schema: WATCH_SCHEMA,
    bridgeId: typeof input.bridgeId === 'string' ? input.bridgeId : '',
    id: input.id,
    type: input.type as WatchCommandType,
    conversation: input.conversation === undefined ? undefined : parseConversation(input.conversation),
    text: typeof input.text === 'string' ? input.text : undefined,
    createdAt: input.createdAt,
  };
}

/**
 * Validate, deduplicate, rate-limit and route one watch command. The router is
 * pure apart from the injected send/focus side effects, so it is unit tested
 * without a device.
 */
export function createCommandRouter(deps: CommandDeps) {
  const now = deps.now ?? Date.now;
  const rate = new Map<string, { window: number; count: number }>();
  const calls = new Map<string, { expires: number; promise: Promise<string> }>();
  const inFlight = new Map<string, number>();

  const response = (commandId: string, ok: true, extra: Partial<Extract<WatchCommandResponse, { ok: true }>> = {}): WatchCommandResponse =>
    ({ schema: WATCH_SCHEMA, bridgeId: deps.bridgeId(), id: commandId, ok, ...extra });
  const rejected = (commandId: string, reason: WatchRejectReason): WatchCommandResponse =>
    ({ schema: WATCH_SCHEMA, bridgeId: deps.bridgeId(), id: commandId, ok: false, reason });

  /** Fit a thread into its wire budget, dropping the oldest messages first. */
  const threadBody = (commandId: string, value: WatchThread): string => {
    let messages = value.messages;
    for (;;) {
      const body = response(commandId, true, { thread: { ...value, messages } });
      if (bytes(JSON.stringify(body)).length <= WATCH_MAX_THREAD_BYTES) return JSON.stringify(body);
      if (!messages.length) return JSON.stringify(rejected(commandId, 'too-long'));
      messages = messages.slice(1);
    }
  };

  /** Fit a snapshot response into its wire budget, dropping the least recent entries. */
  const snapshotBody = (commandId: string, value: WatchSnapshot): string => {
    let conversations = value.conversations;
    for (;;) {
      const body = response(commandId, true, { snapshot: { ...value, conversations } });
      if (bytes(JSON.stringify(body)).length <= WATCH_MAX_SNAPSHOT_BYTES) return JSON.stringify(body);
      if (!conversations.length) return JSON.stringify(rejected(commandId, 'too-long'));
      conversations = conversations.slice(0, -1);
    }
  };

  const allowed = (nodeId: string): boolean => {
    const at = now(), state = rate.get(nodeId);
    if (!state || at - state.window >= 60_000) { rate.set(nodeId, { window: at, count: 1 }); return true; }
    if (state.count >= WATCH_MAX_COMMANDS_PER_MINUTE) return false;
    ++state.count; return true;
  };

  async function route(nodeId: string, raw: string): Promise<string> {
    if (bytes(raw).length > WATCH_MAX_COMMAND_BYTES) return JSON.stringify(rejected('unknown', 'invalid'));
    const command = parse(raw);
    if (!command || command.bridgeId !== deps.bridgeId()) return JSON.stringify(rejected(command?.id ?? 'unknown', 'invalid'));
    if ((inFlight.get(nodeId) ?? 0) >= WATCH_MAX_COMMANDS_IN_FLIGHT) return JSON.stringify(rejected(command.id, 'busy'));
    if (!allowed(nodeId)) return JSON.stringify(rejected(command.id, 'rate-limited'));

    const conversation = command.conversation;
    const needsConversation = command.type === 'send' || command.type === 'thread.get' || command.type === 'focus' || command.type === 'blur';
    if (needsConversation && !conversation) return JSON.stringify(rejected(command.id, 'invalid'));
    // Public channels are mirrored read-only: reject at the phone router, not
    // only in the watch UI, so a hand-built command cannot reach the transport.
    if (command.type === 'send' && conversation!.kind === 'public')
      return JSON.stringify(rejected(command.id, 'unsupported'));

    if (command.type === 'refresh' || command.type === 'resync') return snapshotBody(command.id, deps.snapshot());
    if (command.type === 'focus' || command.type === 'blur') {
      const state = deps.resolve(conversation!);
      if (state === 'missing' || state === 'blocked') return JSON.stringify(rejected(command.id, state === 'blocked' ? 'blocked' : 'not-found'));
      if (command.type === 'focus') deps.focus(conversation!); else deps.blur(conversation!);
      return JSON.stringify(response(command.id, true));
    }

    const state = deps.resolve(conversation!);
    if (state === 'missing') return JSON.stringify(rejected(command.id, 'not-found'));
    if (state === 'blocked') return JSON.stringify(rejected(command.id, 'blocked'));

    if (command.type === 'thread.get') {
      const thread = deps.thread(conversation!);
      if (!thread) return JSON.stringify(rejected(command.id, 'not-found'));
      return threadBody(command.id, thread);
    }

    const text = sanitizeReply(command.text ?? '');
    if (!text) return JSON.stringify(rejected(command.id, 'empty'));
    if (bytes(text).length > WATCH_MAX_REPLY_BYTES) return JSON.stringify(rejected(command.id, 'too-long'));
    if (CASHU.test(text) || GROUP_COMMAND.test(text)) return JSON.stringify(rejected(command.id, 'unsupported'));
    if (state !== 'ready') return JSON.stringify(rejected(command.id, 'route-unavailable'));

    try { await deps.send(conversation!, text); }
    catch (error) { return JSON.stringify(rejected(command.id, reasonFor(error))); }
    return JSON.stringify(response(command.id, true));
  }

  return {
    async handle(nodeId: string, raw: string): Promise<string> {
      const command = parse(raw);
      const id = command?.id;
      if (id) {
        const existing = calls.get(id);
        if (existing && existing.expires > now()) return existing.promise;
        if (existing) calls.delete(id);
      }
      const work = route(nodeId, raw);
      if (id) calls.set(id, { expires: now() + WATCH_DEDUPE_MS, promise: work });
      inFlight.set(nodeId, (inFlight.get(nodeId) ?? 0) + 1);
      try { return await work; }
      finally {
        const count = (inFlight.get(nodeId) ?? 1) - 1;
        if (count <= 0) inFlight.delete(nodeId); else inFlight.set(nodeId, count);
      }
    },
  };
}
