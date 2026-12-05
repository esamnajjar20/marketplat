import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  execAsync: vi.fn(async () => undefined),
  getAllAsync: vi.fn(async () => [] as Array<{ message_id: string; value_json: string; created_at: number }>),
  runAsync: vi.fn(async (..._args: unknown[]) => undefined),
  getFirstAsync: vi.fn(async (..._args: unknown[]) => null),
  withExclusiveTransactionAsync: vi.fn(async (fn: (txn: { runAsync: typeof db.runAsync; getFirstAsync: typeof db.getFirstAsync }) => Promise<void>) => fn({ runAsync: db.runAsync, getFirstAsync: db.getFirstAsync })),
}));
vi.mock('expo-sqlite', () => ({}));
vi.mock('@/storage/encrypted-database', () => ({ openEncryptedDatabaseAsync: vi.fn(async () => db) }));

import { markCachedChatMessageDeleted, persistCachedChatMessages, saveCachedChatMessages } from '../chat-message-cache';

const message = { id: 'm1', conversationId: 'c1', senderId: 'u1', createdAt: '2026-01-01T00:00:00.000Z' } as never;

beforeEach(() => {
  db.runAsync.mockClear();
  db.getAllAsync.mockReset();
  db.getAllAsync.mockResolvedValue([]);
  db.withExclusiveTransactionAsync.mockClear();
});

describe('chat message cache write contract', () => {
  it('reports saved on success', async () => {
    expect(await persistCachedChatMessages('u1', 'c1', [message])).toBe('saved');
    expect(db.runAsync).toHaveBeenCalled();
  });

  it('reports skipped when nothing is storable (no DB write)', async () => {
    expect(await persistCachedChatMessages('u1', 'c1', [{ id: '' } as never])).toBe('skipped');
    expect(await persistCachedChatMessages('', 'c1', [message])).toBe('skipped');
    expect(db.withExclusiveTransactionAsync).not.toHaveBeenCalled();
  });

  it('reports failed (not a silent success) when the SQLite write throws', async () => {
    db.withExclusiveTransactionAsync.mockRejectedValueOnce(new Error('database is locked'));
    expect(await persistCachedChatMessages('u1', 'c1', [message])).toBe('failed');
  });

  it('best-effort saveCachedChatMessages still never throws, even when the write fails', async () => {
    db.withExclusiveTransactionAsync.mockRejectedValueOnce(new Error('database is locked'));
    await expect(saveCachedChatMessages('u1', 'c1', [message])).resolves.toBeUndefined();
  });

  it('redacts cached reply previews when their quoted source is deleted', async () => {
    const deletedAt = '2026-12-02T18:00:00.000Z';
    const source = { id: 'source-1', senderId: 'u1', createdAt: '2026-12-01T00:00:00.000Z' };
    const reply = {
      id: 'reply-1',
      senderId: 'u1',
      createdAt: '2026-12-02T00:00:00.000Z',
      replyToMessageId: 'source-1',
      replyToMessage: {
        id: 'source-1', senderId: 'u2', body: 'private quoted content', deletedAt: null,
        createdAt: '2026-12-01T00:00:00.000Z',
      },
    };
    db.getAllAsync.mockResolvedValueOnce([
      { message_id: 'source-1', value_json: JSON.stringify(source), created_at: 1 },
      { message_id: 'reply-1', value_json: JSON.stringify(reply), created_at: 2 },
    ]);

    await markCachedChatMessageDeleted('u1', 'c1', 'source-1', deletedAt);

    expect(db.runAsync).toHaveBeenCalledTimes(2);
    const persistedReply = JSON.parse(String(db.runAsync.mock.calls[1][1]));
    expect(persistedReply.replyToMessage.body).toBe('');
    expect(persistedReply.replyToMessage.deletedAt).toBe(deletedAt);
  });
});
