import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path: string|URL) => readFileSync(new URL(path, import.meta.url).pathname, 'utf8');
const inbox = read('../app/messages.tsx');
const thread = read('../app/messages/[id].tsx');
const api = read('../src/features/messaging/messaging.api.ts');
const messageRow = read('../src/features/messaging/ConversationMessageRow.tsx');
const streamLifecycle = read('../src/features/messaging/useChatLiveStream.ts');
const mediaSync = read('../src/features/messaging/chat-media-outbox-sync.ts');
const checks = [
  ['conversation search runs on the server before pagination and keeps source/unread filters', /fetchConversationsPage\(token, 1/.test(inbox) && /q: debouncedSearch/.test(inbox) && /source: sourceFilter/.test(inbox) && /unreadOnly: true/.test(inbox) && /q: filters\.q/.test(api)],
  ['inbox filters unread and archived conversations', /filter === 'unread'/.test(inbox) && /filter === 'archived'/.test(inbox)],
  ['pinned conversations sort before other conversations', /pinnedAt/.test(inbox) && /\.sort\(\(\s*a\s*,\s*b\s*\)/.test(inbox)],
  ['conversation pin/archive/mute uses authenticated API mutations', /setConversationFlags\(/.test(inbox) && /mutedUntil/.test(inbox)],
  ['thread search is local and does not fetch per keystroke', /const visibleMessages = normalizedSearch/.test(thread)],
  ['image attachments use image picker and the existing server route', /launchImageLibraryAsync/.test(thread) && /queueAndTryMedia\('image'/.test(thread) && /sendChatImage\(/.test(mediaSync) && /field === 'image' \? 'image'/.test(api)],
  ['chat images use a thumbnail in the message list and open the original in an in-app viewer', /variant="list"/.test(messageRow) && /imagePreviewOpen/.test(messageRow) && /setImagePreviewOpen\(true\)/.test(messageRow) && /<Modal[\s\S]*imagePreviewBackdrop/.test(messageRow)],
  ['image-only messages do not inherit the green chat-bubble padding and image canvases stay transparent', /imageOnlyBubble/.test(messageRow) && /placeholderColor="transparent"/.test(messageRow) && /backgroundColor: 'transparent'/.test(messageRow)],
  ['unsafe or rejected image URLs show a safe in-chat fallback instead of a blank bubble', /message\.imageUrl && !safeImageUrl/.test(messageRow) && /تعذر عرض الصورة/.test(messageRow) && /!safeImageUrl && !message\.audioUrl/.test(messageRow)],
  ['voice notes have a consistent playback waveform, progress and duration display', /AUDIO_WAVEFORM/.test(messageRow) && /audioCurrentTime/.test(messageRow) && /audioDuration/.test(messageRow) && /audioWaveform/.test(messageRow)],
  ['message pin and star use existing server endpoints', /setMessageMark/.test(thread) && /messages\/\$\{encodeURIComponent\(messageId\)\}\/\$\{suffix\}/.test(api)],
  ['message deletion is confirmed before mutation', /confirmAlert\('حذف الرسالة؟'/.test(thread) && /deleteChatMessage\(/.test(thread)],
  ['typing indicator and API calls are removed', !/signalChatTyping|partyTyping|typingTimer/.test(thread) && !/signalChatTyping/.test(api)],
  ['offline text outbox and SQLite message cache remain integrated', /enqueueChatMessage/.test(thread) && /readCachedChatMessages/.test(thread) && /saveCachedChatMessages/.test(thread)],
  ['SSE remains primary with fallback polling only when unsupported', /useChatLiveStream\(/.test(thread) && /subscribeChatLiveStream/.test(streamLifecycle) && /30_000/.test(streamLifecycle) && /onUnsupported: startFallback/.test(streamLifecycle)],
  ['image upload rejects oversized local files and unsupported MIME types', /5 \* 1024 \* 1024/.test(thread) && /image\/jpeg','image\/png','image\/webp/.test(thread)],
  ['received audio plays in the conversation and files open in the in-app browser', /useAudioPlayer/.test(thread) && /onPlayAudio=\{playChatAudio\}/.test(thread) && /تشغيل التسجيل الصوتي/.test(messageRow) && /WebBrowser\.openBrowserAsync/.test(messageRow) && /isAllowedMediaUrl/.test(messageRow)],
  ['conversation list can show validated participant avatars', /other\?\.avatarUrl/.test(read('../src/features/messaging/ConversationListItem.tsx')) && /isAllowedMediaUrl\(other\?\.avatarUrl\)/.test(read('../src/features/messaging/ConversationListItem.tsx')) && /<Avatar\b/.test(read('../src/features/messaging/ConversationListItem.tsx'))],
  ['conversation row actions are grouped behind one accessible menu control', /خيارات المحادثة/.test(read('../src/features/messaging/ConversationListItem.tsx')) && /actionsOpen/.test(read('../src/features/messaging/ConversationListItem.tsx'))],
  ['conversation header includes profile navigation, presence, context and shared settings', /pushOnce\(\{ pathname: '\/profile\/\[id\]'/.test(thread) && /otherPresence\?\.online/.test(thread) && /contextTitle/.test(thread) && /setConversationFlags/.test(thread)],
  ['message inbox and thread use reduced first-page sizes for weak connections', /limit: 20/.test(api) && /limit: '30'/.test(api)],
];
let failed = 0;
for (const [label, ok] of checks) { console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`); if (!ok) failed++; }
assert.equal(failed, 0, `${failed} native messaging audit check(s) failed`);
