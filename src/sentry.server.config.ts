import * as Sentry from '@sentry/nextjs';

const SENSITIVE_HEADER_RE = /^(authorization|cookie|set-cookie|x-razorpay-signature|x-alertmanager-token|x-api-key|x-load-test-bypass)$/i;

Sentry.init({
  dsn: process.env.SENTRY_DSN || process.env.NEXT_PUBLIC_SENTRY_DSN,
  environment: process.env.NODE_ENV || 'development',

  // Sample 100% of traces locally for verification, 10% in production
  tracesSampleRate: process.env.NODE_ENV === 'development' ? 1.0 : 0.1,

  beforeSend(event) {
    if (event.request) {
      if (event.request.headers) {
        for (const key of Object.keys(event.request.headers)) {
          if (SENSITIVE_HEADER_RE.test(key)) {
            event.request.headers[key] = '[REDACTED]';
          }
        }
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
  },
});
