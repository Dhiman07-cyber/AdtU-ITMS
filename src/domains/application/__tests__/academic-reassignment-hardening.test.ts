import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it, vi, beforeEach } from 'vitest';

import {
  getShiftDisplayName,
  isStudentBusShiftCompatible,
  isValidStudentShift,
} from '@/lib/utils/shift-utils';
import {
  computeBlockDatesFromValidUntil,
  daysBetween,
  deriveAcademicLifecycle,
  shouldHardDeleteStudent,
} from '@/lib/utils/deadline-computation';
import { calculateValidUntilDate } from '@/lib/utils/date-utils';
import { computeNetAssignments } from '@/lib/services/net-assignment-types';

const { mockRpc, mockFrom, mockInsertNotification, mockGetUsersByRole } = vi.hoisted(() => ({
  mockRpc: vi.fn(),
  mockFrom: vi.fn(),
  mockInsertNotification: vi.fn().mockResolvedValue({ id: 'notif_1' }),
  mockGetUsersByRole: vi.fn().mockResolvedValue([]),
}));

vi.mock('@/lib/supabase-server', () => ({
  getSupabaseServer: () => ({
    rpc: mockRpc,
    from: mockFrom,
  }),
}));

vi.mock('@/domains/notification/repositories/notification.repository.pg', () => ({
  pgInsertNotification: mockInsertNotification,
}));

vi.mock('@/domains/identity', () => ({
  getUsersByRole: mockGetUsersByRole,
}));

