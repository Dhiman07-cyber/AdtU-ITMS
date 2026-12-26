import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockRpc = vi.hoisted(() => vi.fn());
const emitEvent = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock('@/lib/supabase-server', () => ({ getSupabaseServer: () => ({ rpc: mockRpc }) }));
vi.mock('@/lib/security/api-security', () => ({ withSecurity: (handler: unknown) => handler }));
vi.mock('@/domains/realtime/event-emitter', () => ({ emitEvent }));
vi.mock('@/domains/gps/services/gps-redis-guard', () => ({
  updateRedisActiveFlag: vi.fn().mockResolvedValue(undefined),
  removeRedisActiveFlag: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@/domains/gps/services/pickup-runtime', () => ({ deletePickupPoint: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/services/trip-snapshot-cache', () => ({ invalidateBusTripSnapshot: vi.fn() }));
import { POST } from '../route';

const flag = { id: 'flag-1', bus_id: 'bus-1', trip_id: 'trip-1', student_uid: 'student-1', status: 'boarded' };
const cases = [
  ["rejects boarding an expired flag", "EXPIRED", 400, "flag has expired"],
  ["rejects boarding when the deadline cannot be established", "EXPIRED", 400, "flag has expired"],
  ["allows boarding after a confirmed transaction", "", 200, null],
  ["rejects boarding for a predecessor trip", "FORBIDDEN", 403, null],
  ["does not publish after idempotent boarding", "IDEMPOTENT", 200, null],
] as const;

describe('board pickup RPC results', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each(cases)('%s', async (_name, outcome, status, message) => {
    const changed = outcome === '';
    const data = changed || outcome === 'IDEMPOTENT' ? { success: true, changed, flag } : { error: outcome };
    mockRpc.mockResolvedValue({ data, error: null });

    const request = new Request('http://localhost/api/driver/mark-boarded', { method: 'POST' });
    const response = await (POST as any)(request, { auth: { uid: 'driver-1' }, body: { flagId: flag.id } });
    expect(response.status).toBe(status);
    const body = await response.json();
    if (status === 200) {
      expect(body.success).toBe(true);
      expect(body.data.flagId).toBe(flag.id);
    } else {
      expect(body.success).not.toBe(true);
      if (message) expect(body.error).toContain(message);
    }
    expect(mockRpc).toHaveBeenCalledExactlyOnceWith('transition_pickup', {
      p_flag_id: flag.id, p_actor: 'driver-1', p_action: 'board',
    });
    expect(emitEvent).toHaveBeenCalledTimes(changed ? 2 : 0);
  });
});
