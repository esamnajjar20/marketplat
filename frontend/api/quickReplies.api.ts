import { apiClient } from './client';
import type { ApiResponse } from '@/types/api.types';

export interface QuickReply {
  id: string;
  title: string;
  body: string;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export const quickRepliesApi = {
  list: () => apiClient.get<ApiResponse<QuickReply[]>>('/quick-replies').then((response) => response.data.data),
  create: (input: { title: string; body: string }) => apiClient.post<ApiResponse<QuickReply>>('/quick-replies', input).then((response) => response.data.data),
  remove: (id: string) => apiClient.delete<ApiResponse<void>>(`/quick-replies/${encodeURIComponent(id)}`),
};
