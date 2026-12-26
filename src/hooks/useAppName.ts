"use client";

import { APP_NAME } from '@/config/runtime';
import { fetchSystemConfig } from '@/lib/app-config';
import { useEffect, useState } from 'react';

/**
 * Returns the live application name from system_settings (key: 'config').
 * Initializes deterministically to APP_NAME to avoid SSR hydration mismatches,
 * then syncs from the cached /api/settings/system-config endpoint after mount.
 */
export function useAppName(): string {
  const [appName, setAppName] = useState<string>(APP_NAME);

  useEffect(() => {
    let active = true;

    void fetchSystemConfig()
      .then((cfg) => {
        if (!active) return;
        const name = typeof cfg?.appName === 'string' ? cfg.appName.trim() : '';
        if (name) setAppName(name);
      })
      .catch(() => {
        // Keep fallback APP_NAME when config endpoint is unreachable.
      });

    const handleConfigUpdated = (e: Event) => {
      const detail = (e as CustomEvent<{ appName?: string }>).detail;
      const next = typeof detail?.appName === 'string' ? detail.appName.trim() : '';
      if (next) setAppName(next);
    };

    window.addEventListener('system-config-updated', handleConfigUpdated);
    return () => {
      active = false;
      window.removeEventListener('system-config-updated', handleConfigUpdated);
    };
  }, []);

  return appName;
}
