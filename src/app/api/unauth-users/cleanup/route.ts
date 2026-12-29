import { verifyApiAuth } from '@/lib/security/api-auth';
import { verifyCronAuth } from '@/lib/security/cron-auth';
import { runUnauthUsersCleanup } from '@/lib/services/unauth-cleanup.service';
import { NextRequest, NextResponse } from 'next/server';

/**
 * Cleanup old unauth users and handle application states.
 * Invoked by daily cron or manually by an admin.
 */
export async function POST(request: NextRequest) {
  try {
    if (!verifyCronAuth(request)) {
      const auth = await verifyApiAuth(request, ['admin']);
      if (!auth.authenticated) return auth.response;
    }

    const summary = await runUnauthUsersCleanup();

    return NextResponse.json({
      success: true,
      message: 'Cleanup completed successfully',
      deletedCount: summary.deleted,
      results: {
        totalProcessed: summary.totalProcessed,
        deleted: summary.deleted,
        moved: summary.moved,
        kept: summary.kept,
      },
      details: summary.details,
    });
  } catch (error: any) {
    console.error('Error during unauth-users cleanup:', error);
    return NextResponse.json(
      { error: 'Failed to cleanup unauth users' },
      { status: 500 }
    );
  }
}

// F-ADM-04: Do not expose destructive user deletion on HTTP GET
export async function GET() {
  return NextResponse.json(
    { error: 'Method Not Allowed. Use POST for unauth-users cleanup.' },
    { status: 405 }
  );
}
