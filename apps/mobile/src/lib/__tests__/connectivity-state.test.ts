import { afterEach, describe, expect, it } from 'vitest';
import {
  getMobileImagePickerQuality,
  getMobileNetworkTier,
  setHardOffline,
  setMobileNetworkProfile,
} from '@/lib/connectivity-state';

afterEach(() => {
  setHardOffline(false);
  setMobileNetworkProfile({ type: null, cellularGeneration: null, isConnectionExpensive: null });
});

describe('mobile weak-network image policy', () => {
  it('uses the smallest picker quality on 2G', () => {
    setMobileNetworkProfile({ type: 'cellular', cellularGeneration: '2g', isConnectionExpensive: true });
    expect(getMobileNetworkTier()).toBe('very-slow');
    expect(getMobileImagePickerQuality()).toBe(0.4);
  });

  it('reduces picker quality on 3G and metered connections', () => {
    setMobileNetworkProfile({ type: 'cellular', cellularGeneration: '3g', isConnectionExpensive: true });
    expect(getMobileNetworkTier()).toBe('slow');
    expect(getMobileImagePickerQuality()).toBe(0.55);

    setMobileNetworkProfile({ type: 'cellular', isConnectionExpensive: true });
    expect(getMobileImagePickerQuality()).toBe(0.55);
  });

  it('keeps unknown links conservative until the OS reports a better profile', () => {
    setMobileNetworkProfile({ type: null, cellularGeneration: null, isConnectionExpensive: null });
    expect(getMobileNetworkTier()).toBe('unknown');
    expect(getMobileImagePickerQuality()).toBe(0.6);
  });

  it('uses higher quality on Wi-Fi and 5G', () => {
    setMobileNetworkProfile({ type: 'wifi', cellularGeneration: null, isConnectionExpensive: false });
    expect(getMobileNetworkTier()).toBe('fast');
    expect(getMobileImagePickerQuality()).toBe(0.85);

    setMobileNetworkProfile({ type: 'cellular', cellularGeneration: '5g', isConnectionExpensive: false });
    expect(getMobileImagePickerQuality()).toBe(0.85);
  });
});
