jest.mock('../../src/modules/engagement/follows/follows.service', () => ({
  followsService: {
    getUserFollowers: jest.fn(),
    getUserFollowing: jest.fn(),
    getFollowers: jest.fn(),
    getFollowing: jest.fn(),
  },
}));
import { followsController } from '../../src/modules/engagement/follows/follows.controller';
import { followsService } from '../../src/modules/engagement/follows/follows.service';
import { NotFoundError } from '../../src/shared/errors/NotFoundError';

const svc = followsService as unknown as Record<string, jest.Mock>;
const mkRes = () => {
  const res: any = {};
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  return res;
};
const req = (id: string): any => ({ params: { id }, query: { page: '1', limit: '20' } });

describe('public follower/following lists use the account-gated service methods', () => {
  beforeEach(() => jest.clearAllMocks());

  it.each([
    ['userFollowers', 'getUserFollowers'],
    ['userFollowing', 'getUserFollowing'],
  ])('%s delegates to %s and not to the ungated generic reader', async (handler, method) => {
    svc[method].mockResolvedValue({ items: [], meta: { total: 0, page: 1, limit: 20, totalPages: 0 } });
    const res = mkRes();
    const next = jest.fn();
    await (followsController as any)[handler](req('cabc123'), res, next);
    expect(svc[method]).toHaveBeenCalledWith('cabc123', 1, 20);
    expect(svc.getFollowers).not.toHaveBeenCalled();
    expect(svc.getFollowing).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it.each([
    ['userFollowers', 'getUserFollowers'],
    ['userFollowing', 'getUserFollowing'],
  ])('%s forwards USER_NOT_FOUND so the page can render a 404', async (handler, method) => {
    const err = new NotFoundError('User not found', 'USER_NOT_FOUND');
    svc[method].mockRejectedValue(err);
    const res = mkRes();
    const next = jest.fn();
    await (followsController as any)[handler](req('missing'), res, next);
    expect(next).toHaveBeenCalledWith(err);
    expect(res.json).not.toHaveBeenCalled();
  });
});
