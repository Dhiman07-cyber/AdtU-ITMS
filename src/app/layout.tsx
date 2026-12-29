import AppShell from '@/components/AppShell';
import MobileErrorHandler from '@/components/MobileErrorHandler';
import SimpleErrorBoundary from '@/components/simple-error-boundary';
import SmoothScrollProvider from '@/components/smooth-scroll-provider';
import { ThemeProvider } from '@/components/theme-provider';
import { AuthProvider } from '@/contexts/auth-context';
import { NotificationProvider } from '@/contexts/NotificationContext';
import { ToastProvider } from '@/contexts/toast-context';
import { Toaster } from 'sonner';
import { suppressConsoleWarnings } from '@/lib/console-suppress';
import { Analytics as VercelAnalytics } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";
import type { Metadata } from 'next';
import { APP_NAME, isProduction } from '@/lib/app-config';
import Analytics from '@/components/Analytics';
import { Suspense } from 'react';
import '../styles/animations.css';
import './globals.css';

declare global {
  interface Window {
    gtag: (...args: unknown[]) => void;
    dataLayer: unknown[];
  }
}

// Suppress Next.js 15 params warnings in development
suppressConsoleWarnings();

export const metadata: Metadata = {
  title: {
    template: `%s | ${APP_NAME}`,
    default: `${APP_NAME} - Integrated Transit Management System`,
  },
  description: `${APP_NAME} is a comprehensive real-time bus tracking and transit management system for Assam down town University students, drivers, and administration.`,
  keywords: ['AdtU', 'Assam down town University', 'Bus Tracking', 'Transit Management', 'Student Transport', 'ITMS'],
  authors: [{ name: 'AdtU IT Cell' }],
  creator: 'Assam down town University',
  openGraph: {
    title: `${APP_NAME} - Integrated Transit Management System`,
    description: 'Real-time bus tracking, smart passes, and secure payment management for AdtU transport services.',
    url: 'https://bus.adtu.in',
    siteName: APP_NAME,
    locale: 'en_IN',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: `${APP_NAME} - Integrated Transit Management`,
    description: 'Real-time bus tracking and transport management for AdtU.',
  },
  manifest: '/manifest.webmanifest',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'default',
    title: APP_NAME,
  },
  icons: {
    icon: '/favicon.ico',
    shortcut: '/favicon.ico',
    apple: isProduction ? '/adtu-itms-logo.png' : '/adtu-logo.png',
  },
};

export const viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover' as const,
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className="min-h-full dark" suppressHydrationWarning>

      <head>
        <style
          dangerouslySetInnerHTML={{
            __html: `html.itms-boot-redirecting,html.itms-boot-redirecting body{background:#05060e!important;overflow:hidden!important}html.itms-boot-redirecting body>*{visibility:hidden!important}html.itms-boot-redirecting::after{content:"";position:fixed;inset:0;margin:auto;width:72px;height:72px;background:url('/adtu-new-logo.svg') center/contain no-repeat;animation:itms-boot-pulse 1.5s ease-in-out infinite;z-index:2147483647}@keyframes itms-boot-pulse{0%,100%{opacity:1}50%{opacity:.45}}`,
          }}
        />
        <script
          id="itms-theme-script"
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var t=localStorage.getItem('itms-theme')||'dark';if(t==='light'){document.documentElement.classList.remove('dark');document.documentElement.classList.add('light');document.documentElement.style.colorScheme='light';}else{document.documentElement.classList.add('dark');document.documentElement.classList.remove('light');document.documentElement.style.colorScheme='dark';}}catch(e){}})();`,
          }}
        />
        <script
          id="itms-boot-redirect-script"
          dangerouslySetInnerHTML={{
            __html: `(function(){try{if(location.pathname!=='/')return;var dest=null;var raw=localStorage.getItem('adtu_bus_user_data');if(raw){var u=JSON.parse(raw);var r=u&&u.role;if(r==='student'||r==='driver'||r==='admin'||r==='moderator'){dest='/'+r;}}if(!dest){var hint=localStorage.getItem('adtu_bus_session_hint');if(hint==='student'||hint==='driver'||hint==='admin'||hint==='moderator'){dest='/'+hint;}else if(hint==='apply'){var st=localStorage.getItem('applicationState');var pending=localStorage.getItem('adtu_bus_pending_app')==='1';var needs=localStorage.getItem('adtu_bus_needs_app')==='1';if(pending||needs||(st&&/^(draft|verified|submitted|pending|awaiting_verification|verified_upcoming|pending_seat_allocation)$/.test(st))){dest='/apply/form';}}}if(dest){document.documentElement.classList.add('itms-boot-redirecting');location.replace(dest);setTimeout(function(){document.documentElement.classList.remove('itms-boot-redirecting');},2500);}}catch(e){document.documentElement.classList.remove('itms-boot-redirecting');}})();`,
          }}
        />
      </head>
      <body className="min-h-dvh bg-background text-foreground" suppressHydrationWarning>
        <Suspense fallback={null}>
          <Analytics />
        </Suspense>
        <MobileErrorHandler />
        <SimpleErrorBoundary>
          <ThemeProvider>
            <ToastProvider>
              <AuthProvider>
                <NotificationProvider>
                  <SmoothScrollProvider>
                    <AppShell>
                      {children}
                      {process.env.VERCEL === '1' && (
                        <>
                          <SpeedInsights />
                          <VercelAnalytics />
                        </>
                      )}
                    </AppShell>
                    <Toaster position="top-right" richColors closeButton />
                  </SmoothScrollProvider>
                </NotificationProvider>
              </AuthProvider>
            </ToastProvider>
          </ThemeProvider>
        </SimpleErrorBoundary>
      </body>
    </html>
  );
}
