import { NextResponse } from 'next/server';

/**
 * C2 FIX: Disabled one-off Firestore -> PostgreSQL route migration endpoint (410 Gone).
 * Previously exposed ?action=rollback which wiped the entire public.routes table.
 * PostgreSQL is now the permanent canonical owner of routes.
 */
export async function POST() {
  return NextResponse.json(
    {
      success: false,
      code: 'MIGRATION_ENDPOINT_DISABLED',
      error: 'The one-off route migration endpoint has been permanently retired.',
    },
    { status: 410 }
  );
}
