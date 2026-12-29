import { NextResponse } from 'next/server';

/**
 * H-6 FIX: Legacy endpoint disabled (410 Gone).
 * Previously minted synthetic non-Firebase UIDs disconnected from Firebase Auth,
 * leaving created moderators unable to sign in.
 * Canonical provisioning path: POST /api/admin/create-user with role='moderator'.
 */
export async function POST() {
  return NextResponse.json(
    {
      success: false,
      code: 'LEGACY_ENDPOINT_DISABLED',
      error: 'Legacy /api/moderators/add endpoint is disabled. Use POST /api/admin/create-user instead.',
    },
    { status: 410 }
  );
}
