import { createAuditEvent } from '@/domains/audit';
import { getModeratorById, updateModerator } from '@/domains/identity';
import { isProjectCloudinaryUrl } from '@/lib/cloudinary-server';
import { verifyApiAuth } from '@/lib/security/api-auth';
import { applyRateLimit, createRateLimitId, RateLimits } from '@/lib/security/rate-limiter';
import { invalidateCachedRole } from '@/lib/security/role-cache';
import { UIDSchema, UpdateModeratorSchema, validateInput } from '@/lib/security/validation-schemas';
import { getSupabaseServer } from '@/lib/supabase-server';
import { NextResponse } from 'next/server';

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await verifyApiAuth(request, ['admin']);
    if (!auth.authenticated) return auth.response;

    const rl = await applyRateLimit(createRateLimitId(auth.uid, 'moderator-update'), RateLimits.CREATE);
    if (!rl.allowed) {
      return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: rl.headers });
    }

    const { id } = await params;
    const uidCheck = validateInput(UIDSchema, id);
    if (!uidCheck.success) {
      return NextResponse.json({ error: 'Invalid moderator ID' }, { status: 400 });
    }

    const rawBody = await request.json();
    const {
      fullName,
      name,
      email,
      phone,
      alternatePhone,
      aadharNumber,
      address,
      employeeId,
      profilePhotoUrl,
      faculty,
      assignedFaculty,
      joiningDate,
      dob,
    } = rawBody || {};

    const candidate: Record<string, unknown> = {};
    if (fullName !== undefined) candidate.fullName = fullName;
    if (name !== undefined && fullName === undefined) candidate.fullName = name;
    if (email !== undefined) candidate.email = email;
    if (phone !== undefined) candidate.phone = phone;
    if (alternatePhone !== undefined) candidate.alternatePhone = alternatePhone;
    if (aadharNumber !== undefined) candidate.aadharNumber = aadharNumber;
    if (address !== undefined) candidate.address = address;
    if (employeeId !== undefined) candidate.employeeId = employeeId;
    if (profilePhotoUrl !== undefined) {
      if (profilePhotoUrl === '' || profilePhotoUrl === null) {
        candidate.profilePhotoUrl = null;
      } else if (typeof profilePhotoUrl === 'string' && isProjectCloudinaryUrl(profilePhotoUrl)) {
        candidate.profilePhotoUrl = profilePhotoUrl;
      } else {
        return NextResponse.json({ error: 'Invalid profile photo URL' }, { status: 400 });
      }
    }
    if (faculty !== undefined) candidate.faculty = faculty;
    if (assignedFaculty !== undefined) candidate.assignedFaculty = assignedFaculty;
    if (joiningDate !== undefined) candidate.joiningDate = joiningDate;
    if (dob !== undefined) candidate.dob = dob;

    const validated = validateInput(UpdateModeratorSchema, candidate);
    if (validated.success === false) {
      return NextResponse.json({ error: validated.error || 'Invalid update payload' }, { status: 400 });
    }

    const existingMod = await getModeratorById(id);
    if (!existingMod) {
      return NextResponse.json({ error: 'Moderator not found' }, { status: 404 });
    }

    const nowIso = new Date().toISOString();
    await updateModerator(id, {
      ...validated.data,
      updatedAt: nowIso,
    });

    if (validated.data.fullName) {
      const db = getSupabaseServer();
      await db.from('users').update({ name: validated.data.fullName, updated_at: nowIso }).eq('uid', id);
      invalidateCachedRole(id);
    }

    void createAuditEvent({
      action: 'moderator_updated',
      category: 'refinements',
      severity: 'medium',
      summary: `Moderator profile updated for ${existingMod.fullName || existingMod.name || id}`,
      actor_id: auth.uid,
      actor_name: auth.name || auth.email || 'Admin',
      actor_role: 'admin',
      target_type: 'moderator',
      target_id: id,
      target_name: String(validated.data.fullName || existingMod.fullName || existingMod.name || ''),
      metadata: { updatedFields: Object.keys(validated.data) },
    });

    return NextResponse.json(
      {
        id,
        ...existingMod,
        ...validated.data,
      },
      { headers: rl.headers }
    );
  } catch (error: any) {
    console.error('Error updating moderator:', error);
    return NextResponse.json({ error: 'Failed to update moderator' }, { status: 500 });
  }
}
