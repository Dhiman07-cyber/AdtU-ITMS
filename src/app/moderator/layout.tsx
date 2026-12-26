"use client";

import { PermissionDeniedCard } from '@/components/PermissionDeniedCard';
import { useAuth } from '@/contexts/auth-context';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import ModeratorLoading from './loading';

export default function ModeratorLayout({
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

    // Role check logic - Allow BOTH admin and moderator
    if (userData) {
      const isAuthorized = userData.role === 'moderator' || userData.role === 'admin';
      if (!isAuthorized) {
        router.replace(`/${userData.role}`);
      }
    }
  }, [currentUser, userData, loading, router]);

  // Show lightweight layout skeleton immediately while auth settles
  if (loading || (currentUser && !userData)) {
    return <ModeratorLoading />;
  }

  // Final gate - Allow both admin and moderator
  const isAuthorized = userData?.role === 'admin' || userData?.role === 'moderator';
  if (!currentUser || !isAuthorized) {
    return null;
  }

  // Suspended or inactive moderator check - completely block access
  if (userData.role === 'moderator' && userData.status && userData.status !== 'active') {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center p-4">
        <PermissionDeniedCard
          title="Moderator Access Suspended"
          description="Your moderator account access has been temporarily revoked or suspended by an administrator. Please contact your system administrator for assistance."
          actionName="Moderator Portal Access"
          showGoBack={false}
        />
      </div>
    );
  }

  return <>{children}</>;
}
