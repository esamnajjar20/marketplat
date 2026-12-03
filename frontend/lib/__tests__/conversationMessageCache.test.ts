import { describe, expect, it } from 'vitest';
import { queryKeys } from '@/lib/queryKeys';
import { isNewestConversationMessagesQueryKey } from '@/lib/conversationMessageCache';

describe('isNewestConversationMessagesQueryKey', () => {
  it('accepts the live newest cursor page', () => {
    expect(isNewestConversationMessagesQueryKey(queryKeys.conversations.messages('c1', { limit: 30, cursor: true }))).toBe(true);
  });

  it('rejects every historical cursor page', () => {
    expect(isNewestConversationMessagesQueryKey(queryKeys.conversations.messages('c1', { before: 'opaque-cursor', limit: 30 }))).toBe(false);
  });

  it('accepts the default newest page without params', () => {
    expect(isNewestConversationMessagesQueryKey(queryKeys.conversations.messages('c1'))).toBe(true);
  });
});
