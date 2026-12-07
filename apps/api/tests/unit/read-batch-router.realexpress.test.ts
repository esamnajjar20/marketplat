jest.mock('../../src/shared/errors/errorResponse', () => ({ sendApiError: jest.fn() }));
import express from 'express';
import { createReadBatchHandler } from '../../src/shared/http/readBatchRouter';

const mkRes = () => { const r: any = { setHeader: jest.fn(), status: jest.fn(() => r), json: jest.fn(() => r) }; return r; };

describe('readBatchRouter with a real express router', () => {
  it('a route that answers without calling next() resolves immediately with its real response', async () => {
    const router = express.Router();
    router.get('/users/me', (req, res) => { res.status(201).json({ q: req.query.v, m: req.method }); });
    router.post('/users/me', (_req, res) => { res.json({ wrong: true }); });
    const res = mkRes();
    const t0 = Date.now();
    await Promise.resolve(createReadBatchHandler(router)({ body: { requests: [{ id: 'a', url: '/users/me', params: { v: 7 } }, { id: 'b', url: '/products/1' }] }, headers: {} } as any, res, jest.fn()));
    const r = res.json.mock.calls[0][0].data.responses;
    expect(r.a).toMatchObject({ status: 201, body: { q: '7', m: 'GET' } });
    expect(r.b.status).toBe(500); // unmatched route: router falls through with no response
    expect(Date.now() - t0).toBeLessThan(700);
  });
});
