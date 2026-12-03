/** Synchronous connectivity snapshot shared by native UI and transport code. */
export type MobileNetworkTier = 'very-slow' | 'slow' | 'normal' | 'fast' | 'unknown';
export type MobileNetworkProfile = {
  type?: string | null;
  cellularGeneration?: string | null;
  isConnectionExpensive?: boolean | null;
};

let hardOffline = false;
let networkProfile: MobileNetworkProfile = { type: null, cellularGeneration: null, isConnectionExpensive: null };

export function isHardOffline(): boolean {
  return hardOffline;
}

/** Called only by ConnectivityProvider (and tests). */
export function setHardOffline(value: boolean): void {
  hardOffline = value;
}

export function setMobileNetworkProfile(profile: MobileNetworkProfile): void {
  networkProfile = { ...profile };
}

export function getMobileNetworkProfile(): MobileNetworkProfile {
  return { ...networkProfile };
}

export function getMobileNetworkTier(): MobileNetworkTier {
  if (hardOffline) return 'very-slow';
  const generation = networkProfile.cellularGeneration?.toLowerCase();
  if (generation === '2g') return 'very-slow';
  if (generation === '3g' || networkProfile.isConnectionExpensive === true) return 'slow';
  if (generation === '4g') return 'normal';
  if (generation === '5g' || networkProfile.type === 'wifi' || networkProfile.type === 'ethernet') return 'fast';
  return 'unknown';
}

/** Native picker compression quality follows the current uplink tier.
 * This reduces upload bytes before they enter the durable outbox.
 */
export function getMobileImagePickerQuality(): number {
  switch (getMobileNetworkTier()) {
    case 'very-slow': return 0.4;
    case 'slow': return 0.55;
    case 'unknown': return 0.6;
    case 'normal': return 0.78;
    case 'fast': return 0.85;
  }
}
