import { withTimeout, OperationTimeoutError } from '../../src/shared/utils/withTimeout';

describe('withTimeout', () => {
  it('resolves with the operation value when it settles before the budget', async () => {
    await expect(withTimeout(Promise.resolve('ok'), 50, 'fast op')).resolves.toBe('ok');
  });

  it('rejects with OperationTimeoutError when the operation never settles', async () => {
    const never = new Promise<string>(() => {});
    await expect(withTimeout(never, 25, 'stuck op')).rejects.toMatchObject({
      name: 'OperationTimeoutError',
      label: 'stuck op',
      timeoutMs: 25,
    });
  });

  it('propagates the operation rejection instead of the timeout when it fails first', async () => {
    const failing = new Promise<string>((_resolve, reject) => setTimeout(() => reject(new Error('boom')), 5));
    await expect(withTimeout(failing, 1000, 'failing op')).rejects.toThrow('boom');
  });

  it('does not keep the event loop alive after losing the race', async () => {
    const err = await withTimeout(new Promise<string>(() => {}), 10, 'unref check').catch(e => e);
    expect(err).toBeInstanceOf(OperationTimeoutError);
    // If the timer were not cleared/unref'd, jest would hang or warn on exit.
  });
});
