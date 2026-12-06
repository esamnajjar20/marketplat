'use client';

import { useEffect } from 'react';

/**
 * Loads the device-local error collector after hydration.
 *
 * PERF: the two diagnostic journals (deviceErrorMonitor ~24 KB and
 * networkRequestMonitor ~14 KB source) used to be module-scope imports,
 * which put them in the entry chunk for every visitor — including
 * signed-out/light pages that never open the admin diagnostics. Nothing
 * outside those two modules needs them at boot, so they now load as a
 * deferred chunk on mount.
 *
 * Trade-off: errors and requests inside the hydration window itself are
 * not journaled. reportClientError (via installGlobalErrorHandlers in
 * AppProviders) still catches and reports those, and every request after
 * mount is journaled as before. This component mounts before
 * AuthHydrationProvider's children effects, so the boot refresh/bootstrap
 * requests are still captured.
 */
export function DeviceErrorCapture() {
  useEffect(() => {
    void import('@/lib/deviceErrorMonitor');
    void import('@/lib/networkRequestMonitor').then((module) => {
      module.installNetworkRequestMonitor();
    });
  }, []);
  return null;
}
