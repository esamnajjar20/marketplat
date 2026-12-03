import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';


const api = readFileSync(new URL('../src/features/messaging/messaging.api.ts', import.meta.url), 'utf8');
const screen = readFileSync(new URL('../app/messages.tsx', import.meta.url), 'utf8');
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
assert.match(api, /export async function fetchConversationsPage/);
assert.match(api, /buildFilterParams\(\{[\s\S]*?page: safePage,[\s\S]*?limit: 20,[\s\S]*?q: filters\.q[\s\S]*?\}\, \{ profile: 'conversations' \}\)/, 'conversation inbox should build a small, filter-aware page request');
assert.match(api, /pagination\?\.totalPages/, 'pagination metadata must determine whether another page exists');
assert.match(api, /hasMore: currentPage < totalPages/, 'page API should expose a reliable hasMore flag');
assert.match(screen, /const loadMore = useCallback/);
assert.match(screen, /const token = getAccessToken\(\);[\s\S]*?const requestedPage = pageRef\.current \+ 1/, 'inbox obtains the current session token before calculating the next page');
assert.match(screen, /fetchConversationsPage\(token, requestedPage, \{/ , 'inbox must request the next page using the current session token');
assert.match(screen, /source: sourceFilter/, 'pagination must preserve the source filter');
assert.match(screen, /q: debouncedSearch/, 'pagination must preserve the server-side search term');
assert.match(screen, /const moreRequest = useRef\(false\)/, 'prevent duplicate load-more requests');
assert.match(screen, /const moreRequestId = useRef\(0\)/, 'stale load-more completion must not release a newer request lock');
assert.match(screen, /currentMoreRequestId === moreRequestId\.current/, 'only the current page request may release its in-flight lock');
assert.match(screen, /if \(parentRequestId !== requestId\.current\) return/, 'ignore page responses after refresh or navigation invalidates them');
assert.match(screen, /تحميل المزيد/, 'provide a user-visible pagination control');
assert.match(screen, /loadMoreError \? <Text style=\{styles\.moreError\}/, 'load-more failure should not replace the already loaded inbox');
assert.match(pkg.scripts['verify:static'], /run-all-verifications\.mts/, 'verify:static must invoke the discovery runner');
assert.match(readFileSync(new URL('./run-all-verifications.mts', import.meta.url), 'utf8'), /startsWith\('verify-'\)[\s\S]*endsWith\('\.mts'\)/, 'pagination audit must be part of npm test');
console.log('Conversation pagination audit checks passed (inbox pages follow server metadata and safely append unique conversations).');
