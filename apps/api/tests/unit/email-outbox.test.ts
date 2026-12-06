/**
 * emailOutbox unit coverage (coverage batch 7).
 * prisma is mocked; the encryption envelope is verified by decrypting the
 * captured payload with the test key.
 */
import { createDecipheriv } from 'crypto';
import { enqueueEmailOutbox } from '../../src/shared/email/emailOutbox';
import { prisma } from '../../src/config/prisma';
import { logger } from '../../src/shared/observability/logger';

jest.mock('../../src/config/prisma', () => ({
  prisma: { emailOutbox: { create: jest.fn().mockResolvedValue({}) } },
}));
jest.mock('../../src/config/env', () => ({
  env: {
    email: {
      get outboxEncryptionKey() {
        return (global as { __outboxKey?: string }).__outboxKey;
      },
    },
  },
}));
jest.mock('../../src/shared/observability/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn() },
}));

const create = prisma.emailOutbox.create as jest.Mock;
const errorLog = logger.error as jest.Mock;

const KEY = Buffer.alloc(32, 7).toString('base64url');
const setKey = (value: string | undefined) => {
  (global as { __outboxKey?: string }).__outboxKey = value;
};

const message = (over: Record<string, unknown> = {}) => ({
  to: 'user@example.com',
  subject: 'Subject',
  html: '<p>hello</p>',
  text: 'hello',
  ...over,
});

/** Decrypt the captured envelope with the test key; AAD is the idempotency key. */
const decryptCaptured = () => {
  const { idempotencyKey, payload } = create.mock.calls[create.mock.calls.length - 1][0].data;
  const nonce = payload.subarray(0, 12);
  const tag = payload.subarray(payload.length - 16);
  const ciphertext = payload.subarray(12, payload.length - 16);
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(KEY, 'base64url'), nonce);
  decipher.setAAD(Buffer.from(idempotencyKey, 'utf8'));
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  return { idempotencyKey, message: JSON.parse(plain) };
};

beforeEach(() => {
  jest.clearAllMocks();
  setKey(KEY);
});

describe('enqueueEmailOutbox configuration guards', () => {
  it('refuses when the encryption key is missing', async () => {
    setKey(undefined);
    await expect(enqueueEmailOutbox(message())).resolves.toBe(false);
    expect(errorLog).toHaveBeenCalledWith(
      'Email outbox is enabled but EMAIL_OUTBOX_ENCRYPTION_KEY is missing'
    );
    expect(create).not.toHaveBeenCalled();
  });

  it('refuses a key that does not decode to exactly 32 bytes', async () => {
    setKey(Buffer.alloc(16, 1).toString('base64url'));
    await expect(enqueueEmailOutbox(message())).resolves.toBe(false);
    expect(errorLog).toHaveBeenCalledWith(
      'Email outbox encryption key must decode to exactly 32 bytes'
    );
    expect(create).not.toHaveBeenCalled();
  });

  it('refuses messages over the 256KB serialized limit', async () => {
    await expect(enqueueEmailOutbox(message({ html: 'x'.repeat(300 * 1024) }))).resolves.toBe(false);
    expect(errorLog).toHaveBeenCalledWith('Email outbox message exceeds the configured size limit');
    expect(create).not.toHaveBeenCalled();
  });

  it('refuses an idempotency scope over 128 characters', async () => {
    await expect(
      enqueueEmailOutbox(message({ idempotencyScope: 's'.repeat(129) }))
    ).resolves.toBe(false);
    expect(errorLog).toHaveBeenCalledWith(
      'Email outbox idempotency scope exceeds 128 characters'
    );
    expect(create).not.toHaveBeenCalled();
  });
});

describe('enqueueEmailOutbox durable write', () => {
  it('persists an AES-256-GCM envelope that decrypts back to the message', async () => {
    await expect(enqueueEmailOutbox(message())).resolves.toBe(true);
    const { idempotencyKey, message: decrypted } = decryptCaptured();
    expect(idempotencyKey).toMatch(/^[0-9a-f]{64}$/);
    expect(decrypted).toEqual(message());
  });

  it('derives a stable idempotency key per content, varying only by scope', async () => {
    await enqueueEmailOutbox(message());
    const first = decryptCaptured().idempotencyKey;

    await enqueueEmailOutbox(message());
    expect(decryptCaptured().idempotencyKey).toBe(first);

    await enqueueEmailOutbox(message({ idempotencyScope: 'digest:2026-12-06' }));
    expect(decryptCaptured().idempotencyKey).not.toBe(first);

    await enqueueEmailOutbox(message({ to: ' USER@EXAMPLE.COM ' })); // recipient is normalized
    expect(decryptCaptured().idempotencyKey).toBe(first);
  });

  it('treats a unique-violation (P2002) as already durable', async () => {
    create.mockRejectedValueOnce(Object.assign(new Error('unique'), { code: 'P2002' }));
    await expect(enqueueEmailOutbox(message())).resolves.toBe(true);
    expect(errorLog).not.toHaveBeenCalled();
  });

  it('returns false on an ambiguous database error instead of risking a duplicate send', async () => {
    create.mockRejectedValueOnce(new Error('connection reset'));
    await expect(enqueueEmailOutbox(message())).resolves.toBe(false);
    expect(errorLog).toHaveBeenCalledWith(
      'Could not persist email in the durable outbox',
      { error: 'connection reset' }
    );
  });
});
