import {
	getStudentsByBusIds,
	getStudentsByStatus,
} from '@/domains/identity';
import { verifyApiAuth } from '@/lib/security/api-auth';
import { applyRateLimit,createRateLimitId,RateLimits } from '@/lib/security/rate-limiter';
import { handleApiError } from '@/lib/security/safe-error';
import { requireModeratorPermission } from '@/lib/security/moderator-permissions';
import { getSupabaseServer } from '@/lib/supabase-server';
import { NextRequest,NextResponse } from 'next/server';

// D1 Identity — Student list API. Runtime owner: PostgreSQL (student_profiles table).
// Supports optional query filters: busId, enrollmentId, q (search), limit, offset

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

export async function GET(request: NextRequest) {
  try {
    const auth = await verifyApiAuth(request, ['admin', 'moderator', 'driver']);
    if (!auth.authenticated) return auth.response;

    // FIX-04a (RBAC-01): Enforce moderator permission gate for admin/mod paths.
    // Drivers are excluded because they only access their own bus's student list
    // (filtered below), which is operationally required for trip management.
    if (auth.role === 'admin' || auth.role === 'moderator') {
      const permDenied = await requireModeratorPermission(auth, 'students', 'canView');
      if (permDenied) return permDenied;
    }

    const rl = await applyRateLimit(createRateLimitId(auth.uid, 'students-list'), RateLimits.READ);
    if (!rl.allowed) {
      return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: rl.headers });
    }

    const { searchParams } = new URL(request.url);
    const isStaff = ['admin', 'moderator'].includes(auth.role);

    // C-4 FIX: Strictly scope driver queries to their authoritative active trip bus or primary assigned bus.
    let driverAllowedBusIds: string[] | null = null;
    if (auth.role === 'driver') {
      if (searchParams.get('stats') === 'true') {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
      }
      if (searchParams.get('enrollmentId') || searchParams.get('enrollmentIds')) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
      }

      const db = getSupabaseServer();
      const [{ data: activeTrip }, { getDriverById }] = await Promise.all([
        db
          .from('active_trips')
          .select('bus_id')
          .eq('driver_id', auth.uid)
          .eq('status', 'active')
          .gt('expires_at', new Date().toISOString())
          .maybeSingle(),
        import('@/domains/identity'),
      ]);

      const driverProfile = await getDriverById(auth.uid).catch(() => null);
      const busSet = new Set<string>();
      if (activeTrip?.bus_id) busSet.add(activeTrip.bus_id);
      if (driverProfile?.busId) busSet.add(driverProfile.busId);
      if ((driverProfile as any)?.assignedBusId) busSet.add((driverProfile as any).assignedBusId);
      driverAllowedBusIds = Array.from(busSet).filter(Boolean);

      if (driverAllowedBusIds.length === 0) {
        const responseHeaders = new Headers(rl.headers || {});
        if (searchParams.get('paginate') === 'true' || searchParams.get('format') === 'paginated') {
          return NextResponse.json({ students: [], total: 0, hasMore: false, offset: 0, limit: DEFAULT_LIMIT }, { headers: responseHeaders });
        }
        return NextResponse.json([], { headers: responseHeaders });
      }
    }

    if (searchParams.get('stats') === 'true') {
      const db = getSupabaseServer();
      const [
        { count: total },
        { count: active },
        { count: suspended },
        { count: warning },
      ] = await Promise.all([
        db.from('student_profiles').select('*', { count: 'exact', head: true }),
        db.from('student_profiles').select('*', { count: 'exact', head: true }).eq('status', 'active'),
        db.from('student_profiles').select('*', { count: 'exact', head: true }).or('status.eq.suspended,status.eq.inactive'),
        db.from('student_profiles').select('*', { count: 'exact', head: true }).or('status.eq.soft_blocked,status.eq.expired'),
      ]);

      const headers = new Headers(rl.headers || {});
      return NextResponse.json({
        total: total ?? 0,
        active: active ?? 0,
        suspended: suspended ?? 0,
        warning: warning ?? 0,
      }, { headers });
    }

    const busId = searchParams.get('busId');
    const enrollmentId = searchParams.get('enrollmentId');
    const rawEnrollmentIds = searchParams.get('enrollmentIds');
    const q = searchParams.get('search') || searchParams.get('q');
    const rawLimit = parseInt(searchParams.get('limit') || String(DEFAULT_LIMIT), 10);
    const rawOffset = parseInt(searchParams.get('offset') || '0', 10);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, MAX_LIMIT) : DEFAULT_LIMIT;
    const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? rawOffset : 0;

    let studentRows: Record<string, any>[];
    let totalCount = 0;

    const STUDENT_FIELDS = 'uid, full_name, email, phone, alt_phone, enrollment_id, gender, dob, faculty, department, parent_name, parent_phone, bus_id, route_id, stop_name, status, shift, semester, profile_photo_url, session_start_year, session_end_year';

    if (driverAllowedBusIds !== null) {
      // Strictly bound to driver's authorized bus(es)
      const targetBusIds = busId
        ? driverAllowedBusIds.filter((b) => b === busId)
        : driverAllowedBusIds;
      if (targetBusIds.length === 0) {
        return NextResponse.json({ error: 'Forbidden: bus not assigned to driver' }, { status: 403 });
      }
      studentRows = (await getStudentsByBusIds(targetBusIds)).filter((row: any) => !row.status || row.status === 'active');
      if (q && q.trim()) {
        // Non-PII in-memory filter on scoped bus roster only (never search email/phone)
        const needle = q.trim().toLowerCase();
        studentRows = studentRows.filter((row: any) =>
          String(row.fullName || row.full_name || '').toLowerCase().includes(needle) ||
          String(row.enrollmentId || row.enrollment_id || '').toLowerCase().includes(needle) ||
          String(row.stop_name || '').toLowerCase().includes(needle)
        );
      }
      totalCount = studentRows.length;
      if (offset > 0 || limit < studentRows.length) {
        studentRows = studentRows.slice(offset, offset + limit);
      }
    } else if (rawEnrollmentIds) {
      const ids = rawEnrollmentIds.split(',').map((id: string) => id.trim()).filter(Boolean).slice(0, MAX_LIMIT);
      const db = getSupabaseServer();
      const { data, error, count } = await db
        .from('student_profiles')
        .select(STUDENT_FIELDS, { count: 'exact' })
        .in('enrollment_id', ids);

      if (error) throw error;
      studentRows = data || [];
      totalCount = count ?? studentRows.length;
    } else if (enrollmentId) {
      const db = getSupabaseServer();
      const { data, error, count } = await db
        .from('student_profiles')
        .select(STUDENT_FIELDS, { count: 'exact' })
        .ilike('enrollment_id', enrollmentId.trim());

      if (error) throw error;
      studentRows = data || [];
      totalCount = count ?? studentRows.length;
    } else if (busId) {
      studentRows = await getStudentsByBusIds([busId]);
      studentRows = studentRows.filter((row: any) => !row.status || row.status === 'active');
      totalCount = studentRows.length;
      if (offset > 0 || limit < studentRows.length) {
        studentRows = studentRows.slice(offset, offset + limit);
      }
    } else if (q) {
      // H-2 FIX: Strip PostgREST .or() grammar characters to eliminate filter injection
      const db = getSupabaseServer();
      const sanitized = q.trim().replace(/[%_,().\\]/g, '');
      if (!sanitized) {
        studentRows = [];
        totalCount = 0;
      } else {
        const pattern = `%${sanitized}%`;
        const { data, error, count } = await db
          .from('student_profiles')
          .select(STUDENT_FIELDS, { count: 'exact' })
          .or(`full_name.ilike.${pattern},email.ilike.${pattern},enrollment_id.ilike.${pattern},phone.ilike.${pattern},bus_id.ilike.${pattern},route_id.ilike.${pattern},stop_name.ilike.${pattern},department.ilike.${pattern},faculty.ilike.${pattern}`)
          .order('full_name', { ascending: true })
          .range(offset, offset + limit - 1);

        if (error) throw error;
        studentRows = data || [];
        totalCount = count ?? studentRows.length;
      }
    } else {
      const db = getSupabaseServer();

      const { data, error, count } = await db
        .from('student_profiles')
        .select(STUDENT_FIELDS, { count: 'exact' })
        .eq('status', 'active')
        .order('full_name', { ascending: true })
        .range(offset, offset + limit - 1);

      if (error) throw error;
      studentRows = data || [];
      totalCount = count ?? studentRows.length;
    }

    const students = studentRows.map((row: any) => ({
      id: row.uid || row.id,
      name: row.full_name || row.fullName || row.name || '',
      fullName: row.full_name || row.fullName || row.name || '',
      email: isStaff ? (row.email || '') : '',
      phone: isStaff ? (row.phone || '') : '',
      altPhone: isStaff ? (row.alt_phone || row.altPhone || '') : '',
      enrollmentId: row.enrollment_id || row.enrollmentId || '',
      gender: row.gender || '',
      dob: isStaff ? (row.dob || '') : '',
      faculty: row.faculty || '',
      department: row.department || '',
      parentName: isStaff ? (row.parent_name || row.parentName || '') : '',
      parentPhone: isStaff ? (row.parent_phone || row.parentPhone || '') : '',
      busId: row.bus_id || row.busId || '',
      routeId: row.route_id || row.routeId || '',
      stop_name: row.stop_name || '',
      profilePhotoUrl: row.profile_photo_url || row.profilePhotoUrl || '',
      status: row.status || 'active',
      shift: row.shift || '',
      semester: row.semester || '',
      sessionStartYear: row.session_start_year || row.sessionStartYear || '',
      sessionEndYear: row.session_end_year || row.sessionEndYear || '',
      enrollmentYear: row.session_start_year || row.sessionStartYear || '',
    }));

    const hasMore = offset + studentRows.length < totalCount;
    const responseHeaders = new Headers(rl.headers || {});
    responseHeaders.set('X-Total-Count', String(totalCount));
    responseHeaders.set('X-Has-More', String(hasMore));
    responseHeaders.set('X-Page-Offset', String(offset));
    responseHeaders.set('X-Page-Limit', String(limit));
    responseHeaders.set('Access-Control-Expose-Headers', 'X-Total-Count, X-Has-More, X-Page-Offset, X-Page-Limit');

    if (searchParams.get('paginate') === 'true' || searchParams.get('format') === 'paginated') {
      return NextResponse.json({
        students,
        total: totalCount,
        hasMore,
        offset,
        limit,
      }, { headers: responseHeaders });
    }

    return NextResponse.json(students, { headers: responseHeaders });
  } catch (error) {
    console.error('Error fetching students:', error);
    return NextResponse.json(handleApiError(error, 'students-get', 'Failed to fetch students'), { status: 500 });
  }
}
