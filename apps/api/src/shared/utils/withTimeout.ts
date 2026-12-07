/**
 * Bounds an async operation that has no reliable timeout of its own
 * (e.g. a Prisma query on a half-open pooled connection). Rejects with
 * OperationTimeoutError after timeoutMs so request handlers fail fast
 * instead of hanging the request indefinitely.
 */
export class OperationTimeoutError extends Error {
  readonly label: string;
  readonly timeoutMs: number;

  constructor(label: string, timeoutMs: number) {
    super(`${label} timed out after ${timeoutMs}ms`);
    this.name = 'OperationTimeoutError';
    this.label = label;
    this.timeoutMs = timeoutMs;
  }
}

export const withTimeout = <T>(operation: Promise<T>, timeoutMs: number, label: string): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new OperationTimeoutError(label, timeoutMs)), timeoutMs);
    // Never keep the process alive for a timeout that lost the race.
    if (typeof timer.unref === 'function') timer.unref();
  });
  return Promise.race([operation, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
};
