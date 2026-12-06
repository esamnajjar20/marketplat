/**
 * __tests__/unit/lib/settingsHubTabs.test.ts
 * SETTINGS-HUB-01: tab model for the merged /settings page — tab list,
 * legacy-path mapping, profile internal sections and href builders.
 */
import { describe, it, expect } from 'vitest';
import {
  SETTINGS_TABS,
  DEFAULT_SETTINGS_TAB,
  SETTINGS_HUB_PATH,
  resolveSettingsTab,
  resolveProfileSection,
  settingsProfileSectionHref,
  searchForTabSwitch,
} from '@/lib/settingsHubTabs';

describe('constants', () => {
  it('declares the five merged settings tabs in order', () => {
    expect([...SETTINGS_TABS]).toEqual([
      'profile', 'security', 'sessions', 'notifications', 'blocked-users',
    ]);
  });

  it('defaults to the profile tab on the /settings path', () => {
    expect(DEFAULT_SETTINGS_TAB).toBe('profile');
    expect(SETTINGS_HUB_PATH).toBe('/settings');
  });
});

describe('resolveSettingsTab', () => {
  it('reads the tab from the query string', () => {
    expect(resolveSettingsTab('?tab=security')).toBe('security');
    expect(resolveSettingsTab('?tab=blocked-users')).toBe('blocked-users');
  });

  it('returns null for an unknown or missing tab query', () => {
    expect(resolveSettingsTab('?tab=nope')).toBeNull();
    expect(resolveSettingsTab('')).toBeNull();
  });

  it('maps every legacy page path to its tab', () => {
    expect(resolveSettingsTab('', '/settings/profile')).toBe('profile');
    expect(resolveSettingsTab('', '/settings/security')).toBe('security');
    expect(resolveSettingsTab('', '/settings/sessions')).toBe('sessions');
    expect(resolveSettingsTab('', '/settings/notifications')).toBe('notifications');
    expect(resolveSettingsTab('', '/settings/blocked-users')).toBe('blocked-users');
  });

  it('folds the old seller and service-provider pages into the profile tab', () => {
    expect(resolveSettingsTab('', '/settings/seller')).toBe('profile');
    expect(resolveSettingsTab('', '/settings/service-provider')).toBe('profile');
  });

  it('tolerates a trailing slash on legacy paths', () => {
    expect(resolveSettingsTab('', '/settings/sessions/')).toBe('sessions');
  });

  it('lets an explicit query tab win over a legacy path', () => {
    expect(resolveSettingsTab('?tab=sessions', '/settings/security')).toBe('sessions');
  });
});

describe('resolveProfileSection', () => {
  it('reads a valid section from the query string', () => {
    expect(resolveProfileSection('?section=seller')).toBe('seller');
    expect(resolveProfileSection('?section=service')).toBe('service');
    expect(resolveProfileSection('?section=personal')).toBe('personal');
  });

  it('falls back to personal for an unknown or missing section', () => {
    expect(resolveProfileSection('?section=admin')).toBe('personal');
    expect(resolveProfileSection('')).toBe('personal');
  });

  it('resolves the section from the legacy seller and service-provider paths', () => {
    expect(resolveProfileSection('', '/settings/seller')).toBe('seller');
    expect(resolveProfileSection('', '/settings/service-provider')).toBe('service');
    expect(resolveProfileSection('', '/settings/seller/')).toBe('seller');
  });

  it('prefers the query section over the path', () => {
    expect(resolveProfileSection('?section=service', '/settings/seller')).toBe('service');
  });
});

describe('href builders', () => {
  it('renders the default profile section as the bare /settings path', () => {
    expect(settingsProfileSectionHref('personal')).toBe('/settings');
  });

  it('keeps non-default sections on the profile tab via the section param', () => {
    expect(settingsProfileSectionHref('seller')).toBe('/settings?section=seller');
    expect(settingsProfileSectionHref('service')).toBe('/settings?section=service');
  });

  it('builds a tab-switch query that carries only the tab key', () => {
    expect(searchForTabSwitch('security')).toBe('?tab=security');
    expect(searchForTabSwitch('notifications')).toBe('?tab=notifications');
  });

  it('switches to the default tab with an empty query (bare path)', () => {
    expect(searchForTabSwitch('profile')).toBe('');
  });
});
