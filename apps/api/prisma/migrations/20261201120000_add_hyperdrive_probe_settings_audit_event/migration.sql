-- Audit row for admin changes to the Hyperdrive probe limits (platform_settings key
-- 'hyperdriveProbe.settings'). The platform_settings table already exists.
ALTER TYPE "AuditEventType" ADD VALUE IF NOT EXISTS 'ADMIN_HYPERDRIVE_PROBE_SETTINGS_CHANGED';
