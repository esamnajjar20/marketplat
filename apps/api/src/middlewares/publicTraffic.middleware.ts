import type { NextFunction, Request, Response } from 'express';
import { markPublicTraffic } from '../bootstrap/cacheWarmup';

/** Records that real API traffic exists so the cache keep-warm loop knows when to pause. */
export function publicTrafficMiddleware(_req: Request, _res: Response, next: NextFunction): void {
  markPublicTraffic();
  next();
}
