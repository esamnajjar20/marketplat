import { NextFunction, Request, Response } from 'express';
import { prisma } from '../../../config/prisma';
import { auditLog } from '../../../shared/audit/auditLog';
import { requireUser } from '../../../shared/auth/requireUser';
import { getClientIp } from '../../../shared/http/getClientIp';
import { successResponse } from '../../../shared/types/api-response.types';
import {
  HYPERDRIVE_PROBE_LIMITS,
  HYPERDRIVE_PROBE_SETTING_KEY,
  normalizeHyperdriveProbeSettings,
  parseHyperdriveProbeSettingsPatch,
} from './hyperdriveProbeSettings';

const getUserAgent = (req: Request): string => req.headers['user-agent'] ?? 'unknown';

/**
 * Admin-managed limits for the Hyperdrive probe panel. Non-secret values only
 * (see hyperdriveProbeSettings.ts); the probe URL/token stay in Worker secrets.
 */
export const hyperdriveProbeController = {
  getSetting: async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const row = await prisma.platformSetting.findUnique({
        where: { key: HYPERDRIVE_PROBE_SETTING_KEY },
        select: { value: true, updatedAt: true },
      });
      res.status(200).json(
        successResponse('Hyperdrive probe settings fetched', {
          ...normalizeHyperdriveProbeSettings(row?.value),
          limits: HYPERDRIVE_PROBE_LIMITS,
          updatedAt: row?.updatedAt?.toISOString() ?? null,
        })
      );
    } catch (error) {
      next(error);
    }
  },

  setSetting: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = requireUser(req);
      const parsed = parseHyperdriveProbeSettingsPatch(req.body);
      if (!parsed.ok) {
        res.status(400).json({ success: false, message: parsed.message });
        return;
      }
      const current = await prisma.platformSetting.findUnique({
        where: { key: HYPERDRIVE_PROBE_SETTING_KEY },
        select: { value: true },
      });
      const before = normalizeHyperdriveProbeSettings(current?.value);
      const merged = { ...before, ...parsed.value };
      const row = await prisma.platformSetting.upsert({
        where: { key: HYPERDRIVE_PROBE_SETTING_KEY },
        create: { key: HYPERDRIVE_PROBE_SETTING_KEY, value: merged, updatedBy: user.userId },
        update: { value: merged, updatedBy: user.userId },
        select: { updatedAt: true },
      });
      await auditLog({
        event: 'ADMIN_HYPERDRIVE_PROBE_SETTINGS_CHANGED',
        userId: user.userId,
        ip: getClientIp(req),
        userAgent: getUserAgent(req),
        details: {
          beforeEnabled: before.enabled,
          beforeMaxSamples: before.maxSamples,
          beforeCooldownSeconds: before.cooldownSeconds,
          afterEnabled: merged.enabled,
          afterMaxSamples: merged.maxSamples,
          afterCooldownSeconds: merged.cooldownSeconds,
        },
      });
      res.status(200).json(
        successResponse('Hyperdrive probe settings updated', {
          ...merged,
          limits: HYPERDRIVE_PROBE_LIMITS,
          updatedAt: row.updatedAt.toISOString(),
        })
      );
    } catch (error) {
      next(error);
    }
  },
};
