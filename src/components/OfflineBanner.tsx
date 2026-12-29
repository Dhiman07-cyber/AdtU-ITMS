"use client";

import { WifiOff } from 'lucide-react';
import { useEffect, useState } from 'react';

/**
 * Accessible global offline indicator (WCAG 2.2 status role + aria-live="polite").
 * Alerts commuters and staff immediately when network connectivity drops.
 */
export default function OfflineBanner() {
  const [isOffline, setIsOffline] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const syncStatus = () => setIsOffline(!navigator.onLine);
    syncStatus();
    window.addEventListener('online', syncStatus);
    window.addEventListener('offline', syncStatus);
    return () => {
      window.removeEventListener('online', syncStatus);
      window.removeEventListener('offline', syncStatus);
    };
  }, []);

  if (!isOffline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed top-0 inset-x-0 z-[100] bg-amber-600 text-white px-4 py-2 text-xs sm:text-sm font-medium flex items-center justify-center gap-2 shadow-md"
    >
      <WifiOff className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span>You are offline. Live bus tracking and submissions will resume automatically when your connection returns.</span>
    </div>
  );
}
