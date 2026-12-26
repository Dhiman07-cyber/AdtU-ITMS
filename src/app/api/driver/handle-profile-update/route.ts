import { getAllBuses, getBusById } from '@/domains/fleet';
import { processProfileUpdate } from '@/domains/driver/services/profile-update-review.service';
import { getStudentById } from '@/domains/identity';
import { invalidateStudentAssignment } from '@/domains/student';
import { withSecurity } from '@/lib/security/api-security';
import { RateLimits } from '@/lib/security/rate-limiter';
import { HandleProfileUpdateSchema } from '@/lib/security/validation-schemas';
import { getSupabaseServer } from '@/lib/supabase-server';
import { v2 as cloudinary } from 'cloudinary';
import { NextResponse } from 'next/server';

// Configure Cloudinary
if (process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET && process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME) {
  cloudinary.config({
    cloud_name: process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
  });
}

/**
 * Helper to process profile update approval/rejection 100% in PostgreSQL.
 * Zero Firestore usage (Fix Blind Spot 4).
 */
export const POST = withSecurity(
  async (request, { auth, body }) => {
    const { requestId, action } = body as any;
    const role = (auth as any).role || 'driver';
    return processProfileUpdate(requestId, action, auth.uid, role);
  },
  {
    requiredRoles: ['driver', 'moderator', 'admin'],
    schema: HandleProfileUpdateSchema,
    rateLimit: RateLimits.CREATE,
    allowBodyToken: true,
  }
);