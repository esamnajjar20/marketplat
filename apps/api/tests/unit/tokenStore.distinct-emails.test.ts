import { EventEmitter } from 'events';

const mockRedis: any = {
  eval: jest.fn(), get: jest.fn(), exists: jest.fn(), zrange: jest.fn(), mget: jest.fn(), setex: jest.fn(),
  publish: jest.fn(), del: jest.fn(), pipeline: jest.fn(), duplicate: jest.fn(),
};
jest.mock('../../src/config/redis', () => ({ sessionRedis: mockRedis }));
jest.mock('../../src/config/env', () => ({ env: { jwt: { refreshExpiresInSeconds: 1000 } } }));
jest.mock('../../src/shared/observability/logger', () => ({ logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() } }));

import * as ts from '../../src/shared/auth/tokenStore';
import { hashToken } from '../../src/shared/locks/refreshLock';
import { logger } from '../../src/shared/observability/logger';

const { tokenStore } = ts;
const mkPipe = (results: any) => {
  const p: any = { exec: jest.fn().mockResolvedValue(results) };
  for (const m of ['incr', 'expire', 'sadd', 'scard', 'get']) p[m] = jest.fn(() => p);
  return p;
};

beforeEach(() => { jest.resetAllMocks(); });

describe('incrementFailedLogins distinct email count', () => {
  it('increments counters with expiries and reads results', async () => {
    const p = mkPipe([[null, 3], [null, 1], [null, 7], [null, 1], [null, 1], [null, 1], [null, 4]]);
    mockRedis.pipeline.mockReturnValue(p);
    expect(await tokenStore.incrementFailedLogins('a@b.c', '1.1.1.1')).toEqual({ emailAttempts: 3, ipAttempts: 7, ipDistinctEmails: 4 });
    expect(p.incr.mock.calls).toEqual([['failed_login_email:a@b.c'], ['failed_login_ip:1.1.1.1']]);
    expect(p.expire.mock.calls).toEqual([['failed_login_email:a@b.c', 900], ['failed_login_ip:1.1.1.1', 3600], ['failed_login_ips:1.1.1.1', 3600]]);
    expect(p.sadd).toHaveBeenCalledWith('failed_login_ips:1.1.1.1', 'a@b.c');
  });
  it('missing values default to zero', async () => {
    mockRedis.pipeline.mockReturnValue(mkPipe([[null, null], [null, 1], [null, null], [null, 1], [null, 1], [null, 1], [null, null]]));
    expect(await tokenStore.incrementFailedLogins('e', 'i')).toEqual({ emailAttempts: 0, ipAttempts: 0, ipDistinctEmails: 0 });
  });
});
