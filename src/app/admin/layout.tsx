"use client";

import { useAuth } from '@/contexts/auth-context';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import AdminLoading from './loading';

export default function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { currentUser, userData, loading } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (loading) return;

    if (!currentUser) {
      if (typeof window !== 'undefined') {
        sessionStorage.setItem('returnUrl', window.location.pathname);
      }
      router.replace('/login');
      return;
    }

    if (userData && userData.role !== 'admin') {
      router.replace(`/${userData.role}`);
    }
  }, [currentUser, userData, loading, router]);

  // Show lightweight layout skeleton immediately while auth settles
  if (loading || (currentUser && !userData)) {
    return <AdminLoading />;
  }

  // Final gate
  if (!currentUser || userData?.role !== 'admin') {
    return null;
  }

  return <>{children}</>;
}
