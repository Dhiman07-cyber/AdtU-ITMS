'use client';

import Script from 'next/script';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';

declare global {
  interface Window {
    gtag: (...args: unknown[]) => void;
    dataLayer: unknown[];
  }
}

function isTrackingSuppressedForCurrentUser(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    // Respect browser Do-Not-Track / Global Privacy Control signals
    if (navigator.doNotTrack === '1' || (navigator as any).globalPrivacyControl === true) {
      return true;
    }

    // Fail-closed / deferred analytics: do NOT load GA4 for anonymous visitors or
    // users without an explicit privacy decision and confirmed adult (18+) status.
    const consent = localStorage.getItem('itms_analytics_consent');
    if (consent !== 'granted') {
      return true;
    }

    // Require explicit confirmed adult flag (isMinor === false) derived from stored DOB;
    // unknown/missing age or minor status keeps analytics disabled.
    const raw = localStorage.getItem('adtu_bus_user_data');
    if (!raw) return true;
    const parsed = JSON.parse(raw);
    if (parsed?.isMinor === true) return true;
    if (parsed?.isMinor === false) return false;

    const dob = parsed?.dob || parsed?.dateOfBirth;
    if (!dob) return true;
    const birth = new Date(dob);
    if (Number.isNaN(birth.getTime())) return true;
    const today = new Date();
    let age = today.getFullYear() - birth.getFullYear();
    const m = today.getMonth() - birth.getMonth();
    if (m < 0 || (m === 0 && today.getDate() < birth.getDate())) age--;
    return age < 18;
  } catch {
    // fail closed
    return true;
  }
}

/**
 * Universal event tracker for Google Analytics 4
 */
export function trackEvent(eventName: string, parameters?: Record<string, unknown>) {
  if (isTrackingSuppressedForCurrentUser()) return;
  if (typeof window !== 'undefined' && typeof window.gtag === 'function') {
    window.gtag('event', eventName, parameters);
  } else if (process.env.NODE_ENV === 'development') {
    console.log('[GA4 Debug Event]:', eventName, parameters);
  }
}

export default function Analytics() {
  const measurementId =
    process.env.NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID ||
    process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID;

  const pathname = usePathname();
  const [suppressed, setSuppressed] = useState(true);

  useEffect(() => {
    setSuppressed(isTrackingSuppressedForCurrentUser());
  }, [pathname]);

  // Track client-side route navigation (pathname ONLY — never forward query-string parameters/PII)
  useEffect(() => {
    if (!suppressed && measurementId && typeof window !== 'undefined' && typeof window.gtag === 'function') {
      window.gtag('config', measurementId, {
        page_path: pathname,
        anonymize_ip: true,
        allow_google_signals: false,
        allow_ad_personalization_signals: false,
      });
    }
  }, [pathname, measurementId, suppressed]);

  // Do not load live GTM in development mode, if unconfigured, or if suppressed (minor/DNT/GPC)
  if (process.env.NODE_ENV === 'development' || !measurementId || suppressed) {
    return null;
  }

  return (
    <>
      {/* Global Site Tag (gtag.js) - Google Analytics 4 (Loaded with lazyOnload to avoid preload violations and LCP degradation) */}
      <Script
        strategy="lazyOnload"
        src={`https://www.googletagmanager.com/gtag/js?id=${measurementId}`}
      />
      <Script
        id="google-analytics-init"
        strategy="lazyOnload"
        dangerouslySetInnerHTML={{
          __html: `
            window.dataLayer = window.dataLayer || [];
            function gtag(){window.dataLayer.push(arguments);}
            window.gtag = gtag;
            gtag('js', new Date());
            gtag('config', '${measurementId}', {
              page_path: window.location.pathname,
              anonymize_ip: true,
              allow_google_signals: false,
              allow_ad_personalization_signals: false,
              send_page_view: true
            });
          `,
        }}
      />
    </>
  );
}