describe('Pre-Alpha Hardening: Academic Lifecycle, Applications, Shifts & Reassignments', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('1. Shift Utility Strictness & Evening Bus Compatibility', () => {
    it('rejects null, empty, invalid, and Both student shifts in compatibility checks', () => {
      expect(isStudentBusShiftCompatible(null, 'Both')).toBe(false);
      expect(isStudentBusShiftCompatible(undefined, 'Both')).toBe(false);
      expect(isStudentBusShiftCompatible(null, null)).toBe(false);
      expect(isStudentBusShiftCompatible('Both', 'Both')).toBe(false);
      expect(isStudentBusShiftCompatible('Morning', null)).toBe(false);
      expect(isValidStudentShift('Both')).toBe(false);
    });

    it('permits Evening students on Evening-only AND Both-shift buses, blocking Morning-only', () => {
      expect(isStudentBusShiftCompatible('Evening', 'Evening')).toBe(true);
      expect(isStudentBusShiftCompatible('evening', 'EVENING')).toBe(true);
      expect(isStudentBusShiftCompatible('Evening', 'Both')).toBe(true);
      expect(isStudentBusShiftCompatible('Evening', 'Morning')).toBe(false);
      expect(isStudentBusShiftCompatible('Morning', 'Morning')).toBe(true);
      expect(isStudentBusShiftCompatible('Morning', 'Both')).toBe(true);
      expect(isStudentBusShiftCompatible('Morning', 'Evening')).toBe(false);
    });

    it('never formats null shift as "null Shift"', () => {
      expect(getShiftDisplayName(null)).toBe('Unknown Shift');
      expect(getShiftDisplayName('')).toBe('Unknown Shift');
      expect(getShiftDisplayName('Evening')).toBe('Evening Shift');
      expect(getShiftDisplayName('Both')).toBe('Both Shifts');
    });
  });

  describe('2. Deadline Computation Edge Cases (Feb 29, May 31 rollover, Jan 1 session, Simulation)', () => {
    it('normalizes Feb 29 to Feb 28 in non-leap years before Date.UTC rollover', () => {
      const lifecycle2025 = deriveAcademicLifecycle(1, 29, 2025);
      // 2025 is not a leap year -> softBlock must be Feb 28, 2025 (NOT Mar 1, 2025)
      expect(lifecycle2025.softBlock.getUTCFullYear()).toBe(2025);
      expect(lifecycle2025.softBlock.getUTCMonth()).toBe(1);
      expect(lifecycle2025.softBlock.getUTCDate()).toBe(28);
      // 2024 is a leap year -> sessionStart is Feb 29, 2024
      expect(lifecycle2025.sessionStart.getUTCFullYear()).toBe(2024);
      expect(lifecycle2025.sessionStart.getUTCMonth()).toBe(1);
      expect(lifecycle2025.sessionStart.getUTCDate()).toBe(29);
    });

    it('computes reminder1 cleanly when expiry falls on May 31 (no Feb 31 -> Mar 1 rollover)', () => {
      // Session start June 1 (month 5, day 1) -> expiry is May 31 (month 4, day 31)
      const lifecycle = deriveAcademicLifecycle(5, 1, 2026);
      expect(lifecycle.expiry.getUTCMonth()).toBe(4);
      expect(lifecycle.expiry.getUTCDate()).toBe(31);
      // 3 months prior to May must be Feb 1 (month 1, day 1), NOT March 1
      expect(lifecycle.reminder1.getUTCMonth()).toBe(1);
      expect(lifecycle.reminder1.getUTCDate()).toBe(1);
      // 2 months prior to May must be Mar 1 (month 2, day 1)
      expect(lifecycle.reminder2.getUTCMonth()).toBe(2);
      expect(lifecycle.reminder2.getUTCDate()).toBe(1);
    });

    it('handles Jan 1 session start without granting 2 years or soft-blocking a year early', () => {
      const janConfig = {
        academicSessionStart: { month: 0, day: 1 },
        academicYear: { anchorMonth: 11, anchorDay: 31 },
      } as any;

      const validUntil = calculateValidUntilDate(2026, 1, janConfig);
      expect(validUntil.getUTCFullYear()).toBe(2026);
      expect(validUntil.getUTCMonth()).toBe(11);
      expect(validUntil.getUTCDate()).toBe(31);

      const blocks = computeBlockDatesFromValidUntil(validUntil, janConfig);
      const softBlock = new Date(blocks.softBlock);
      const hardBlock = new Date(blocks.hardBlock);
      expect(softBlock.getUTCFullYear()).toBe(2027);
      expect(softBlock.getUTCMonth()).toBe(0);
      expect(softBlock.getUTCDate()).toBe(1);
      expect(hardBlock.getUTCFullYear()).toBe(2029);
    });

    it('computes UTC-consistent day differences and respects simulationMode in shouldHardDeleteStudent', () => {
      expect(daysBetween(new Date('2026-07-01T23:30:00Z'), new Date('2026-07-02T00:30:00Z'))).toBe(1);

      const julyConfig = {
        academicSessionStart: { month: 6, day: 1 },
        academicYear: { anchorMonth: 5, anchorDay: 30 },
        urgentWarningThreshold: { days: 15 },
      } as any;

      const expiredStudent = {
        sessionEndYear: 2024,
        status: 'soft_blocked',
        validUntil: '2024-06-30T23:59:59.999Z',
      };
      // Simulated year 2025 is BEFORE 2026-07-01 hard delete -> must NOT hard delete
      expect(shouldHardDeleteStudent(expiredStudent, julyConfig, { enabled: true, customYear: 2025 })).toBe(false);
    });
  });

  describe('3. Driver Reassignment Displaced Driver Reservation', () => {
    it('marks displaced driver as Reserved in driverFinalState when another driver is assigned to their bus', () => {
      const result = computeNetAssignments(
        [
          {
            id: 'op_1',
            type: 'assign',
            driverId: 'driver_B',
            driverName: 'Driver B',
            driverCode: 'DB-02',
            busId: 'bus_1',
            busNumber: 'AS-01-1111',
            stagedAt: Date.now(),
          },
        ],
        {
          drivers: [
            { id: 'driver_A', name: 'Driver A', employeeId: 'EMP01', busId: 'bus_1', isReserved: false },
            { id: 'driver_B', name: 'Driver B', employeeId: 'EMP02', busId: null, isReserved: true },
          ],
          buses: [
            { id: 'bus_1', busNumber: 'AS-01-1111', registrationNumber: 'AS-01-1111', assignedDriverId: 'driver_A', activeDriverId: 'driver_A', routeId: 'route_1' },
          ],
        }
      );

      expect(result.hasChanges).toBe(true);
      expect(result.netChanges.get('bus_1')?.newAssignedDriverId).toBe('driver_B');
      expect(result.driverFinalState.get('driver_B')?.finalBusId).toBe('bus_1');
      expect(result.driverFinalState.get('driver_B')?.isReserved).toBe(false);
      // Displaced Driver A MUST be marked reserved so two drivers never own bus_1 simultaneously
      expect(result.driverFinalState.get('driver_A')?.finalBusId).toBeNull();
      expect(result.driverFinalState.get('driver_A')?.isReserved).toBe(true);
    });
  });

  describe('4. Expiry Reminder Milestone Gating (No Consecutive-Day Spam)', () => {
    it('does not send Reminder 2 on March 2 (before April 1 milestone) or Final Reminder on April 2 (before June 15)', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-03-02T06:00:00Z'));

      const makeChain = (countVal: number) => {
        let pageCalls = 0;
        const chain: any = {
          select: () => chain,
          eq: () => chain,
          not: () => chain,
          order: () => chain,
          limit: () => chain,
          gt: () => chain,
          then: (resolve: any) => {
            pageCalls += 1;
            if (pageCalls === 1) {
              return resolve({
                data: [
                  {
                    uid: 'stu_1',
                    status: 'active',
                    valid_until: '2026-06-30T23:59:59.999Z',
                    session_start_year: 2025,
                    session_end_year: 2026,
                    expiry_reminder_count: countVal,
                    academic_policy_snapshot: {
                      academicSessionStart: { month: 6, day: 1 },
                      academicYear: { anchorMonth: 5, anchorDay: 30 },
                      renewalDeadline: { month: 5, day: 30 },
                      softBlock: { month: 6, day: 1 },
                      hardDelete: { month: 6, day: 1 },
                      urgentWarningThreshold: { days: 15 },
                    },
                  },
                ],
                error: null,
              });
            }
            return resolve({ data: [], error: null });
          },
        };
        return chain;
      };

      mockFrom.mockReturnValue(makeChain(1)); // Reminder 1 already sent on March 1; Reminder 2 due April 1
      mockRpc.mockResolvedValue({ data: true, error: null });

      const { checkAndNotifyExpiringStudents } = await import('@/lib/expiry-check');
      const resMar2 = await checkAndNotifyExpiringStudents(false);
      expect(resMar2.remindersSent).toBe(0);

      // April 2 with count = 2 (Reminder 2 already sent on April 1; Final Reminder due June 15)
      vi.setSystemTime(new Date('2026-04-02T06:00:00Z'));
      mockFrom.mockReturnValue(makeChain(2));
      const resApr2 = await checkAndNotifyExpiringStudents(false);
      expect(resApr2.remindersSent).toBe(0);
      expect(mockRpc).not.toHaveBeenCalled();
      expect(mockInsertNotification).not.toHaveBeenCalled();

      // June 16 with count = 2 -> Final Reminder MUST send now
      vi.setSystemTime(new Date('2026-06-16T06:00:00Z'));
      mockFrom.mockReturnValue(makeChain(2));
      const resJun16 = await checkAndNotifyExpiringStudents(false);
      expect(resJun16.remindersSent).toBe(1);
      expect(mockInsertNotification).toHaveBeenCalledTimes(1);

      vi.useRealTimers();
    });
  });

  describe('5. SQL Schema Structural Safety Invariants', () => {
    const schema = readFileSync(join(process.cwd(), 'supabase/COMPLETE_SCHEMA.sql'), 'utf8');

    it('1-arg reassign_students_atomically does not combine SELECT ARRAY_AGG with FOR UPDATE', () => {
      const start = schema.indexOf('CREATE OR REPLACE FUNCTION public.reassign_students_atomically(p_plans jsonb)');
      const end = schema.indexOf('\n$function$;', start);
      const body = schema.slice(start, end);
      expect(body).not.toMatch(/SELECT\s+ARRAY_AGG[^;]*FOR\s+UPDATE/i);
      expect(body).toContain('SHIFT_MISMATCH');
    });

    it('approve_renewal_with_seat updates bus_id/route_id and uses JSONB-safe processing_result', () => {
      const start = schema.indexOf('CREATE OR REPLACE FUNCTION public.approve_renewal_with_seat(');
      const end = schema.indexOf('\n$function$;', start);
      const body = schema.slice(start, end);
      expect(body).toContain('bus_id           = v_bus.id');
      expect(body).toContain("to_jsonb('success'::text)");
      expect(body).toContain('SHIFT_MISMATCH');
    });

    it('execute_reassignment_rollback enforces capacity and shift checks', () => {
      const start = schema.indexOf('CREATE OR REPLACE FUNCTION public.execute_reassignment_rollback(');
      const end = schema.indexOf('\n$function$;', start);
      const body = schema.slice(start, end);
      expect(body).toContain('CAPACITY_EXCEEDED');
      expect(body).toContain('SHIFT_MISMATCH');
    });

    it('assign_routes_atomically and update_bus_configuration synchronize driver_profiles', () => {
      const rStart = schema.indexOf('CREATE OR REPLACE FUNCTION public.assign_routes_atomically(');
      const rEnd = schema.indexOf('\n$function$;', rStart);
      expect(schema.slice(rStart, rEnd)).toContain('UPDATE driver_profiles');

      const bStart = schema.indexOf('CREATE OR REPLACE FUNCTION public.update_bus_configuration(');
      const bEnd = schema.indexOf('\n$function$;', bStart);
      expect(schema.slice(bStart, bEnd)).toContain('UPDATE public.driver_profiles');
    });
  });
});
