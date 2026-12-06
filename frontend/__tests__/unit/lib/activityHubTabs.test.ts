import { describe, expect, it } from 'vitest';
import {
  ACTIVITY_TABS,
  DEFAULT_ACTIVITY_TAB,
  ACTIVITY_HUB_PATH,
  resolveActivityTab,
  searchForTabSwitch,
} from '@/lib/activityHubTabs';

describe('activity hub config', () => {
  it('declares the merged-hub tabs with timeline as default', () => {
    expect(ACTIVITY_TABS).toEqual(['timeline', 'ads', 'requests', 'reports']);
    expect(DEFAULT_ACTIVITY_TAB).toBe('timeline');
    expect(ACTIVITY_HUB_PATH).toBe('/activity');
  });
});

describe('resolveActivityTab', () => {
  it('resolves a valid ?tab= value', () => {
    expect(resolveActivityTab('tab=ads')).toBe('ads');
    expect(resolveActivityTab('?tab=reports')).toBe('reports');
  });
  it('falls back to the default tab on the hub path and null for unknown tabs elsewhere', () => {
    expect(resolveActivityTab('')).toBe('timeline');
    expect(resolveActivityTab('tab=nope')).toBe('timeline');
    expect(resolveActivityTab('tab=nope', '/favorites')).toBeNull();
  });
  it('maps legacy paths to their tabs', () => {
    expect(resolveActivityTab('', '/my-ads')).toBe('ads');
    expect(resolveActivityTab('', '/my-requests')).toBe('requests');
    expect(resolveActivityTab('', '/my-reports')).toBe('reports');
    expect(resolveActivityTab('', '/activity')).toBe('timeline');
  });
  it('tolerates trailing slashes on legacy paths', () => {
    expect(resolveActivityTab('', '/my-ads/')).toBe('ads');
  });
  it('returns null for unrelated paths', () => {
    expect(resolveActivityTab('', '/favorites')).toBeNull();
  });
});

describe('searchForTabSwitch', () => {
  it('keeps only the tab key and omits it for the default tab', () => {
    expect(searchForTabSwitch('ads')).toBe('?tab=ads');
    expect(searchForTabSwitch('timeline')).toBe('');
  });
});
