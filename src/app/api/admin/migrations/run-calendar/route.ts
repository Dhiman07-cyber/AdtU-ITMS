import { NextResponse } from 'next/server';

/**
 * L6 FIX: Disabled retired calendar migration endpoint (410 Gone).
 */
export async function POST() {
  return NextResponse.json(
    {
      success: false,
      code: 'MIGRATION_ENDPOINT_DISABLED',
      error: 'The legacy calendar migration endpoint has been permanently retired.',
    },
    { status: 410 }
  );
}
