import { afterEach, expect, it, vi } from 'vitest';
import { clearQueue, drainQueue, enqueueOffline, getQueueSize } from './offline-queue';

const subscriber = 'queue-test-subscriber';
afterEach(() => clearQueue(subscriber));

it('preserves terminal events without replaying positions across reconnect', () => {
  enqueueOffline(subscriber, 'trip-status-bus-1', 'trip_ended', { tripId: 'ended-trip' });
  for (let i = 0; i < 600; i++) {
    enqueueOffline(subscriber, 'bus_location_bus-1', 'bus_location_update', { tripId: 'ended-trip', sequence: i });
  }
  expect(getQueueSize(subscriber)).toBe(1);
  const delivered = vi.fn();
  drainQueue(subscriber, delivered);
  expect(delivered.mock.calls).toEqual([['trip-status-bus-1', 'trip_ended', { tripId: 'ended-trip' }]]);
});
