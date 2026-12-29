/**
 * Next.js 16 Client Instrumentation
 *
 * Loaded automatically by Next.js in the browser (not on the server).
 * Initializes privacy-safe Sentry error monitoring and performance tracing:
 *  - PII not collected by default + scrubbed in beforeSend
 *  - Session Replay intentionally disabled (DPDP Act minor protection & zero behavioral recording)
 *  - beforeSend scrubs auth headers, cookies, query strings, and sensitive tokens
 */

import * as Sentry from '@sentry/nextjs';

const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;

function scrubClientEvent<T extends Sentry.ErrorEvent>(event: T): T {
  if (event.request) {
    if (event.request.headers) {
      delete event.request.headers['authorization'];
      delete event.request.headers['Authorization'];
      delete event.request.headers['cookie'];
      delete event.request.headers['Cookie'];
    }
    delete event.request.cookies;
    if (event.request.query_string) {
      event.request.query_string = '[REDACTED]';
    }
  }
  if (event.user) {
    delete event.user.email;
    delete event.user.ip_address;
  }
  return event;
}

if (typeof window !== 'undefined' && dsn) {
  Sentry.init({
    dsn,
    environment: process.env.NODE_ENV || 'development',

    // Sample 100% of traces locally for verification, 10% in production
    tracesSampleRate: process.env.NODE_ENV === 'development' ? 1.0 : 0.1,

    // Privacy & DPDP compliance: Session Replay disabled by default
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 0,

    beforeSend(event) {
      return scrubClientEvent(event);
    },
  });
}

// Keep existing register() export for compatibility
export function register() {
  if (typeof window === 'undefined') return;

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    const message =
      reason instanceof Error ? reason.message : String(reason ?? 'Unknown rejection');
    const stack = reason instanceof Error ? reason.stack : undefined;

    console.error('[Client] Unhandled promise rejection:', {
      message,
      stack,
      url: window.location.href,
      timestamp: new Date().toISOString(),
    });
  });

  window.addEventListener('error', (event) => {
    if (!event.error) return;

    console.error('[Client] Uncaught runtime error:', {
      message: event.message,
      filename: event.filename,
      lineno: event.lineno,
      colno: event.colno,
      stack: event.error?.stack,
      url: window.location.href,
      timestamp: new Date().toISOString(),
    });
  });
}

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
