/**
 * Unit tests for the /settings hub tab model.
 * Place under: frontend/__tests__/lib/settingsHubTabs.test.ts
 * Run: npx vitest run __tests__/lib/settingsHubTabs.test.ts
 */

import { describe, it, expect } from 'vitest';
import {
  SETTINGS_TABS,
  DEFAULT_SETTINGS_TAB,
  SETTINGS_HUB_PATH,
  resolveSettingsTab,
  resolveProfileSection,
  searchForTabSwitch,
  settingsProfileSectionHref,
} from '@/lib/settingsHubTabs';

describe('SETTINGS_TABS model', () => {
  it('lists the five merged settings pages', () => {
    expect(SETTINGS_TABS).toEqual(['profile', 'security', 'sessions', 'notifications', 'blocked-users']);
  });

  it('defaults to the profile tab on /settings', () => {
    expect(DEFAULT_SETTINGS_TAB).toBe('profile');
    expect(SETTINGS_HUB_PATH).toBe('/settings');
  });
});

describe('resolveSettingsTab', () => {
  it('reads the tab from ?tab=', () => {
    expect(resolveSettingsTab('tab=security')).toBe('security');
    expect(resolveSettingsTab('tab=blocked-users')).toBe('blocked-users');
  });

  it('returns null for an absent or unknown tab', () => {
    expect(resolveSettingsTab('')).toBeNull();
    expect(resolveSettingsTab('tab=nope')).toBeNull();
  });

  it('maps legacy paths to tabs', () => {
    expect(resolveSettingsTab('', '/settings/security')).toBe('security');
    expect(resolveSettingsTab('', '/settings/blocked-users')).toBe('blocked-users');
  });

  it('maps the seller and service-provider legacy paths to the profile tab', () => {
    expect(resolveSettingsTab('', '/settings/seller')).toBe('profile');
    expect(resolveSettingsTab('', '/settings/service-provider')).toBe('profile');
  });

  it('ignores a trailing slash on legacy paths', () => {
    expect(resolveSettingsTab('', '/settings/sessions/')).toBe('sessions');
  });

  it('prefers the query tab over the path', () => {
    expect(resolveSettingsTab('tab=sessions', '/settings/security')).toBe('sessions');
  });
});

describe('resolveProfileSection', () => {
  it('reads a valid section from ?section=', () => {
    expect(resolveProfileSection('section=seller')).toBe('seller');
    expect(resolveProfileSection('section=service')).toBe('service');
  });

  it('falls back to personal for missing or unknown sections', () => {
    expect(resolveProfileSection('')).toBe('personal');
    expect(resolveProfileSection('section=unknown')).toBe('personal');
  });

  it('derives the section from legacy paths', () => {
    expect(resolveProfileSection('', '/settings/seller')).toBe('seller');
    expect(resolveProfileSection('', '/settings/service-provider')).toBe('service');
  });
});

describe('searchForTabSwitch', () => {
  it('is empty for the default profile tab', () => {
    expect(searchForTabSwitch('profile')).toBe('');
  });

  it('keeps only the tab key for other tabs', () => {
    expect(searchForTabSwitch('security')).toBe('?tab=security');
    expect(searchForTabSwitch('notifications')).toBe('?tab=notifications');
  });
});

describe('settingsProfileSectionHref', () => {
  it('is the bare /settings for the default personal section', () => {
    expect(settingsProfileSectionHref('personal')).toBe('/settings');
  });

  it('adds only the section param for non-default sections', () => {
    expect(settingsProfileSectionHref('seller')).toBe('/settings?section=seller');
    expect(settingsProfileSectionHref('service')).toBe('/settings?section=service');
  });
});
