import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs/config";
import path from "path";

const isDev = process.env.NODE_ENV === 'development';

const customOrigins = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

const baseProductionOrigins = [
  'adtu-itms.vercel.app',
  'https://adtu-itms.vercel.app',
];

const devOnlyAllowedOrigins = [
  '127.0.0.1',
  'localhost',
  '127.0.0.1:3000',
  'localhost:3000',
  '*.devtunnels.ms',
  '2g747pzk-3000.inc1.devtunnels.ms',
  'https://2g747pzk-3000.inc1.devtunnels.ms',
];

const resolvedAllowedDevOrigins = isDev ? [
  ...baseProductionOrigins,
  ...devOnlyAllowedOrigins,
  ...customOrigins,
] : undefined;

const resolvedServerActionOrigins = [
  'adtu-itms.vercel.app',
  'https://adtu-itms.vercel.app',
  ...(isDev ? ['localhost:3000', '*.devtunnels.ms', 'https://2g747pzk-3000.inc1.devtunnels.ms'] : []),
  ...customOrigins,
];

const nextConfig: NextConfig = {
  /* config options here */
  output: process.env.VERCEL ? undefined : 'standalone',
  allowedDevOrigins: resolvedAllowedDevOrigins,
  // Performance optimizations
  // Next.js 16 Compiler automatic memoization
  reactCompiler: true,

  experimental: {
    agentUpgrade: 'security',
    // Next.js 16 Auth Interrupts for forbidden() & unauthorized() boundaries
    authInterrupts: true,
    // Next.js 16 Turbopack Filesystem Caching for faster dev server restarts
    turbopackFileSystemCacheForDev: true,
    optimizePackageImports: [
      'lucide-react',
      'motion',
      'motion/react',
      'recharts',
      '@radix-ui/react-dialog',
      '@radix-ui/react-dropdown-menu',
      '@radix-ui/react-select',
      '@radix-ui/react-popover',
      '@radix-ui/react-tooltip',
      '@radix-ui/react-tabs',
      '@radix-ui/react-scroll-area',
      '@radix-ui/react-avatar',
      '@radix-ui/react-checkbox',
      '@radix-ui/react-label',
      '@radix-ui/react-slot',
      '@supabase/supabase-js',
      'qrcode.react',
      'jsqr',
      'date-fns',
      'firebase',
      'firebase/firestore',
      'firebase/auth',
      'zod',
      'crypto-js',
      'class-variance-authority',
      'clsx',
      'tailwind-merge',
    ],
    // Faster builds in development
    serverActions: {
      bodySizeLimit: '1mb',
      allowedOrigins: resolvedServerActionOrigins,
    },

    // Note: optimizeCss can cause issues with Turbopack, disable for dev
    // optimizeCss: true,
    // Optimize font loading
    optimizeServerReact: true,
    // Client-side Router Cache staleTimes for instant page-to-page back/forth visits
    staleTimes: {
      dynamic: 30,
      static: 180,
    },
  },

  // Turbopack configuration (moved from experimental.turbo)
  turbopack: {
    root: __dirname, // Expicitly set the project root to fix multiple lockfile warning
    rules: {
      '*.svg': {
        loaders: ['@svgr/webpack'],
        as: '*.js',
      },
    },
  },

  // Compiler optimizations
  compiler: {
    // Keep error/warn output in production builds: removeConsole: true strips
    // ALL console calls including error()/warn(), which silenced every server
    // error log in prod and made the WS server and cron routes undebuggable.
    removeConsole: process.env.NODE_ENV === 'production' ? { exclude: ['error', 'warn'] } : undefined,
  },

  // Webpack optimizations
  webpack: (config, { dev, isServer }) => {
    if (dev) {
      // Development optimizations
      config.optimization = {
        ...config.optimization,
        removeAvailableModules: false,
        removeEmptyChunks: false,
        splitChunks: false,
      };
      // Enable filesystem caching for faster incremental builds
      config.cache = {
        type: 'filesystem',
        version: '1.0.0',
        cacheDirectory: path.resolve('.next/cache/webpack'),
      };
    } else if (!isServer) {
      // Production optimizations — split large vendors into separate cacheable chunks
      config.optimization.splitChunks = {
        chunks: 'all',
        maxInitialRequests: 25,
        minSize: 20000,
        cacheGroups: {
          firebase: {
            test: /[\\/]node_modules[\\/](firebase|@firebase)[\\/]/,
            name: 'firebase',
            chunks: 'all',
            priority: 40,
          },
          supabase: {
            test: /[\\/]node_modules[\\/](@supabase)[\\/]/,
            name: 'supabase',
            chunks: 'all',
            priority: 35,
          },
          uiLibs: {
            test: /[\\/]node_modules[\\/](@radix-ui|motion|framer-motion|recharts|lucide-react|class-variance-authority)[\\/]/,
            name: 'ui-libs',
            chunks: 'all',
            priority: 30,
          },
          vendor: {
            test: /[\\/]node_modules[\\/]/,
            name: 'vendors',
            chunks: 'all',
            priority: 10,
          },
        },
      };
    }
    return config;
  },

  // Configure external image domains (pinned to project cloud/bucket/Supabase host when env configured)
  images: {
    remotePatterns: (() => {
      const cloudName = (process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME || process.env.CLOUDINARY_CLOUD_NAME || '').trim();
      const fbBucket = (process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET || '').trim();
      let supabaseHost = '';
      try {
        if (process.env.NEXT_PUBLIC_SUPABASE_URL) {
          supabaseHost = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).hostname;
        }
      } catch { /* ignore */ }
      return [
        {
          protocol: 'https' as const,
          hostname: 'res.cloudinary.com',
          pathname: cloudName ? `/${cloudName}/**` : '/**',
        },
        {
          protocol: 'https' as const,
          hostname: 'lh3.googleusercontent.com',
          pathname: '/**',
        },
        {
          protocol: 'https' as const,
          hostname: 'api.dicebear.com',
          pathname: '/**',
        },
        {
          protocol: 'https' as const,
          hostname: 'firebasestorage.googleapis.com',
          pathname: fbBucket ? `/v0/b/${fbBucket}/**` : '/**',
        },
        ...(supabaseHost
          ? [{
              protocol: 'https' as const,
              hostname: supabaseHost,
              pathname: '/storage/v1/**',
            }]
          : [
              { protocol: 'https' as const, hostname: '**.supabase.co', pathname: '/storage/v1/**' },
              { protocol: 'https' as const, hostname: '**.supabase.in', pathname: '/storage/v1/**' },
            ]),
      ];
    })(),
    // Image optimization settings - prioritize quality
    formats: ['image/avif', 'image/webp'],
    minimumCacheTTL: 86400,
    dangerouslyAllowSVG: false,
    contentSecurityPolicy: "default-src 'self'; script-src 'none'; sandbox;",
    // Disable automatic optimization for Cloudinary URLs to preserve quality
    unoptimized: false,
    loader: 'default',
    // Configure image qualities for Next.js 16 compatibility
    qualities: [25, 50, 75, 90, 100],
  },

  // Add headers for security, mobile compatibility, and Razorpay
  async headers() {
    const isProduction = process.env.NODE_ENV === 'production';
    const authEmulator = process.env.NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST;
    const emulatorConnectSource = !isProduction && process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID?.startsWith('demo-') &&
      authEmulator && /^(127\.0\.0\.1|localhost):\d+$/.test(authEmulator) ? `http://${authEmulator}` : '';

    // Derive pinned project WS origins and Firebase auth domain for production CSP
    const wsConnectSources = (() => {
      const origins = new Set<string>();
      for (const candidate of [process.env.NEXT_PUBLIC_WS_URL, process.env.WS_SERVER_URL]) {
        if (!candidate) continue;
        try {
          const parsed = new URL(candidate);
          if (parsed.protocol === 'wss:' || parsed.protocol === 'https:') {
            origins.add(`wss://${parsed.host}`);
            origins.add(`https://${parsed.host}`);
          } else if (!isProduction && (parsed.protocol === 'ws:' || parsed.protocol === 'http:')) {
            origins.add(`ws://${parsed.host}`);
            origins.add(`http://${parsed.host}`);
          }
        } catch { /* ignore */ }
      }
      if (origins.size === 0) {
        origins.add('wss://*.onrender.com');
      }
      return Array.from(origins).join(' ');
    })();

    const rawAuthDomain = (process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN || '').trim();
    const pinnedFirebaseAuthFrame = /^[a-z0-9.-]+\.(firebaseapp\.com|web\.app)$/i.test(rawAuthDomain)
      ? `https://${rawAuthDomain}`
      : 'https://adtu-bus-xq.firebaseapp.com';

    // Shared security headers for all routes
    const securityHeaders = [
      // HSTS: Force HTTPS in production
      ...(isProduction ? [{
        key: 'Strict-Transport-Security',
        value: 'max-age=31536000; includeSubDomains; preload',
      }] : []),
      // COOP: isolate browsing context while keeping Firebase Google Sign-In popups functional
      {
        key: 'Cross-Origin-Opener-Policy',
        value: 'same-origin-allow-popups',
      },
      {
        key: 'Cross-Origin-Embedder-Policy',
        value: 'unsafe-none',
      },
      // CSP headers for Firebase Auth, Razorpay, MapLibre, and mobile compatibility
      {
        key: 'Content-Security-Policy',
        value: [
          "default-src 'self'",
          isProduction
            ? "script-src 'self' 'unsafe-inline' https://checkout.razorpay.com https://*.razorpay.com https://apis.google.com https://www.gstatic.com https://www.googletagmanager.com https://*.googletagmanager.com https://www.google-analytics.com https://*.google-analytics.com https://va.vercel-scripts.com"
            : "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://checkout.razorpay.com https://*.razorpay.com https://apis.google.com https://www.gstatic.com https://www.googletagmanager.com https://*.googletagmanager.com https://www.google-analytics.com https://*.google-analytics.com https://vercel.live https://*.vercel.live https://va.vercel-scripts.com",
          // MapLibre uses a Blob worker in the browser.
          // If worker-src isn't explicitly set, browsers fall back to script-src and will block it.
          "worker-src 'self' blob:",
          isProduction
            ? "style-src 'self' 'unsafe-inline' https://checkout.razorpay.com"
            : "style-src 'self' 'unsafe-inline' https://checkout.razorpay.com https://vercel.live https://*.vercel.live",
          isProduction
            ? "img-src 'self' data: blob: https://res.cloudinary.com https://lh3.googleusercontent.com https://api.dicebear.com https://firebasestorage.googleapis.com https://*.supabase.co https://*.supabase.in https://checkout.razorpay.com https://*.razorpay.com https://www.google.com https://www.google-analytics.com https://*.google-analytics.com https://www.googletagmanager.com https://*.googletagmanager.com"
            : "img-src 'self' data: blob: https: https://res.cloudinary.com https://lh3.googleusercontent.com https://api.dicebear.com https://checkout.razorpay.com https://www.google.com https://www.google-analytics.com https://*.google-analytics.com https://www.googletagmanager.com https://*.googletagmanager.com https://vercel.live https://*.vercel.live",
          isProduction
            ? "font-src 'self' data: https://checkout.razorpay.com https://fonts.openmaptiles.org https://demotiles.maplibre.org"
            : "font-src 'self' data: https://checkout.razorpay.com https://fonts.openmaptiles.org https://demotiles.maplibre.org https://vercel.live https://*.vercel.live",
          (isProduction
            ? `connect-src 'self' ${wsConnectSources} https://fonts.openmaptiles.org https://demotiles.maplibre.org https://*.razorpay.com https://api.razorpay.com wss://*.supabase.co https://*.supabase.co https://*.supabase.in https://firestore.googleapis.com https://securetoken.googleapis.com https://identitytoolkit.googleapis.com https://*.googleapis.com https://apis.google.com https://accounts.google.com https://www.google.com https://www.googletagmanager.com https://*.googletagmanager.com https://analytics.google.com https://*.analytics.google.com https://www.google-analytics.com https://*.google-analytics.com https://region1.google-analytics.com https://stats.g.doubleclick.net https://api.cloudinary.com https://*.cloudinary.com https://vitals.vercel-insights.com https://*.ingest.de.sentry.io https://*.sentry.io`
            : `connect-src 'self' ws://localhost:* ws://127.0.0.1:* wss://localhost:* ${wsConnectSources} http://localhost:* https://*.devtunnels.ms https://fonts.openmaptiles.org https://demotiles.maplibre.org https://*.razorpay.com https://api.razorpay.com wss://*.supabase.co https://*.supabase.co https://*.supabase.in https://firestore.googleapis.com https://securetoken.googleapis.com https://identitytoolkit.googleapis.com https://*.googleapis.com https://apis.google.com https://accounts.google.com https://www.google.com https://www.googletagmanager.com https://*.googletagmanager.com https://analytics.google.com https://*.analytics.google.com https://www.google-analytics.com https://*.google-analytics.com https://region1.google-analytics.com https://stats.g.doubleclick.net https://api.cloudinary.com https://*.cloudinary.com https://vercel.live https://*.vercel.live https://vitals.vercel-insights.com https://*.ingest.de.sentry.io https://*.sentry.io`
          ) + (emulatorConnectSource ? ` ${emulatorConnectSource}` : ''),
          isProduction
            ? `frame-src 'self' https://api.razorpay.com https://checkout.razorpay.com https://accounts.google.com ${pinnedFirebaseAuthFrame} https://www.google.com`
            : `frame-src 'self' https://api.razorpay.com https://checkout.razorpay.com https://accounts.google.com ${pinnedFirebaseAuthFrame} https://vercel.live https://*.vercel.live https://www.google.com`,
          // SECURITY (HIGH-3): Strictly forbid external framing (wildcard *.firebaseapp.com previously overrode X-Frame-Options)
          "frame-ancestors 'self'",
          "media-src 'self' blob: data: https://*.supabase.co https://*.supabase.in",
          "base-uri 'self'",
          "form-action 'self' https://api.razorpay.com https://accounts.google.com",
          "object-src 'none'",
          ...(isProduction ? ["upgrade-insecure-requests"] : []),
        ].join('; '),
      },
      // Security headers
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
      { key: 'X-XSS-Protection', value: '1; mode=block' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'X-DNS-Prefetch-Control', value: 'on' },
      { key: 'X-Permitted-Cross-Domain-Policies', value: 'none' },
      {
        key: 'Permissions-Policy',
        value: 'camera=(self), microphone=(), geolocation=(self), payment=(self), usb=(), bluetooth=(), serial=(), hid=(), magnetometer=(), gyroscope=(), accelerometer=(self), autoplay=()',
      },
      { key: 'Cross-Origin-Resource-Policy', value: 'same-origin' },
    ];

    return [
      // ── Web App Manifest: Always revalidate so dev/prod names & icons stay fresh ──
      {
        source: '/manifest.webmanifest',
        headers: [
          { key: 'Cache-Control', value: 'no-cache, must-revalidate' },
        ],
      },
      // ── API routes: Never cache sensitive data ──
      {
        source: '/api/:path*',
        headers: [
          ...securityHeaders,
          { key: 'Cache-Control', value: 'no-store, no-cache, must-revalidate' },
          { key: 'Pragma', value: 'no-cache' },
          { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
        ],
      },
      // ── Health endpoint: Short cache for monitoring tools ──
      // Note: This overrides the /api/:path* Cache-Control for /api/health specifically
      {
        source: '/api/health',
        headers: [
          { key: 'Cache-Control', value: 'no-cache, max-age=0, must-revalidate' },
        ],
      },
      // ── Page routes (excluding API): Security headers + no-cache for HTML pages ──
      // Uses negative lookahead to avoid applying to /api/* routes
      {
        source: '/((?!api|_next/static|_next/image|favicon.ico).*)',
        headers: [
          ...securityHeaders,
          { key: 'Cache-Control', value: 'private, no-cache, must-revalidate' },
        ],
      },
    ];
  },
};

export default withSentryConfig(nextConfig, {
  org: 'dhiman-saikia',
  project: 'adtu_itms',
  authToken: process.env.SENTRY_AUTH_TOKEN,
  silent: !process.env.CI,
});
