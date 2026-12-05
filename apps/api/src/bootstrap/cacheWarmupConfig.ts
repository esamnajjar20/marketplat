/**
 * Resolve operator-selected homepage warmup cities without permitting cache-key
 * fragmentation. The request layer's HOME_CITIES allow-list remains the source
 * of truth; unknown/duplicate names are ignored and order is deterministic.
 *
 * `undefined` preserves the historical all-city behavior. An explicitly empty
 * value disables city variants while keeping the general homepage warm.
 */
export function selectWarmupCities(
  raw: string | undefined,
  allowedCities: readonly string[]
): string[] {
  if (raw === undefined) return [...allowedCities];
  const requested = new Set(
    raw
      .split(',')
      .map(value => value.trim())
      .filter(Boolean)
  );
  return allowedCities.filter(city => requested.has(city));
}
