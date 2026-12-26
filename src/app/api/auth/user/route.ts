import { checkApplication } from '@/domains/application';
import { getUserById,updateUser } from '@/domains/identity';
import { withSecurity } from '@/lib/security/api-security';
import { NextResponse } from 'next/server';

const PENDING_APP_STATES = new Set([
  'submitted',
  'pending',
  'awaiting_verification',
  'verified_upcoming',
  'pending_seat_allocation',
]);

/**
 * GET /api/auth/user
 *
 * Returns the current user's data from PostgreSQL.
 * Replaces client-side Firestore reads in auth-context.tsx and user-service.ts.
 */
export const GET = withSecurity(
  async (request, { auth, requestId }) => {
    try {
      const uid = auth.uid;

      if (!uid) {
        return NextResponse.json({
          success: true,
          exists: false,
          user: null,
        });
      }

      const user = await getUserById(uid);

      if (!user) {
        let hasPendingApp = false;
        let applicationState: string | null = null;
        try {
          const appCheck = await checkApplication(uid);
          if (appCheck.hasApplication && appCheck.state) {
            applicationState = appCheck.state;
            hasPendingApp = PENDING_APP_STATES.has(appCheck.state);
          }
        } catch (appErr) {
          console.warn('Could not check pending application in /api/auth/user:', appErr);
        }

        return NextResponse.json({
          success: true,
          exists: false,
          hasPendingApp,
          applicationState,
          message: 'User not found',
        });
      }

      // Update last_login_at in background asynchronously
      updateUser(uid, { lastLoginAt: new Date().toISOString() }).catch(() => {});

      return NextResponse.json({
        success: true,
        exists: true,
        user: {
          uid: user.uid,
          email: user.email,
          name: user.name,
          role: user.role,
          createdAt: user.createdAt,
          lastLoginAt: user.lastLoginAt,
          ...user,
        },
      });
    } catch (error: any) {
      console.error('Error fetching user:', error);
      return NextResponse.json(
        { error: 'Failed to fetch user' },
        { status: 500 }
      );
    }
  },
  {
    optionalAuth: true,
  }
);
