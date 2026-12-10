import { describe, expect, it } from 'vitest';
import { isSnapshotForCurrentUser, shouldApplyLoadedSnapshot } from '@/lib/owner-refresh-guard';

describe('owner-refresh-guard: shouldApplyLoadedSnapshot', () => {
  it('rejects a snapshot that started for account A when the current account is B', () => {
    expect(shouldApplyLoadedSnapshot('user-a', 'user-b')).toBe(false);
  });

  it('rejects a snapshot that started for a signed-in account after sign-out', () => {
    expect(shouldApplyLoadedSnapshot('user-a', null)).toBe(false);
    expect(shouldApplyLoadedSnapshot('user-a', undefined)).toBe(false);
  });

  it('rejects a snapshot that started signed-out after an account signs in', () => {
    expect(shouldApplyLoadedSnapshot(null, 'user-b')).toBe(false);
  });

  it('applies a snapshot when the account is unchanged', () => {
    expect(shouldApplyLoadedSnapshot('user-a', 'user-a')).toBe(true);
    expect(shouldApplyLoadedSnapshot(null, null)).toBe(true);
    expect(shouldApplyLoadedSnapshot(null, undefined)).toBe(true);
  });
});

describe('owner-refresh-guard: isSnapshotForCurrentUser', () => {
  it('does not render lists loaded for account A to account B even when not loading', () => {
    // The old gate was `loading && loadedUserId !== currentUserId`, which stops
    // guarding as soon as loading flips false; the mismatch itself must gate.
    expect(isSnapshotForCurrentUser('user-a', 'user-b')).toBe(false);
  });

  it('does not render anything before the first completed load', () => {
    expect(isSnapshotForCurrentUser(undefined, 'user-a')).toBe(false);
    expect(isSnapshotForCurrentUser(undefined, null)).toBe(false);
  });

  it('renders once the loaded snapshot matches the current account', () => {
    expect(isSnapshotForCurrentUser('user-a', 'user-a')).toBe(true);
    expect(isSnapshotForCurrentUser(null, null)).toBe(true);
    expect(isSnapshotForCurrentUser(null, undefined)).toBe(true);
  });
});
