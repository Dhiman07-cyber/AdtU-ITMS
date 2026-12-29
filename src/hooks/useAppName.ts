"use client";

import { APP_NAME, fetchSystemConfig, isProduction } from '@/lib/app-config';
import { useEffect, useState } from 'react';

/**
 * Returns the application name:
 * - In development: always "ITMS-Dev"
 * - In production: dynamically fetched from system_settings (key: 'config')
 *   via the cached /api/settings/system-config endpoint, falling back to "ADTU-ITMS".
 */
export function useAppName(): string {
  const [appName, setAppName] = useState<string>(APP_NAME);

  useEffect(() => {
    if (!isProduction) {
      setAppName("ITMS-Dev");
      return;
    }

    let active = true;

    void fetchSystemConfig()
      .then((cfg) => {
        if (!active) return;
        const name = typeof cfg?.appName === 'string' ? cfg.appName.trim() : '';
        if (name) setAppName(name);
      })
      .catch(() => {
        // Keep fallback APP_NAME ("ADTU-ITMS") when config endpoint is unreachable.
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
