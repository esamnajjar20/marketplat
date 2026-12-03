import type { ApiEnvelope as SharedApiEnvelope } from '@/api/contracts';
import { buildFilterParams } from '../../../../../shared/filters';
import type { NotificationCategory } from '@marketplat/contracts';
import { apiRequest } from '@/api/client';
import { secureRandomToken } from '@/lib/operation-id';
import {
  chatMessageEnvelopeResponseSchema,
  chatMessageListEnvelopeResponseSchema,
  conversationCreatedEnvelopeResponseSchema,
  conversationEnvelopeResponseSchema,
  conversationListEnvelopeResponseSchema,
  notificationListEnvelopeResponseSchema,
  unreadCountEnvelopeResponseSchema,
} from '@/api/response-schemas';
import type { ZodType } from 'zod';

export type ApiEnvelope<T> = SharedApiEnvelope<T>;
export type ChatUser = { id: string; name?: string | null; avatarUrl?: string | null };
export type ChatMessage = { id: string; conversationId?: string; senderId: string; body?: string | null; imageUrl?: string | null; audioUrl?: string | null; fileUrl?: string | null; fileName?: string | null; fileMimeType?: string | null; fileSize?: number | null; createdAt: string; deletedAt?: string | null; isPinned?: boolean; isStarredByMe?: boolean; readAt?: string | null; replyToMessageId?: string | null; replyToMessage?: { id: string; senderId: string; body: string; deletedAt?: string | null; createdAt: string } | null; reactions?: Array<{ emoji: string; count: number; reactedByMe: boolean }>; outboxAttempts?: number; outboxStatus?: string; outboxLastError?: string | null };
export type ConversationItem = { id: string; buyerId: string; sellerId: string; buyer: ChatUser; seller: ChatUser; context?: { type: 'ad' | 'product' | 'service'; id: string; title: string; imageUrl?: string | null; url?: string } | null; ad?: { id: string; title: string; images?: string[] } | null; serviceRequest?: { id: string; details?: string; listing?: { title?: string; images?: string[] } | null } | null; lastMessage?: ChatMessage | null; unreadCount?: number; updatedAt?: string; isBlockedByMe?: boolean; otherPartyPresence?: UserPresence; mySettings?: { pinnedAt?: string | null; archivedAt?: string | null; mutedUntil?: string | null } | null };
export type AppNotification = { id: string; type: string; title: string; body: string; data?: unknown; isRead?: boolean; readAt?: string | null; createdAt: string };
function requireData<T>(response: ApiEnvelope<T>, label: string): T { if (!response || response.success !== true || response.data === undefined) throw new Error(`استجابة ${label} من الخادم غير متوقعة.`); return response.data; }
export type ConversationPage = { items: ConversationItem[]; page: number; totalPages: number; hasMore: boolean };

