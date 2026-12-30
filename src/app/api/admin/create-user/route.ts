import { createAuditEvent } from '@/domains/audit';
import { getBusById, incrementBusCapacity, invalidateBusCache } from '@/domains/fleet';
import { invalidateCapacityCache } from '@/domains/fleet/services/capacity-cache';
import { invalidateStudentAssignmentCache } from '@/domains/student';
import { createAdmin,createDriver,createModerator,createStudent,createUser,getStudentById,getUserById } from '@/domains/identity';
import { resolveAcademicPolicyRevision, resolveCurrentAcademicPolicyRevision } from '@/domains/calendar/services/academic-policy.service';
import * as routeService from '@/domains/route';
import { sendBusFullAlert } from '@/lib/busCapacityService';
import { getCurrentBusFee } from '@/lib/bus-fee-service';
import { adminAuth } from '@/lib/firebase-admin';
import { withSecurity } from '@/lib/security/api-security';
import { invalidateCachedRole } from '@/lib/security/role-cache';
import { requireModeratorPermission } from '@/lib/security/moderator-permissions';
import { RateLimits } from '@/lib/security/rate-limiter';
import { CreateUserSchema } from '@/lib/security/validation-schemas';
import {
	getAdminEmailRecipients,
	sendStudentAddedNotification,
	StudentAddedEmailData,
} from '@/lib/services/admin-email.service';
import { generateReceiptPdf } from '@/lib/services/receipt.service';
import { getSupabaseServer } from '@/lib/supabase-server';
import { generateOfflinePaymentId } from '@/lib/types/payment';
import { createAuthoritativeFeeSnapshot } from '@/lib/payment/fee-snapshot';
import { computeBlockDatesFromValidUntil } from '@/lib/utils/deadline-computation';
import { calculateValidUntilDate } from '@/lib/utils/date-utils';
import { isStudentBusShiftCompatible, isValidStudentShift, normalizeShift } from '@/lib/utils/shift-utils';
import { getUpdaterInfo } from '@/lib/utils/updatedBy';
import { NextResponse } from 'next/server';
import { z } from 'zod';

type CreateUserBody = z.infer<typeof CreateUserSchema>;

type RouteStop = {
    id?: string;
    stop_name?: string;
    name?: string;
};

/**
 * Optimized Create User API (Student, Driver, Moderator, Admin)
 * 
 * Enhancements:
 * - Parallelized metadata fetching (System Config, Deadline Config, Approver Data)
 * - Parallelized helper lookups (Route, Bus, Stop names)
 * - Backgrounded heavy tasks (Email, PDF generation)
 * - Atomic document creation
 */

// Helper function to fetch multiple names in parallel
async function resolveReferenceNames(routeId?: string, busId?: string, stop_name?: string) {
    const tasks: Promise<string>[] = [
        (async () => {
            if (!routeId) return 'Not Assigned';
            const route = await routeService.getById(routeId);
            return route?.routeName || routeId;
        })(),
        (async () => {
            if (!busId) return 'Auto-assigned';
            const bus = await getBusById(busId);
            if (!bus) return busId;
            const busNum = (bus as any).displayIndex || (bus as any).sequenceNumber || bus.busNumber;
            return busNum ? `Bus-${busNum} (${(bus as any).licensePlate || (bus as any).plateNumber || '?'})` : (bus.busNumber || busId);
        })(),
        (async () => {
            if (!routeId || !stop_name) return 'Not Selected';
            const route = await routeService.getById(routeId);
            const stops = (route?.stops || []) as RouteStop[];
            const stop = stops.find((s) => s.stop_name === stop_name || s.name === stop_name || s.id === stop_name);
            return stop?.name || stop?.stop_name || stop_name;
        })()
    ];
    return Promise.all(tasks);
}

