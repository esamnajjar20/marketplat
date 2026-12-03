import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';


const api = readFileSync(new URL('../src/features/messaging/messaging.api.ts', import.meta.url), 'utf8');
const screen = readFileSync(new URL('../app/messages/[id].tsx', import.meta.url), 'utf8');
const queue = readFileSync(new URL('../src/storage/chat-message-outbox.ts', import.meta.url), 'utf8');
const sync = readFileSync(new URL('../src/features/messaging/chat-message-outbox-sync.ts', import.meta.url), 'utf8');
const backend = readFileSync(new URL('../../api/src/modules/engagement/conversations/conversations.controller.ts', import.meta.url), 'utf8');
const service = readFileSync(new URL('../../api/src/modules/engagement/conversations/conversations.service.ts', import.meta.url), 'utf8');
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
assert.match(api, /operationId\?: string \| null/, 'text send API should accept a stable operation ID');
assert.match(api, /'X-Offline-Op-Id': operationId/, 'text send API should transmit the idempotency key');
assert.match(backend, /req\.headers\['x-offline-op-id'\]/, 'backend controller should consume the idempotency header');
assert.match(service, /findBySenderAndOperationId\(userId, opId\)/, 'backend should return an existing message for a replayed operation');
assert.match(queue, /CREATE TABLE IF NOT EXISTS chat_message_outbox/, 'chat messages must be stored durably in SQLite');
assert.match(queue, /operation_id TEXT NOT NULL UNIQUE/, 'operation IDs must be unique in the durable queue');
assert.match(screen, /enqueueChatMessage\(\{ ownerId: user\.id, conversationId: id, body, replyToMessageId: replyTarget\?\.id \?\? null, operationId \}\)/, 'screen must persist the message and its reply target before network sync');
assert.match(sync, /sendMessage\(item\.conversationId, item\.body, snapshot\.token, snapshot\.csrfToken, item\.operationId, snapshot\.signal, item\.replyToMessageId\)/, 'outbox sync must reuse the durable operation ID and preserve its reply target');
assert.match(sync, /deferChatMessage\(item\.operationId, ownerId, error\)/, 'failed messages must remain queued with retry metadata');
assert.match(pkg.scripts['verify:static'], /run-all-verifications\.mts/, 'verify:static must invoke the discovery runner');
assert.match(readFileSync(new URL('./run-all-verifications.mts', import.meta.url), 'utf8'), /startsWith\('verify-'\)[\s\S]*endsWith\('\.mts'\)/, 'idempotent retry audit should run in npm test');
console.log('Chat idempotent retry audit checks passed (durable queue preserves stable operation IDs across retries).');
