import { getById } from '@/domains/application';
import { withSecurity } from '@/lib/security/api-security';
import { requireModeratorPermission } from '@/lib/security/moderator-permissions';
import { RateLimits } from '@/lib/security/rate-limiter';
import { getSupabaseServer } from '@/lib/supabase-server';
import { NextResponse } from 'next/server';
import { z } from 'zod';

const ReassignApplicantSchema = z.object({
  busId: z.string().trim().min(1).max(128),
  routeId: z.string().trim().min(1).max(128).optional(),
  stopName: z.string().trim().min(1).max(160).optional(),
  shift: z.string().trim().min(1).max(32).optional(),
});

export const GET = withSecurity(
  async (request, { auth }) => {
    const url = new URL(request.url);
    const pathParts = url.pathname.split('/');
    const applicationId = pathParts[pathParts.length - 1];

    if (!applicationId) {
      return NextResponse.json({ error: 'Application ID required' }, { status: 400 });
    }

    if (auth.role === 'moderator') {
      const permissionDenied = await requireModeratorPermission(auth, 'applications', 'canView');
      if (permissionDenied) return permissionDenied;
    }

    const application = await getById(applicationId);

    if (!application) {
      return NextResponse.json({ error: 'Application not found' }, { status: 404 });
    }

    if (auth.role !== 'admin' && auth.role !== 'moderator' && application.applicantUid !== auth.uid) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    return NextResponse.json({ success: true, application });
  },
  {
    requiredRoles: [],
    rateLimit: RateLimits.READ,
  }
);

export const PATCH = withSecurity(
  async (request, { body }) => {
    const url = new URL(request.url);
    const pathParts = url.pathname.split('/');
    const applicationId = pathParts[pathParts.length - 1];

    if (!applicationId) {
      return NextResponse.json({ error: 'Application ID required' }, { status: 400 });
    }

    const parsed = ReassignApplicantSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: 'A valid target busId is required.' }, { status: 400 });
    }

    const supabase = getSupabaseServer();
    const { data: appRow, error: appErr } = await supabase
      .from('applications')
      .select('application_id, state, shift, form_data, bus_id, route_id')
      .eq('application_id', applicationId)
      .maybeSingle();

    if (appErr || !appRow) {
      return NextResponse.json({ error: 'Application not found' }, { status: 404 });
    }

    const blockedStates = ['approved', 'rejected'];
    if (blockedStates.includes(String(appRow.state || '').toLowerCase())) {
      return NextResponse.json(
        { error: `Cannot reassign an application in '${appRow.state}' state.` },
        { status: 409 }
      );
    }

    const { busId, routeId, stopName, shift } = parsed.data;
    const { data: busRow, error: busErr } = await supabase
      .from('buses')
      .select('id, bus_number, route_id, capacity, morning_load, evening_load, shift')
      .eq('id', busId)
      .maybeSingle();

    if (busErr || !busRow) {
      return NextResponse.json({ error: 'Target bus not found' }, { status: 404 });
    }

    const effectiveShift = shift || appRow.shift || appRow.form_data?.shift || 'Morning';
    const shiftLower = String(effectiveShift).toLowerCase();
    const capacity = Number(busRow.capacity || 0);
    const currentLoad = shiftLower.includes('evening')
      ? Number(busRow.evening_load || 0)
      : Number(busRow.morning_load || 0);

    if (capacity > 0 && currentLoad >= capacity) {
      return NextResponse.json(
        { error: `Target bus ${busRow.bus_number || busRow.id} has no available seats for the ${shiftLower} shift.` },
        { status: 409 }
      );
    }

    const resolvedRouteId = routeId || busRow.route_id || appRow.route_id;
    const resolvedStopName = stopName || appRow.form_data?.stop_name || appRow.form_data?.stopName;
    const updatedFormData = {
      ...(appRow.form_data || {}),
      busId: busRow.id,
      routeId: resolvedRouteId,
      shift: effectiveShift,
      ...(resolvedStopName ? { stop_name: resolvedStopName } : {}),
    };

    const { error: updateErr } = await supabase
      .from('applications')
      .update({
        bus_id: busRow.id,
        route_id: resolvedRouteId,
        shift: effectiveShift,
        ...(resolvedStopName ? { stop_name: resolvedStopName } : {}),
        form_data: updatedFormData,
        updated_at: new Date().toISOString(),
      })
      .eq('application_id', applicationId);

    if (updateErr) {
      return NextResponse.json({ error: updateErr.message || 'Failed to update application bus' }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      busId: busRow.id,
      routeId: resolvedRouteId,
      busNumber: busRow.bus_number || busRow.id,
    });
  },
  {
    requiredRoles: ['admin'],
    rateLimit: RateLimits.WRITE,
  }
);