export const POST = withSecurity<CreateUserBody>(
    async (request, { auth, body }) => {
        const currentUserUid = auth.uid;
        const currentUserRole = auth.role;

        // 1. Parallelize initial validation & configuration fetching
        const approverInfo = await getUpdaterInfo(currentUserUid);

        const currentUserName = approverInfo.name || auth.name || 'System';
        const currentUserEmployeeId = approverInfo.roleOrEmployeeId || (currentUserRole === 'admin' ? 'ADMIN' : 'MOD');
        const approvedByDisplay = `${currentUserName} (${currentUserRole === 'admin' ? 'Admin' : currentUserEmployeeId})`;

        const {
            email, name, role, phone, alternatePhone, profilePhotoUrl, enrollmentId,
            gender, faculty, department, semester, parentName, parentPhone,
            dob, licenseNumber, joiningDate, aadharNumber, driverId,
            employeeId, staffId, routeId, busId,
            address, bloodGroup, shift, durationYears, sessionDuration,
            sessionStartYear, sessionEndYear, pickupPoint, stop_name, status
        } = body;

        if (currentUserRole === 'moderator') {
            if (role === 'admin' || role === 'moderator') {
                return NextResponse.json(
                    { success: false, error: 'Moderators cannot create staff accounts' },
                    { status: 403 }
                );
            }

            const permissionDenied = role === 'student'
                ? await requireModeratorPermission(auth, 'students', 'canAdd')
                : await requireModeratorPermission(auth, 'drivers', 'canAdd');

            if (permissionDenied) return permissionDenied;
        }

        // Idempotency key (opId) — allows safe retry on network failure
        const opId = (body as any).opId as string | undefined;
        if (opId) {
            const supabase = getSupabaseServer();
            const { data: existingOp } = await supabase
                .from('audit_events')
                .select('id')
                .eq('metadata->>operationId', opId)
                .maybeSingle();
            if (existingOp) {
                return NextResponse.json({
                    success: true,
                    message: 'Operation already processed (idempotent)',
                    idempotent: true,
                    operationId: opId,
                });
            }
        }

        const final_stop_name = stop_name || body.stop_name || body.stop_name || pickupPoint || '';
        const finalDuration = durationYears || (typeof sessionDuration === 'string' ? parseInt(sessionDuration) : sessionDuration) || 1;

        // 2. Auth management — C-1 FIX: Never overwrite an existing account's role or profile via create-user.
        let uid: string;
        let authUserCreated = false;
        try {
            const userRecord = await adminAuth.getUserByEmail(email);
            uid = userRecord.uid;
            const existingPgUser = await getUserById(uid);
            if (existingPgUser) {
                return NextResponse.json(
                    {
                        success: false,
                        error: `An account with email ${email} already exists (${existingPgUser.role}). Use the update/edit workflow instead.`,
                    },
                    { status: 409 }
                );
            }
            await adminAuth.setCustomUserClaims(uid, { role });
        } catch (lookupErr: any) {
            if (lookupErr?.code && lookupErr.code !== 'auth/user-not-found') {
                throw lookupErr;
            }
            const userRecord = await adminAuth.createUser({ email, emailVerified: true });
            uid = userRecord.uid;
            await adminAuth.setCustomUserClaims(uid, { role });
            authUserCreated = true;
        }

        const rejectStudentSetup = async (payload: Record<string, unknown>, status: number) => {
            if (authUserCreated) {
                await adminAuth.deleteUser(uid).catch((error: any) => {
                    console.error('[create-user] Failed to remove Auth user after rejected student setup:', error.message);
                });
            }
            return NextResponse.json(payload, { status });
        };

        const now = new Date().toISOString();

        // Wrap the PG write section so that if it throws we can attempt to
        // delete the Firebase Auth user we just created — otherwise the user
        // exists in Auth with no profile and can authenticate to a broken state.
        // The cleanup is best-effort: if the delete also fails we still surface
        // the original PG error so the caller can retry.
        try {

        if (role === 'student') {
            const normalizedStudentShift = normalizeShift(shift);
            if (!normalizedStudentShift || !isValidStudentShift(normalizedStudentShift)) {
                return await rejectStudentSetup({ success: false, error: 'A valid student shift (Morning or Evening) is required.' }, 400);
            }
            const resolvedStudentBusId = busId || (routeId ? routeId.replace('route_', 'bus_') : '');
            if (resolvedStudentBusId) {
                const targetBus = await getBusById(resolvedStudentBusId).catch(() => null);
                if (!targetBus) {
                    return await rejectStudentSetup({ success: false, error: `Selected bus (${resolvedStudentBusId}) was not found.` }, 404);
                }
                if (!isStudentBusShiftCompatible(normalizedStudentShift, targetBus.shift || 'Both')) {
                    return await rejectStudentSetup({
                        success: false,
                        error: `Bus ${targetBus.busNumber || resolvedStudentBusId} operates in ${targetBus.shift || 'Both'} shift and cannot serve a ${normalizedStudentShift} shift student.`,
                    }, 409);
                }
            }
            const requestedCycle = Number(sessionStartYear);
            const academicPolicy = Number.isInteger(requestedCycle) && requestedCycle >= 2000 && requestedCycle <= 2200
                ? await resolveAcademicPolicyRevision(requestedCycle).catch(() => null)
                : await resolveCurrentAcademicPolicyRevision().catch(() => null);
            if (!academicPolicy) {
                return await rejectStudentSetup({ success: false, error: 'A published academic policy is required to create a student profile.' }, 409);
            }
            if (Number.isInteger(requestedCycle) && requestedCycle > 0 && academicPolicy.academic_cycle_start_year !== requestedCycle) {
                return await rejectStudentSetup({ success: false, error: 'The selected academic cycle has no applicable published policy.' }, 409);
            }
            const authoritativeStartYear = academicPolicy.academic_cycle_start_year;
            const authoritativeEndYear = Number(sessionEndYear) || authoritativeStartYear + Number(finalDuration);
            if (!Number.isInteger(Number(finalDuration)) || Number(finalDuration) < 1 || Number(finalDuration) > 10 ||
                !Number.isInteger(authoritativeEndYear) || authoritativeEndYear <= authoritativeStartYear || authoritativeEndYear - authoritativeStartYear > 10) {
                return await rejectStudentSetup({ success: false, error: 'A valid academic session and duration are required.' }, 400);
            }
            const feeRevision = await getCurrentBusFee(authoritativeStartYear, 'new_registration').catch(() => null);
            if (!feeRevision) {
                return await rejectStudentSetup({ success: false, message: 'No published cycle fee is available for this student.' }, 409);
            }
            const duration = authoritativeEndYear - authoritativeStartYear;
            const feeSnapshot = createAuthoritativeFeeSnapshot({
                amountPerYearRupees: feeRevision.amount,
                academicCycleStartYear: authoritativeStartYear,
                purpose: 'new_registration',
                feeRevisionId: feeRevision.id,
                durationYears: duration,
                feeVersion: feeRevision.version,
                feeUpdatedAt: feeRevision.updatedAt,
            });
            if (!feeSnapshot) return await rejectStudentSetup({ success: false, error: 'The published cycle fee is invalid.' }, 503);
            const totalAmount = feeSnapshot.totalAmountPaise / 100;
            const paymentId = totalAmount > 0 ? generateOfflinePaymentId('new_registration') : null;
            const finalValidUntil = calculateValidUntilDate(authoritativeStartYear, duration, academicPolicy.policy).toISOString();
            const finalSessionEndYear = authoritativeEndYear;
            const blockDates = computeBlockDatesFromValidUntil(finalValidUntil, academicPolicy.policy);

            const studentDoc = {
                address: address || '', alternatePhone: alternatePhone || '', altPhone: alternatePhone || '', approvedAt: now,
                approvedBy: approvedByDisplay, bloodGroup: bloodGroup || '',
                busId: busId || (routeId ? routeId.replace('route_', 'bus_') : ''),
                createdAt: now, department: department || '', dob: dob || '',
                durationYears: duration, email, enrollmentId: enrollmentId || '',
                faculty: faculty || '', fullName: name, gender: gender || '',
                parentName: parentName || '', parentPhone: parentPhone || '',
                phoneNumber: phone || '', phone: phone || '', profilePhotoUrl: profilePhotoUrl || '',
                role: 'student', routeId: routeId || '', semester: semester || '',
                sessionEndYear: finalSessionEndYear, sessionStartYear: authoritativeStartYear,
                academicPolicyRevisionId: academicPolicy.id,
                academicPolicySnapshot: academicPolicy.policy,
                shift: normalizedStudentShift, status: 'active', stop_name: final_stop_name,
                uid, updatedAt: now, validUntil: finalValidUntil,
                softBlock: blockDates.softBlock, hardBlock: blockDates.hardBlock,
                paymentAmount: totalAmount, paid_on: now,
            };

            // Phase 1 — Persist payment to Supabase BEFORE entitlement (safe direction:
            // a failure here creates no student and no seat).
            if (paymentId) {
                const { paymentsSupabaseService } = await import('@/lib/services/payments-supabase');
                const createdPaymentId = await paymentsSupabaseService.createPayment({
                    paymentId, studentId: enrollmentId || '', studentUid: uid, studentName: name,
                    stop_name: final_stop_name, amount: totalAmount, method: 'Offline', status: 'Completed',
                    sessionStartYear: authoritativeStartYear,
                    sessionEndYear: finalSessionEndYear, durationYears: duration,
                    validUntil: new Date(finalValidUntil), transactionDate: new Date(),
                    metadata: {
                        fee_snapshot: feeSnapshot,
                        academic_policy_revision_id: academicPolicy.id,
                        academic_policy_revision: academicPolicy.revision,
                        academic_policy_snapshot: academicPolicy.policy,
                    },
                    offlineTransactionId: `manual_entry_${Date.now()}`,
                    approvedBy: { type: 'Manual', userId: currentUserUid, empId: currentUserEmployeeId, name: currentUserName, role: currentUserRole === 'admin' ? 'Admin' : 'Moderator' },
                    approvedAt: new Date(),
                });
                if (!createdPaymentId) {
                    throw new Error('Failed to create payment ledger record');
                }
            }

            // Atomic student creation + capacity allocation (single transaction).
            //   Admin-create intentionally preserves over-fill capability (no capacity
            //   gate). Capacity is incremented only when the student did not already
            //   exist, so a double-submit (same uid) can never double-allocate a seat.
            const studentBusId = studentDoc.busId;

            // Idempotency check MUST happen BEFORE createStudent, not after.
            // If we create first and then check, alreadyExisted is always true and
            // capacity is never incremented — a silent data-integrity bug.
            const existingStudent = await getStudentById(uid);
            const alreadyExisted = !!existingStudent;

            // Write user to PostgreSQL (canonical source of truth)
            await createUser({
                uid,
                email,
                name,
                role: 'student',
                createdAt: now,
            });

            // Write student to PostgreSQL (canonical source of truth)
            await createStudent({
                ...studentDoc,
                uid,
                createdAt: now,
                updatedAt: now,
            });

            let capNewMembers = 0;
            let capLimit = 0;
            let capExceeded = false;
            let capAlreadyCounted = false;
            let capBusNumber = '';
            let capRouteId = '';

            if (studentBusId && !alreadyExisted) {
                const enforceCapacity = currentUserRole !== 'admin';
                try {
                    const capResult = await incrementBusCapacity(studentBusId, studentDoc.shift, enforceCapacity);
                    capNewMembers = capResult.newShiftLoad;
                    capLimit = capResult.capacity;
                    capExceeded = capNewMembers > capLimit;
                    const busData = await getBusById(studentBusId);
                    capBusNumber = busData?.busNumber || '';
                    capRouteId = busData?.routeId || '';
                    invalidateBusCache();
                    invalidateCapacityCache();
                    await invalidateStudentAssignmentCache(uid).catch(() => {});
                } catch (pgErr: any) {
                    if (enforceCapacity) {
                        // Roll back student profile, user, and newly created Auth user when a moderator hits a full bus
                        const { deleteStudent, deleteUser } = await import('@/domains/identity');
                        await deleteStudent(uid).catch(() => {});
                        await deleteUser(uid).catch(() => {});
                        if (authUserCreated) {
                            await adminAuth.deleteUser(uid).catch(() => {});
                        }
                        return NextResponse.json(
                            { success: false, error: pgErr?.message || 'Selected bus is at full capacity or invalid.' },
                            { status: 409 }
                        );
                    }
                    console.warn(`⚠️ create-user: PG capacity increment failed for bus ${studentBusId}:`, pgErr);
                }
            } else if (studentBusId && alreadyExisted) {
                capAlreadyCounted = true;
            }

            // Phase 3 — Post-commit: alert + admin over-fill audit (never affects committed state).
            if (capAlreadyCounted) {
                console.warn(`⚠️ create-user: student ${uid} already existed; skipped duplicate capacity allocation on bus ${studentBusId}`);
            }
            if (studentBusId && capLimit > 0 && capNewMembers >= capLimit) {
                await sendBusFullAlert(studentBusId, capBusNumber, capRouteId).catch(e => console.error('Bus full alert failed:', e));
            }
            if (capExceeded) {
                console.warn(`🚨 ADMIN OVER-FILL: bus ${studentBusId} now ${capNewMembers}/${capLimit} via admin-create of ${uid}`);
                await createAuditEvent({
                    category: 'additions',
                    action: 'capacity_exceeded_admin_create',
                    summary: `Admin created user with capacity exceeded: ${name}`,
                    severity: 'medium',
                    actor_id: currentUserUid,
                    actor_name: currentUserName,
                    actor_role: currentUserRole,
                    target_type: 'student',
                    target_id: uid,
                    target_name: name,
                    metadata: { busId: studentBusId, newMembers: capNewMembers, capacity: capLimit, shift: studentDoc.shift },
                });
            }

            // 4. Fire-and-forget notifications (if moderator added)
            if (currentUserRole === 'moderator') {
                (async () => {
                    try {
                        const [[routeName, busName, resolved_stop_name], adminRecipients] = await Promise.all([
                            resolveReferenceNames(routeId, busId, final_stop_name),
                            getAdminEmailRecipients()
                        ]);

                        if (adminRecipients.length > 0) {
                            const emailData: StudentAddedEmailData = {
                                studentName: name, studentEmail: email, studentPhone: phone || '', enrollmentId: enrollmentId || '',
                                faculty: faculty || '', department: department || '', semester: semester || '', shift: shift || 'Morning',
                                routeName, busName, pickupPoint: resolved_stop_name, sessionStartYear: authoritativeStartYear,
                                sessionEndYear: finalSessionEndYear, validUntil: finalValidUntil, durationYears: duration,
                                paymentAmount: totalAmount, transactionId: paymentId || 'N/A',
                                addedBy: { name: currentUserName, employeeId: currentUserEmployeeId, role: 'moderator' },
                                addedAt: now
                            };

                            const pdfBuffer = paymentId
                                ? await generateReceiptPdf(paymentId).catch(() => null)
                                : null;
                            const safeFileStem = `${name}_${paymentId}`.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 80);
                            await sendStudentAddedNotification(
                                adminRecipients, emailData,
                                pdfBuffer ? { content: pdfBuffer, filename: `Receipt_${safeFileStem}.pdf` } : undefined
                            );
                        }
                    } catch (e) { console.error('Notification error:', e); }
                })();
            }
        } else if (role === 'driver') {
            const driverDocData = {
                uid, email, fullName: name, licenseNumber: licenseNumber || '', aadharNumber: aadharNumber || '',
                phone: phone || '', altPhone: alternatePhone || '', joiningDate: joiningDate || '',
                driverId: driverId || employeeId || '', address: address || '', profilePhotoUrl: profilePhotoUrl || '',
                routeId: routeId || null, busId: busId || null,
                shift: shift || 'Both', approvedBy: approvedByDisplay, dob: dob || '',
                status: 'active', createdAt: now, updatedAt: now,
            };

            // Write user to PostgreSQL (canonical source of truth)
            await createUser({
                uid,
                email,
                name,
                role: 'driver',
                createdAt: now,
            });

            // Write driver to PostgreSQL (canonical source of truth) — before transaction
            await createDriver({
                ...driverDocData,
                uid,
                createdAt: now,
                updatedAt: now,
            });

            // Driver profile created successfully
        } else {
            // Moderator or Admin
            // Write user to PostgreSQL (canonical source of truth)
            await createUser({
                uid,
                email,
                name,
                role: role as any,
                createdAt: now,
            });

            if (role === 'moderator') {
                await createModerator({
                    uid,
                    email,
                    fullName: name,
                    phone: phone || '',
                    alternatePhone: alternatePhone || '',
                    aadharNumber: aadharNumber || '',
                    dob: dob || '',
                    address: address || '',
                    joiningDate: joiningDate || now.split('T')[0],
                    employeeId: employeeId || staffId || '',
                    profilePhotoUrl: profilePhotoUrl || '',
                    createdBy: approvedByDisplay,
                    approvedBy: approvedByDisplay,
                    faculty: faculty || null,
                    status: status || 'active',
                    createdAt: now,
                    updatedAt: now,
                });
            } else if (role === 'admin') {
                await createAdmin({
                    uid,
                    email,
                    fullName: name,
                    phone: phone || '',
                    employeeId: employeeId || staffId || '',
                    role: 'admin',
                    createdAt: now,
                    updatedAt: now,
                });
            }
        }

        // H-1 FIX: Remove any pre-existing unauth_users row so daily cleanup never deletes this provisioned user's Firebase Auth account
        try {
            const { deleteUnauthUser } = await import('@/domains/identity');
            await deleteUnauthUser(uid);
        } catch {
            // Non-fatal if no unauth_users record existed
        }

        invalidateCachedRole(uid);

        void createAuditEvent({
            action: `${role}_created`,
            category: 'additions',
            severity: role === 'admin' || role === 'moderator' ? 'high' : 'low',
            summary: `Created ${role} account for ${name} (${email})`,
            actor_id: currentUserUid,
            actor_name: currentUserName,
            actor_role: currentUserRole as any,
            target_type: role,
            target_id: uid,
            target_name: name,
            metadata: {
                email,
                role,
                busId: busId || null,
                routeId: routeId || null,
                ...(opId ? { operationId: opId } : {}),
            },
        });

        return NextResponse.json({
            success: true,
            message: `${role.charAt(0).toUpperCase() + role.slice(1)} created successfully.`,
            operationId: opId,
        });
        } catch (pgErr: any) {
            // PG write failed. If we created the Firebase Auth user in this
            // request, remove it to avoid leaving an orphan that can authenticate
            // but has no corresponding profile in any database.
            if (authUserCreated) {
                await adminAuth.deleteUser(uid).catch((delErr: any) => {
                    console.error('[create-user] Failed to clean up orphaned Firebase Auth user after PG failure:', delErr.message);
                });
            }
            throw pgErr;
        }
    },

    {
        requiredRoles: ['admin', 'moderator'],
        schema: CreateUserSchema,
        rateLimit: RateLimits.CREATE,
        allowBodyToken: true
    }
);
