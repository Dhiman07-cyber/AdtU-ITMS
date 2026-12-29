import { createAuditEvent } from '@/domains/audit';
import { resolveCurrentAcademicPolicyRevision, validateAcademicPolicy } from '@/domains/calendar/services/academic-policy.service';
import { getAllStudents, getStudentById } from '@/domains/identity';
import { deleteUserAndData } from '@/lib/cleanup-helpers';
import { isSeatReleaseAtSoftBlockEnabled } from '@/lib/config/capacity-flags';
import { withSecurity } from '@/lib/security/api-security';
import { RateLimits } from '@/lib/security/rate-limiter';
import { SimulateDeadlinesSchema } from '@/lib/security/validation-schemas';
import { getSupabaseServer } from '@/lib/supabase-server';
import { deriveAcademicLifecycle } from '@/lib/utils/deadline-computation';
import { NextResponse } from 'next/server';

interface StudentStatus {
    uid: string; name: string; enrollmentId: string; email: string;
    validUntil: string; sessionEndYear: number; status: string;
    softBlockDate: string; hardDeleteDate: string;
    shouldSoftBlock: boolean; shouldHardDelete: boolean;
    daysPastSoftBlock: number; daysPastHardDelete: number;
}

export const POST = withSecurity(
    async (request, { auth, body }) => {
        const { simulatedDate, dryRun = true, execute = false, manualMode = false, selectedForSoftBlock = [], selectedForHardDelete = [], customDeadlines = null, syncSessionYear = true } = body as any;

        const simDate = new Date(simulatedDate);
        if (Number.isNaN(simDate.getTime())) {
            return NextResponse.json({ error: 'Invalid simulatedDate provided.' }, { status: 400 });
        }
        const simYear = simDate.getUTCFullYear();
        // C1 FIX: Deadline simulation is strictly preview-only in production; destructive execution belongs exclusively to guarded cron jobs.
        if (execute && !dryRun && process.env.NODE_ENV === 'production') {
            return NextResponse.json(
                { error: 'Live execution of deadline simulations is disabled in production. Use dry-run preview or the scheduled lifecycle cron jobs.' },
                { status: 403 }
            );
        }
        if (execute && !dryRun && customDeadlines) {
            return NextResponse.json({ error: 'Custom deadline overrides are preview-only. Real lifecycle actions use stored dates or each student policy snapshot.' }, { status: 400 });
        }

        // Query students from PostgreSQL (canonical source)
        const [studentsFromPg, currentPolicy] = await Promise.all([
            getAllStudents(),
            resolveCurrentAcademicPolicyRevision().catch(() => null),
        ]);
        const fallbackStartMonth = currentPolicy?.policy?.academicSessionStart?.month ?? 6;
        const fallbackStartDay = currentPolicy?.policy?.academicSessionStart?.day ?? 1;
        const allStudents: StudentStatus[] = [];
        const eligibleForSoftBlock: StudentStatus[] = [];
        const eligibleForHardDelete: StudentStatus[] = [];
        const alreadyBlocked: StudentStatus[] = [];

        studentsFromPg.forEach((student: any) => {
            let validUntil: Date | null = null;
            if (student.validUntil) {
                validUntil = new Date(student.validUntil);
            }

            const sessionEndYear = syncSessionYear ? simYear : Number(student.sessionEndYear);
            const policy = validateAcademicPolicy(student.academicPolicySnapshot) ? student.academicPolicySnapshot : null;
            const hasStoredDates = Boolean(student.softBlock && student.hardBlock);
            if ((!Number.isInteger(sessionEndYear) || sessionEndYear < 2000) && !hasStoredDates) {
                allStudents.push({ uid: student.uid, name: student.fullName || student.name || 'Unknown', enrollmentId: student.enrollmentId || 'N/A', email: student.email || 'N/A', validUntil: 'Not Set', sessionEndYear: 0, status: student.status || 'unknown', softBlockDate: 'N/A', hardDeleteDate: 'N/A', shouldSoftBlock: false, shouldHardDelete: false, daysPastSoftBlock: 0, daysPastHardDelete: 0 });
                return;
            }

            const startMonth = policy?.academicSessionStart?.month ?? fallbackStartMonth;
            const startDay = policy?.academicSessionStart?.day ?? fallbackStartDay;
            const lifecycle = deriveAcademicLifecycle(startMonth, startDay, sessionEndYear);

            const studentSoftBlockDate = student.softBlock ? new Date(student.softBlock) : lifecycle.softBlock;
            const studentHardDeleteDate = student.hardBlock ? new Date(student.hardBlock) : lifecycle.hardDelete;

            const isPastSoftBlock = simDate >= studentSoftBlockDate;
            const isPastHardDelete = simDate >= studentHardDeleteDate;

            const studentStatus: StudentStatus = {
                uid: student.uid, name: student.fullName || student.name || 'Unknown', enrollmentId: student.enrollmentId || 'N/A', email: student.email || 'N/A',
                validUntil: validUntil?.toISOString() || 'N/A', sessionEndYear, status: student.status || 'active',
                softBlockDate: studentSoftBlockDate.toISOString(), hardDeleteDate: studentHardDeleteDate.toISOString(),
                shouldSoftBlock: isPastSoftBlock && !isPastHardDelete, shouldHardDelete: isPastHardDelete,
                daysPastSoftBlock: isPastSoftBlock ? Math.floor((simDate.getTime() - studentSoftBlockDate.getTime()) / 86400000) : 0,
                daysPastHardDelete: isPastHardDelete ? Math.floor((simDate.getTime() - studentHardDeleteDate.getTime()) / 86400000) : 0
            };

            allStudents.push(studentStatus);
            if (!manualMode) {
                if (student.status === 'soft_blocked' || student.status === 'pending_deletion') alreadyBlocked.push(studentStatus);
                else if (isPastHardDelete) eligibleForHardDelete.push(studentStatus);
                else if (isPastSoftBlock) eligibleForSoftBlock.push(studentStatus);
            }
        });

        if (manualMode) {
            const studentMap = new Map(allStudents.map(st => [st.uid, st]));
            const softBlockSet = new Set(eligibleForSoftBlock.map(st => st.uid));
            for (const uid of selectedForSoftBlock) {
                const s = studentMap.get(uid);
                if (s && !softBlockSet.has(uid)) {
                    eligibleForSoftBlock.push(s);
                    softBlockSet.add(uid);
                }
            }
            const hardDeleteSet = new Set(eligibleForHardDelete.map(st => st.uid));
            for (const uid of selectedForHardDelete) {
                const s = studentMap.get(uid);
                if (s && !hardDeleteSet.has(uid)) {
                    eligibleForHardDelete.push(s);
                    hardDeleteSet.add(uid);
                }
            }
        }

        if (execute && !dryRun) {
            const executionResults = { softBlocked: 0, hardDeleted: 0, errors: [] as string[] };
            const releaseSeatAtSoftBlock = isSeatReleaseAtSoftBlockEnabled();
            const BATCH_SIZE = 10;
            
            for (let i = 0; i < eligibleForSoftBlock.length; i += BATCH_SIZE) {
                const chunk = eligibleForSoftBlock.slice(i, i + BATCH_SIZE);
                await Promise.all(chunk.map(async (student) => {
                    try {
                        // Re-read student from PostgreSQL
                        const sbData = await getStudentById(student.uid);
                        if (!sbData) return;
                        
                        // Idempotency: only release/transition a student who is still active.
                        if (sbData.status !== 'active') return;

                        const nowIso = new Date().toISOString();
                        const sbBusId = sbData.busId;
                        const sbShift = sbData.shift;

                        // Call the atomic RPC to soft-block and release the seat
                        const supabase = getSupabaseServer();
                        const { data: rpcResult, error: rpcError } = await supabase.rpc('soft_block_student_with_seat_release', {
                            p_student_uid: student.uid,
                            p_bus_id: releaseSeatAtSoftBlock ? sbBusId : null,
                            p_shift: sbShift,
                            p_release_seat: releaseSeatAtSoftBlock,
                            p_soft_blocked_at: nowIso,
                            p_seat_released_at: nowIso,
                            p_expected_soft_block: sbData.softBlock || null,
                            p_expected_valid_until: sbData.validUntil || null,
                        });

                        if (rpcError) {
                            executionResults.errors.push(`Soft block failed for ${student.uid}: ${rpcError.message}`);
                        } else if (!rpcResult || !rpcResult.success) {
                            executionResults.errors.push(`Soft block failed for ${student.uid}: ${rpcResult?.error || 'Unknown RPC warning'}`);
                        } else {
                            executionResults.softBlocked++;

                            if (releaseSeatAtSoftBlock && sbBusId) {
                                void createAuditEvent({
                                    action: 'seat_released',
                                    actor_id: auth.uid,
                                    actor_name: auth.name || auth.email || 'Admin',
                                    actor_role: 'admin',
                                    target_id: student.uid,
                                    target_type: 'student',
                                    target_name: sbData.fullName || '',
                                    category: 'system',
                                    summary: 'Seat released during simulation',
                                    severity: 'medium',
                                    metadata: {
                                        reason: 'soft_block_simulation',
                                        busId: sbBusId,
                                        shift: sbData.shift || null,
                                        at: nowIso,
                                    },
                                });
                            }
                        }
                    } catch (err: any) { executionResults.errors.push(`Soft block failed for ${student.uid}: ${err.message}`); }
                }));
            }

            for (let i = 0; i < eligibleForHardDelete.length; i += BATCH_SIZE) {
                const chunk = eligibleForHardDelete.slice(i, i + BATCH_SIZE);
                await Promise.all(chunk.map(async (student) => {
                    try {
                        const result = await deleteUserAndData(student.uid, 'student');
                        if (!result.success) {
                            executionResults.errors.push(`Hard delete failed for ${student.uid}: ${result.error || 'Unknown error'}`);
                            return;
                        }
                        executionResults.hardDeleted++;
                        void createAuditEvent({
                            action: 'student_hard_deleted_simulation',
                            actor_id: auth.uid,
                            actor_name: auth.name || auth.email || 'Admin',
                            actor_role: 'admin',
                            target_id: student.uid,
                            target_type: 'student',
                            target_name: student.name || '',
                            category: 'system',
                            summary: `Student hard-deleted via deadline simulation (${student.enrollmentId})`,
                            severity: 'high',
                            metadata: { simulatedDate: simDate.toISOString(), enrollmentId: student.enrollmentId },
                        });
                    } catch (err: any) { executionResults.errors.push(`Hard delete failed for ${student.uid}: ${err.message}`); }
                }));
            }

            return NextResponse.json({
                success: true, executed: true,
                result: { simulatedDate: simDate.toISOString(), totalStudents: allStudents.length, allStudents, eligibleForSoftBlock, eligibleForHardDelete, alreadyBlocked, safeStudents: allStudents.length - eligibleForSoftBlock.length - eligibleForHardDelete.length - alreadyBlocked.length, errors: executionResults.errors },
                executionResults
            });
        }

        return NextResponse.json({
            success: true, executed: false,
            result: { simulatedDate: simDate.toISOString(), totalStudents: allStudents.length, allStudents, eligibleForSoftBlock, eligibleForHardDelete, alreadyBlocked, safeStudents: allStudents.length - eligibleForSoftBlock.length - eligibleForHardDelete.length - alreadyBlocked.length, errors: [] }
        });
    },
    {
        requiredRoles: ['admin'],
        schema: SimulateDeadlinesSchema,
        rateLimit: RateLimits.CREATE
    }
);
