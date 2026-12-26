import { getDeadlineConfig } from '@/lib/deadline-config-service';
import { verifyApiAuth } from '@/lib/security/api-auth';
import { stripUnsafeObjectKeys } from '@/lib/security/object-safety';
import { checkRateLimit, createRateLimitId, RateLimits } from '@/lib/security/rate-limiter';
import { getSupabaseServer } from '@/lib/supabase-server';
import { DeadlineConfig } from '@/lib/types/deadline-config';
import { NextRequest, NextResponse } from 'next/server';

/**
 * Check if dependent lifecycle records exist in the system (PostgreSQL)
 */
async function checkDependencies(): Promise<boolean> {
    try {
        const supabase = getSupabaseServer();

        // Check every live profile and application state that can still consume
        // or change an academic decision.
        const [studentRes, activeApplicationsRes] = await Promise.all([
            supabase
                .from('student_profiles')
                .select('uid', { count: 'exact', head: true })
                .in('status', ['active', 'soft_blocked'])
                .limit(1),
            supabase
                .from('applications')
                .select('application_id', { count: 'exact', head: true })
                .in('state', ['submitted', 'awaiting_verification', 'verified_upcoming', 'pending_seat_allocation'])
                .limit(1),
        ]);

        if (
            (studentRes.count && studentRes.count > 0) ||
            (activeApplicationsRes.count && activeApplicationsRes.count > 0)
        ) {
            return true;
        }

        return false;
    } catch (error) {
        console.error('Error checking dependencies:', error);
        return true; // Safe fallback
    }
}

let lastDeadlineSyncMs = 0;

/**
 * GET: Retrieve deadline config and check if it is locked by dependencies
 */
export async function GET(req: NextRequest) {
    try {
        if (Date.now() - lastDeadlineSyncMs > 30_000) {
            lastDeadlineSyncMs = Date.now();
            const { dispatchDueAcademicPolicyNotifications } = await import('@/domains/calendar/services/academic-policy.service');
            await dispatchDueAcademicPolicyNotifications().catch(() => undefined);
        }

        const [config, hasDependencies] = await Promise.all([
            getDeadlineConfig(),
            checkDependencies(),
        ]);
        return NextResponse.json({ config, hasDependencies, globalWritesDisabled: true });
    } catch (error: any) {
        console.error('Error fetching deadline config:', error);
        return NextResponse.json(
            { 
                message: 'Unstable network detected, please try again later',
                error: 'An unexpected error occurred' },
            { status: 503 }
        );
    }
}

/**
 * POST: Update deadline config only when no active lifecycle records depend on it.
 */
export async function POST(req: NextRequest) {
    try {
        const auth = await verifyApiAuth(req, ['admin']);
        if (!auth.authenticated) return auth.response;

        // Rate limiting: RateLimits.UPDATE
        const rateLimitId = createRateLimitId(auth.uid, 'deadline-config');
        const rateCheck = checkRateLimit(rateLimitId, RateLimits.UPDATE.maxRequests, RateLimits.UPDATE.windowMs);
        if (!rateCheck.allowed) {
            return NextResponse.json(
                { message: 'Too many requests. Please wait before updating deadline configuration.' },
                {
                    status: 429,
                    headers: { 'Retry-After': String(Math.ceil(rateCheck.resetIn / 1000)) },
                }
            );
        }

        const { config: rawConfig } = await req.json();
        const config = stripUnsafeObjectKeys(rawConfig);

        if (!config) {
            return NextResponse.json(
                { message: 'Invalid configuration data' },
                { status: 400 }
            );
        }

        // Validate date fields
        const validationError = validateDateConfig(config);
        if (validationError) {
            return NextResponse.json(
                { message: validationError },
                { status: 400 }
            );
        }

        // The global setting is retained only as a migration template. All
        // authoritative changes must be cycle-scoped immutable revisions.
        return NextResponse.json(
            {
                message: 'Global academic settings are read-only. Create and publish a cycle-scoped academic policy revision in System Settings.',
                code: 'ACADEMIC_POLICY_REVISION_REQUIRED',
            },
            { status: 409 }
        );

    } catch (error: any) {
        console.error('Error updating deadline config:', error);
        return NextResponse.json(
            { message: 'Failed to update deadline configuration' },
            { status: 500 }
        );
    }
}

function validateDateConfig(config: any): string | null {
    const start = config.academicSessionStart;
    if (!start) {
        return 'Academic Session Start is required.';
    }

    const month = start.month;
    const day = start.day;

    if (month === undefined || day === undefined) {
        return 'Academic Session Start month and day are required.';
    }

    if (typeof month !== 'number' || !Number.isInteger(month) || month < 0 || month > 11) {
        return `Invalid month: ${month}. Must be 0-11.`;
    }

    const maxDay = getMaxDayForMonth(month);
    if (typeof day !== 'number' || !Number.isInteger(day) || day < 1 || day > maxDay) {
        const monthNames = ['January', 'February', 'March', 'April', 'May', 'June',
            'July', 'August', 'September', 'October', 'November', 'December'];
        return `Invalid day ${day} for ${monthNames[month]}. Max is ${maxDay}.`;
    }

    return null;
}

function getMaxDayForMonth(month: number): number {
    const date = new Date(2024, month + 1, 0);
    return date.getDate();
}
