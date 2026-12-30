import { getModeratorById } from '@/domains/identity';
import { verifyApiAuth } from '@/lib/security/api-auth';
import { applyRateLimit, createRateLimitId, RateLimits } from '@/lib/security/rate-limiter';
import { UIDSchema, validateInput } from '@/lib/security/validation-schemas';
import { NextResponse } from 'next/server';

// Define types for our data
interface Moderator {
  id: string;
  name: string;
  email: string;
  phone?: string;
  alternatePhone?: string;
  faculty?: string;
  assignedFaculty?: string;
  joinDate?: string;
  joiningDate?: string;
  profilePhotoUrl?: string;
  dob?: string;
  aadharNumber?: string;
  employeeId?: string;
  createdAt?: string;
  [key: string]: any;
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await verifyApiAuth(request, ['admin', 'moderator']);
    if (!auth.authenticated) return auth.response;

    const rl = await applyRateLimit(createRateLimitId(auth.uid, 'moderator-detail'), RateLimits.READ);
    if (!rl.allowed) {
      return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: rl.headers });
    }

    const { id } = await params;
    const uidCheck = validateInput(UIDSchema, id);
    if (!uidCheck.success) {
      return NextResponse.json({ error: 'Invalid moderator ID' }, { status: 400 });
    }

    // M-1 FIX: Enforce parity with RLS moderator_profiles_select (self or admin only)
    if (auth.role === 'moderator' && auth.uid !== id) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    // Read from PostgreSQL (single source of truth)
    const modData = await getModeratorById(id);

    if (!modData) {
      return NextResponse.json({ error: 'Moderator not found' }, { status: 404 });
    }

    // Format the date of birth to ensure it's in YYYY-MM-DD format
    let formattedDob = '';
    if (modData.dob) {
      if (typeof modData.dob === 'string') {
        formattedDob = modData.dob;
      } else if (modData.dob.toDate) {
        formattedDob = modData.dob.toDate().toISOString().split('T')[0];
      } else {
        formattedDob = new Date(modData.dob).toISOString().split('T')[0];
      }
    }

    // Format the joining date to ensure it's in YYYY-MM-DD format
    // Fall back to createdAt if an explicit joiningDate/joinDate wasn't persisted
    let formattedJoiningDate = '';
    const joiningDateValue = modData.joiningDate || modData.joinDate || modData.createdAt;
    if (joiningDateValue) {
      if (typeof joiningDateValue === 'string') {
        formattedJoiningDate = joiningDateValue;
      } else if (joiningDateValue.toDate) {
        formattedJoiningDate = joiningDateValue.toDate().toISOString().split('T')[0];
      } else {
        formattedJoiningDate = new Date(joiningDateValue).toISOString().split('T')[0];
      }
    }

    const isSelfOrAdmin = auth.role === 'admin' || auth.uid === id;

    const moderator: Moderator = {
      id,
      name: modData.fullName || modData.name || '',
      email: modData.email || '',
      phone: isSelfOrAdmin ? (modData.phone || '') : '',
      alternatePhone: isSelfOrAdmin ? (modData.alternatePhone || modData.altPhone || '') : '',
      faculty: modData.faculty || '',
      assignedFaculty: modData.assignedFaculty || modData.faculty || '',
      joinDate: formattedJoiningDate,
      joiningDate: formattedJoiningDate,
      profilePhotoUrl: modData.profilePhotoUrl || '',
      dob: isSelfOrAdmin ? formattedDob : '',
      aadharNumber: isSelfOrAdmin ? (modData.aadharNumber || '') : '',
      address: isSelfOrAdmin ? (modData.address || '') : '',
      employeeId: isSelfOrAdmin ? (modData.employeeId || '') : '',
      approvedBy: modData.approvedBy || modData.createdBy || '',
      createdBy: modData.createdBy || modData.approvedBy || '',
      createdAt: modData.createdAt || '',
      updatedAt: modData.updatedAt || modData.createdAt || '',
    };

    return NextResponse.json(moderator);
  } catch (error) {
    console.error('Error fetching moderator:', error);
    return NextResponse.json({ error: 'Failed to fetch moderator' }, { status: 500 });
  }
}
