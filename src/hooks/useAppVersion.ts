"use client";

import { fetchSystemConfig } from '@/lib/app-config';
import { useEffect, useState } from 'react';

/**
 * Returns the application version dynamically fetched from system_settings (key: 'config')
 * via /api/settings/system-config. No fallback value is used — returns '' if unset.
 */
export function useAppVersion(): string {
  const [appVersion, setAppVersion] = useState<string>('');

  useEffect(() => {
    let active = true;

    void fetchSystemConfig()
      .then((cfg) => {
        if (!active) return;
        const version = typeof cfg?.version === 'string' ? cfg.version.trim() : '';
        setAppVersion(version);
      })
      .catch(() => {
        if (!active) return;
        setAppVersion('');
      });

    const handleConfigUpdated = (e: Event) => {
      const detail = (e as CustomEvent<{ version?: string }>).detail;
      if (detail && 'version' in detail) {
        const next = typeof detail.version === 'string' ? detail.version.trim() : '';
        setAppVersion(next);
      }
    };

    window.addEventListener('system-config-updated', handleConfigUpdated);
    return () => {
      active = false;
      window.removeEventListener('system-config-updated', handleConfigUpdated);
    };
  }, []);

  return appVersion;
}
