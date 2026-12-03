// @ts-nocheck
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');
const hook = read('hooks/queries/useNotifications.ts');
const page = read('components/notifications/NotificationsPage.tsx');
const virtualizer = read('components/notifications/VirtualNotificationList.tsx');
const repository = read('../apps/api/src/modules/engagement/notifications/notifications.repository.ts');
const test = read('../apps/api/tests/unit/notifications.repository.test.ts');

const checks: Array<[string, boolean]> = [
  ['notification centre uses useInfiniteQuery', /useInfiniteQuery\(/.test(hook)],
  ['next page derives from server hasNextPage/page metadata', /getNextPageParam:[\s\S]*lastPage\.meta\?\.hasNextPage[\s\S]*\+ 1/.test(hook)],
  ['next-page request uses pageParam and abort signal', /page: Number\(pageParam\), limit }, \{ signal \}/.test(hook)],
  ['offline snapshot is seeded only while offline', /const canSeedOfflineView = !isOnline/.test(hook)],
  ['page invokes fetchNextPage instead of increasing the first-page limit', /fetchNextPage\(\)/.test(page) && !/setLimit\(/.test(page)],
  ['large lists use measured variable-height virtualization', /ResizeObserver/.test(virtualizer) && /heightsRef/.test(virtualizer) && /VIRTUALIZE_AFTER = 40/.test(virtualizer)],
  ['virtualization waits until after hydration', /supportsResizeObserver, setSupportsResizeObserver\] = useState\(false\)/.test(virtualizer)],
  ['message notification coalescing runs in a DB transaction', /prisma\.\$transaction\(async \(tx\)/.test(repository)],
  ['message notification coalescing takes a transaction-scoped advisory lock before lookup', /pg_advisory_xact_lock\(hashtextextended/.test(repository) && repository.indexOf('pg_advisory_xact_lock') < repository.indexOf('createOrRefreshNewMessage:') + repository.slice(repository.indexOf('createOrRefreshNewMessage:')).indexOf('tx.notification.findFirst')],
  ['repository test asserts lock-before-read ordering', /invocationCallOrder\[0\]\)\.toBeLessThan/.test(test)],
];

let failed = false;
for (const [label, passed] of checks) {
  console.log(`${passed ? 'PASS' : 'FAIL'} ${label}`);
  if (!passed) failed = true;
}
console.log(`\n${checks.filter(([, passed]) => passed).length}/${checks.length} notification implementation checks passed`);
if (failed) process.exitCode = 1;
