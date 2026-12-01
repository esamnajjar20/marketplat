#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

const ROOT = path.resolve(import.meta.dirname, '..');
const APP_DIR = path.join(ROOT, 'app');

function args(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const next = argv[i + 1];
    if (typeof next !== 'undefined' && !next.startsWith('--')) {
      out[token.slice(2)] = next;
      i += 1;
    } else {
      out[token.slice(2)] = 'true';
    }
  }
  return out;
}

function toRoutePath(relativeDirectory) {
  const parts = relativeDirectory.split(path.sep).filter(Boolean);
  const visible = parts.filter((part) => {
    if (/^\(.+\)$/.test(part)) return false; // Next.js route group
    if (part.startsWith('@')) return false; // parallel route slot
    if (part === '.') return false;
    return true;
  });
  return visible.length ? `/${visible.join('/')}` : '/';
}

function routeGroup(relativeFile) {
  const normalized = relativeFile.split(path.sep).join('/');
  if (normalized.startsWith('(admin)/') || normalized.includes('/(admin)/')) return 'admin';
  if (normalized.startsWith('(protected)/') || normalized.includes('/(protected)/')) return 'protected';
  if (normalized.startsWith('(auth)/') || normalized.includes('/(auth)/')) return 'auth';
  if (normalized.startsWith('(public)/') || normalized.includes('/(public)/')) return 'public';
  return 'system';
}

function routeName(routePath, group) {
  if (routePath === '/') return `${group}:home`;
  return `${group}:${routePath
    .replace(/^\//, '')
    .replace(/\[\[?\.\.\.[^\]]+\]\]?/g, 'catch-all')
    .replace(/\[[^\]]+\]/g, 'dynamic')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '')}`;
}

function toPattern(routePath) {
  const escaped = routePath.split('/').map((segment) => {
    if (/^\[\[\.\.\.[^\]]+\]\]$/.test(segment)) return '(?:.+)?';
    if (/^\[\.\.\.[^\]]+\]$/.test(segment)) return '.+';
    if (/^\[[^\]]+\]$/.test(segment)) return '[^/]+';
    return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }).join('/');
  return new RegExp(`^${escaped}/?$`);
}

async function walk(dir) {
  const found = [];
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const absolute = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...await walk(absolute));
    else if (/^page\.(tsx?|jsx?)$/.test(entry.name)) found.push(absolute);
  }
  return found;
}


