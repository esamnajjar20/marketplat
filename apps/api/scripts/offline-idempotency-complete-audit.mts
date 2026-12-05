// @ts-nocheck
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// Resolve the API root from this file's location (not process.cwd()), so the audit
// works from any working directory and survives monorepo layout renames.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const webRoot = ['../../frontend', '../../apps/web', '../web']
  .map(p => resolve(root, p))
  .find(p => existsSync(resolve(p, 'lib/offlineMutationPolicy.ts')));
if (!webRoot)
  throw new Error(
    'Cannot locate the web app (expected ../../frontend/lib/offlineMutationPolicy.ts)'
  );
const read = (p: string) => readFileSync(resolve(root, p), 'utf8');
const front = (p: string) => readFileSync(resolve(webRoot, p), 'utf8');
const checks: never[] = [];
const check = (name: string, pass: boolean) => checks.push({ name, pass: Boolean(pass) });
const schema = read('prisma/schema.prisma');
const model = (name: string) => {
  const i = schema.indexOf(`model ${name} {`);
  if (i < 0) return '';
  const n = schema.indexOf('\nmodel ', i + 7);
  return schema.slice(i, n < 0 ? schema.length : n);
};
const policy = front('lib/offlineMutationPolicy.ts'),
  sw = front('public/sw.js'),
  fallback = front('lib/offlineQueue.ts');
const sales = read('src/modules/commerce/sales/sales.service.ts'),
  messages = read('src/modules/engagement/conversations/conversations.service.ts');
const ads = read('src/modules/classifieds/ads/ads.service.ts'),
  products = read('src/modules/commerce/products/products.service.ts');
const services = read('src/modules/services/service-listings/service-listings.service.ts'),
  sreq = read('src/modules/services/service-requests/service-requests.service.ts'),
  reqs = read('src/modules/classifieds/requests/requests.service.ts');
check(
  'Offline allowlist fails closed and requires operation id for queued mutations',
  policy.includes('Boolean(input.operationId)') &&
    policy.includes("method === 'POST' && Boolean(input.operationId)")
);
check(
  'Sensitive auth/payment/checkout/appointment and favorites endpoints are excluded',
  /auth\|payments\|checkout\|appointments/.test(policy) && policy.includes('favorites')
);
check(
  'Service Worker generates stable id and reattaches it on every replay',
  sw.includes('createOfflineOperationId()') &&
    sw.includes("sendHeaders['x-offline-op-id'] = entry.operationId.trim().slice(0, 128)")
);
check(
  'Page fallback persists operation id in header and queue record',
  fallback.includes("safeHeaders['x-offline-op-id'] = operationId") &&
    /operationId,\n\s+ownerUserId/.test(fallback)
);
check(
  'Five queued create entities have unique offline operation IDs',
  ['Ad', 'Product', 'ServiceListing', 'Request', 'ServiceRequest'].every(m =>
    /offlineOperationId\s+String\?\s+@unique/.test(model(m))
  )
);
check(
  'Sales operation id uniqueness is scoped to seller',
  /@@unique\(\[sellerId, offlineOperationId\]\)/.test(model('SaleRecord'))
);
check(
  'Messages operation id uniqueness is scoped to sender',
  /@@unique\(\[senderId, clientOperationId\]\)/.test(model('Message'))
);
check(
  'Sales duplicate replay and P2002 race return existing same-seller sale',
  sales.includes('where: { sellerId: userId, offlineOperationId }') &&
    sales.includes("error.code === 'P2002'") &&
    sales.includes('return salesRepository.findById(existing.id)')
);
check(
  'Message replay is same-conversation only and P2002 race handled',
  messages.includes('findBySenderAndOperationId(userId, opId)') &&
    messages.includes("isPrismaError(err, 'P2002')") &&
    messages.includes('OFFLINE_OP_ID_CONFLICT')
);
check(
  'Ad replay verifies owner and suppresses create-only side effects',
  ads.includes('existing.userId !== userId') && ads.includes('if (createdNew) {')
);
check(
  'Product replay verifies store and suppresses create-only side effects',
  products.includes('existing.storeId !== store.id') && products.includes('if (createdNew) {')
);
check(
  'Service listing replay verifies provider and suppresses create-only side effects',
  services.includes('existing.providerId !== provider.id') && services.includes('if (createdNew) {')
);
check(
  'Service request and request replay verify owner',
  sreq.includes('existing.customerId !== customerId') &&
    reqs.includes('existing.customerId === customerId')
);
check(
  'All five create controllers forward offline operation header',
  [
    ['src/modules/classifieds/ads/ads.controller.ts'],
    ['src/modules/commerce/products/products.controller.ts'],
    ['src/modules/services/service-listings/service-listings.controller.ts'],
    ['src/modules/classifieds/requests/requests.controller.ts'],
    ['src/modules/services/service-requests/service-requests.controller.ts'],
  ].every(([p]) => {
    const s = read(p);
    return (
      s.includes("req.headers['x-offline-op-id']") || s.includes("req.headers['X-Offline-Op-Id']")
    );
  })
);
check(
  'Sales and messages controllers forward operation id',
  read('src/modules/commerce/sales/sales.controller.ts').includes('x-offline-op-id') &&
    read('src/modules/engagement/conversations/conversations.controller.ts').includes(
      'x-offline-op-id'
    )
);
check(
  'Notification idempotency key is nullable and unique',
  /model Notification\s*\{[\s\S]*?idempotencyKey\s+String\?\s+@unique/.test(schema)
);
for (const c of checks) console.log(`${c.pass ? 'PASS' : 'FAIL'} ${c.name}`);
console.log(`\n${checks.filter(c => c.pass).length}/${checks.length} checks passed`);
if (checks.some(c => !c.pass)) process.exitCode = 1;
