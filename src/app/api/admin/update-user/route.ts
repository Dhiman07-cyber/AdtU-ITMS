import { createAuditEvent } from '@/domains/audit';
import { getStudentById,updateStudent } from '@/domains/identity';
import { validateAcademicPolicy } from '@/domains/calendar/services/academic-policy.service';
import { CapacityFullError } from '@/lib/errors/sentinel-errors';
import { withSecurity } from '@/lib/security/api-security';
import { requireModeratorPermission } from '@/lib/security/moderator-permissions';
import { RateLimits } from '@/lib/security/rate-limiter';
import { invalidateCachedRole } from '@/lib/security/role-cache';
import { safeErrorMessage } from '@/lib/security/safe-error';
import { UpdateStudentSchema } from '@/lib/security/validation-schemas';
import { computeBlockDatesFromValidUntil } from '@/lib/utils/deadline-computation';
import { NextResponse } from 'next/server';

/**
 * POST /api/admin/update-user
 * 
 * Optimized:
 * - Parallelized transaction reads (Current Student, Old Bus, New Bus)
 * - Atomic capacity reconciliation
 * - Robust cleanup of undefined update fields
 */

export const POST = withSecurity(
    async (request, { auth, body }) => {
        const { uid, ...updateData } = body as any;

        // SECURITY: Moderators cannot modify sensitive fields that affect
        // entitlement, capacity, or financial state. Only admins can.
        const SENSITIVE_FIELDS = [
            'validUntil', 'status', 'sessionStartYear', 'sessionEndYear',
            'durationYears', 'sessionDuration', 'paymentAmount', 'paid_on', 'softBlock', 'hardBlock',
            'role', 'busId', 'routeId', 'shift', 'seatReleasedAt',
            'softBlockedAt', 'hardDeleteScheduledAt', 'approvedBy', 'approvedById',
        ];
        const POLICY_FIELDS = ['academicPolicyRevisionId', 'academicPolicySnapshot', 'academicPolicyBoundAt'];
        if (POLICY_FIELDS.some((field) => field in updateData)) {
            return NextResponse.json({ success: false, error: 'Academic policy bindings are immutable and cannot be edited through this endpoint.' }, { status: 400 });
        }

        if (auth.role === 'moderator') {
            const permissionDenied = await requireModeratorPermission(auth, 'students', 'canEdit');
            if (permissionDenied) return permissionDenied;

            const attemptedSensitiveFields = SENSITIVE_FIELDS.filter(f => f in updateData);
            if (attemptedSensitiveFields.length > 0) {
                return NextResponse.json({
                    success: false,
                    error: `Moderators cannot modify sensitive fields: ${attemptedSensitiveFields.join(', ')}`
                }, { status: 403 });
            }
        }

        try {
            // ── Read student from PostgreSQL (canonical source of truth) ──
            const currentData = await getStudentById(uid);
            if (!currentData) {
                return NextResponse.json({ success: false, error: 'Student not found' }, { status: 404 });
            }

            // ── Clean and Map update data ──
            const cleanedUpdateData = Object.entries(updateData).reduce((acc, [key, value]) => {
                if (value !== undefined && key !== '__proto__' && key !== 'constructor' && key !== 'prototype') {
                    acc[key] = value;
                }
                return acc;
            }, { updatedAt: new Date().toISOString() } as any);

            // Backward compatible mapping for pgUpdateStudent mapping requirements
            if (updateData.name) {
                cleanedUpdateData.fullName = updateData.name;
            }
            if (updateData.phoneNumber) {
                cleanedUpdateData.phone = updateData.phoneNumber;
                cleanedUpdateData.phoneNumber = updateData.phoneNumber;
            }
            if (updateData.alternatePhone) {
                cleanedUpdateData.altPhone = updateData.alternatePhone;
                cleanedUpdateData.alternatePhone = updateData.alternatePhone;
            }

            if (updateData.validUntil) {
                const incomingMs = Date.parse(String(updateData.validUntil));
                const currentMs = currentData.validUntil ? Date.parse(String(currentData.validUntil)) : NaN;
                const validUntilChanged = Number.isNaN(incomingMs) || Number.isNaN(currentMs) || incomingMs !== currentMs;

                if (validUntilChanged) {
                    if (!validateAcademicPolicy(currentData.academicPolicySnapshot)) {
                        return NextResponse.json({ success: false, error: 'Student has no valid pinned academic policy; validity cannot be edited.' }, { status: 409 });
                    }
                    const blockDates = computeBlockDatesFromValidUntil(updateData.validUntil, currentData.academicPolicySnapshot);
                    cleanedUpdateData.softBlock = blockDates.softBlock;
                    cleanedUpdateData.hardBlock = blockDates.hardBlock;
                } else {
                    delete cleanedUpdateData.validUntil;
                }
            }

            // ── PostgreSQL Update ──
            await updateStudent(uid, cleanedUpdateData);

            invalidateCachedRole(uid);
            const { invalidateStudentAssignmentCache } = await import('@/domains/student');
            const { invalidateBusCache } = await import('@/domains/fleet');
            const { invalidateCapacityCache } = await import('@/domains/fleet/services/capacity-cache');
            await invalidateStudentAssignmentCache(uid).catch(() => {});
            invalidateBusCache();
            invalidateCapacityCache();

            void createAuditEvent({
                action: 'student_updated',
                actor_id: auth.uid,
                actor_name: auth.name || auth.email || 'Staff',
                actor_role: auth.role,
                target_type: 'student',
                target_id: uid,
                target_name: currentData.name || currentData.fullName || uid,
                category: 'system',
                summary: `Student ${uid} profile updated by ${auth.role}`,
                severity: 'low',
                metadata: { updatedFields: Object.keys(updateData) }
            });

            return NextResponse.json({ success: true, message: 'Student updated successfully' });
        } catch (error: any) {
            if (/seat reclaim/i.test(error?.message || '')) {
                return NextResponse.json({
                    success: false,
                    error: 'This student’s seat was released. Reactivate via the renewal or seat allocation workflow.'
                }, { status: 409 });
            }
            if (/SHIFT_MISMATCH/i.test(error?.message || '')) {
                return NextResponse.json({
                    success: false,
                    error: 'Assigned bus does not operate in the requested student shift'
                }, { status: 409 });
            }
            // Moving a student onto a full bus is refused (compensations above
            // already restored prior capacity) — report it as 409, not 500.
            if (error instanceof CapacityFullError || /full capacity/i.test(error?.message || '')) {
                return NextResponse.json({
                    success: false,
                    error: 'Target bus is at full capacity for this shift'
                }, { status: 409 });
            }
            const msg = error instanceof Error ? error.message : '';
            return NextResponse.json({
                success: false,
                error: safeErrorMessage(error, 'Internal Server Error')
            }, { status: msg === 'Student not found' ? 404 : 500 });
        }
    },
    {
        requiredRoles: ['admin', 'moderator'],
        schema: UpdateStudentSchema,
        rateLimit: RateLimits.CREATE,
        allowBodyToken: true
    }
);