export type UserPresence = { online: boolean; lastSeenAt: string | null };
export async function fetchUsersPresence(
  token: string,
  userIds: string[],
  signal?: AbortSignal,
): Promise<Record<string, UserPresence>> {
  const ids = Array.from(new Set(userIds.filter(Boolean))).slice(0, 50);
  if (ids.length === 0) return {};
  const query = new URLSearchParams({ ids: ids.join(',') });
  const response = await apiRequest<ApiEnvelope<Record<string, UserPresence>>>(`/api/v1/users/presence?${query.toString()}`, { token, signal });
  return requireData(response, 'حالة الاتصال');
}
export async function fetchConversationsPage(
  token: string,
  page = 1,
  filters: { archivedOnly?: boolean; includeArchived?: boolean; unreadOnly?: boolean; q?: string; source?: 'users' | 'stores' } = {},
): Promise<ConversationPage> {
  const safePage = Math.max(1, Math.floor(Number(page) || 1));
  const query = buildFilterParams({
    page: safePage,
    limit: 20,
    archivedOnly: filters.archivedOnly ? true : undefined,
    includeArchived: !filters.archivedOnly && filters.includeArchived ? true : undefined,
    unreadOnly: filters.unreadOnly ? true : undefined,
    source: filters.source,
    q: filters.q,
  }, { profile: 'conversations' });
  const response = await apiRequest<ApiEnvelope<ConversationItem[]>>(`/api/v1/conversations?${query.toString()}`, {
    token,
    responseSchema: conversationListEnvelopeResponseSchema as ZodType<ApiEnvelope<ConversationItem[]>>,
  });
  const items = requireData(response, 'المحادثات');
  if (!Array.isArray(items)) throw new Error('قائمة المحادثات غير صالحة.');
  const pagination = response.meta?.pagination;
  const currentPage = Math.max(1, Number(pagination?.page) || safePage);
  const totalPages = Math.max(currentPage, Number(pagination?.totalPages) || currentPage);
  return { items, page: currentPage, totalPages, hasMore: currentPage < totalPages };
}
export async function fetchConversations(token: string): Promise<ConversationItem[]> { return (await fetchConversationsPage(token, 1)).items; }
export type MessagePage = { items: ChatMessage[]; nextCursor: string | null };
export async function fetchMessagesPage(conversationId: string, token: string, before?: string | null): Promise<MessagePage> { const query = new URLSearchParams({ limit: '30', cursor: 'true' }); if (before) query.set('before', before); const response = await apiRequest<ApiEnvelope<ChatMessage[]>>(`/api/v1/conversations/${encodeURIComponent(conversationId)}/messages?${query.toString()}`, { token, responseSchema: chatMessageListEnvelopeResponseSchema as ZodType<ApiEnvelope<ChatMessage[]>> }); const items = requireData(response, 'الرسائل'); if (!Array.isArray(items)) throw new Error('قائمة الرسائل غير صالحة.'); return { items: [...items].sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()), nextCursor: response.meta?.pagination?.nextCursor ?? null }; }
export async function fetchMessages(conversationId: string, token: string): Promise<ChatMessage[]> { return (await fetchMessagesPage(conversationId, token)).items; }
export async function sendMessage(conversationId: string, body: string, token: string, csrfToken?: string | null, operationId?: string | null, signal?: AbortSignal, replyToMessageId?: string | null): Promise<ChatMessage> { const trimmed = body.trim(); if (!trimmed) throw new Error('لا يمكن إرسال رسالة فارغة.'); const headers = { ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}), ...(operationId ? { 'X-Offline-Op-Id': operationId } : {}) }; const response = await apiRequest<ApiEnvelope<ChatMessage>>(`/api/v1/conversations/${encodeURIComponent(conversationId)}/messages`, { method: 'POST', token, signal, headers: Object.keys(headers).length ? headers : undefined, body: JSON.stringify({ body: trimmed, ...(replyToMessageId ? { replyToMessageId } : {}) }), responseSchema: chatMessageEnvelopeResponseSchema as ZodType<ApiEnvelope<ChatMessage>> }); return requireData(response, 'إرسال الرسالة'); }
export async function startConversationFromAd(adId: string, token: string, csrfToken?: string | null): Promise<{ id: string }> { const response = await apiRequest<ApiEnvelope<{ id: string }>>('/api/v1/conversations', { method: 'POST', token, headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : undefined, body: JSON.stringify({ adId }), responseSchema: conversationCreatedEnvelopeResponseSchema as ZodType<ApiEnvelope<{ id: string }>> }); return requireData(response, 'بدء المحادثة'); }
export async function startConversationWithUser(userId: string, token: string, context?: { type: 'product' | 'service'; id: string }, csrfToken?: string | null): Promise<{ id: string }> { const response = await apiRequest<ApiEnvelope<{ id: string }>>('/api/v1/conversations', { method: 'POST', token, headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : undefined, body: JSON.stringify({ userId, ...(context ? { context } : {}) }), responseSchema: conversationCreatedEnvelopeResponseSchema as ZodType<ApiEnvelope<{ id: string }>> }); return requireData(response, 'بدء المحادثة'); }
export type NotificationPage = { items: AppNotification[]; page: number; totalPages: number; total: number };
export async function fetchNotificationsPage(token: string, page = 1, limit = 50, unreadOnly = false, signal?: AbortSignal, ownerId?: string | null, category?: 'all' | NotificationCategory): Promise<NotificationPage> {
  const safePage = Math.max(1, Math.floor(Number(page) || 1));
  const safeLimit = Math.max(1, Math.min(100, Math.floor(Number(limit) || 50)));
  const query = buildFilterParams({ page: safePage, limit: safeLimit, unreadOnly: unreadOnly ? true : undefined }, { profile: 'notifications' });
  if (category && category !== 'all') query.set('category', category);
  const response = await apiRequest<ApiEnvelope<AppNotification[]>>(`/api/v1/notifications?${query.toString()}`, { token, signal, cacheOwnerId: ownerId ?? undefined, responseSchema: notificationListEnvelopeResponseSchema as ZodType<ApiEnvelope<AppNotification[]>> });
  const items = requireData(response, 'الإشعارات');
  if (!Array.isArray(items)) throw new Error('قائمة الإشعارات غير صالحة.');
  const meta = response.meta?.pagination;
  return { items, page: meta?.page ?? safePage, totalPages: meta?.totalPages ?? (items.length >= safeLimit ? safePage + 1 : safePage), total: meta?.total ?? items.length };
}
export async function fetchNotifications(token: string, unreadOnly = false, ownerId?: string | null, category?: 'all' | NotificationCategory): Promise<AppNotification[]> {
  return (await fetchNotificationsPage(token, 1, 50, unreadOnly, undefined, ownerId, category)).items;
}
export async function fetchUnreadCounts(token: string): Promise<Partial<{ messages: number; notifications: number }>> { const [messagesR, notificationsR] = await Promise.allSettled([apiRequest<ApiEnvelope<{ count: number }>>('/api/v1/conversations/unread-count', { token, responseSchema: unreadCountEnvelopeResponseSchema as ZodType<ApiEnvelope<{ count: number }>> }), apiRequest<ApiEnvelope<{ count: number }>>('/api/v1/notifications/unread-count', { token, responseSchema: unreadCountEnvelopeResponseSchema as ZodType<ApiEnvelope<{ count: number }>> })]); const result: Partial<{ messages: number; notifications: number }> = {}; if (messagesR.status === 'fulfilled') { try { result.messages = Math.max(0, Number(requireData(messagesR.value, 'عدد الرسائل غير المقروءة').count) || 0); } catch { /* count unavailable */ } } if (notificationsR.status === 'fulfilled') { try { result.notifications = Math.max(0, Number(requireData(notificationsR.value, 'عدد الإشعارات غير المقروءة').count) || 0); } catch { /* count unavailable */ } } return result; }
export async function markNotificationRead(id: string, token: string, csrfToken?: string | null, ownerId?: string | null): Promise<void> { await apiRequest<ApiEnvelope<unknown>>(`/api/v1/notifications/${encodeURIComponent(id)}/read`, { method: 'PATCH', token, cacheOwnerId: ownerId ?? undefined, headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : undefined }); }
export async function markAllNotificationsRead(token: string, csrfToken?: string | null, ownerId?: string | null): Promise<void> { await apiRequest<ApiEnvelope<unknown>>('/api/v1/notifications/read-all', { method: 'PATCH', token, cacheOwnerId: ownerId ?? undefined, headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : undefined }); }
export async function fetchConversation(conversationId: string, token: string): Promise<ConversationItem> { const response = await apiRequest<ApiEnvelope<ConversationItem>>(`/api/v1/conversations/${encodeURIComponent(conversationId)}`, { token, responseSchema: conversationEnvelopeResponseSchema as ZodType<ApiEnvelope<ConversationItem>> }); return requireData(response, 'تفاصيل المحادثة'); }

