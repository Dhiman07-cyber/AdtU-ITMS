import { queryAuditEvents,type AuditEventRow } from '@/domains/audit';
import { verifyApiAuth } from '@/lib/security/api-auth';
import { applyRateLimit, createRateLimitId, RateLimits } from '@/lib/security/rate-limiter';
import { NextRequest,NextResponse } from 'next/server';

const PAGE_SIZE = 20;

export interface AuditLogResponse {
  id: string;
  createdAt: string;
  category: string;
  action: string;
  summary: string;
  severity: string;
  performedBy: string;
  performedByName: string;
  performedByRole: string;
  performedAt: string;
  targetType: string;
  targetId: string;
  targetName: string;
  metadata: Record<string, unknown>;
}

function rowToResponse(row: AuditEventRow): AuditLogResponse {
  return {
    id: row.id,
    createdAt: row.created_at,
    category: row.category,
    action: row.action,
    summary: row.summary || '',
    severity: row.severity,
    performedBy: row.actor_id,
    performedByName: row.actor_name || '',
    performedByRole: row.actor_role,
    performedAt: row.created_at,
    targetType: row.target_type || '',
    targetId: row.target_id || '',
    targetName: row.target_name || '',
    metadata: row.metadata ?? {},
  };
}

export async function GET(req: NextRequest) {
  try {
    const auth = await verifyApiAuth(req, ['admin']);
    if (!auth.authenticated) return auth.response;

    const rl = await applyRateLimit(createRateLimitId(auth.uid, 'admin-audit-logs'), RateLimits.ADMIN);
    if (!rl.allowed) {
      return NextResponse.json({ message: 'Too many requests' }, { status: 429, headers: rl.headers });
    }

    const { searchParams } = new URL(req.url);
    const category = searchParams.get('category') || '';
    const severity = searchParams.get('severity') || '';
    const performedByRole = searchParams.get('performedByRole') || '';
    const search = searchParams.get('search') || '';
    const startDate = searchParams.get('startDate') || '';
    const endDate = searchParams.get('endDate') || '';
    const rawPage = Number.parseInt(searchParams.get('page') || '1', 10);
    const rawLimit = Number.parseInt(searchParams.get('limit') || String(PAGE_SIZE), 10);
    const page = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1;
    const limit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(rawLimit, 50) : PAGE_SIZE;

    const validDateOnly = /^\d{4}-\d{2}-\d{2}$/;
    const fromIso = startDate && !Number.isNaN(Date.parse(startDate)) ? startDate : undefined;
    const toIso = endDate
      ? validDateOnly.test(endDate)
        ? `${endDate}T23:59:59.999Z`
        : !Number.isNaN(Date.parse(endDate))
        ? endDate
        : undefined
      : undefined;

    const result = await queryAuditEvents(
      {
        category: category || undefined,
        severity: severity || undefined,
        actor_role: performedByRole || undefined,
        from_date: fromIso,
        to_date: toIso,
        search: search || undefined,
      },
      { page, per_page: limit }
    );

    const results = result.data.map(rowToResponse);
    const offset = (page - 1) * limit;
    const hasMore = offset + limit < result.total;

    return NextResponse.json({
      logs: results,
      page,
      hasMore,
      pageSize: limit,
      total: result.total,
    });
  } catch (error) {
    console.error('Error fetching audit logs:', error);
    return NextResponse.json(
      { message: 'Failed to fetch audit logs' },
      { status: 500 }
    );
  }
}
