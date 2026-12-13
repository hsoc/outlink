import type { WatchConversation } from './types';

/** Conversation keys are derived from the scope tuple, never persisted separately. */
export function conversationId(conversation: WatchConversation): string {
  switch (conversation.kind) {
    case 'public':
      return conversation.transport === 'mesh' ? 'mesh:public' : `geo:${conversation.area}:public`;
    case 'dm':
      return conversation.transport === 'mesh' ? `mesh:dm:${conversation.peer}` : `geo:${conversation.area}:dm:${conversation.peer}`;
    case 'group':
      return `mesh:group:${conversation.group}`;
  }
}

/** Map to the activity/notification scope already used by the phone services. */
export function conversationScope(conversation: WatchConversation): string {
  switch (conversation.kind) {
    case 'public':
      return JSON.stringify([conversation.transport, conversation.transport === 'geo' ? conversation.area : '', 'public']);
    case 'dm':
      return JSON.stringify([conversation.transport, conversation.transport === 'geo' ? conversation.area : '', conversation.peer]);
    case 'group':
      return JSON.stringify(['mesh', 'group', conversation.group]);
  }
}

export function replyable(conversation: WatchConversation): boolean {
  return conversation.kind !== 'public';
}

export function sameConversation(left: WatchConversation, right: WatchConversation): boolean {
  return conversationId(left) === conversationId(right);
}

const hex = (value: unknown, size: number) => typeof value === 'string' && new RegExp(`^[0-9a-f]{${size}}$`, 'i').test(value);
const area = (value: unknown) => typeof value === 'string' && /^[0-9a-z]{1,13}$/i.test(value);

/** Parse untrusted watch input into a descriptor the phone can resolve. */
export function parseConversation(value: unknown): WatchConversation | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const input = value as Record<string, unknown>;
  if (input.transport === 'mesh') {
    if (input.kind === 'public') return { kind: 'public', transport: 'mesh' };
    if (input.kind === 'dm' && hex(input.peer, 16)) return { kind: 'dm', transport: 'mesh', peer: String(input.peer).toLowerCase() };
    // Group ids are fingerprints or creator-qualified ids; bound them but do not reinterpret them.
    if (input.kind === 'group' && typeof input.group === 'string' && /^[0-9a-f:]{16,140}$/i.test(input.group))
      return { kind: 'group', transport: 'mesh', group: String(input.group).toLowerCase() };
    return undefined;
  }
  if (input.transport === 'geo' && area(input.area)) {
    const normalized = String(input.area).toLowerCase();
    if (input.kind === 'public') return { kind: 'public', transport: 'geo', area: normalized };
    if (input.kind === 'dm' && hex(input.peer, 64)) return { kind: 'dm', transport: 'geo', area: normalized, peer: String(input.peer).toLowerCase() };
  }
  return undefined;
}
