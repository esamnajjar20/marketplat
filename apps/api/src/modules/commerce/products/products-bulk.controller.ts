import type { NextFunction, Request, Response } from 'express';
import { requireUser } from '../../../shared/auth/requireUser';
import { successResponse } from '../../../shared/types/api-response.types';
import { requireStoreAccessForProducts } from '../stores/store-members.service';
import { streamCsvWithGoFallback } from '../../../shared/go-worker/streamCsvWithFallback';
import {
  importProductInventoryCsv,
  streamStoreProductsCsv,
} from './products-inventory-csv';
import { BadRequestError } from '../../../shared/errors/BadRequestError';
import {
  bulkPriceSchema,
  bulkUpdatePrices,
  getStaleProducts,
  staleProductsQuerySchema,
} from './products-insights';

export const productsBulkController = {
  exportCatalog: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = requireUser(req);
      const storeId = typeof req.query.storeId === 'string' ? req.query.storeId.trim() : '';
      if (!storeId) throw new BadRequestError('storeId is required.', 'STORE_ID_REQUIRED');
      const store = await requireStoreAccessForProducts(user.userId, 'manageProducts', storeId);
      await streamCsvWithGoFallback({
        jobName: 'seller-products-csv',
        path: '/internal/exports/products.csv',
        filename: 'products.csv',
        query: { storeId: store.id },
        timeoutMs: 9 * 60_000,
        response: res,
        runExpressFallback: async () => streamStoreProductsCsv(store.id),
      });
    } catch (error) {
      next(error);
    }
  },

  staleProducts: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = requireUser(req);
      const { query } = staleProductsQuerySchema.parse({ query: req.query });
      const report = await getStaleProducts(user.userId, query);
      res.status(200).json(successResponse('Stale products fetched', report));
    } catch (error) {
      next(error);
    }
  },

  bulkPrice: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = requireUser(req);
      const { body } = bulkPriceSchema.parse({ body: req.body });
      const result = await bulkUpdatePrices(user.userId, body);
      res.status(200).json(successResponse('Bulk price update completed', result));
    } catch (error) {
      next(error);
    }
  },

  importInventory: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = requireUser(req);
      const storeId = typeof req.query.storeId === 'string' ? req.query.storeId.trim() : '';
      if (!storeId) throw new BadRequestError('storeId is required.', 'STORE_ID_REQUIRED');
      if (typeof req.body !== 'string') {
        throw new BadRequestError(
          'Send the CSV document with Content-Type: text/csv.',
          'PRODUCT_IMPORT_CSV_BODY_REQUIRED'
        );
      }
      const result = await importProductInventoryCsv(user.userId, storeId, req.body);
      res.status(200).json(successResponse('Product inventory import completed', result));
    } catch (error) {
      next(error);
    }
  },
};
