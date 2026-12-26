import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  rows: new Map<string, { id: string; student_uid: string; bus_id: string; status: string }>(),
}));

const mocks = vi.hoisted(() => ({
  deletePickupPoint: vi.fn().mockResolvedValue(undefined),
  emit: vi.fn().mockResolvedValue(undefined),
  invalidate: vi.fn(),
}));

vi.mock('@/lib/security/api-security', () => ({ withSecurity: (handler: unknown) => handler }));
vi.mock('@/domains/student', () => ({ getByUid: vi.fn() }));
vi.mock('@/domains/student/services/student-assignment-cache', () => ({ getCachedStudentAssignment: vi.fn() }));
vi.mock('@/domains/realtime/event-emitter', () => ({ emitEvent: mocks.emit }));
vi.mock('@/domains/gps/services/pickup-runtime', () => ({
  putPickupPoint: vi.fn().mockResolvedValue(undefined),
  getPickupPoint: vi.fn().mockResolvedValue(null),
  deletePickupPoint: mocks.deletePickupPoint,
  PICKUP_TTL_SECONDS: 900,
}));
vi.mock('@/lib/services/trip-snapshot-cache', () => ({ invalidateBusTripSnapshot: mocks.invalidate }));
vi.mock('@/lib/supabase-server', () => ({
  getSupabaseServer: () => ({
    from: () => ({
      update: (patch: { status: string }) => {
        const filters: { id?: string; student_uid?: string; statuses?: string[] } = {};
        const chain: any = {
          eq(col: string, val: string) {
            if (col === 'id') filters.id = val;
            if (col === 'student_uid') filters.student_uid = val;
            return chain;
          },
          in(col: string, vals: string[]) {
            if (col === 'status') filters.statuses = vals;
            return chain;
          },
          async select() {
            const row = filters.id ? state.rows.get(filters.id) : undefined;
            if (
              !row ||
              row.student_uid !== filters.student_uid ||
              !(filters.statuses || []).includes(row.status)
            ) {
              return { data: [], error: null };
            }
            row.status = patch.status;
            return { data: [{ id: row.id, bus_id: row.bus_id }], error: null };
          },
        };
        return chain;
      },
    }),
  }),
}));

import { DELETE } from '../route';

describe('pickup cancellation ownership and lifecycle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.rows.clear();
    state.rows.set('flag-1', {
      id: 'flag-1',
      student_uid: 'student-owner',
      bus_id: 'bus_authoritative',
      status: 'raised',
    });
  });

  it('uses the stored bus for eviction and broadcasts despite a forged body bus ID', async () => {
    const response = await (DELETE as any)(new Request('http://localhost'), {
      auth: { uid: 'student-owner' },
      body: { flagId: 'flag-1', busId: 'bus_other' },
    });
    expect(response.status).toBe(200);
    expect(state.rows.get('flag-1')?.status).toBe('cancelled');
    expect(mocks.deletePickupPoint).toHaveBeenCalledWith('bus_authoritative', 'flag-1');
    expect(mocks.invalidate).toHaveBeenCalledWith('bus_authoritative');
    expect(mocks.emit).toHaveBeenCalledWith(
      'waiting_flags_bus_authoritative',
      'waiting_flag_removed',
      expect.objectContaining({ flagId: 'flag-1', studentUid: 'student-owner', reason: 'cancelled' })
    );
    expect(mocks.emit).toHaveBeenCalledWith(
      'student_student-owner',
      'waiting_flag_removed',
      expect.objectContaining({ flagId: 'flag-1', studentUid: 'student-owner', reason: 'cancelled' })
    );
    expect(mocks.emit).not.toHaveBeenCalledWith('waiting_flags_bus_other', expect.anything(), expect.anything());
  });

  it('rejects cancellation by another student without deleting pickup point or emitting events', async () => {
    const response = await (DELETE as any)(new Request('http://localhost'), {
      auth: { uid: 'other-student' },
      body: { flagId: 'flag-1', busId: 'bus_authoritative' },
    });
    expect(response.status).toBe(409);
    expect(state.rows.get('flag-1')?.status).toBe('raised');
    expect(mocks.deletePickupPoint).not.toHaveBeenCalled();
    expect(mocks.invalidate).not.toHaveBeenCalled();
    expect(mocks.emit).not.toHaveBeenCalled();
  });

  it('rejects duplicate cancellation retry after flag is already cancelled', async () => {
    const first = await (DELETE as any)(new Request('http://localhost'), {
      auth: { uid: 'student-owner' },
      body: { flagId: 'flag-1', busId: 'bus_authoritative' },
    });
    expect(first.status).toBe(200);
    vi.clearAllMocks();

    const retry = await (DELETE as any)(new Request('http://localhost'), {
      auth: { uid: 'student-owner' },
      body: { flagId: 'flag-1', busId: 'bus_authoritative' },
    });
    expect(retry.status).toBe(409);
    expect(mocks.deletePickupPoint).not.toHaveBeenCalled();
    expect(mocks.emit).not.toHaveBeenCalled();
  });
});