async function main() {
  const options = args(process.argv);
  const targetValue = options.target;
  const outFile = options.out || path.join(ROOT, 'load-tests', 'generated-routes.json');
  const parsedDynamicLimit = Number(options['dynamic-limit'] ?? 60);
  const dynamicLimit = Number.isFinite(parsedDynamicLimit) ? Math.max(0, Math.min(200, Math.floor(parsedDynamicLimit))) : 60;
  const includeAdmin = options['include-admin'] === 'true';
  const extraPaths = String(options['extra-paths'] || '').split(',').map((value) => value.trim()).filter(Boolean);
  if (!targetValue) throw new Error('Missing --target');
  const target = new URL(targetValue);
  const origin = target.origin;

  const pageFiles = await walk(APP_DIR);
  const routes = [];
  const dynamicPatterns = [];
  const excluded = [];

  for (const file of pageFiles) {
    const relative = path.relative(APP_DIR, path.dirname(file));
    const urlPath = toRoutePath(relative).replace(/\/{2,}/g, '/');
    const group = routeGroup(path.relative(APP_DIR, file));
    const name = routeName(urlPath, group);
    if (group === 'admin' && !includeAdmin) {
      excluded.push({ path: urlPath, group, reason: 'admin routes disabled by workflow input' });
      continue;
    }
    const entry = { name, path: urlPath, template: urlPath, group, source: 'next-app-router', dynamic: /\[[^\]]+\]/.test(urlPath) };
    if (entry.dynamic) dynamicPatterns.push(entry);
    else routes.push(entry);
  }

  // Include common query variants that exercise the frontend search page without writes.
  if (routes.some((route) => route.path === '/search')) {
    for (const [name, query] of [['search-latin', 'phone'], ['search-arabic', 'هاتف']]) {
      routes.push({ name, path: `/search?q=${encodeURIComponent(query)}`, template: '/search', group: 'public', source: 'safe-read-query-variant', dynamic: false });
    }
  }

  // Non-page public resources served by the frontend deployment.
  const publicResources = [
    { path: '/robots.txt', name: 'system:robots' },
    { path: '/manifest.webmanifest', name: 'system:manifest' },
    { path: '/favicon.ico', name: 'system:favicon' },
    {
      path: '/.well-known/assetlinks.json',
      name: 'system:assetlinks',
      optionalWhenUnconfigured: {
        status: 503,
        error: 'Android App Links are not verified until ANDROID_APP_LINK_SHA256_CERT_FINGERPRINTS is configured.',
      },
    },
    {
      path: '/.well-known/apple-app-site-association',
      name: 'system:apple-app-site-association',
      optionalWhenUnconfigured: {
        status: 503,
        error: 'Universal Links are not verified until APPLE_TEAM_ID is configured.',
      },
    },
  ];
  for (const resource of publicResources) {
    routes.push({
      name: resource.name,
      path: resource.path,
      template: resource.path,
      group: 'system',
      source: 'frontend-public-resource',
      dynamic: false,
      ...(resource.optionalWhenUnconfigured ? { optionalWhenUnconfigured: resource.optionalWhenUnconfigured } : {}),
    });
  }

  // Optional route seeds are explicit, same-origin page paths. No API or sitemap
  // endpoint is fetched during preparation: MarketPlat's dynamic sitemap can
  // fan out into many backend requests on a cold cache.
  const seededDynamicRoutes = [];
  const seen = new Set(routes.map((route) => route.path));
  for (const candidate of extraPaths) {
    if (dynamicLimit === 0) break;
    if (!candidate.startsWith('/') || candidate.startsWith('//') || candidate.includes('\\')) {
      throw new Error(`Invalid additional page path: ${candidate}`);
    }
    const parsed = new URL(candidate, origin);
    if (parsed.origin !== origin || parsed.pathname === '/api' || parsed.pathname.startsWith('/api/')) {
      throw new Error(`Additional route must be a same-origin Frontend page path, not an API path: ${candidate}`);
    }
    const matching = dynamicPatterns.find((pattern) => toPattern(pattern.template).test(parsed.pathname));
    if (!matching) throw new Error(`Additional path does not match a discovered dynamic Next.js page route: ${candidate}`);
    const value = `${parsed.pathname}${parsed.search}`;
    if (seen.has(value)) continue;
    seen.add(value);
    seededDynamicRoutes.push({ name: `${matching.name}:seed-${seededDynamicRoutes.length + 1}`, path: value, template: matching.template, group: matching.group, source: 'manual-route-seed', dynamic: true });
    if (seededDynamicRoutes.length >= dynamicLimit) break;
  }

  const allRoutes = [...routes, ...seededDynamicRoutes].sort((a, b) => a.group.localeCompare(b.group) || a.path.localeCompare(b.path));
  if (allRoutes.length === 0) throw new Error('No frontend routes were discovered.');
  const report = {
    generatedAt: new Date().toISOString(),
    target: origin,
    routeCount: allRoutes.length,
    staticRouteCount: routes.length,
    dynamicPatternCount: dynamicPatterns.length,
    seededDynamicRouteCount: seededDynamicRoutes.length,
    dynamicPatterns: dynamicPatterns.map(({ name, template, group }) => ({ name, template, group })),
    unresolvedDynamicPatterns: dynamicPatterns.filter((pattern) => !seededDynamicRoutes.some((route) => route.template === pattern.template)).map(({ name, template, group }) => ({ name, template, group, reason: 'will be resolved from server-rendered same-origin links; otherwise needs a real ID/slug seed' })),
    excludedRoutes: excluded,
    dynamicDiscovery: 'No sitemap/API fetch during preparation. Dynamic URLs are collected from same-origin links rendered by public Frontend pages, plus optional explicit route seeds.',
    routes: allRoutes,
  };
  await fs.mkdir(path.dirname(path.resolve(outFile)), { recursive: true });
  await fs.writeFile(outFile, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`Frontend route inventory: ${allRoutes.length} routes (${routes.length} static/resources + ${seededDynamicRoutes.length} explicit dynamic seeds).`);
  console.log(`Dynamic patterns to discover from rendered links: ${dynamicPatterns.length}`);
  console.log(`Admin routes excluded: ${excluded.length}`);
  console.log(`Dynamic templates: ${dynamicPatterns.length}; explicit dynamic seeds: ${seededDynamicRoutes.length}`);
  console.log(`Wrote ${outFile}`);
}

main().catch((error) => {
  console.error(`Frontend route preparation failed: ${error instanceof Error ? error.stack : error}`);
  process.exitCode = 1;
});
