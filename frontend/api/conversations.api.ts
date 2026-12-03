/**
 * Conversations API — maps to backend /api/v1/conversations/*.
 */
import { apiClient } from './client';
import { buildFilterParams, type FilterPatch } from '../../shared/filters';
import type { AxiosRequestConfig } from 'axios';
import { OFFLINE_OP_ID_HEADER, newOfflineOperationId } from '@/lib/offlineOperationId';
import { unwrapPaginated } from '@/lib/apiPagination';
import type { ApiResponse } from '@/types/api.types';
import type {
  Conversation,
  ConversationListItem,
  Message,
  MessageReactionState,
  StartConversationPayload,
  SendMessagePayload,
  ConversationsQuery,
  MessagesQuery,
} from '@/types/conversation.types';

export const conversationsApi = {
  getMine: (params?: ConversationsQuery, config?: AxiosRequestConfig) =>
    apiClient
      .get<ApiResponse<ConversationListItem[]>>('/conversations', { ...config, params: params ? buildFilterParams({ ...params } as FilterPatch, { profile: 'conversations' }) : undefined })
      .then((r) => unwrapPaginated<ConversationListItem>(r)),

  getUnreadCount: (config?: AxiosRequestConfig) =>
    (config ? apiClient.get<ApiResponse<{ count: number }>>('/conversations/unread-count', config) : apiClient.get<ApiResponse<{ count: number }>>('/conversations/unread-count')),

  start: (payload: StartConversationPayload) =>
    apiClient.post<ApiResponse<Conversation>>('/conversations', payload),

  getById: (id: string, config?: AxiosRequestConfig) =>
    (config ? apiClient.get<ApiResponse<Conversation>>(`/conversations/${id}`, config) : apiClient.get<ApiResponse<Conversation>>(`/conversations/${id}`)),

  getMedia: (id: string, limit = 200, config?: AxiosRequestConfig) =>
    apiClient.get<ApiResponse<Message[]>>(`/conversations/${id}/messages/media`, { ...config, params: { limit }}),

  getMessages: (id: string, params?: MessagesQuery, config?: AxiosRequestConfig) =>
    apiClient
      .get<ApiResponse<Message[]>>(`/conversations/${id}/messages`, { ...config, params })
      .then((r) => unwrapPaginated<Message>(r)),

  sendMessage: (id: string, payload: SendMessagePayload) =>
    apiClient.post<ApiResponse<Message>>(`/conversations/${id}/messages`, payload, {
      headers: { [OFFLINE_OP_ID_HEADER]: newOfflineOperationId() },
    }),

  deleteMessage: (conversationId: string, messageId: string) =>
    apiClient.delete<ApiResponse<Message>>(
      `/conversations/${conversationId}/messages/${messageId}`
    ),

  pinMessage: (id: string, messageId: string) => apiClient.post<ApiResponse<void>>(`/conversations/${id}/messages/${messageId}/pin`),
  unpinMessage: (id: string, messageId: string) => apiClient.delete<ApiResponse<void>>(`/conversations/${id}/messages/${messageId}/pin`),
  starMessage: (id: string, messageId: string) => apiClient.post<ApiResponse<void>>(`/conversations/${id}/messages/${messageId}/star`),
  unstarMessage: (id: string, messageId: string) => apiClient.delete<ApiResponse<void>>(`/conversations/${id}/messages/${messageId}/star`),
  addReaction: (id: string, messageId: string, emoji: string) => apiClient.post<ApiResponse<MessageReactionState>>(`/conversations/${id}/messages/${messageId}/reactions`, { emoji }),
  removeReaction: (id: string, messageId: string, emoji: string) => apiClient.delete<ApiResponse<MessageReactionState>>(`/conversations/${id}/messages/${messageId}/reactions/${encodeURIComponent(emoji)}`),

  setFlags: (id: string, flags: { pinned?: boolean; archived?: boolean; mutedUntil?: string | null }) =>
    apiClient.patch<ApiResponse<Conversation>>(`/conversations/${id}/flags`, flags),

  deleteConversation: (id: string) =>
    apiClient.delete<ApiResponse<void>>(`/conversations/${id}`),

  sendFile: (id: string, file: File, body?: string) => {
    const form = new FormData(); form.append('file', file); if (body?.trim()) form.append('body', body.trim());
    return apiClient.post<ApiResponse<Message>>(`/conversations/${id}/messages/file`, form, { headers: { [OFFLINE_OP_ID_HEADER]: newOfflineOperationId() } });
  },

  sendAudio: (id: string, file: File, body?: string) => {
    const form = new FormData();
    form.append('audio', file);
    if (body?.trim()) form.append('body', body.trim());
    return apiClient.post<ApiResponse<Message>>(`/conversations/${id}/messages/audio`, form, {
      headers: { [OFFLINE_OP_ID_HEADER]: newOfflineOperationId() },
    });
  },

  downloadMedia: (conversationId: string, messageId: string, kind: 'image' | 'audio' | 'file') =>
    apiClient.get<Blob>(`/conversations/${conversationId}/messages/${messageId}/media/${kind}`, { responseType: 'blob' }),

};
