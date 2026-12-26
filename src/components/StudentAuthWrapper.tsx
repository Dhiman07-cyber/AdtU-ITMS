"use client";

import StudentAccessBlockScreen from '@/components/StudentAccessBlockScreen';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/auth-context';
import { RefreshCw } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';

interface StudentAuthWrapperProps {
  children: React.ReactNode;
}

/**
 * Wrapper component that ensures user is an authenticated student.
 * Prevents indefinite blank screens / stuck skeletons when auth settles with missing userData.
 */
export default function StudentAuthWrapper({ children }: StudentAuthWrapperProps) {
  const { currentUser, userData, loading, needsApplication, hasPendingApp, signOut, refreshUserData } = useAuth();
  const router = useRouter();
  const [retrying, setRetrying] = useState(false);

  useEffect(() => {
    if (loading) return;

    // Actually redirect unauthenticated users instead of returning null forever
    if (!currentUser) {
      router.replace('/login');
      return;
    }

    // Redirect applicants back to /apply/form instead of stranding them on /student
    if (!userData && (needsApplication || hasPendingApp)) {
      router.replace('/apply/form');
      return;
    }

    // If not a student, redirect to appropriate dashboard
    if (userData && userData.role !== 'student') {
      router.replace(`/${userData.role}`);
    }
  }, [currentUser, userData, loading, needsApplication, hasPendingApp, router]);

  // Loading state: lightweight structural skeleton
  if (loading) {
    return (
      <div className="flex-1 w-full bg-[#FFF6F3] dark:bg-[#0a0f1f] pt-16 sm:pt-20 pb-20 px-3.5 sm:px-6 lg:px-8">
        <div className="max-w-7xl mx-auto space-y-4 sm:space-y-6 animate-pulse">
          <div className="h-36 sm:h-40 rounded-2xl md:rounded-3xl bg-white/80 dark:bg-gray-900/90 border border-rose-100/60 dark:border-white/10" />
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4 md:gap-6">
            <div className="h-32 rounded-xl bg-white/80 dark:bg-gray-900/80 border border-rose-100/60 dark:border-white/10" />
            <div className="h-32 rounded-xl bg-white/80 dark:bg-gray-900/80 border border-rose-100/60 dark:border-white/10" />
            <div className="h-32 rounded-xl bg-white/80 dark:bg-gray-900/80 border border-rose-100/60 dark:border-white/10" />
            <div className="h-32 rounded-xl bg-white/80 dark:bg-gray-900/80 border border-rose-100/60 dark:border-white/10" />
          </div>
        </div>
      </div>
    );
  }

  // Redirecting unauthenticated users or applicants
  if (!currentUser || (!userData && (needsApplication || hasPendingApp))) {
    return null;
  }

  // Transient error/timeout where Firebase session exists but /api/auth/user hasn't returned userData yet
  if (!userData) {
    return (
      <div className="flex-1 min-h-[70vh] w-full flex flex-col items-center justify-center bg-[#FFF6F3] dark:bg-[#0a0f1f] px-4 text-center gap-4">
        <div className="max-w-sm space-y-1.5">
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">
            Unable to load your profile
          </h2>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
            The connection timed out while checking your account. Tap retry to continue.
          </p>
        </div>
        <Button
          onClick={async () => {
            setRetrying(true);
            try {
              await refreshUserData();
            } finally {
              setRetrying(false);
            }
          }}
          disabled={retrying}
          className="h-10 px-5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold gap-2 cursor-pointer"
        >
          <RefreshCw className={`h-4 w-4 ${retrying ? 'animate-spin' : ''}`} />
          {retrying ? 'Retrying...' : 'Retry'}
        </Button>
      </div>
    );
  }

  // Check if admin has revoked/suspended/hard-blocked access
  const isRevoked =
    userData.role === 'student' &&
    userData.status &&
    ['suspended', 'inactive', 'revoked', 'hard_blocked', 'pending_deletion'].includes(userData.status);

  if (isRevoked) {
    return (
      <StudentAccessBlockScreen
        validUntil={(userData as any)?.validUntil ?? null}
        studentName={(userData as any)?.fullName || (userData as any)?.name || 'Student'}
        reason="inactive_status"
        onLogout={signOut}
        deadlineConfig={null}
      />
    );
  }

  return <>{children}</>;
}
