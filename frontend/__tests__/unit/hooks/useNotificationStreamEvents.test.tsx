/**
 * useNotificationStream: SSE connection, resume id, event handling for
 * messages, receipts, reactions, deletes, notifications, resync, backoff.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useNotificationStream, isNotificationStreamConnected, updateMessageReactionInCaches, __resetNotificationStreamForTests } from '@/hooks/useNotificationStream';
import { useAuthStore } from '@/store/auth.store';
import { queryKeys } from '@/lib/queryKeys';

const store = vi.hoisted(() => ({
  upsert: vi.fn(async () => undefined), del: vi.fn(async () => undefined), read: vi.fn(async () => undefined), remove: vi.fn(async () => undefined),
}));
vi.mock('@/lib/offlineMessagesStore', () => ({
  upsertCachedMessage: store.upsert, markCachedMessageDeleted: store.del, markCachedMessagesRead: store.read, removeCachedConversation: store.remove,
}));
const net = vi.hoisted(() => ({ listener: null as null | ((e: { type: string }) => void) }));
vi.mock('@/lib/networkLifecycle', () => ({
  subscribeNetworkLifecycle: (l: (e: { type: string }) => void) => { net.listener = l; return () => { net.listener = null; }; },
}));

type Controller = { push: (text: string) => void; close: () => void };
const realSetTimeout = setTimeout;
let controllers: Controller[] = [];
const sse = (status = 200) => {
  const enc = new TextEncoder();
  let ctrl!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(c) { ctrl = c; } });
  controllers.push({ push: (t) => ctrl.enqueue(enc.encode(t)), close: () => ctrl.close() });
  return status === 200 ? new Response(body, { status: 200 }) : new Response(null, { status });
};
const frame = (payload: unknown, opts: { event?: string; id?: string } = {}) =>
  `${opts.id ? `id: ${opts.id}\n` : ''}event: ${opts.event ?? 'message'}\ndata: ${JSON.stringify(payload)}\n\n`;

let qc: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
const msg = (over: Record<string, unknown> = {}) => ({
  id: 'm2', conversationId: 'c1', senderId: 'other', body: 'hi', createdAt: '2026-12-07T10:00:00.000Z', readAt: null, deletedAt: null, ...over,
});
const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  controllers = [];
  sessionStorage.clear();
  // RESILIENCE-SSE-01: the stream is a leased module-level session now, so it
  // must be reset between tests or one test's live session (and its linger
  // window) would leak into the next test's QueryClient.
  __resetNotificationStreamForTests();
  qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  useAuthStore.setState({ isAuthenticated: true, accessToken: 'tok', user: { id: 'me', role: 'USER' } } as never);
  fetchMock.mockImplementation(() => Promise.resolve(sse()));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { __resetNotificationStreamForTests(); vi.useRealTimers(); });

const connect = async (onEvent?: (e: unknown) => void) => {
  const hook = renderHook(() => useNotificationStream({ onEvent }), { wrapper });
  await waitFor(() => expect(hook.result.current.connected).toBe(true));
  return hook;
};
const push = async (text: string) => { await act(async () => { controllers[controllers.length - 1].push(text); await new Promise((r) => realSetTimeout(r, 5)); }); };

describe('useNotificationStream connection', () => {
  it('connects with the bearer token and marks the stream connected', async () => {
    await connect();
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toMatch(/\/notifications\/stream$/);
    expect(init.headers.Authorization).toBe('Bearer tok');
    expect(init.headers.Accept).toBe('text/event-stream');
    expect(isNotificationStreamConnected()).toBe(true);
  });

  it('does not connect when signed out', () => {
    useAuthStore.setState({ isAuthenticated: false, accessToken: null } as never);
    const hook = renderHook(() => useNotificationStream(), { wrapper });
    expect(hook.result.current.connected).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('lingers briefly on unmount, then disconnects', async () => {
    // RESILIENCE-SSE-01: the connection survives a short linger window so a
    // navigation remount can adopt it; after the window it really closes.
    const hook = await connect();
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    hook.unmount();
    expect(isNotificationStreamConnected()).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(8_500); });
    expect(isNotificationStreamConnected()).toBe(false);
  });

  it('adopts the live connection on a fast remount instead of reconnecting', async () => {
    // RESILIENCE-SSE-01: this was the audit's duplicate-stream bug — a
    // remount used to open a second /notifications/stream connection.
    const first = await connect();
    first.unmount();
    const second = renderHook(() => useNotificationStream(), { wrapper });
    await waitFor(() => expect(second.result.current.connected).toBe(true));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    second.unmount();
  });

  it('runs a single shared connection for two concurrent consumers', async () => {
    const events: unknown[] = [];
    const first = renderHook(() => useNotificationStream({ onEvent: (e) => events.push(e) }), { wrapper });
    const second = renderHook(() => useNotificationStream(), { wrapper });
    await waitFor(() => expect(first.result.current.connected).toBe(true));
    expect(second.result.current.connected).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await push(frame({ type: 'notification', action: 'created', notificationType: 'X' }, { event: 'notification' }));
    expect(events).toHaveLength(1);
    first.unmount();
    // One consumer left: the shared connection stays up.
    expect(isNotificationStreamConnected()).toBe(true);
    second.unmount();
  });

  it('does not overlap a pending handshake on resume and aborts it on logout', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementationOnce(() => new Promise(() => undefined));
    const hook = renderHook(() => useNotificationStream(), { wrapper });
    const signal = fetchMock.mock.calls[0][1].signal as AbortSignal;
    await act(async () => {
      net.listener?.({ type: 'resume' });
      net.listener?.({ type: 'online' });
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    act(() => useAuthStore.setState({ isAuthenticated: false, accessToken: null, user: null }));
    expect(signal.aborted).toBe(true);
    expect(hook.result.current.connected).toBe(false);
  });

  it('sends Last-Event-ID from session storage on first connect', async () => {
    sessionStorage.setItem('marketplat:sse:last-event-id', 'evt-9');
    await connect();
    expect(fetchMock.mock.calls[0][1].headers['Last-Event-ID']).toBe('evt-9');
  });

  it('stays disconnected and schedules a retry on an HTTP error', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementationOnce(() => Promise.resolve(sse(503)));
    const hook = renderHook(() => useNotificationStream(), { wrapper });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(hook.result.current.connected).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('retries after a clean close with backoff', async () => {
    vi.useFakeTimers();
    const hook = renderHook(() => useNotificationStream(), { wrapper });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(hook.result.current.connected).toBe(true);
    await act(async () => { controllers[0].close(); await vi.advanceTimersByTimeAsync(0); });
    expect(hook.result.current.connected).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reconnects when the network comes back online', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementationOnce(() => Promise.reject(new Error('offline')));
    renderHook(() => useNotificationStream(), { wrapper });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => { net.listener?.({ type: 'online' }); await vi.advanceTimersByTimeAsync(5); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('times out a silent stream after the heartbeat window', async () => {
    vi.useFakeTimers();
    const hook = renderHook(() => useNotificationStream(), { wrapper });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(hook.result.current.connected).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(46_000); });
    expect(hook.result.current.connected).toBe(false);
  });
});

describe('useNotificationStream message events', () => {
  const seedMessages = (items: unknown[]) => qc.setQueryData(queryKeys.conversations.messages('c1'), { items, meta: { total: items.length } });
  const seedList = (items: unknown[]) => qc.setQueryData(queryKeys.conversations.mine({ page: 1 } as never), { items, meta: {} });
  const convo = (over: Record<string, unknown> = {}) => ({ id: 'c1', unreadCount: 0, updatedAt: '2026-12-07T09:00:00.000Z', lastMessage: msg({ id: 'm1', createdAt: '2026-12-07T09:00:00.000Z' }), ...over });

  it('appends a new message to the newest page, counts it and stores it offline', async () => {
    seedMessages([msg({ id: 'm1', createdAt: '2026-12-07T09:00:00.000Z' })]);
    const onEvent = vi.fn();
    await connect(onEvent);
    await push(frame({ type: 'message:new', conversationId: 'c1', message: msg() }, { id: 'e1' }));
    const data = qc.getQueryData(queryKeys.conversations.messages('c1')) as { items: { id: string }[]; meta: { total: number } };
    expect(data.items.map((m) => m.id)).toEqual(['m1', 'm2']);
    expect(data.meta.total).toBe(2);
    expect(store.upsert).toHaveBeenCalledWith('c1', expect.objectContaining({ id: 'm2' }), 'me');
    expect(onEvent).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem('marketplat:sse:last-event-id')).toBe('e1');
  });

  it('replaces a matching optimistic row instead of duplicating it', async () => {
    seedMessages([msg({ id: 'optimistic-1', senderId: 'other', body: 'hi' })]);
    await connect();
    await push(frame({ type: 'message:new', conversationId: 'c1', message: msg() }));
    const data = qc.getQueryData(queryKeys.conversations.messages('c1')) as { items: { id: string }[]; meta: { total: number } };
    expect(data.items.map((m) => m.id)).toEqual(['m2']);
    expect(data.meta.total).toBe(1);
  });

  it('ignores a duplicate message id', async () => {
    seedMessages([msg()]);
    await connect();
    await push(frame({ type: 'message:new', conversationId: 'c1', message: msg() }));
    expect((qc.getQueryData(queryKeys.conversations.messages('c1')) as { items: unknown[] }).items).toHaveLength(1);
  });

  it('does not touch older cursor pages', async () => {
    qc.setQueryData(queryKeys.conversations.messages('c1', { before: 'x' } as never), { items: [msg({ id: 'old' })] });
    await connect();
    await push(frame({ type: 'message:new', conversationId: 'c1', message: msg() }));
    expect((qc.getQueryData(queryKeys.conversations.messages('c1', { before: 'x' } as never)) as { items: unknown[] }).items).toHaveLength(1);
  });

  it('updates the inbox row preview and unread counts for an inbound message', async () => {
    seedList([convo(), convo({ id: 'c0', updatedAt: '2026-12-07T08:00:00.000Z' })]);
    qc.setQueryData(queryKeys.conversations.unreadCount(), 3);
    await connect();
    await push(frame({ type: 'message:new', conversationId: 'c1', message: msg() }));
    const list = qc.getQueryData(queryKeys.conversations.mine({ page: 1 } as never)) as { items: { id: string; unreadCount: number; lastMessage: { id: string } }[] };
    expect(list.items[0]).toMatchObject({ id: 'c1', unreadCount: 1, lastMessage: { id: 'm2' } });
    expect(qc.getQueryData(queryKeys.conversations.unreadCount())).toBe(4);
  });

  it('does not count my own message as unread', async () => {
    seedList([convo()]);
    qc.setQueryData(queryKeys.conversations.unreadCount(), 3);
    await connect();
    await push(frame({ type: 'message:new', conversationId: 'c1', message: msg({ senderId: 'me' }) }));
    const list = qc.getQueryData(queryKeys.conversations.mine({ page: 1 } as never)) as { items: { unreadCount: number }[] };
    expect(list.items[0].unreadCount).toBe(0);
    expect(qc.getQueryData(queryKeys.conversations.unreadCount())).toBe(3);
  });

  it('refetches the inbox when the conversation is not in a cached first page', async () => {
    seedList([convo({ id: 'other-c' })]);
    const spy = vi.spyOn(qc, 'invalidateQueries');
    await connect();
    await push(frame({ type: 'message:new', conversationId: 'c1', message: msg() }));
    expect(spy).toHaveBeenCalledWith({ queryKey: queryKeys.conversations.mineRoot() });
  });

  it('marks a message deleted and invalidates inbox and unread count', async () => {
    seedMessages([msg({ body: 'secret', imageUrl: 'x.png' })]);
    const spy = vi.spyOn(qc, 'invalidateQueries');
    await connect();
    await push(frame({ type: 'message:deleted', conversationId: 'c1', messageId: 'm2', deletedAt: '2026-12-07T11:00:00.000Z' }));
    const item = (qc.getQueryData(queryKeys.conversations.messages('c1')) as { items: Record<string, unknown>[] }).items[0];
    expect(item).toMatchObject({ body: '', imageUrl: null, deletedAt: '2026-12-07T11:00:00.000Z' });
    expect(store.del).toHaveBeenCalledWith('c1', 'm2', '2026-12-07T11:00:00.000Z', 'me');
    expect(spy).toHaveBeenCalledWith({ queryKey: queryKeys.conversations.unreadCount() });
  });

  it('blanks the quoted reply of a deleted message', async () => {
    seedMessages([msg({ id: 'm3', replyToMessageId: 'm2', replyToMessage: { body: 'secret' } })]);
    await connect();
    await push(frame({ type: 'message:deleted', conversationId: 'c1', messageId: 'm2', deletedAt: 'd' }));
    const item = (qc.getQueryData(queryKeys.conversations.messages('c1')) as { items: { replyToMessage: { body: string } }[] }).items[0];
    expect(item.replyToMessage.body).toBe('');
  });

  it('applies a read receipt and zeroes my unread badge', async () => {
    seedMessages([msg({ senderId: 'other' })]);
    seedList([convo({ unreadCount: 2 })]);
    qc.setQueryData(queryKeys.conversations.unreadCount(), 5);
    await connect();
    await push(frame({ type: 'message:read', conversationId: 'c1', messageIds: ['m2'], readAt: '2026-12-07T12:00:00.000Z', readerId: 'me' }));
    expect((qc.getQueryData(queryKeys.conversations.messages('c1')) as { items: { readAt: string }[] }).items[0].readAt).toBe('2026-12-07T12:00:00.000Z');
    expect((qc.getQueryData(queryKeys.conversations.mine({ page: 1 } as never)) as { items: { unreadCount: number }[] }).items[0].unreadCount).toBe(0);
    expect(qc.getQueryData(queryKeys.conversations.unreadCount())).toBe(4);
    expect(store.read).toHaveBeenCalled();
  });

  it('a read by the other party does not change my unread count', async () => {
    seedList([convo({ unreadCount: 2, lastMessage: msg({ id: 'm9', senderId: 'me' }) })]);
    qc.setQueryData(queryKeys.conversations.unreadCount(), 5);
    await connect();
    await push(frame({ type: 'message:read', conversationId: 'c1', messageIds: ['m9'], readAt: 'r', readerId: 'other' }));
    const list = qc.getQueryData(queryKeys.conversations.mine({ page: 1 } as never)) as { items: { unreadCount: number; lastMessage: { readAt: string } }[] };
    expect(list.items[0].unreadCount).toBe(2);
    expect(list.items[0].lastMessage.readAt).toBe('r');
    expect(qc.getQueryData(queryKeys.conversations.unreadCount())).toBe(5);
  });

  it('applies reactions', async () => {
    seedMessages([msg()]);
    await connect();
    await push(frame({ type: 'message:reaction', conversationId: 'c1', messageId: 'm2', emoji: '👍', count: 2, reactedByMe: true }));
    expect((qc.getQueryData(queryKeys.conversations.messages('c1')) as { items: { reactions: unknown[] }[] }).items[0].reactions).toEqual([{ emoji: '👍', count: 2, reactedByMe: true }]);
  });

  it('removes the offline copy when a conversation is deleted', async () => {
    await connect();
    await push(frame({ type: 'conversation:updated', conversationId: 'c1', action: 'deleted' }));
    expect(store.remove).toHaveBeenCalledWith('c1', 'me');
  });
});

describe('useNotificationStream notifications and control events', () => {
  it('debounces notification refreshes into one invalidation, including order lists', async () => {
    const spy = vi.spyOn(qc, 'invalidateQueries');
    await connect();
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const note = (t: string) => frame({ type: 'notification', action: 'created', notificationType: t }, { event: 'notification' });
    await push(note('MARKETPLACE_ORDER_NEW') + note('MARKETPLACE_ORDER_UPDATE'));
    expect(spy).not.toHaveBeenCalledWith({ queryKey: queryKeys.notifications.mineRoot() });
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    const mineCalls = spy.mock.calls.filter((c) => JSON.stringify(c[0]) === JSON.stringify({ queryKey: queryKeys.notifications.mineRoot() }));
    expect(mineCalls).toHaveLength(1);
    expect(spy).toHaveBeenCalledWith({ queryKey: queryKeys.marketplaceOrders.root() });
  });

  it('refreshes service requests and appointments for service notifications', async () => {
    const spy = vi.spyOn(qc, 'invalidateQueries');
    await connect();
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    await push(frame({ type: 'notification', action: 'created', notificationType: 'SERVICE_REQUEST_NEW' }, { event: 'notification' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(spy).toHaveBeenCalledWith({ queryKey: queryKeys.serviceRequests.all() });
    expect(spy).toHaveBeenCalledWith({ queryKey: queryKeys.appointments.all() });
  });

  it('refreshes the admin queue immediately for a new moderation report', async () => {
    const spy = vi.spyOn(qc, 'invalidateQueries');
    await connect();
    await push(frame({ type: 'notification', action: 'created', notificationType: 'MODERATION_REPORT_RECEIVED' }, { event: 'notification' }));
    expect(spy).toHaveBeenCalledWith({ queryKey: queryKeys.admin.reportsRoot() });
    expect(spy).toHaveBeenCalledWith({ queryKey: queryKeys.admin.stats() });
  });

  it('on resync clears the resume id and refetches everything', async () => {
    sessionStorage.setItem('marketplat:sse:last-event-id', 'old');
    const spy = vi.spyOn(qc, 'invalidateQueries');
    await connect();
    await push('event: resync\ndata: {}\n\n');
    expect(sessionStorage.getItem('marketplat:sse:last-event-id')).toBeNull();
    expect(spy).toHaveBeenCalledWith({ queryKey: queryKeys.conversations.all() });
    expect(spy).toHaveBeenCalledWith({ queryKey: queryKeys.requests.all() });
  });

  it('ignores unknown events, frames without data and malformed JSON', async () => {
    const onEvent = vi.fn();
    await connect(onEvent);
    await push('event: ping\ndata: x\n\n');
    await push('event: message\n\n');
    await push('event: message\ndata: {not json\n\n');
    expect(onEvent).not.toHaveBeenCalled();
  });

  it('drops events once a different account is signed in', async () => {
    const onEvent = vi.fn();
    await connect(onEvent);
    useAuthStore.setState({ user: { id: 'someone-else', role: 'USER' } } as never);
    await push(frame({ type: 'notification', action: 'created', notificationType: 'X' }, { event: 'notification' }));
    expect(onEvent).not.toHaveBeenCalled();
  });
});

describe('updateMessageReactionInCaches', () => {
  it('replaces, adds and removes a reaction by count', () => {
    qc.setQueryData(queryKeys.conversations.messages('c1'), { items: [msg({ reactions: [{ emoji: 'a', count: 1, reactedByMe: false }] })] });
    const read = () => (qc.getQueryData(queryKeys.conversations.messages('c1')) as { items: { reactions: { emoji: string; count: number }[] }[] }).items[0].reactions;
    updateMessageReactionInCaches(qc, 'c1', 'm2', 'a', 3, true);
    expect(read()).toEqual([{ emoji: 'a', count: 3, reactedByMe: true }]);
    updateMessageReactionInCaches(qc, 'c1', 'm2', 'b', 1, false);
    expect(read()).toHaveLength(2);
    updateMessageReactionInCaches(qc, 'c1', 'm2', 'a', 0, false);
    expect(read()).toEqual([{ emoji: 'b', count: 1, reactedByMe: false }]);
  });

  it('leaves other messages alone', () => {
    qc.setQueryData(queryKeys.conversations.messages('c1'), { items: [msg({ id: 'x' })] });
    updateMessageReactionInCaches(qc, 'c1', 'nope', 'a', 1, false);
    expect((qc.getQueryData(queryKeys.conversations.messages('c1')) as { items: { reactions?: unknown }[] }).items[0].reactions).toBeUndefined();
  });
});
