import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (relative: string) => readFile(path.join(root, relative), 'utf8');
const checks: Array<[string, () => Promise<void>]> = [
  ['web direct upload uses a 20 MiB aggregate cap and adaptive timeout', async () => {
    const source = await read('frontend/api/direct-upload.ts');
    assert.match(source, /const MAX_TOTAL_IMAGE_BYTES = 20 \* 1024 \* 1024/);
    assert.match(source, /computeUploadTimeoutMs\(totalFileBytes\(files\), activePolicy\)/);
    assert.match(source, /activePolicy\.uploadConcurrency/);
    assert.match(source, /controller\.abort\(\)/);
  }],
  ['mobile direct upload uses an aggregate cap, adaptive deadline and network concurrency', async () => {
    const source = await read('apps/mobile/src/features/media/direct-upload.api.ts');
    assert.match(source, /const MAX_TOTAL_IMAGE_BYTES = 20 \* 1024 \* 1024/);
    assert.match(source, /getAdaptiveMobileTimeoutMs\(true, totalBytes\)/);
    assert.match(source, /getMobileNetworkTier\(\)/);
    assert.match(source, /controller\.abort\(\)/);
  }],
  ['Cloudinary intent TTL stays below the official one-hour signature lifetime', async () => {
    const source = await read('apps/api/src/shared/media/directImageUpload.ts');
    assert.match(source, /DIRECT_UPLOAD_INTENT_TTL_MS = 50 \* 60 \* 1000/);
    assert.match(source, /10-minute margin/i);
    const limiter = await read('apps/api/src/middlewares/rateLimit.middleware.ts');
    const mediaLimit = limiter.match(/export const mediaUploadRateLimit = rateLimit\(\{[\s\S]*?\n\}\);/);
    assert.ok(mediaLimit, 'mediaUploadRateLimit exists');
    assert.match(mediaLimit[0], /windowMs: ONE_HOUR_MS/);
    assert.match(mediaLimit[0], /max: 10/);
  }],
  ['mobile upload outboxes renew ownership leases and stop on lost ownership', async () => {
    const heartbeat = await read('apps/mobile/src/storage/lease-heartbeat.ts');
    assert.match(heartbeat, /LEASE_RENEW_INTERVAL_MS = 20_000/);
    assert.match(heartbeat, /setInterval\([\s\S]*?LEASE_RENEW_INTERVAL_MS/);
    assert.match(heartbeat, /controller\.abort\(\)/);
    for (const file of [
      'apps/mobile/src/storage/request-outbox.ts',
      'apps/mobile/src/storage/order-outbox.ts',
      'apps/mobile/src/storage/request-offer-outbox.ts',
      'apps/mobile/src/storage/entity-create-outbox.ts',
    ]) {
      const source = await read(file);
      assert.match(source, /startMobileOutboxLeaseHeartbeat/);
      assert.match(source, /mobileOutboxLeaseDurationMs/);
      assert.match(source, /lease_owner/);
      assert.match(source, /failed/);
    }
  }],
  ['unknown and offline links do not trigger optional warming', async () => {
    const policy = await read('frontend/lib/networkPolicy.ts');
    assert.match(policy, /tier: 'unknown',[\s\S]*?allowBackgroundWarming: false/);
    const warming = await read('frontend/lib/warmingEngine.ts');
    assert.match(warming, /!livePolicy\.allowBackgroundWarming/);
    assert.match(warming, /maxDurationMs/);
  }],
  ['cached navigation shell is returned before a bounded background refresh', async () => {
    const sw = await read('frontend/public/sw.js');
    assert.match(sw, /function refreshDocumentShellInBackground/);
    assert.match(sw, /async function networkFirstPage/);
    assert.match(sw, /async function handleProtectedPage/);
    assert.match(sw, /event\.waitUntil\(task\)/);
    assert.match(sw, /refreshDocumentShellInBackground\(event, request, url, STATIC_CACHE\)/);
  }],
  ['network-specific image compression is applied to weak and unknown tiers', async () => {
    const image = await read('frontend/components/shared/forms/ImageUpload.tsx');
    assert.match(image, /getNetworkPolicy\(\)\.tier/);
    assert.match(image, /tier === 'very-slow' \|\| tier === 'slow' \|\| tier === 'unknown'/);
    assert.match(image, /compressImageForPublish\(f\)/);
    const mobile = await read('apps/mobile/src/lib/connectivity-state.ts');
    assert.match(mobile, /case 'very-slow':\s*return 0\.4/);
    assert.match(mobile, /case 'slow':\s*return 0\.55/);
  }],
];

let failures = 0;
for (const [name, run] of checks) {
  try {
    await run();
    process.stdout.write(`PASS ${name}\n`);
  } catch (error) {
    failures += 1;
    process.stderr.write(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}\n`);
  }
}
process.stdout.write(`\n${checks.length - failures}/${checks.length} checks passed\n`);
if (failures) process.exitCode = 1;
