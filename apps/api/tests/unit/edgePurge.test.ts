/**
 * Edge cache purge by Cache-Tag + purge-aware edge TTLs.
 *
 * The tag literals below are pinned identically in
 * workers/cf-api-proxy/cache-policy.test.mts — if one side changes the tag
 * vocabulary, BOTH tests must change or purges silently stop matching.
 */
import type { Request, Response, NextFunction } from 'express';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

type EdgeModule = typeof import('../../src/shared/cache/edgePurge');

let outboxPrismaMock: { outboxEvent: { create: jest.Mock; updateMany: jest.Mock } };

const loadEdge = (edgePurge: Record<string, unknown>): EdgeModule => {
  let mod!: EdgeModule;
  jest.resetModules();
  jest.isolateModules(() => {
    const instanceMock = {
      outboxEvent: {
        create: jest.fn().mockResolvedValue({ id: 'edge-purge-event-1' }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    outboxPrismaMock = instanceMock;
    // Bind this instance's mock by value so later loadEdge() calls cannot swap it.
    jest.doMock('../../src/config/prisma', () => ({ prisma: instanceMock }));
    jest.doMock('../../src/config/env', () => ({ env: { edgePurge } }));
    jest.doMock('../../src/shared/observability/logger', () => ({
      logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
    }));
    mod = require('../../src/shared/cache/edgePurge');
  });
  return mod;
};

const ENABLED = { enabled: true, zoneId: 'zone123', apiToken: 'tok', workerPurgeUrl: '', workerPurgeToken: '' };
const DISABLED = { enabled: false, zoneId: '', apiToken: '', workerPurgeUrl: '', workerPurgeToken: '' };
const WORKER_CACHE_ENABLED = { enabled: true, zoneId: '', apiToken: '', workerPurgeUrl: 'https://api.example.com/__purge__', workerPurgeToken: 's'.repeat(32) };
const BOTH_ENABLED = { enabled: true, zoneId: 'zone123', apiToken: 'tok', workerPurgeUrl: 'https://api.example.com/__purge__', workerPurgeToken: 's'.repeat(32) };
const NEXT_CACHE_ENABLED = { enabled: true, zoneId: '', apiToken: '', workerPurgeUrl: '', workerPurgeToken: '', nextRevalidationUrl: 'https://marketplat.example/api/internal/cache/revalidate', nextRevalidationSecret: 'a'.repeat(40) };

describe('edge tag vocabulary (parity with the Worker)', () => {
  const edge = loadEdge(DISABLED);

  it('city tags use the same normalisation as the Worker', () => {
    expect(edge.cityTagValue('غزة')).toBe('%D8%BA%D8%B2%D8%A9');
    expect(edge.cityTagValue('خان يونس')).toBe('%D8%AE%D8%A7%D9%86-%D9%8A%D9%88%D9%86%D8%B3');
    expect(edge.cityTagValue('  خان   يونس ')).toBe(edge.cityTagValue('خان يونس'));
  });

  it('hide: ad detail + its city + unfiltered lists + home + search', () => {
    expect(edge.adEdgeTags({ adId: '12345', city: 'غزة', kind: 'hide' }).sort()).toEqual(
      ['ad:12345', 'city:%D8%BA%D8%B2%D8%A9', 'city:any', 'route:home', 'route:search'].sort()
    );
  });

  it('edit: no home/search purge; previous city is purged too', () => {
    expect(
      edge.adEdgeTags({ adId: '9', city: 'رفح', prevCity: 'غزة', kind: 'edit' }).sort()
    ).toEqual(['ad:9', 'city:%D8%BA%D8%B2%D8%A9', 'city:%D8%B1%D9%81%D8%AD', 'city:any'].sort());
  });

  it('city-less ad: only unfiltered lists + detail', () => {
    expect(edge.adEdgeTags({ adId: '9', city: null }).sort()).toEqual(['ad:9', 'city:any']);
  });

  it('unknown city cannot be targeted: purge every ads response', () => {
    expect(edge.adEdgeTags({ kind: 'edit' })).toEqual(['route:ads']);
    expect(edge.adEdgeTags({ adId: '9', kind: 'create' }).sort()).toEqual(
      ['route:ads', 'route:home', 'route:search'].sort()
    );
    expect(edge.adEdgeTags().sort()).toEqual(['route:ads']);
  });
});

describe('worker purge credential validation', () => {
  it('does not enable the Worker purge target with a short token', () => {
    const edge = loadEdge({
      enabled: true,
      zoneId: '',
      apiToken: '',
      workerPurgeUrl: 'https://api.example.com/__purge__',
      workerPurgeToken: 'too-short',
    });
    expect(edge.isWorkerCachePurgeEnabled()).toBe(false);
    expect(edge.isEdgePurgeEnabled()).toBe(false);
  });

  it('keeps a separately configured valid purge target enabled when the Worker token is short', () => {
    const edge = loadEdge({
      enabled: true,
      zoneId: 'zone123',
      apiToken: 'zone-token',
      workerPurgeUrl: 'https://api.example.com/__purge__',
      workerPurgeToken: 'too-short',
    });
    expect(edge.isWorkerCachePurgeEnabled()).toBe(false);
    expect(edge.isEdgePurgeEnabled()).toBe(true);
  });
});

describe('durable purge outbox routing', () => {
  it('processes EDGE_CACHE_PURGE in Express as fallback while Go claims it only when configured', () => {
    const workerSource = readFileSync(join(__dirname, '../../src/shared/outbox/outbox.worker.ts'), 'utf8');
    const goWorker = readFileSync(join(__dirname, '../../../go-worker/internal/outboxworker/worker.go'), 'utf8');
    const goEvents = readFileSync(join(__dirname, '../../../go-worker/internal/outboxevents/events.go'), 'utf8');
    const goStatus = readFileSync(join(__dirname, '../../../go-worker/cmd/server/outbox_handlers.go'), 'utf8');
    expect(workerSource).toContain("event.eventType === 'EDGE_CACHE_PURGE'");
    expect(workerSource).toContain('await processEdgeCachePurgeEvent(event, workerId)');
    // Go consumes purge events natively, but only claims them when the purge
    // transport is configured on the Go service; otherwise they stay with the
    // Express fallback path asserted above.
    expect(goEvents).toContain('EdgeCachePurgeEvent = "EDGE_CACHE_PURGE"');
    expect(goWorker).toContain('claimableEventTypes');
    expect(goWorker).toContain('outboxevents.EdgeCachePurgeEvent');
    expect(goStatus).toContain('AND "availableAt" <= NOW()');
  });

  it('persists the purge intent before handing the request to the API router', () => {
    // The intent logic lives in bootstrap/publicCacheInvalidation.middleware.ts,
    // which app.ts mounts on /api/v1 before the router.
    const appSource = readFileSync(join(__dirname, '../../src/app.ts'), 'utf8');
    const mwSource = readFileSync(join(__dirname, '../../src/bootstrap/publicCacheInvalidation.middleware.ts'), 'utf8');
    const mountAt = appSource.indexOf("app.use('/api/v1', publicCacheInvalidation)");
    const routerAt = appSource.indexOf("app.use('/api/v1', router)");
    expect(mountAt).toBeGreaterThan(-1);
    expect(routerAt).toBeGreaterThan(mountAt);
    expect(mwSource).toContain('purgeIntentId = await createEdgePurgeIntent(tags)');
    expect(mwSource).toContain("res.once('finish'");
    expect(mwSource).toContain('activateEdgePurgeIntent(intentId, shouldPurge)');
  });
});

describe('purgeEdgeTags transport', () => {
  const realFetch = global.fetch;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ success: true }) });
    global.fetch = fetchMock as unknown as typeof fetch;
  });
  afterEach(() => {
    global.fetch = realFetch;
    jest.useRealTimers();
  });

  it('persists a delayed write-ahead purge intent and activates it only after a successful mutation', async () => {
    const edge = loadEdge(WORKER_CACHE_ENABLED);
    // loadEdge() reassigns the shared mock on every call (several run at describe time),
    // so bind this module instance's mock now.
    const outboxMock = outboxPrismaMock;
    const before = Date.now();
    const eventId = await edge.createEdgePurgeIntent(['route:ads', 'route:search', 'route:ads']);
    expect(eventId).toBe('edge-purge-event-1');
    expect(outboxMock.outboxEvent.create).toHaveBeenCalledTimes(1);
    const createArgs = outboxMock.outboxEvent.create.mock.calls[0][0];
    expect(createArgs.data.eventType).toBe('EDGE_CACHE_PURGE');
    expect(createArgs.data.payload).toEqual({ tags: ['route:ads', 'route:search'] });
    expect(createArgs.data.availableAt.getTime()).toBeGreaterThanOrEqual(before + 120_000);

    await edge.activateEdgePurgeIntent(eventId!, true);
    expect(outboxMock.outboxEvent.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: eventId, eventType: 'EDGE_CACHE_PURGE', processedAt: null },
      data: expect.objectContaining({ availableAt: expect.any(Date) }),
    }));

    await edge.activateEdgePurgeIntent(eventId!, false);
    expect(outboxMock.outboxEvent.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { id: eventId, eventType: 'EDGE_CACHE_PURGE', processedAt: null },
      data: expect.objectContaining({ processedAt: expect.any(Date) }),
    }));
  });

  it('does not create write-ahead events when no purge destination is configured', async () => {
    const edge = loadEdge(DISABLED);
    const outboxMock = outboxPrismaMock;
    await expect(edge.createEdgePurgeIntent(['route:ads'])).resolves.toBeNull();
    expect(outboxMock.outboxEvent.create).not.toHaveBeenCalled();
  });

  it('delivers durable purge tags and rejects a failed destination so the outbox can retry', async () => {
    const edge = loadEdge(WORKER_CACHE_ENABLED);
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ ok: true }) });
    await edge.deliverEdgePurgeTags(['route:ads', 'route:search']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ tags: ['route:ads', 'route:search'] });

    fetchMock.mockResolvedValue({ ok: false, status: 503, json: async () => ({ ok: false }) });
    await expect(edge.deliverEdgePurgeTags(['route:ads'])).rejects.toThrow('Durable edge cache purge failed');
  });

  it('acknowledges a permanently blocked purge (4xx) instead of retrying forever', async () => {
    const edge = loadEdge(WORKER_CACHE_ENABLED);
    // A 4xx (e.g. an expired purge token) can never succeed by retrying:
    // the outbox event must be acknowledged so the queue drains.
    fetchMock.mockResolvedValue({ ok: false, status: 403, json: async () => ({ ok: false, error: 'Forbidden' }) });
    await expect(edge.deliverEdgePurgeTags(['route:ads'])).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1); // no pointless in-call retries on 4xx
  });

  it('acknowledges purge events when purging is disabled in config', async () => {
    const edge = loadEdge(DISABLED);
    await expect(edge.deliverEdgePurgeTags(['route:ads'])).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does nothing (no outbound call) when purging is not configured', async () => {
    const edge = loadEdge(DISABLED);
    edge.purgeAdEdge({ adId: '1', city: 'غزة', kind: 'hide' });
    edge.purgeEdgeTags(['route:ads']);
    await edge.flushEdgePurge();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('coalesces a burst of writes into ONE Cloudflare call with de-duplicated tags', async () => {
    const edge = loadEdge(ENABLED);
    edge.purgeAdEdge({ adId: '1', city: 'غزة', kind: 'hide' });
    edge.purgeAdEdge({ adId: '2', city: 'غزة', kind: 'hide' });
    expect(fetchMock).not.toHaveBeenCalled(); // debounced
    await edge.flushEdgePurge();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.cloudflare.com/client/v4/zones/zone123/purge_cache');
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer tok');
    const { tags } = JSON.parse(init.body);
    expect([...tags].sort()).toEqual(
      ['ad:1', 'ad:2', 'city:%D8%BA%D8%B2%D8%A9', 'city:any', 'route:home', 'route:search'].sort()
    );
  });

  it('purges the native Workers Cache by tags through the authenticated Worker endpoint', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ ok: true, purgedTags: 2 }) });
    const edge = loadEdge(WORKER_CACHE_ENABLED);
    edge.purgeEdgeTags(['ad:1', 'route:ads']);
    await edge.flushEdgePurge();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.example.com/__purge__');
    expect(init.headers['x-purge-token']).toBe('s'.repeat(32));
    expect(JSON.parse(init.body)).toEqual({ tags: ['ad:1', 'route:ads'] });
  });

  it('sends an HMAC-signed tag batch to the Next.js Data Cache endpoint', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ ok: true }) });
    const edge = loadEdge(NEXT_CACHE_ENABLED);
    edge.purgeEdgeTags(['route:products', 'product:product-1']);
    await edge.flushEdgePurge();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(NEXT_CACHE_ENABLED.nextRevalidationUrl);
    expect(init.method).toBe('POST');
    expect(init.headers['content-type']).toBe('application/json');
    const timestamp = init.headers['x-marketplat-timestamp'];
    const body = init.body as string;
    const expected = createHmac('sha256', NEXT_CACHE_ENABLED.nextRevalidationSecret)
      .update(`${timestamp}.${body}`)
      .digest('hex');
    expect(init.headers['x-marketplat-signature']).toBe(`sha256=${expected}`);
    expect(JSON.parse(body)).toEqual({ tags: ['route:products', 'product:product-1'] });
  });

  it('keeps the Next.js target disabled unless both URL and secret exist', async () => {
    const edge = loadEdge({ ...NEXT_CACHE_ENABLED, nextRevalidationSecret: '' });
    edge.purgeEdgeTags(['route:products']);
    await edge.flushEdgePurge();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('purges both native Worker Cache and zone cache when both targets are configured', async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ ok: true, purgedTags: 1 }) })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ success: true }) });
    const edge = loadEdge(BOTH_ENABLED);
    edge.purgeEdgeTags(['route:ads']);
    await edge.flushEdgePurge();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('flushes by itself after the coalescing window', async () => {
    jest.useFakeTimers();
    const edge = loadEdge(ENABLED);
    edge.purgeEdgeTags(['route:ads']);
    expect(fetchMock).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1100);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('splits more than 30 tags into several calls (Cloudflare limit)', async () => {
    const edge = loadEdge(ENABLED);
    edge.purgeEdgeTags(Array.from({ length: 65 }, (_, i) => `ad:${i}`));
    await edge.flushEdgePurge();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const sizes = fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body).tags.length);
    expect(sizes).toEqual([30, 30, 5]);
  });

  it('does not treat HTTP 200 with malformed or missing success payload as a completed purge', async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ message: 'accepted' }) })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => { throw new Error('invalid JSON'); } })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ success: false }) })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ success: true }) });
    const edge = loadEdge(ENABLED);
    edge.purgeEdgeTags(['route:ads']);
    await edge.flushEdgePurge();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await edge.flushEdgePurge();
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('retains tags when Cloudflare returns HTTP 200 with success:false, then retries on next flush', async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ success: false, errors: [{ code: 10000 }] }) })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ success: false, errors: [{ code: 10000 }] }) })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ success: false, errors: [{ code: 10000 }] }) })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ success: true, errors: [] }) });
    const edge = loadEdge(ENABLED);
    edge.purgeEdgeTags(['route:ads']);
    await edge.flushEdgePurge();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await edge.flushEdgePurge();
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(JSON.parse(fetchMock.mock.calls[3][1].body).tags).toEqual(['route:ads']);
  });

  it('backs off permanent 4xx responses instead of retrying them every 30 seconds', async () => {
    jest.useFakeTimers();
    fetchMock.mockResolvedValue({ ok: false, status: 403 });
    const edge = loadEdge(ENABLED);
    edge.purgeEdgeTags(['route:ads']);
    await expect(edge.flushEdgePurge()).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(30_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(270_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('purgeReferenceKv posts to the Worker with the shared token', () => {
    const edge = loadEdge({
      ...ENABLED,
      workerPurgeUrl: 'https://api.example.com/__purge__',
      workerPurgeToken: 's'.repeat(32),
    });
    edge.purgeReferenceKv();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.example.com/__purge__');
    expect(init.headers['x-purge-token']).toBe('s'.repeat(32));
  });

  it('treats HTTP 200 without an explicit ok:true as a failed KV purge', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ success: true }) });
    const edge = loadEdge({
      ...ENABLED,
      workerPurgeUrl: 'https://api.example.com/__purge__',
      workerPurgeToken: 's'.repeat(32),
    });
    edge.purgeReferenceKv();
    await new Promise(resolve => setImmediate(resolve));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('purgeReferenceKv is a no-op without URL + token', () => {
    loadEdge(ENABLED).purgeReferenceKv();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('purge-aware edge TTL (only safe once purging works)', () => {
  it('keeps the policy value while purging is off', () => {
    const edge = loadEdge(DISABLED);
    expect(edge.purgeAwareSharedMaxAge('adsDetail', 120)).toBe(120);
    expect(edge.purgeAwareSharedMaxAge('adsList', undefined)).toBeUndefined();
    expect(edge.purgeAwareSharedMaxAge('staticDetail', 240)).toBe(240);
    expect(edge.purgeAwareSharedMaxAge('publicList', 120)).toBe(120);
  });

  it('does not raise ads TTLs for a zone-only purge on a workers.dev Worker', () => {
    const edge = loadEdge(ENABLED);
    expect(edge.purgeAwareSharedMaxAge('adsDetail', 120)).toBe(120);
    expect(edge.purgeAwareSharedMaxAge('adsList', 120)).toBe(120);
    expect(edge.purgeAwareSharedMaxAge('staticDetail', 240)).toBe(240);
  });

  it('raises ads and static-detail TTLs only when the native Worker purge path is configured', () => {
    const edge = loadEdge(WORKER_CACHE_ENABLED);
    expect(edge.purgeAwareSharedMaxAge('adsDetail', 120)).toBe(3600);
    expect(edge.purgeAwareSharedMaxAge('adsList', 120)).toBe(600);
    expect(edge.purgeAwareSharedMaxAge('adsList', 9999)).toBe(9999);
    expect(edge.purgeAwareSharedMaxAge('staticDetail', 240)).toBe(600);
    expect(edge.purgeAwareSharedMaxAge('publicList', 120)).toBe(600);
  });

  const header = (mw: (q: Request, r: Response, n: NextFunction) => void): string => {
    const setHeader = jest.fn();
    const vary = jest.fn();
    mw({ headers: {} } as Request, { setHeader, vary } as unknown as Response, jest.fn());
    return setHeader.mock.calls.find(([k]) => k === 'Cache-Control')![1] as string;
  };

  const loadCache = (edgePurge: Record<string, unknown>) => {
    let CACHE!: typeof import('../../src/middlewares/cacheControl.middleware').CACHE;
    jest.isolateModules(() => {
      jest.doMock('../../src/config/env', () => ({ env: { edgePurge } }));
      jest.doMock('../../src/shared/observability/logger', () => ({
        logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
      }));
      CACHE = require('../../src/middlewares/cacheControl.middleware').CACHE;
    });
    return CACHE;
  };

  it('ADS_* presets are byte-identical to LIVE while purging is off; static details retain the previous shared TTL', () => {
    const CACHE = loadCache(DISABLED);
    expect(header(CACHE.ADS_LIST)).toBe(header(CACHE.LIVE));
    expect(header(CACHE.ADS_DETAIL)).toBe(header(CACHE.LIVE));
    expect(header(CACHE.STATIC_DETAIL)).toMatch(/max-age=120, s-maxage=180, stale-while-revalidate=600$/);
    expect(header(CACHE.PUBLIC_LIST)).toBe(header(CACHE.LIVE));
  });

  it('ADS_* presets lengthen ONLY s-maxage when purging is on; other routes are untouched', () => {
    const CACHE = loadCache(WORKER_CACHE_ENABLED);
    expect(header(CACHE.ADS_DETAIL)).toMatch(/max-age=30, s-maxage=3600, stale-while-revalidate=120$/);
    expect(header(CACHE.ADS_LIST)).toMatch(/max-age=30, s-maxage=600, stale-while-revalidate=120$/);
    expect(header(CACHE.STATIC_DETAIL)).toMatch(/max-age=120, s-maxage=600, stale-while-revalidate=600$/);
    expect(header(CACHE.PUBLIC_LIST)).toMatch(/max-age=30, s-maxage=600, stale-while-revalidate=120$/);
    expect(header(CACHE.LIVE)).not.toMatch(/s-maxage=(600|3600)/);
    expect(header(CACHE.MEDIUM)).not.toMatch(/s-maxage=3600/);
  });
});
