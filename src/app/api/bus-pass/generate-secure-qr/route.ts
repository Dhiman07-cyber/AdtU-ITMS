/**
 * API Route: Generate Secure QR Token
 * POST /api/bus-pass/generate-secure-qr
 * 
 * Generates an encrypted, time-limited QR token for student verification.
 * 
 * SECURITY FEATURES:
 * - AES-256-GCM encrypted payload
 * - HMAC signature for integrity
 * - Time-limited tokens (24 hours)
 * - Rate limiting
 * - Authentication required
 */

import { createAuditEvent } from '@/domains/audit';
import { getByUid } from '@/domains/student';
import { getTransportEntitlement } from '@/lib/entitlement/transport-entitlement';
import { verifyApiAuth } from '@/lib/security/api-auth';
import { encryptQRCodeData, QR_TOKEN_EXPIRY_MS } from '@/lib/security/encryption.service';
import { requireModeratorPermission } from '@/lib/security/moderator-permissions';
import { applyRateLimit, createRateLimitId, RateLimits } from '@/lib/security/rate-limiter';
import { getValidUntilDate } from '@/lib/utils/date-utils';
import { NextRequest, NextResponse } from 'next/server';

export async function POST(request: NextRequest) {
    try {
        const auth = await verifyApiAuth(request, ['student', 'admin', 'moderator']);
        if (!auth.authenticated) return auth.response;

        // Distributed rate limiting
        const rateLimitId = createRateLimitId(auth.uid, 'generate-qr');
        const rateCheck = await applyRateLimit(rateLimitId, RateLimits.BUS_PASS_GENERATE);

        if (!rateCheck.allowed) {
            return NextResponse.json(
                {
                    success: false,
                    error: 'Too many QR generation requests. Please wait.',
                    resetIn: rateCheck.resetIn
                },
                { status: 429, headers: rateCheck.headers }
            );
        }

        // Parse request body safely (malformed/empty JSON returns 400, not 500)
        let body: Record<string, any> = {};
        try {
            const rawText = await request.text();
            if (rawText.trim()) {
                body = JSON.parse(rawText);
            }
        } catch {
            return NextResponse.json(
                { success: false, error: 'Invalid JSON request body' },
                { status: 400 }
            );
        }
        const { studentUid } = body;

        // Security: Only allow generating QR for self or if admin/moderator
        const targetUid = typeof studentUid === 'string' && studentUid.trim()
            ? studentUid.trim()
            : auth.uid;

        if (targetUid.length > 128) {
            return NextResponse.json(
                { success: false, error: 'Invalid student UID' },
                { status: 400 }
            );
        }

        if (targetUid !== auth.uid && auth.role === 'moderator') {
            const permissionDenied = await requireModeratorPermission(auth, 'students', 'canView');
            if (permissionDenied) return permissionDenied;
        } else if (targetUid !== auth.uid && auth.role !== 'admin') {
            return NextResponse.json(
                { success: false, error: 'Unauthorized to generate QR for other users' },
                { status: 403 }
            );
        }

        // Fetch student data from PostgreSQL
        const studentData = await getByUid(targetUid) as Record<string, any> | null;

        if (!studentData) {
            return NextResponse.json(
                { success: false, error: 'Student not found' },
                { status: 404 }
            );
        }

        // CANONICAL entitlement (Phase 3): a QR may be generated ONLY while the
        // student currently owns transport access. Same single source of truth as
        // the verify endpoints and the in-app QR display.
        const entitlement = getTransportEntitlement(studentData);
        if (!entitlement.entitled) {
            return NextResponse.json(
                {
                    success: false,
                    error: 'Transport access is not active. Please renew your service to use your bus pass.',
                    reason: entitlement.reason,
                },
                { status: 403 }
            );
        }

        // Generate opaque encrypted QR token valid until the student's session validUntil
        // (no raw UID in the QR, no 15-min rotation — safe to download/save/print once).
        // Server still checks live status, softBlock, validUntil, busId, and shift on every scan.
        const validUntilDate = getValidUntilDate(studentData?.validUntil);
        const nowMs = Date.now();
        const tokenExpiresAt =
            validUntilDate && validUntilDate.getTime() > nowMs
                ? validUntilDate.getTime()
                : nowMs + QR_TOKEN_EXPIRY_MS;

        const secureToken = encryptQRCodeData(targetUid, {
            enrollmentId: studentData?.enrollmentId,
            name: studentData?.fullName || studentData?.name,
            busId: studentData?.busId,
            expiresAt: tokenExpiresAt,
        });

        if (targetUid !== auth.uid) {
            void createAuditEvent({
                action: 'bus_pass_qr_generated_on_behalf',
                category: 'security',
                severity: 'medium',
                summary: `${auth.role} generated secure QR pass for student ${targetUid}`,
                actor_id: auth.uid,
                actor_name: auth.name || auth.email || auth.role,
                actor_role: auth.role as any,
                target_type: 'student',
                target_id: targetUid,
                target_name: studentData?.fullName || studentData?.name || targetUid,
                metadata: { busId: studentData?.busId || null },
            });
        }

        return NextResponse.json({
            success: true,
            token: secureToken,
            expiresIn: Math.max(0, tokenExpiresAt - nowMs),
            expiresAt: new Date(tokenExpiresAt).toISOString(),
            studentInfo: {
                name: studentData?.fullName || studentData?.name,
                enrollmentId: studentData?.enrollmentId,
                validUntil: validUntilDate ? validUntilDate.toISOString() : undefined,
            }
        }, { headers: rateCheck.headers });

    } catch (error: any) {
        console.error('Error generating secure QR:', error);
        return NextResponse.json(
            { success: false, error: 'Failed to generate QR code' },
            { status: 500 }
        );
    }
}
