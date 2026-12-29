/**
 * POST /api/update-profile-photo — Update User Profile Photo
 *
 * SECURITY HARDENING (C-3, H-2, M-3):
 *  - Strict project Cloudinary HTTPS URL validation (blocks arbitrary asset URLs)
 *  - Granular moderator permission checks (students.canEdit / drivers.canEdit)
 *  - PostgreSQL update commits BEFORE deleting old Cloudinary asset
 *  - Ownership verification on old public_id for non-admin callers
 *  - Cache invalidation for student-assignment-cache & driverDisplayCache
 */

import {
  getDriverById,
  getModeratorById,
  getStudentById,
  updateDriver,
  updateModerator,
  updateStudent,
} from '@/domains/identity';
import { invalidateStudentAssignmentCache } from '@/domains/student';
import {
  deleteAsset,
  extractPublicId,
  isProjectCloudinaryUrl,
  isUserOwnedPublicId,
} from '@/lib/cloudinary-server';
import { clearDriverDisplayCache } from '@/lib/services/driver-display-cache';
import { withSecurity } from '@/lib/security/api-security';
import { requireModeratorPermission } from '@/lib/security/moderator-permissions';
import { NextResponse } from 'next/server';
import { z } from 'zod';

const UpdateProfilePhotoSchema = z.object({
  targetType: z.enum(['student', 'driver', 'moderator']),
  targetId: z.string().min(1).max(128),
  newImageUrl: z.string().url().max(2000).refine(
    (url) => isProjectCloudinaryUrl(url),
    'Image URL must be a valid project Cloudinary HTTPS URL'
  ),
  oldImageUrl: z.string().url().max(2000).optional(),
});

export const POST = withSecurity(
  async (request, { auth, body, requestId }) => {
    try {
      const { targetType, targetId, newImageUrl, oldImageUrl } = body as z.infer<typeof UpdateProfilePhotoSchema>;
      const requesterUid = auth.uid;
      const requesterRole = auth.role;

      if (requesterRole === 'admin') {
        // Authorized
      } else if (requesterRole === 'moderator') {
        if (targetType === 'student') {
          const denied = await requireModeratorPermission(auth, 'students', 'canEdit', requestId);
          if (denied) return denied;
        } else if (targetType === 'driver') {
          const denied = await requireModeratorPermission(auth, 'drivers', 'canEdit', requestId);
          if (denied) return denied;
        } else if (targetType === 'moderator' && targetId === requesterUid) {
          // Self photo update allowed for active moderator
        } else {
          return NextResponse.json({ success: false, error: 'Unauthorized to update this profile' }, { status: 403 });
        }
        // SECURITY: Moderator-uploaded new photo must belong to the uploader or the target user
        const newPublicId = extractPublicId(newImageUrl);
        if (!newPublicId || (!isUserOwnedPublicId(newPublicId, requesterUid) && !isUserOwnedPublicId(newPublicId, targetId))) {
          return NextResponse.json({ success: false, error: 'Forbidden: uploaded photo must belong to your account or the target user' }, { status: 403 });
        }
      } else if (requesterRole === 'driver' && targetType === 'driver' && targetId === requesterUid) {
        // Driver self photo update — newImageUrl must belong to this driver
        const newPublicId = extractPublicId(newImageUrl);
        if (!newPublicId || !isUserOwnedPublicId(newPublicId, requesterUid)) {
          return NextResponse.json({ success: false, error: 'Forbidden: uploaded photo must belong to your account' }, { status: 403 });
        }
      } else {
        return NextResponse.json({ success: false, error: 'Unauthorized to update this profile' }, { status: 403 });
      }

      // Fetch target details from PostgreSQL
      let currentData: any = null;
      if (targetType === 'student') {
        currentData = await getStudentById(targetId);
      } else if (targetType === 'driver') {
        currentData = await getDriverById(targetId);
      } else if (targetType === 'moderator') {
        currentData = await getModeratorById(targetId);
      }

      if (!currentData) {
        return NextResponse.json({ success: false, error: `${targetType} not found` }, { status: 404 });
      }

      const previousStoredUrl: string | undefined = currentData.profilePhotoUrl;

      // Commit PostgreSQL update FIRST so failed DB writes never orphan/destroy the live photo
      if (targetType === 'student') {
        await updateStudent(targetId, { profilePhotoUrl: newImageUrl });
        await invalidateStudentAssignmentCache(targetId).catch(() => {});
      } else if (targetType === 'driver') {
        await updateDriver(targetId, { profilePhotoUrl: newImageUrl });
        clearDriverDisplayCache();
      } else if (targetType === 'moderator') {
        await updateModerator(targetId, { profilePhotoUrl: newImageUrl });
      }

      // Post-commit best-effort cleanup of the previous stored Cloudinary photo
      const candidateOldUrl = oldImageUrl || previousStoredUrl;
      if (
        candidateOldUrl &&
        candidateOldUrl !== newImageUrl &&
        candidateOldUrl === previousStoredUrl &&
        isProjectCloudinaryUrl(candidateOldUrl)
      ) {
        const publicId = extractPublicId(candidateOldUrl);
        const canDeleteOldAsset =
          requesterRole === 'admin' ||
          (publicId !== null && (isUserOwnedPublicId(publicId, targetId) || isUserOwnedPublicId(publicId, requesterUid)));
        if (publicId && canDeleteOldAsset) {
          await deleteAsset(publicId).catch((err) => {
            console.warn('[update-profile-photo] Old asset cleanup warning:', err?.message);
          });
        }
      }

      return NextResponse.json({
        success: true,
        message: 'Profile photo updated successfully',
      });
    } catch (error: any) {
      console.error('Error updating profile photo:', error);
      return NextResponse.json({ success: false, error: 'Failed to update profile photo' }, { status: 500 });
    }
  },
  {
    requiredRoles: ['admin', 'moderator', 'driver'],
    schema: UpdateProfilePhotoSchema,
    rateLimit: { maxRequests: 5, windowMs: 60_000 },
  }
);
