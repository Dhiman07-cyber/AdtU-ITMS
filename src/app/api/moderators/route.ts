import { getAllModerators } from '@/domains/identity';
import { verifyApiAuth } from '@/lib/security/api-auth';
import { applyRateLimit,createRateLimitId,RateLimits } from '@/lib/security/rate-limiter';
import { handleApiError } from '@/lib/security/safe-error';
import { NextRequest,NextResponse } from 'next/server';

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
  [key: string]: any;
}

export async function GET(request: NextRequest) {
  try {
    const auth = await verifyApiAuth(request, ['admin']);
    if (!auth.authenticated) return auth.response;

    const rl = await applyRateLimit(createRateLimitId(auth.uid, 'moderators-list'), RateLimits.ADMIN);
    if (!rl.allowed) {
      return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: rl.headers });
    }

    const { searchParams } = new URL(request.url);
    const search = searchParams.get('search') || searchParams.get('q');

    let moderatorRows = await getAllModerators();

    if (search && search.trim()) {
      const { getSupabaseServer } = await import('@/lib/supabase-server');
      const db = getSupabaseServer();
      const sanitized = search.trim().replace(/[%_,().\\]/g, '');
      if (sanitized) {
        const pattern = `%${sanitized}%`;
        const { data, error } = await db
          .from('moderator_profiles')
          .select('*')
          .or(`full_name.ilike.${pattern},email.ilike.${pattern},phone.ilike.${pattern},employee_id.ilike.${pattern},faculty.ilike.${pattern},team_name.ilike.${pattern}`)
          .order('full_name', { ascending: true });

        if (!error && data) {
          moderatorRows = data;
        } else {
          const term = sanitized.toLowerCase();
          moderatorRows = moderatorRows.filter((row: any) =>
            (row.fullName || row.full_name || row.name || '').toLowerCase().includes(term) ||
            (row.email || '').toLowerCase().includes(term) ||
            (row.phone || '').toLowerCase().includes(term) ||
            (row.employeeId || row.employee_id || '').toLowerCase().includes(term) ||
            (row.faculty || '').toLowerCase().includes(term)
          );
        }
      }
    }

    const moderators: Moderator[] = moderatorRows.map((row: any) => ({
      id: row.uid,
      name: row.fullName || row.full_name || row.name || '',
      email: row.email || '',
      phone: row.phone || '',
      alternatePhone: row.alternatePhone || row.alt_phone || '',
      faculty: row.faculty || '',
      assignedFaculty: row.assignedFaculty || row.assigned_faculty || row.faculty || '',
      joinDate: row.joinDate || row.joiningDate || row.joining_date || '',
      joiningDate: row.joiningDate || row.joining_date || row.joinDate || '',
      profilePhotoUrl: row.profilePhotoUrl || row.profile_photo_url || '',
      dob: row.dob || '',
      aadharNumber: row.aadharNumber || row.aadhar_number || '',
      employeeId: row.employeeId || row.employee_id || '',
      status: row.status || 'active',
      permissions: row.permissions || null,
      permissionsUpdatedAt: row.permissionsUpdatedAt || row.permissions_updated_at || null,
      permissionsUpdatedBy: row.permissionsUpdatedBy || row.permissions_updated_by || null,
    }));

    return NextResponse.json(moderators, { headers: rl.headers });
  } catch (error) {
    console.error('Error fetching moderators:', error);
    return NextResponse.json(handleApiError(error, 'moderators-get', 'Failed to fetch moderators'), { status: 500 });
  }
}