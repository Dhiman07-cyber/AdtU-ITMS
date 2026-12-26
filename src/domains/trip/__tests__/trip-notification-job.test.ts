import { expect, it, vi } from 'vitest';
import { processTripNotifications } from '../services/trip-notification.service';

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), notify: vi.fn(), update: vi.fn() }));
vi.mock('@/lib/supabase-server', () => ({
  getSupabaseServer: () => ({ rpc: mocks.rpc, from: () => ({ update: mocks.update }) }),
}));
vi.mock('@/lib/services/fcm-notification-service', () => ({ notifyRoute: mocks.notify }));

it('resolves entitled recipients before durably beginning the provider handoff', async () => {
  const past = new Date(Date.now() - 60_000).toISOString();
  const future = new Date(Date.now() + 60_000).toISOString();
  const page = {
    order: () => page,
    range: () => Promise.resolve({
      data: [
        { token: 'expired', status: 'active', validUntil: past },
        { token: 'grace-active', status: 'active', validUntil: past, softBlock: future },
        { token: 'grace-expired', status: 'active', validUntil: future, softBlock: past },
      ],
    }),
  };
  mocks.rpc.mockImplementation(name => {
    if (name === 'lease_trip_notifications') {
      return { data: [{ trip_id: 'test-trip', event: 'start', bus_id: 'bus_1', route_id: 'route_1', shift: 'morning', lease: 'lease' }] };
    }
    if (name === 'get_trip_notification_tokens') return page;
    return { data: true };
  });
  const write = { eq: () => write };
  mocks.update.mockReturnValue(write);
  mocks.notify.mockImplementation(async ({ assignedDelivery }) => {
    const tokens = await assignedDelivery.getTokens();
    expect(tokens.map(({ token }: { token: string }) => token)).toEqual(['grace-active']);
    expect(await assignedDelivery.beginHandoff()).toBe(true);
    return { successCount: 1, failureCount: 0, unconfirmedCount: 0 };
  });

  await processTripNotifications();

  expect(mocks.rpc.mock.calls.map(([name]) => name)).toEqual([
    'lease_trip_notifications', 'get_trip_notification_tokens', 'begin_trip_notification_handoff',
  ]);
  expect(mocks.update).toHaveBeenCalledWith({ status: 'finished', accepted: 1, rejected: 0, unconfirmed: 0 });
});
