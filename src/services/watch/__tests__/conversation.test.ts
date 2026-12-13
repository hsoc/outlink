/** @jest-environment node */
import { conversationId, conversationScope, parseConversation, replyable } from '../conversation';

describe('watch conversation descriptors', () => {
  it('derives stable ids and scopes from the scope tuple', () => {
    expect(conversationId({ kind: 'public', transport: 'mesh' })).toBe('mesh:public');
    expect(conversationId({ kind: 'dm', transport: 'mesh', peer: 'a'.repeat(16) })).toBe(`mesh:dm:${'a'.repeat(16)}`);
    expect(conversationId({ kind: 'group', transport: 'mesh', group: 'g' })).toBe('mesh:group:g');
    expect(conversationId({ kind: 'public', transport: 'geo', area: 'u4p' })).toBe('geo:u4p:public');
    expect(conversationScope({ kind: 'dm', transport: 'geo', area: 'u4p', peer: 'b' })).toBe(JSON.stringify(['geo', 'u4p', 'b']));
  });

  it('only reply-enables private conversations', () => {
    expect(replyable({ kind: 'public', transport: 'mesh' })).toBe(false);
    expect(replyable({ kind: 'dm', transport: 'mesh', peer: 'a'.repeat(16) })).toBe(true);
    expect(replyable({ kind: 'group', transport: 'mesh', group: 'g' })).toBe(true);
  });

  it('rejects malformed descriptors from the watch', () => {
    expect(parseConversation({ kind: 'dm', transport: 'mesh', peer: 'nope' })).toBeUndefined();
    expect(parseConversation({ kind: 'dm', transport: 'geo', area: 'u4p', peer: 'a'.repeat(64) })).toEqual({ kind: 'dm', transport: 'geo', area: 'u4p', peer: 'a'.repeat(64) });
    expect(parseConversation({ kind: 'group', transport: 'geo', group: 'g' })).toBeUndefined();
    expect(parseConversation({ kind: 'public', transport: 'mesh' })).toEqual({ kind: 'public', transport: 'mesh' });
  });
});
