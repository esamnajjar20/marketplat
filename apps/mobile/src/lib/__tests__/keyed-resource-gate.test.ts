import { describe, expect, it } from 'vitest';
import { createKeyedResourceGate } from '@/lib/keyed-resource-gate';

/**
 * Per-account offline data separation: data loaded under one account's key
 * must never be visible under another account's key while the new account's
 * fetch is still in flight. useAsyncResource keeps the last loaded value in
 * state across key changes; this gate is what hides it.
 */
describe('keyed-resource-gate', () => {
  it('shows a value loaded for the current key', () => {
    const gate = createKeyedResourceGate();
    gate.markFor('user-a');
    expect(gate.visible([{ id: 'sale-1' }], 'user-a')).toEqual([{ id: 'sale-1' }]);
  });

  it('hides account A data the moment the key switches to account B', () => {
    const gate = createKeyedResourceGate();
    gate.markFor('user-a');
    const accountAData = [{ id: 'saved-offline-1', title: 'محتوى حساب أ' }];
    // Account switch: the hook re-renders with key 'user-b' before B's fetch resolves.
    expect(gate.visible(accountAData, 'user-b')).toBeNull();
    // A's data is still visible if the key switches back before any new load.
    expect(gate.visible(accountAData, 'user-a')).toEqual(accountAData);
  });

  it('shows B data only after B load completes (markFor)', () => {
    const gate = createKeyedResourceGate();
    gate.markFor('user-a');
    expect(gate.visible([{ id: 'a' }], 'user-b')).toBeNull();
    gate.markFor('user-b');
    expect(gate.visible([{ id: 'b' }], 'user-b')).toEqual([{ id: 'b' }]);
    // A's value is no longer resurfaced under A either.
    expect(gate.visible([{ id: 'a' }], 'user-a')).toBeNull();
  });

  it('hides everything after clear until a new load is marked', () => {
    const gate = createKeyedResourceGate();
    gate.markFor('user-a');
    gate.clear();
    expect(gate.visible([{ id: 'a' }], 'user-a')).toBeNull();
    gate.markFor('user-a');
    expect(gate.visible([{ id: 'a2' }], 'user-a')).toEqual([{ id: 'a2' }]);
  });

  it('treats null values as empty regardless of ownership', () => {
    const gate = createKeyedResourceGate();
    gate.markFor('user-a');
    expect(gate.visible(null, 'user-a')).toBeNull();
    expect(gate.visible(null, 'user-b')).toBeNull();
  });

  it('supports an initial owner key for initialData (same-key only)', () => {
    const gate = createKeyedResourceGate('user-a');
    expect(gate.visible([], 'user-a')).toEqual([]);
    expect(gate.visible([], 'user-b')).toBeNull();
  });

  it('a gate without initial owner hides even the first key until a load is marked', () => {
    const gate = createKeyedResourceGate();
    expect(gate.visible([{ id: 'x' }], 'user-a')).toBeNull();
    expect(gate.ownerKey()).toBeNull();
  });
});
