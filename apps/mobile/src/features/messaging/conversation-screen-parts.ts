

import type { ColorPalette } from '@/theme/tokens';

import { StyleSheet } from 'react-native';


import { type ChatMessage, type QuickReply } from '@/features/messaging/messaging.api';

import { fontSizes, elevation, radius, sizes, spacing, typography, ux, fontWeights } from '@/theme/tokens';
import { type ConversationScreenMessage } from '@/features/messaging/ConversationMessageRow';

/** أنواع وأدوات وأنماط شاشة المحادثة (مفصولة عن app/messages/[id].tsx لتقليل حجمها). */
export type ScreenMessage = ConversationScreenMessage;

export const DEFAULT_QUICK_REPLIES: QuickReply[] = [
  { id: 'default-availability', title: 'هل ما زال متوفراً؟', body: 'هل ما زال متوفراً؟', sortOrder: 0 },
  { id: 'default-price', title: 'ما آخر سعر؟', body: 'ما آخر سعر؟', sortOrder: 1 },
  { id: 'default-pickup', title: 'أين مكان الاستلام؟', body: 'أين مكان الاستلام؟', sortOrder: 2 },
  { id: 'default-photos', title: 'ممكن صور إضافية؟', body: 'ممكن صور إضافية؟', sortOrder: 3 },
];

export function mergeFetchedMessages(fetched: ScreenMessage[], current: ScreenMessage[]): ScreenMessage[] {
  const byId = new Map<string, ScreenMessage>();
  // Keep already loaded history and optimistic rows during refresh. A stale REST
  // response must not undo an SSE tombstone or read receipt already applied.
  for (const message of current) byId.set(message.id, message);
  for (const incoming of fetched) {
    const previous = byId.get(incoming.id);
    let merged = incoming;
    if (previous?.deletedAt && !incoming.deletedAt) {
      merged = {
        ...incoming,
        body: '', imageUrl: null, audioUrl: null, fileUrl: null,
        fileName: null, fileMimeType: null, fileSize: null,
        deletedAt: previous.deletedAt,
      };
    }
    if (previous?.readAt && !merged.readAt) merged = { ...merged, readAt: previous.readAt };
    byId.set(incoming.id, merged);
  }
  return [...byId.values()].sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
}

export function replaceOptimisticMessage(current: ScreenMessage[], tempId: string, sent: ChatMessage): ScreenMessage[] {
  // A concurrent refresh may already have included the server message. Avoid
  // retaining both the optimistic row and the authoritative row.
  return [...current.filter((message) => message.id !== sent.id).map((message) => message.id === tempId ? sent : message)]
    .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
}

export const createThemeStyles = (colors: ColorPalette) => StyleSheet.create({
  flex: { flex: 1 },
  pressed: { opacity: ux.pressedOpacity },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: sizes.headerHeight ?? 56,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    backgroundColor: colors.surface,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    gap: spacing.sm,
    ...elevation.xs,
  },
  headerBtn: {
    minWidth: 44,
    minHeight: sizes.touchTarget,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.xs,
    borderRadius: radius.sm,
    backgroundColor: colors.brandSoft,
  },
  headerCenter: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  headerText: { flex: 1, minWidth: 0, alignItems: 'flex-start', gap: spacing.xxs },
  heading: {
    ...typography.subtitle,
    color: colors.ink,
    textAlign: 'right',
    width: '100%',
  },
  presence: {
    ...typography.caption,
    color: colors.muted,
    textAlign: 'right',
    width: '100%',
  },
  context: {
    ...typography.caption,
    color: colors.muted,
    textAlign: 'right',
    width: '100%',
  },
  link: {
    color: colors.brandOnSoft,
    ...typography.captionStrong,
  },
  searchBar: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    backgroundColor: colors.surface,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    gap: spacing.xs,
  },
  searchInput: {
    minHeight: 44,
    borderWidth: 1.5,
    borderColor: colors.controlBorder,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    color: colors.ink,
    backgroundColor: colors.canvas,
  },
  searchCount: {
    fontSize: fontSizes[10],
    color: colors.muted,
    textAlign: 'right',
  },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
    gap: spacing.md,
  },
  title: { ...typography.subtitle, color: colors.ink },
  muted: {
    ...typography.body,
    color: colors.muted,
    textAlign: 'center',
  },
  primary: {
    backgroundColor: colors.brand,
    borderRadius: radius.md,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.md,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryText: { color: colors.onBrand, ...typography.button },
  messages: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    gap: spacing.xs,
    flexGrow: 1,
    justifyContent: 'flex-end',
  },
  olderHint: {
    fontSize: fontSizes[11],
    color: colors.muted,
    textAlign: 'center',
    paddingVertical: spacing.sm,
  },
  attach: {
    minHeight: 44,
    minWidth: 44,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.canvas,
  },
  attachText: {
    fontSize: fontSizes[12],
    fontWeight: fontWeights.bold,
    color: colors.brand,
  },
  replyingBanner: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginHorizontal: spacing.md, marginTop: spacing.sm, padding: spacing.sm, borderRadius: radius.md, borderWidth: 1, borderColor: colors.brand, backgroundColor: colors.brandSoft },
  replyingText: { flex: 1, minWidth: 0, gap: 2 },
  replyingTitle: { color: colors.brandOnSoft, fontSize: fontSizes[11], fontWeight: fontWeights.bold, textAlign: 'right' },
  replyingBody: { color: colors.ink, fontSize: fontSizes[12], textAlign: 'right' },
  replyingClose: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center', borderRadius: radius.pill },
  replyingCloseText: { color: colors.brand, fontSize: fontSizes[22] },
  quickReplyButton: { minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.xs, borderRadius: radius.md, backgroundColor: colors.brandSoft },
  quickReplyText: { color: colors.brandOnSoft, fontSize: fontSizes[12], fontWeight: fontWeights.bold },
  pendingMedia: {
    fontSize: fontSizes[11],
    color: colors.brand,
    textAlign: 'right',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    backgroundColor: colors.brandSoft,
  },
  recording: {
    backgroundColor: colors.danger,
    borderColor: colors.danger,
  },
  recordingGlyph: {
    color: colors.onDanger,
  },
  recordingBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: spacing.xs,
    marginHorizontal: spacing.md,
    marginTop: spacing.sm,
    padding: spacing.sm,
    borderRadius: radius.md,
    backgroundColor: colors.dangerSoft,
  },
  recordingDot: {
    width: 10,
    height: 10,
    borderRadius: radius.pill,
    backgroundColor: colors.danger,
  },
  recordingBannerText: {
    color: colors.dangerText,
    fontSize: fontSizes[12],
    fontWeight: fontWeights.bold,
    textAlign: 'right',
  },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    backgroundColor: colors.surface,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    ...elevation.sm,
  },
  input: {
    flex: 1,
    maxHeight: 120,
    minHeight: 44,
    borderWidth: 1.5,
    borderColor: colors.controlBorder,
    borderRadius: radius.xl,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    color: colors.ink,
    backgroundColor: colors.canvas,
    fontSize: fontSizes[15],
  },
  send: {
    height: 44,
    minWidth: 64,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
    borderRadius: radius.pill,
    backgroundColor: colors.brand,
  },
  sendText: {
    color: colors.onBrand,
    fontWeight: fontWeights.bold,
    fontSize: fontSizes[14],
  },
  disabled: { opacity: 0.42 },
});

