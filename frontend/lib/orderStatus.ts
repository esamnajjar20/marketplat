import type { MarketplaceOrderStatus } from '@/api/marketplaceOrders.api';

/** Badge variants for marketplace order status — same pattern as adStatus.ts. */
export const ORDER_STATUS_VARIANT: Record<
  MarketplaceOrderStatus,
  'soft-warning' | 'soft-success' | 'destructive' | 'secondary'
> = {
  PENDING: 'soft-warning',
  CONFIRMED: 'secondary',
  PROCESSING: 'soft-warning',
  SHIPPED: 'secondary',
  DELIVERED: 'soft-success',
  CANCELLED: 'destructive',
};
