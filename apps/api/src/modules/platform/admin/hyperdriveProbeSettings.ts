/**
 * Admin-managed limits for the Hyperdrive probe panel (non-secret only).
 * Stored in `platform_settings` under HYPERDRIVE_PROBE_SETTING_KEY.
 *
 * Secrets (probe URL/token, DB URLs) deliberately do NOT live here: they stay in
 * Cloudflare Worker secrets so a database/admin compromise cannot reach Aiven.
 */
export const HYPERDRIVE_PROBE_SETTING_KEY = 'hyperdriveProbe.settings';

export interface HyperdriveProbeSettings {
  /** Kill switch: when false the Next route refuses to run probes. */
  enabled: boolean;
  /** Upper bound on samples per run (protects the small Aiven connection budget). */
  maxSamples: number;
  /** Minimum seconds between probe runs. */
  cooldownSeconds: number;
}

export const HYPERDRIVE_PROBE_DEFAULTS: HyperdriveProbeSettings = {
  enabled: true,
  maxSamples: 5,
  cooldownSeconds: 4,
};

export const HYPERDRIVE_PROBE_LIMITS = {
  maxSamples: { min: 1, max: 5 },
  cooldownSeconds: { min: 4, max: 60 },
} as const;

const inRange = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;

/** Lenient: turns whatever is stored into a valid object, field by field. */
export function normalizeHyperdriveProbeSettings(raw: unknown): HyperdriveProbeSettings {
  const record =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const { maxSamples, cooldownSeconds } = HYPERDRIVE_PROBE_LIMITS;
  return {
    enabled:
      typeof record.enabled === 'boolean' ? record.enabled : HYPERDRIVE_PROBE_DEFAULTS.enabled,
    maxSamples: inRange(record.maxSamples, maxSamples.min, maxSamples.max)
      ? record.maxSamples
      : HYPERDRIVE_PROBE_DEFAULTS.maxSamples,
    cooldownSeconds: inRange(record.cooldownSeconds, cooldownSeconds.min, cooldownSeconds.max)
      ? record.cooldownSeconds
      : HYPERDRIVE_PROBE_DEFAULTS.cooldownSeconds,
  };
}

export type HyperdriveProbePatchResult =
  { ok: true; value: Partial<HyperdriveProbeSettings> } | { ok: false; message: string };

/** Strict: unknown keys, wrong types, out-of-range values and empty bodies are rejected. */
export function parseHyperdriveProbeSettingsPatch(body: unknown): HyperdriveProbePatchResult {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, message: 'body must be an object' };
  }
  const input = body as Record<string, unknown>;
  const keys = Object.keys(input);
  if (keys.length === 0) return { ok: false, message: 'at least one field is required' };
  const allowed = ['enabled', 'maxSamples', 'cooldownSeconds'];
  if (keys.some(key => !allowed.includes(key))) return { ok: false, message: 'unknown field' };

  const value: Partial<HyperdriveProbeSettings> = {};
  if ('enabled' in input) {
    if (typeof input.enabled !== 'boolean')
      return { ok: false, message: 'enabled must be a boolean' };
    value.enabled = input.enabled;
  }
  if ('maxSamples' in input) {
    const { min, max } = HYPERDRIVE_PROBE_LIMITS.maxSamples;
    if (!inRange(input.maxSamples, min, max))
      return { ok: false, message: `maxSamples must be an integer ${min}-${max}` };
    value.maxSamples = input.maxSamples;
  }
  if ('cooldownSeconds' in input) {
    const { min, max } = HYPERDRIVE_PROBE_LIMITS.cooldownSeconds;
    if (!inRange(input.cooldownSeconds, min, max)) {
      return { ok: false, message: `cooldownSeconds must be an integer ${min}-${max}` };
    }
    value.cooldownSeconds = input.cooldownSeconds;
  }
  return { ok: true, value };
}
