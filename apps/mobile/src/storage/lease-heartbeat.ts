import type * as SQLite from 'expo-sqlite';

export type MobileLeaseTable =
  | 'request_create_outbox'
  | 'marketplace_order_outbox'
  | 'request_offer_outbox'
  | 'entity_create_outbox';

const LEASE_DURATION_MS = 90_000;
const LEASE_RENEW_INTERVAL_MS = 20_000;

/**
 * Keep a SQLite outbox lease alive during slow/large transfers. Each row has a
 * unique owner token so a stale worker cannot renew or acknowledge a lease
 * that was recovered and claimed by another worker.
 */
export function startMobileOutboxLeaseHeartbeat(
  db: SQLite.SQLiteDatabase,
  table: MobileLeaseTable,
  id: string,
  ownerId: string,
  leaseOwner: string,
): { signal: AbortSignal; isLost: () => boolean; stop: () => void } {
  const controller = new AbortController();
  let lost = false;
  let busy = false;

  const timer = setInterval(() => {
    if (busy || lost) return;
    busy = true;
    const now = Date.now();
    void db.runAsync(
      `UPDATE ${table} SET lease_until = ?
       WHERE id = ? AND owner_id = ? AND state = 'processing'
         AND lease_owner = ? AND lease_until > ?`,
      now + LEASE_DURATION_MS,
      id,
      ownerId,
      leaseOwner,
      now,
    ).then((result) => {
      if (result.changes !== 1) {
        lost = true;
        controller.abort();
      }
    }).catch(() => {
      // If the local lease cannot be renewed, stop the network operation rather
      // than continue sending a mutation whose ownership is no longer certain.
      lost = true;
      controller.abort();
    }).finally(() => {
      busy = false;
    });
  }, LEASE_RENEW_INTERVAL_MS);

  return {
    signal: controller.signal,
    isLost: () => lost,
    stop: () => clearInterval(timer),
  };
}

export function mobileOutboxLeaseDurationMs(): number {
  return LEASE_DURATION_MS;
}
