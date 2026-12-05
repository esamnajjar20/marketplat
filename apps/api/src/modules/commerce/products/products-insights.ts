import { z } from 'zod';
import { prisma } from '../../../config/prisma';
import { AppError } from '../../../shared/errors/AppError';
import { BadRequestError } from '../../../shared/errors/BadRequestError';
import { requireStoreAccessForProducts } from '../stores/store-members.service';
import { productsService } from './products.service';
import type { UpdateProductInput } from './products.validation';

// ---------------------------------------------------------------------------
// Stale products: ACTIVE products older than `days` with no sale line and no
// marketplace order line inside the window. Suggests a discount that grows
// with how long the product has been idle.
// ---------------------------------------------------------------------------
export const staleProductsQuerySchema = z.object({
  query: z.object({
    storeId: z.string().min(1).max(128),
    days: z.coerce.number().int().min(7).max(365).default(30),
    limit: z.coerce.number().int().min(1).max(200).default(100),
  }),
});

export function suggestedDiscountPercent(idleDays: number): number {
  if (idleDays >= 90) return 20;
  if (idleDays >= 60) return 15;
  return 10;
}

export async function getStaleProducts(
  userId: string,
  query: z.infer<typeof staleProductsQuerySchema>['query']
) {
  const store = await requireStoreAccessForProducts(userId, 'manageProducts', query.storeId);
  const now = new Date();
  const cutoff = new Date(now.getTime() - query.days * 86_400_000);

  const products = await prisma.product.findMany({
    where: {
      storeId: store.id,
      status: 'ACTIVE',
      createdAt: { lte: cutoff },
      saleItems: { none: { createdAt: { gte: cutoff } } },
      orderItems: { none: { createdAt: { gte: cutoff } } },
    },
    select: {
      id: true,
      name: true,
      images: true,
      price: true,
      discountPrice: true,
      stockQuantity: true,
      createdAt: true,
      saleItems: { select: { createdAt: true }, orderBy: { createdAt: 'desc' }, take: 1 },
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: query.limit,
  });

  const items = products.map(product => {
    const lastSoldAt = product.saleItems[0]?.createdAt ?? null;
    const idleSince = lastSoldAt ?? product.createdAt;
    const idleDays = Math.floor((now.getTime() - idleSince.getTime()) / 86_400_000);
    const percent = suggestedDiscountPercent(idleDays);
    const price = Number(product.price);
    return {
      id: product.id,
      name: product.name,
      image: product.images[0] ?? null,
      price,
      discountPrice: product.discountPrice === null ? null : Number(product.discountPrice),
      stockQuantity: product.stockQuantity,
      lastSoldAt,
      idleDays,
      suggestedDiscountPercent: percent,
      suggestedPrice: Math.round(price * (1 - percent / 100) * 100) / 100,
    };
  });
  return { storeId: store.id, days: query.days, total: items.length, items };
}

// ---------------------------------------------------------------------------
// Bulk price update: raise/lower `price` for a set of products by a percentage
// or a fixed amount. Each product goes through productsService.updateProduct so
// validation, cache invalidation and audit stay identical to a single edit.
// dryRun returns the preview without writing.
// ---------------------------------------------------------------------------
export const bulkPriceSchema = z.object({
  body: z
    .object({
      storeId: z.string().min(1).max(128),
      productIds: z.array(z.string().min(1)).min(1).max(250),
      mode: z.enum(['PERCENT', 'AMOUNT']),
      // Signed: +10 raises, -10 lowers (percent or currency units).
      value: z
        .number()
        .finite()
        .refine(v => v !== 0, { message: 'value must not be 0' }),
      dryRun: z.boolean().default(false),
    })
    .refine(v => v.mode !== 'PERCENT' || (v.value > -90 && v.value <= 500), {
      message: 'Percent must be between -90 and 500',
      path: ['value'],
    }),
});

type BulkPriceInput = z.infer<typeof bulkPriceSchema>['body'];

export function computeNewPrice(price: number, mode: 'PERCENT' | 'AMOUNT', value: number): number {
  const next = mode === 'PERCENT' ? price * (1 + value / 100) : price + value;
  return Math.round(next * 100) / 100;
}

export async function bulkUpdatePrices(userId: string, input: BulkPriceInput) {
  const store = await requireStoreAccessForProducts(userId, 'manageProducts', input.storeId);
  const ids = Array.from(new Set(input.productIds));
  const products = await prisma.product.findMany({
    where: { storeId: store.id, id: { in: ids }, status: { not: 'DELETED' } },
    select: { id: true, name: true, price: true, discountPrice: true },
  });
  if (products.length !== ids.length) {
    throw new BadRequestError(
      'Every product must exist, be non-deleted and belong to the selected store. No rows were changed.',
      'BULK_PRICE_PRODUCTS_OUTSIDE_STORE'
    );
  }

  const preview = products.map(product => {
    const oldPrice = Number(product.price);
    const newPrice = computeNewPrice(oldPrice, input.mode, input.value);
    // A stored discountPrice must stay below the new price; scale it with the same rule
    // when it would otherwise end up >= price.
    const oldDiscount = product.discountPrice === null ? null : Number(product.discountPrice);
    const keepDiscount = oldDiscount !== null && oldDiscount < newPrice;
    return {
      id: product.id,
      name: product.name,
      oldPrice,
      newPrice,
      discountPrice: keepDiscount ? oldDiscount : null,
      clearsDiscount: oldDiscount !== null && !keepDiscount,
      valid: newPrice > 0,
    };
  });

  if (preview.some(row => !row.valid)) {
    throw new BadRequestError(
      'The change would make at least one price zero or negative. No rows were changed.',
      'BULK_PRICE_NON_POSITIVE',
      { productIds: preview.filter(row => !row.valid).map(row => row.id) }
    );
  }
  if (input.dryRun)
    return { storeId: store.id, dryRun: true, updated: 0, failed: 0, items: preview, failures: [] };

  const failures: Array<{ productId: string; message: string }> = [];
  let updated = 0;
  for (const row of preview) {
    const patch: UpdateProductInput = { price: row.newPrice };
    if (row.clearsDiscount) patch.discountPrice = null;
    try {
      await productsService.updateProduct(userId, row.id, patch);
      updated += 1;
    } catch (error) {
      failures.push({
        productId: row.id,
        message:
          error instanceof AppError && error.isOperational
            ? error.message.slice(0, 240)
            : 'The product could not be updated.',
      });
    }
  }
  return {
    storeId: store.id,
    dryRun: false,
    updated,
    failed: failures.length,
    items: preview,
    failures,
  };
}
