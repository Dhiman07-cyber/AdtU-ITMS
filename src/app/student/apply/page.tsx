"use client";

import { useAuth } from '@/contexts/auth-context';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

export default function StudentApplyPage() {
  const { currentUser, userData, loading } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (!loading && !currentUser) {
      router.push('/login');
      return;
    }

    // Redirect directly to application form
    if (!loading && currentUser) {
      router.replace('/apply/form');
    }
  }, [currentUser, userData, loading, router]);

  return (
    <div className="min-h-[60vh] w-full max-w-md mx-auto px-4 pt-20 pb-12 flex items-center justify-center">
      <div className="w-full rounded-2xl bg-white dark:bg-[#0c0e1a] border border-rose-200/70 dark:border-zinc-800 p-6 text-center space-y-2 shadow-sm">
        <p className="text-sm font-semibold text-slate-900 dark:text-white">Opening application form...</p>
        <p className="text-xs text-slate-500 dark:text-slate-400">Redirecting you to the form.</p>
      </div>
    </div>
  );
}
