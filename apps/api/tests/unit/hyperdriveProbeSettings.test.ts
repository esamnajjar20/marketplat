import {
  HYPERDRIVE_PROBE_DEFAULTS,
  normalizeHyperdriveProbeSettings,
  parseHyperdriveProbeSettingsPatch,
} from '../../src/modules/platform/admin/hyperdriveProbeSettings';

describe('hyperdriveProbeSettings', () => {
  describe('normalizeHyperdriveProbeSettings', () => {
    it('returns defaults for missing or non-object values', () => {
      for (const raw of [undefined, null, 'x', 5, [], true]) {
        expect(normalizeHyperdriveProbeSettings(raw)).toEqual(HYPERDRIVE_PROBE_DEFAULTS);
      }
    });

    it('keeps valid fields and falls back per field for invalid ones', () => {
      expect(
        normalizeHyperdriveProbeSettings({ enabled: false, maxSamples: 99, cooldownSeconds: 10 })
      ).toEqual({
        enabled: false,
        maxSamples: HYPERDRIVE_PROBE_DEFAULTS.maxSamples,
        cooldownSeconds: 10,
      });
    });

    it('rejects a cooldown below the 4s floor', () => {
      expect(normalizeHyperdriveProbeSettings({ cooldownSeconds: 1 }).cooldownSeconds).toBe(4);
    });
  });

  describe('parseHyperdriveProbeSettingsPatch', () => {
    it('accepts a partial valid patch', () => {
      expect(parseHyperdriveProbeSettingsPatch({ enabled: false })).toEqual({
        ok: true,
        value: { enabled: false },
      });
      expect(parseHyperdriveProbeSettingsPatch({ maxSamples: 2, cooldownSeconds: 30 })).toEqual({
        ok: true,
        value: { maxSamples: 2, cooldownSeconds: 30 },
      });
    });

    it.each([
      [null],
      [[]],
      [{}],
      [{ enabled: 'true' }],
      [{ maxSamples: 0 }],
      [{ maxSamples: 6 }],
      [{ maxSamples: 2.5 }],
      [{ maxSamples: '3' }],
      [{ cooldownSeconds: 3 }],
      [{ cooldownSeconds: 61 }],
      [{ enabled: true, url: 'https://evil.example' }],
      [{ token: 'x'.repeat(40) }],
    ])('rejects %j', body => {
      expect(parseHyperdriveProbeSettingsPatch(body).ok).toBe(false);
    });
  });
});
