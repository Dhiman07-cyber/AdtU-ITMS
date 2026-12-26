import { beforeEach, describe, expect, it, vi } from 'vitest';
import { reconcilePickupCleanupBatch } from '../services/reconcile-pickup-cleanup';

const mocks = vi.hoisted(() => ({
  deletePoint: vi.fn(),
  removeFlag: vi.fn(),
  acknowledge: vi.fn(),
  claim: vi.fn(),
}));
vi.mock('../services/pickup-runtime', () => ({ deletePickupPoint: mocks.deletePoint }));
vi.mock('../services/gps-redis-guard', () => ({ removeRedisActiveFlag: mocks.removeFlag }));
vi.mock('@/lib/supabase-server', () => ({
  getSupabaseServer: () => {
    const read = {
      order: () => read,
      limit: () => read,
      maybeSingle: async () => ({ data: null, error: null }),
    };
    return {
      from: () => ({ select: () => read }),
      rpc: (name: string, args?: unknown) => name === 'claim_pickup_runtime_cleanup'
        ? mocks.claim() : mocks.acknowledge(args),
    };
  },
}));

describe('committed pickup cleanup', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.deletePoint.mockResolvedValue(undefined);
    mocks.removeFlag.mockResolvedValue(undefined);
    mocks.claim.mockResolvedValue({ data: [{ flag_id: 'flag-fixture', bus_id: 'bus-fixture', lease: 'lease-fixture' }], error: null });
    mocks.acknowledge.mockResolvedValue({ data: true, error: null });
  });

  it('keeps committed cleanup queued through a private Redis failure and confirms a retry', async () => {
    mocks.deletePoint.mockRejectedValueOnce(new Error('temporary Redis failure'));

    await expect(reconcilePickupCleanupBatch()).resolves.toMatchObject({ pending: 1, completed: 0 });
    expect(mocks.acknowledge).not.toHaveBeenCalled();

    await expect(reconcilePickupCleanupBatch()).resolves.toMatchObject({ pending: 0, completed: 1 });
    expect(mocks.acknowledge).toHaveBeenCalledExactlyOnceWith({ p_flag_id: 'flag-fixture', p_lease: 'lease-fixture' });
    expect(mocks.removeFlag).toHaveBeenCalledWith('bus-fixture', 'flag-fixture', true);
  });

  it('does not report an expired or replaced lease as a confirmed cleanup', async () => {
    mocks.acknowledge.mockResolvedValueOnce({ data: false, error: null });
    await expect(reconcilePickupCleanupBatch()).resolves.toMatchObject({ selected: 1, pending: 1, completed: 0 });
  });
});
