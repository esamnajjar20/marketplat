import { describe, expect, it, vi } from 'vitest';
import { createLoginAttempt } from '../../../components/account/login-attempt';

describe('login screen attempt lock', () => {
  it.each(['password', 'Google'])('blocks the other sign-in action while %s is pending', async () => {
    const attempt = createLoginAttempt();
    let finish = () => {};
    const first = attempt.run(() => new Promise<void>((resolve) => { finish = resolve; }));
    const second = vi.fn(async () => {});
    await expect(attempt.run(second)).resolves.toBe(false);
    expect(second).not.toHaveBeenCalled();
    finish();
    await expect(first).resolves.toBe(true);
    await expect(attempt.run(second)).resolves.toBe(true);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('allows retry after an error', async () => {
    const attempt = createLoginAttempt();
    await expect(attempt.run(async () => { throw new Error('failed'); })).rejects.toThrow('failed');
    await expect(attempt.run(async () => {})).resolves.toBe(true);
  });
});
