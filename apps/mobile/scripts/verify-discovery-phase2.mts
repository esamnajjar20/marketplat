// @ts-nocheck
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';


const root = process.cwd();
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');
const checks = [
  ['unified search calls existing API', () => assert.match(read('src/features/discovery/discovery.api.ts'), /\/api\/v1\/search\?/)],
  ['seller ranking calls existing API', () => assert.match(read('src/features/discovery/discovery.api.ts'), /\/api\/v1\/sellers\/ranking\?/)],
  ['recommendations use existing mixed endpoint', () => assert.match(read('src/features/discovery/discovery.api.ts'), /\/api\/v1\/recommendations\?\$\{buildFilterParams\(\{ type: 'mixed'/)],
  ['advanced search exposes entity types', () => { const s = [read('app/search.tsx'), read('src/features/discovery/search-options.ts')].join('\n'); for (const v of ['ads', 'products', 'stores', 'services']) assert.ok(s.includes(`value: '${v}'`)); }],
  ['advanced search supports price validation', () => assert.match([read('app/search.tsx'), read('src/features/discovery/search-options.ts')].join('\n'), /min > max/)],
  ['advanced search supports pagination', () => assert.match([read('app/search.tsx'), read('src/features/discovery/search-options.ts')].join('\n'), /تحميل المزيد/)],
  ['recommendation feed handles ads products and services', () => { const s = read('src/features/discovery/DiscoveryFeedScreen.tsx'); for (const v of ["kind: 'ad'", "kind: 'product'", "kind: 'service'"]) assert.ok(s.includes(v)); }],
  ['trending screen is registered', () => assert.ok(fs.existsSync(path.join(root, 'app/trending.tsx')))],
  ['suggestions screen is registered', () => assert.ok(fs.existsSync(path.join(root, 'app/suggestions.tsx')))],
  ['category detail screen is registered', () => assert.ok(fs.existsSync(path.join(root, 'app/categories/[id].tsx')))],
  ['public category list is registered', () => assert.ok(fs.existsSync(path.join(root, 'app/categories.tsx')))],
  ['seller ranking screen is registered', () => assert.ok(fs.existsSync(path.join(root, 'app/sellers-ranking.tsx')))],
  ['explore menu links search and sellers ranking', () => { const s = read('app/explore.tsx'); for (const p of ['/search', '/sellers-ranking']) assert.ok(s.includes(p)); }],
  ['home quick chips link for-you and trending', () => { const s = [read('app/index.tsx'), read('src/features/discovery/HomeScreenParts.tsx')].join('\n'); for (const p of ['/for-you', '/trending']) assert.ok(s.includes(`pushOnce('${p}')`)); }],
  ['drawer links trending and suggestions', () => { const s = read('src/lib/navigation-policy.ts'); for (const p of ['/trending', '/suggestions']) assert.ok(s.includes(`path: '${p}'`)); }],
  ['home keeps only high-priority discovery shortcuts', () => { const s = [read('app/index.tsx'), read('src/features/discovery/HomeScreenParts.tsx')].join('\n'); for (const p of ['/explore', '/search', '/for-you', '/trending']) assert.ok(s.includes(p)); }],
];
for (const [name, run] of checks) { run(); console.log(`PASS ${name}`); }
console.log(`Discovery phase 2: ${checks.length} checks passed.`);
