"use client";

import { useAuth } from '@/contexts/auth-context';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

export default function ApplyRedirectPage() {
  const { currentUser, userData, loading } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (loading) return;
    if (!currentUser) {
      router.replace('/login');
      return;
    }
    if (userData?.role) {
      router.replace(`/${userData.role}`);
      return;
    }
    const query = typeof window !== 'undefined' ? window.location.search : '';
    router.replace(`/apply/form${query}`);
  }, [loading, currentUser, userData, router]);

  return (
    <div className="min-h-screen bg-[#FFF6F3] dark:bg-[#05060e] text-slate-700 dark:text-slate-300 flex items-center justify-center p-6">
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-[#0c0e1a] border border-rose-200/70 dark:border-zinc-800 p-6 text-center space-y-2 shadow-sm">
        <p className="text-sm font-semibold text-slate-900 dark:text-white">Opening application form...</p>
        <p className="text-xs text-slate-500 dark:text-slate-400">Checking your account status.</p>
      </div>
    </div>
  );
}
