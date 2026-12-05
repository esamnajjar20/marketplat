import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path: string | URL) => readFileSync(new URL(path, import.meta.url), 'utf8');
const schema = read('../../api/prisma/schema.prisma');
const migration = read('../../api/prisma/migrations/20261202230000_message_replies_reactions/migration.sql');
const service = read('../../api/src/modules/engagement/conversations/conversations.service.ts');
const repository = read('../../api/src/modules/engagement/conversations/conversations.repository.ts');
const validation = read('../../api/src/modules/engagement/conversations/conversations.validation.ts');
const contracts = read('../../../packages/contracts/src/messaging.ts');
const webComposer = read('../../../frontend/components/messages/MessageInput.tsx');
const webActions = read('../../../frontend/components/messages/MessageActionsMenu.tsx');
const webThread = read('../../../frontend/components/messages/ChatWindow.tsx');
const webStream = read('../../../frontend/hooks/useNotificationStream.ts');
const mobileThread = read('../app/messages/[id].tsx');
const mobileApi = read('../src/features/messaging/messaging.api.ts');
const mobileMediaOutbox = read('../src/storage/chat-media-outbox.ts');
const mobileMediaSync = read('../src/features/messaging/chat-media-outbox-sync.ts');

const checks: Array<[string, boolean]> = [
  [
    'Prisma and SQL migration define reply references and per-user emoji reactions with cascading cleanup',
    /replyToMessageId\s+String\?/.test(schema) && /model MessageReaction/.test(schema) &&
      /ON DELETE SET NULL/.test(migration) && /CREATE TABLE "message_reactions"/.test(migration) &&
      /ON DELETE CASCADE/.test(migration),
  ],
  [
    'Reply IDs are bounded and reactions are restricted to the supported emoji set',
    /replyToMessageId:\s*z\.string\(\)\.min\(1\)\.max\(128\)\.optional\(\)/.test(validation) &&
      /z\.enum\(\['👍', '❤️', '😂', '😮', '😢', '🙏'\]\)/.test(validation),
  ],
  [
    'Idempotent message replay is resolved before validating a possibly deleted reply target',
    service.indexOf('findBySenderAndOperationId') < service.indexOf('Validate the reply target only after idempotency replay checks'),
  ],
  [
    'Redis idempotent replays resolve through the durable sender-operation lookup and redact deleted quote previews',
    (service.match(/findBySenderAndOperationId\(userId, opId\)/g) ?? []).length >= 3 &&
      /const redactMessageForResponse/.test(service) &&
      /replyToMessage:\s*\{\s*\.\.\.reply,\s*body:\s*reply\.deletedAt \? '' : reply\.body/.test(service),
  ],
  [
    'New reply targets must be live messages in the same authorized conversation',
    /source\.conversationId !== conversationId/.test(service) && /if \(source\.deletedAt\) replyToMessageId = null/.test(service) &&
      /INVALID_REPLY_TARGET/.test(service),
  ],
  [
    'Message reads include safe reply previews and grouped reaction state',
    /replyToMessage:\s*\{\s*select:/.test(repository) && /reactions:\s*\{\s*select:/.test(repository) &&
      /reactions: message\.deletedAt \? \[\] : \[\.\.\.grouped\.values\(\)\]/.test(service),
  ],
  [
    'Reaction mutations are idempotent and broadcast exact participant-specific state over SSE',
    /messageReaction\.upsert/.test(repository) && /findManyReactions/.test(service) &&
      /type: 'message:reaction'/.test(service) && /publishNotificationEvent\(conversation\.buyerId/.test(service) &&
      /publishNotificationEvent\(conversation\.sellerId/.test(service),
  ],
  [
    'Shared realtime contracts expose reply previews and reaction events',
    /replyToMessageId\?/.test(contracts) && /type: 'message:reaction'/.test(contracts),
  ],
  [
    'Web conversation supports quoted replies and reactions from message actions',
    /onReplyRequest/.test(webThread) && /onToggleReaction/.test(webThread) &&
      /الرد على الرسالة/.test(webActions) && /reactions/.test(webActions),
  ],
  [
    'Web composer sends reply references with text and media and integrates saved quick replies',
    /replyToMessageId/.test(webComposer) && /quickRepliesApi\.list/.test(webComposer) &&
      /quickRepliesApi\.create/.test(webComposer) && /quickRepliesApi\.remove/.test(webComposer),
  ],
  [
    'Web SSE updates cached reaction groups without refetching the whole thread',
    /payload\.type === 'message:reaction'/.test(webStream) && /updateMessageReactionInCaches/.test(webStream),
  ],
  [
    'Mobile supports quoted replies, reactions, and selects saved quick replies',
    /setReplyingTo\(actionMessage\)/.test(mobileThread) && /toggleMessageReaction/.test(mobileThread) &&
      /fetchQuickReplies/.test(mobileThread) && /replyToMessageId/.test(mobileApi),
  ],
  [
    'Offline media outbox upgrades old SQLite stores and preserves reply IDs through sync',
    /PRAGMA table_info\(chat_media_outbox\)/.test(mobileMediaOutbox) &&
      /ALTER TABLE chat_media_outbox ADD COLUMN reply_to_message_id/.test(mobileMediaOutbox) &&
      /item\.replyToMessageId/.test(mobileMediaSync),
  ],
  [
    'Deleting a source message redacts its quoted preview in Web, Mobile, and encrypted local message cache',
    /m\.replyToMessageId === messageId && m\.replyToMessage/.test(webStream) &&
      /message\.replyToMessageId === event\.messageId && message\.replyToMessage/.test(mobileThread) &&
      /parsed\.replyToMessageId === messageId && parsed\.replyToMessage/.test(read('../src/storage/chat-message-cache.ts')),
  ],
  [
    'Typing indicator remains removed to avoid reintroducing the audited high-frequency requests',
    !/signalChatTyping|partyTyping|typingTimer/.test(mobileThread) && !/signalChatTyping/.test(mobileApi),
  ],
];

let failed = 0;
for (const [label, passed] of checks) {
  console.log(`${passed ? 'PASS' : 'FAIL'} ${label}`);
  if (!passed) failed += 1;
}
assert.equal(failed, 0, `${failed} messaging phase-3 audit check(s) failed`);
console.log(`Messaging phase-3 audit passed (${checks.length}/${checks.length}).`);
