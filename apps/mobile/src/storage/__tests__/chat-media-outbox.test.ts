import { beforeEach, describe, expect, it, vi } from 'vitest';

const mock = vi.hoisted(async () => {
  const { createSqliteMock } = await import('./helpers/sqlite-mock');
  return createSqliteMock();
});
const fileMocks = vi.hoisted(() => ({
  getInfoAsync: vi.fn(async () => ({ exists: true, isDirectory: false, size: 128, modificationTime: Date.now() / 1000 })),
  makeDirectoryAsync: vi.fn(async () => undefined),
  copyAsync: vi.fn(async () => undefined),
  deleteAsync: vi.fn(async () => undefined),
  readDirectoryAsync: vi.fn(async () => []),
}));

vi.mock('expo-sqlite', async () => await mock);
vi.mock('expo-file-system/legacy', () => ({
  documentDirectory: 'file:///documents/',
  ...fileMocks,
}));
vi.mock('@/storage/encrypted-database', async () => ({
  openEncryptedDatabaseAsync: async () => (await mock).openDatabaseAsync('marketplat-public-cache.db'),
}));

import { enqueueChatMedia, listChatMediaOutbox } from '@/storage/chat-media-outbox';

const baseInput = {
  ownerId: 'user-1',
  conversationId: 'conv-1',
  kind: 'image' as const,
  uri: 'file:///source/image.jpg',
  fileName: 'image.jpg',
  mimeType: 'image/jpeg',
};

beforeEach(async () => {
  (await mock)._clearAll();
  vi.clearAllMocks();
  fileMocks.getInfoAsync.mockResolvedValue({ exists: true, isDirectory: false, size: 128, modificationTime: Date.now() / 1000 });
});

describe('chat-media-outbox reply target', () => {
  it('persists the quoted message id for offline media', async () => {
    const queued = await enqueueChatMedia({ ...baseInput, replyToMessageId: 'message-parent', operationId: 'chat-image:1:abc' });
    const items = await listChatMediaOutbox('user-1');
    expect(queued.replyToMessageId).toBe('message-parent');
    expect(items[0]?.replyToMessageId).toBe('message-parent');
  });

  it('uses null for attachments that are not replies', async () => {
    const queued = await enqueueChatMedia({ ...baseInput, operationId: 'chat-image:2:def' });
    expect(queued.replyToMessageId).toBeNull();
  });

  it('rejects invalid overlong reply ids before copying media', async () => {
    await expect(enqueueChatMedia({ ...baseInput, replyToMessageId: 'x'.repeat(129), operationId: 'chat-image:3:ghi' })).rejects.toThrow(/غير صالح/);
    expect(fileMocks.copyAsync).not.toHaveBeenCalled();
  });
});
