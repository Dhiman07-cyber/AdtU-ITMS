import { CapacityFullError } from '@/lib/errors/sentinel-errors';
import { getById,update } from '@/domains/student';
import { isProjectCloudinaryUrl } from '@/lib/cloudinary-server';
import { verifyApiAuth } from '@/lib/security/api-auth';
import { requireModeratorPermission } from '@/lib/security/moderator-permissions';
import { normalizeShift } from '@/lib/utils/shift-utils';
import { NextResponse } from 'next/server';

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await verifyApiAuth(request, ['admin', 'moderator']);
    if (!auth.authenticated) return auth.response;

    const permissionDenied = await requireModeratorPermission(auth, 'students', 'canEdit');
    if (permissionDenied) return permissionDenied;

    const { id } = await params;
    const requestBody = await request.json();

    // FIELD ALLOW-LIST: Only safe fields may be updated via API
    const ALLOWED_FIELDS = new Set([
      'fullName', 'name', 'email', 'phone', 'enrollmentId', 'photoURL',
      'faculty', 'department', 'yearOfStudy',
      'stop_name', 'stop_name', 'stopLat', 'stopLng',
      'shift', 'profilePhotoUrl', 'address', 'bloodGroup', 'dob', 'parentName', 'parentPhone'
    ]);
    const BLOCKED_FIELDS = new Set([
      'status', 'validUntil', 'busId', 'routeId', 'role', 'paymentAmount',
      'seatReleasedAt', 'softBlock', 'hardBlock', 'approvedBy'
    ]);

    const updatedStudentData: Record<string, any> = {};
    for (const [key, value] of Object.entries(requestBody)) {
      if (BLOCKED_FIELDS.has(key)) {
        console.warn(`Blocked attempt to update forbidden field: ${key}`);
        continue;
      }
      if (ALLOWED_FIELDS.has(key)) {
        if (key === 'shift') {
          // F-FLT-06: Shift is a capacity-sensitive field restricted to admins (parity with admin/update-user)
          if (auth.role !== 'admin') {
            return NextResponse.json(
              { error: 'Forbidden: Only administrators can modify student shift assignments.' },
              { status: 403 }
            );
          }
          // Students may ONLY have 'Morning' or 'Evening' - use canonical validation
          const normalized = normalizeShift(value as string);
          if (normalized !== 'Morning' && normalized !== 'Evening') {
            console.warn(`Invalid shift value rejected: ${value}`);
            continue;
          }
          updatedStudentData[key] = normalized;
          continue;
        }
        updatedStudentData[key] = value;
      }
    }

    const student = await getById(id);
    if (!student) {
      return NextResponse.json({ error: 'Student not found' }, { status: 404 });
    }

    for (const photoKey of ['profilePhotoUrl', 'photoURL'] as const) {
      if (updatedStudentData[photoKey] !== undefined) {
        if (updatedStudentData[photoKey] === null || updatedStudentData[photoKey] === '') {
          updatedStudentData[photoKey] = null;
        } else if (typeof updatedStudentData[photoKey] === 'string' && isProjectCloudinaryUrl(updatedStudentData[photoKey])) {
          updatedStudentData[photoKey] = updatedStudentData[photoKey].trim();
        } else {
          return NextResponse.json({ error: 'Invalid profile photo URL' }, { status: 400 });
        }
      }
    }

    const unifiedUpdateData: Record<string, any> = {
      ...updatedStudentData,
      updatedAt: new Date().toISOString(),
    };
    if (unifiedUpdateData.name && !unifiedUpdateData.fullName) {
      unifiedUpdateData.fullName = unifiedUpdateData.name;
    }

    await update(id, unifiedUpdateData);

    // M-3 FIX: Invalidate bus/capacity caches when shift changes and sync users.name
    if (unifiedUpdateData.shift) {
      const { invalidateBusCache } = await import('@/domains/fleet');
      const { invalidateCapacityCache } = await import('@/domains/fleet/services/capacity-cache');
      invalidateBusCache();
      invalidateCapacityCache();
    }
    if (unifiedUpdateData.fullName) {
      const { getSupabaseServer } = await import('@/lib/supabase-server');
      const { invalidateCachedRole } = await import('@/lib/security/role-cache');
      const db = getSupabaseServer();
      await db.from('users').update({ name: unifiedUpdateData.fullName, updated_at: unifiedUpdateData.updatedAt }).eq('uid', student.uid || id);
      invalidateCachedRole(student.uid || id);
    }

    const responseStudent = {
      id: student.id || student.uid,
      name: unifiedUpdateData.fullName ?? unifiedUpdateData.name ?? student.fullName ?? student.name ?? '',
      email: unifiedUpdateData.email ?? student.email ?? '',
      phone: unifiedUpdateData.phone ?? student.phone ?? '',
      alternatePhone: student.altPhone || '',
      enrollmentId: unifiedUpdateData.enrollmentId ?? student.enrollmentId ?? '',
      gender: student.gender || '',
      dob: unifiedUpdateData.dob ?? student.dob ?? '',
      faculty: unifiedUpdateData.faculty ?? student.faculty ?? '',
      department: unifiedUpdateData.department ?? student.department ?? '',
      parentName: unifiedUpdateData.parentName ?? student.parentName ?? '',
      parentPhone: unifiedUpdateData.parentPhone ?? student.parentPhone ?? '',
      busAssigned: student.busId || '',
      routeId: student.routeId || '',
      profilePhotoUrl: unifiedUpdateData.profilePhotoUrl !== undefined ? (unifiedUpdateData.profilePhotoUrl || '') : (student.profilePhotoUrl || ''),
      address: unifiedUpdateData.address ?? student.address ?? '',
      bloodGroup: unifiedUpdateData.bloodGroup ?? student.bloodGroup ?? '',
    };

    return NextResponse.json(responseStudent);
  } catch (error: any) {
    if (error instanceof CapacityFullError) return NextResponse.json({ error: 'The selected bus shift is full.' }, { status: 409 });
    console.error('Error updating student:', error);
    return NextResponse.json({ error: 'Failed to update student' }, { status: 500 });
  }
}
