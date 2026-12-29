import { getAllBuses, getBusById } from '@/domains/fleet';
import { invalidateStudentAssignment } from '@/domains/student';
import { deleteAsset, extractPublicId, isProjectCloudinaryUrl } from '@/lib/cloudinary-server';
import { requireModeratorPermission } from '@/lib/security/moderator-permissions';
import { invalidateCachedRole } from '@/lib/security/role-cache';
import { getSupabaseServer } from '@/lib/supabase-server';
import { NextResponse } from 'next/server';

export async function processProfileUpdate(
  requestId: string,
  action: 'approve' | 'reject',
  callerUid: string,
  callerRole: string
) {
  // H-4 FIX: Enforce fine-grained students.canEdit permission for moderators
  if (callerRole === 'moderator') {
    const permDenied = await requireModeratorPermission(
      { uid: callerUid, email: '', role: 'moderator', name: '' },
      'students',
      'canEdit'
    );
    if (permDenied) return permDenied;
  }

  const supabase = getSupabaseServer();

  // Find student row holding this pending_profile_update in PostgreSQL
  let student: any = null;

  // L-3 FIX: Preserve UIDs containing underscores by stripping the prefix and final _<timestamp>
  if (requestId.startsWith('profile_update_')) {
    const rest = requestId.slice('profile_update_'.length);
    const lastUnderscore = rest.lastIndexOf('_');
    if (lastUnderscore > 0) {
      const extractedUid = rest.slice(0, lastUnderscore);
      const { data } = await supabase
        .from('student_profiles')
        .select('*')
        .eq('uid', extractedUid)
        .maybeSingle();
      if (data && data.pending_profile_update) {
        student = data;
      }
    }
  }

  // Fallback: Query by pending_profile_update matching requestId (escaped for ILIKE)
  if (!student) {
    const escapedId = requestId.replace(/[\\%_]/g, (m) => `\\${m}`);
    const { data: candidates } = await supabase
      .from('student_profiles')
      .select('*')
      .not('pending_profile_update', 'is', null)
      .ilike('pending_profile_update', `%${escapedId}%`)
      .limit(5);

    if (candidates && candidates.length > 0) {
      student = candidates.find((c: any) => {
        try {
          const parsed = JSON.parse(c.pending_profile_update);
          return parsed?.requestId === requestId;
        } catch {
          return false;
        }
      }) || null;
    }
  }

  if (!student || !student.pending_profile_update) {
    return NextResponse.json(
      { error: 'Profile update request not found or already processed' },
      { status: 404 }
    );
  }

  let requestData: any = null;
  try {
    requestData = JSON.parse(student.pending_profile_update);
  } catch {
    requestData = {
      requestId,
      studentUid: student.uid,
      currentImageUrl: student.profile_photo_url,
      newImageUrl: null,
      currentName: student.full_name,
      newName: student.full_name,
      busId: student.bus_id,
      status: 'pending',
    };
  }

  if (requestData?.requestId && requestData.requestId !== requestId) {
    return NextResponse.json(
      { error: 'Profile update request not found or already processed' },
      { status: 404 }
    );
  }

  // Verify authorization if caller is a driver
  if (callerRole === 'driver') {
    let isAuthorized = false;
    const studentBusId = student.bus_id;

    if (studentBusId) {
      const busData = await getBusById(studentBusId);
      if (busData && ((busData as any).assignedDriverId === callerUid || busData.driverUID === callerUid)) {
        isAuthorized = true;
      }
    }

    if (!isAuthorized) {
      const allBuses = await getAllBuses();
      const driverBuses = allBuses.filter(
        (b) => (b as any).assignedDriverId === callerUid || b.driverUID === callerUid
      );
      for (const bus of driverBuses) {
        const bId = bus.busId || bus.id || '';
        if (bId && studentBusId && bId === studentBusId) {
          isAuthorized = true;
          break;
        }
      }
    }

    if (!isAuthorized) {
      return NextResponse.json(
        { error: "Unauthorized: You are not assigned to this student's bus" },
        { status: 403 }
      );
    }
  }

  const nowIso = new Date().toISOString();

  if (action === 'approve') {
    const newImageUrl = requestData.newImageUrl || student.profile_photo_url;
    const newName = requestData.newName || student.full_name;

    // Commit PostgreSQL update FIRST so failed DB writes never destroy the existing photo
    const { error: spErr } = await supabase
      .from('student_profiles')
      .update({
        profile_photo_url: newImageUrl,
        full_name: newName,
        pending_profile_update: null,
        updated_at: nowIso,
      })
      .eq('uid', student.uid);

    if (spErr) {
      console.error('[profile-update] student_profiles update failed:', spErr.message);
      return NextResponse.json({ error: 'Failed to approve profile update' }, { status: 500 });
    }

    if (requestData.newName) {
      const { error: userErr } = await supabase
        .from('users')
        .update({ name: requestData.newName, updated_at: nowIso })
        .eq('uid', student.uid);
      if (userErr) {
        console.error('[profile-update] users name sync failed:', userErr.message);
      }
      invalidateCachedRole(student.uid);
    }

    // Post-commit cleanup of previous Cloudinary asset (strictly project Cloudinary URL)
    if (
      requestData.currentImageUrl &&
      requestData.currentImageUrl !== newImageUrl &&
      requestData.currentImageUrl === student.profile_photo_url &&
      isProjectCloudinaryUrl(requestData.currentImageUrl)
    ) {
      const publicId = extractPublicId(requestData.currentImageUrl);
      if (publicId) {
        await deleteAsset(publicId).catch((err) => {
          console.error('Error deleting old profile photo from Cloudinary:', err);
        });
      }
    }

    invalidateStudentAssignment(student.uid).catch(() => {});
    console.log(`Profile update approved in PostgreSQL for student ${student.uid}: ${requestId}`);

    return NextResponse.json({
      success: true,
      message: 'Profile update approved successfully',
    });
  }

  // action === 'reject'
  const { error: rejectErr } = await supabase
    .from('student_profiles')
    .update({
      pending_profile_update: null,
      updated_at: nowIso,
    })
    .eq('uid', student.uid);

  if (rejectErr) {
    console.error('[profile-update] reject update failed:', rejectErr.message);
    return NextResponse.json({ error: 'Failed to reject profile update' }, { status: 500 });
  }

  // Post-commit cleanup of rejected uploaded image (only if strict project Cloudinary URL)
  if (
    requestData.newImageUrl &&
    requestData.newImageUrl !== student.profile_photo_url &&
    isProjectCloudinaryUrl(requestData.newImageUrl)
  ) {
    const publicId = extractPublicId(requestData.newImageUrl);
    if (publicId) {
      await deleteAsset(publicId).catch((err) => {
        console.error('Error deleting rejected profile photo from Cloudinary:', err);
      });
    }
  }

  invalidateStudentAssignment(student.uid).catch(() => {});
  console.log(`Profile update rejected in PostgreSQL for student ${student.uid}: ${requestId}`);

  return NextResponse.json({
    success: true,
    message: 'Profile update rejected successfully',
  });
}
