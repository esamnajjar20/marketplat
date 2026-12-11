#!/usr/bin/env node
import { execSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';



let hash = 'dev';
try { hash = execSync('git rev-parse --short=8 HEAD', { encoding: 'utf8' }).trim(); } catch {}
const builtAtMs = Date.now();
const buildId = `${hash}-${builtAtMs}`;
const out = resolve(process.cwd(), 'public', 'build-id.json');
writeFileSync(out, JSON.stringify({ buildId, builtAt: new Date().toISOString() }));
console.log(`[build-id] ${buildId} → public/build-id.json`);

// VISUAL-BATCH3-SW: derive the service-worker cache version from the build so
// every deploy invalidates the old shell automatically — a hardcoded
// CACHE_VERSION meant deployed fixes never reached users until someone
// remembered a manual bump. The version stays numeric (`v<ms>`) because
// public/sw.js parses versions out of cache names with /^market-…-v(\d+)/ for
// its data/shell migration paths; a non-numeric version would silently
// disable those migrations.
const cacheVersion = `v${builtAtMs}`;

// 1) sw.js is a classic script and cannot import the build id — rewrite its
//    CACHE_VERSION in place. Note: this leaves public/sw.js modified in the
//    working tree after a local production build; it is rewritten again on
//    the next build, and deploys build from a clean checkout.
const swPath = resolve(process.cwd(), 'public', 'sw.js');
const swSource = readFileSync(swPath, 'utf8');
const swNext = swSource.replace(/const CACHE_VERSION = 'v\d+';/, `const CACHE_VERSION = '${cacheVersion}';`);
if (swNext === swSource) {
  throw new Error('[build-id] could not rewrite CACHE_VERSION in public/sw.js — pattern drifted?');
}
writeFileSync(swPath, swNext);

// 2) TypeScript modules get the same version through NEXT_PUBLIC_SW_CACHE_VERSION,
//    which Next inlines into the client bundles (lib/cacheVersion.ts falls back
//    to the committed placeholder when no build ran). .env.* is gitignored.
const envPath = resolve(process.cwd(), '.env.production.local');
const envLine = `NEXT_PUBLIC_SW_CACHE_VERSION=${cacheVersion}`;
let envSource = existsSync(envPath) ? readFileSync(envPath, 'utf8') : '';
if (/^NEXT_PUBLIC_SW_CACHE_VERSION=.*$/m.test(envSource)) {
  envSource = envSource.replace(/^NEXT_PUBLIC_SW_CACHE_VERSION=.*$/m, envLine);
} else {
  envSource = `${envSource.trimEnd()}${envSource.trimEnd() ? '\n' : ''}${envLine}\n`;
}
writeFileSync(envPath, envSource);
console.log(`[build-id] SW cache version ${cacheVersion} → public/sw.js + .env.production.local`);