export async function setConversationFlags(conversationId: string, flags: { pinned?: boolean; archived?: boolean; mutedUntil?: string | null }, token: string, csrfToken?: string | null): Promise<void> { await apiRequest<ApiEnvelope<unknown>>(`/api/v1/conversations/${encodeURIComponent(conversationId)}/flags`, { method: 'PATCH', token, headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : undefined, body: JSON.stringify(flags) }); }
export async function setMessageMark(conversationId: string, messageId: string, kind: 'pin' | 'star', active: boolean, token: string, csrfToken?: string | null): Promise<void> { const suffix = kind === 'pin' ? 'pin' : 'star'; await apiRequest<ApiEnvelope<unknown>>(`/api/v1/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/${suffix}`, { method: active ? 'POST' : 'DELETE', token, headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : undefined }); }
export async function setMessageReaction(conversationId: string, messageId: string, emoji: string, active: boolean, token: string, csrfToken?: string | null): Promise<void> { const path = `/api/v1/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/reactions`; await apiRequest<ApiEnvelope<unknown>>(active ? path : `${path}/${encodeURIComponent(emoji)}`, { method: active ? 'POST' : 'DELETE', token, headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : undefined, ...(active ? { body: JSON.stringify({ emoji }) } : {}) }); }
export type QuickReply = { id: string; title: string; body: string; sortOrder: number };
export async function fetchQuickReplies(token: string, signal?: AbortSignal): Promise<QuickReply[]> { const response = await apiRequest<ApiEnvelope<QuickReply[]>>('/api/v1/quick-replies', { token, signal }); return requireData(response, 'الردود السريعة'); }
export async function createQuickReply(token: string, title: string, body: string, csrfToken?: string | null): Promise<QuickReply> { const response = await apiRequest<ApiEnvelope<QuickReply>>('/api/v1/quick-replies', { method: 'POST', token, headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : undefined, body: JSON.stringify({ title, body }) }); return requireData(response, 'إضافة رد سريع'); }
export async function deleteQuickReply(id: string, token: string, csrfToken?: string | null): Promise<void> { await apiRequest<ApiEnvelope<unknown>>(`/api/v1/quick-replies/${encodeURIComponent(id)}`, { method: 'DELETE', token, headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : undefined }); }
export async function deleteChatMessage(conversationId: string, messageId: string, token: string, csrfToken?: string | null): Promise<void> { await apiRequest<ApiEnvelope<unknown>>(`/api/v1/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}`, { method: 'DELETE', token, headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : undefined }); }
export type ChatMediaAsset = { uri: string; fileName: string; mimeType: string; fileSize?: number };
function mediaForm(asset: ChatMediaAsset, field: 'image' | 'audio' | 'file', caption?: string, replyToMessageId?: string | null): FormData {
  const form = new FormData();
  form.append(field, { uri: asset.uri, name: asset.fileName, type: asset.mimeType } as unknown as Blob);
  if (caption?.trim()) form.append('body', caption.trim());
  if (replyToMessageId?.trim()) form.append('replyToMessageId', replyToMessageId.trim());
  return form;
}
async function sendChatMedia(conversationId: string, asset: ChatMediaAsset, field: 'image' | 'audio' | 'file', token: string, csrfToken?: string | null, operationId?: string, caption?: string, signal?: AbortSignal, replyToMessageId?: string | null): Promise<ChatMessage> {
  const endpoint = field === 'image' ? 'image' : field === 'audio' ? 'audio' : 'file';
  const stableOperationId = operationId || `chat-${field}:${Date.now()}:${secureRandomToken(8)}`;
  const response = await apiRequest<ApiEnvelope<ChatMessage>>(`/api/v1/conversations/${encodeURIComponent(conversationId)}/messages/${endpoint}`, {
    method: 'POST', token,
    headers: { ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}), 'X-Offline-Op-Id': stableOperationId },
    body: mediaForm(asset, field, caption, replyToMessageId), transferBytes: asset.fileSize ?? 0, signal,
  });
  return requireData(response, field === 'image' ? 'إرسال الصورة' : field === 'audio' ? 'إرسال الرسالة الصوتية' : 'إرسال الملف');
}
export async function sendChatImage(conversationId: string, asset: ChatMediaAsset, token: string, csrfToken?: string | null, caption?: string, operationId?: string, signal?: AbortSignal, replyToMessageId?: string | null): Promise<ChatMessage> { return sendChatMedia(conversationId, asset, 'image', token, csrfToken, operationId, caption, signal, replyToMessageId); }
export async function sendChatAudio(conversationId: string, asset: ChatMediaAsset, token: string, csrfToken?: string | null, operationId?: string, signal?: AbortSignal, replyToMessageId?: string | null): Promise<ChatMessage> { return sendChatMedia(conversationId, asset, 'audio', token, csrfToken, operationId, undefined, signal, replyToMessageId); }
export async function sendChatFile(conversationId: string, asset: ChatMediaAsset, token: string, csrfToken?: string | null, operationId?: string, signal?: AbortSignal, replyToMessageId?: string | null): Promise<ChatMessage> { return sendChatMedia(conversationId, asset, 'file', token, csrfToken, operationId, undefined, signal, replyToMessageId); }
