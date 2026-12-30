import { beforeEach,describe,expect,it,vi } from 'vitest';

const {
  mockRunTransaction,
  mockCollectionFn,
  mockSendTopic,
  mockMulticast,
  mockTokens,
  mockDeleteToken,
} = vi.hoisted(() => ({
  mockRunTransaction: vi.fn(),
  mockCollectionFn: vi.fn(),
  mockSendTopic: vi.fn(),
  mockMulticast: vi.fn(),
  mockTokens: vi.fn(),
  mockDeleteToken: vi.fn(),
}));

function queryChain(docs: Array<{ id: string }> = []) {
  const chain = {
    where: vi.fn(() => chain),
    limit: vi.fn(() => chain),
    get: vi.fn().mockResolvedValue({ docs, empty: docs.length === 0, size: docs.length }),
  };
  return chain;
}

function collectionChain(docData: Record<string, unknown> | null = null) {
  return {
    doc: vi.fn(() => ({
      get: vi.fn().mockResolvedValue({
        exists: docData !== null,
        data: () => docData,
      }),
      update: vi.fn().mockResolvedValue(undefined),
    })),
    where: vi.fn(() => queryChain()),
  };
}

vi.mock('@/lib/firebase-admin', () => ({
  db: {
    collection: (...args: unknown[]) => mockCollectionFn(...args),
    runTransaction: (fn: unknown) => mockRunTransaction(fn),
    batch: () => ({
      update: vi.fn(),
      commit: vi.fn().mockResolvedValue(undefined),
    }),
  },
  messaging: {
    send: (...args: unknown[]) => mockSendTopic(...args),
    sendEachForMulticast: mockMulticast,
  },
  FieldValue: {
    serverTimestamp: () => 'SERVER_TIMESTAMP',
  },
}));

vi.mock('../fcm-token-service', () => ({
  getValidTokensForBusAndShift: mockTokens,
  getValidTokensForRoute: mockTokens,
}));

vi.mock('@/domains/identity/repositories/fcm-token.repository.pg', () => ({
  deleteToken: mockDeleteToken,
  hashToken: (token: string) => `hash-of-${token}`,
}));

let mockSupabaseClient: Record<string, any>;

vi.mock('@/lib/supabase-server', () => ({
  getSupabaseServer: () => mockSupabaseClient,
}));

import { notifyRoute,verifyDriverRouteBinding } from '../fcm-notification-service';

describe('FCM Notification Service', () => {
  beforeEach(() => {
    mockRunTransaction.mockReset();
    mockCollectionFn.mockReset();
    mockSendTopic.mockReset();
    mockMulticast.mockReset();
    mockTokens.mockReset().mockResolvedValue([]);
    mockDeleteToken.mockReset().mockResolvedValue(false);

    mockSupabaseClient = {
      rpc: vi.fn().mockResolvedValue({ data: { success: true, acquired: true }, error: null }),
      from: vi.fn(() => {
        const chain = {
          select: vi.fn(() => chain),
          eq: vi.fn(() => chain),
          in: vi.fn(() => chain),
          limit: vi.fn(() => chain),
          maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
        };
        return chain;
      }),
    };

    mockRunTransaction.mockImplementation(async (fn: (tx: unknown) => Promise<void>) => fn({
      get: vi.fn().mockResolvedValue({
        exists: true,
        data: () => ({ activeTripLock: { tripId: 't1' } }),
      }),
      update: vi.fn(),
    }));
    mockCollectionFn.mockImplementation(() => collectionChain());
    mockSendTopic.mockResolvedValue('msg-id');
  });

  describe('notifyRoute', () => {
    it('sends trip notifications to the route topic', async () => {
      const result = await notifyRoute({ routeId: 'r1', tripId: 't1', routeName: 'Morning', busId: 'b1' });

      expect(result.success).toBe(true);
      expect(result.successCount).toBe(1);
      expect(result.totalTokens).toBe(0);
      expect(result.batchCount).toBe(1);
      expect(mockSendTopic).toHaveBeenCalledTimes(1);

      const message = mockSendTopic.mock.calls[0][0];
      expect(message.topic).toBe('route_r1');
      expect(message.notification.title).toContain('Bus Journey Started');
      expect(message.notification.body).toContain('Morning');
      expect(message.data.type).toBe('TRIP_STARTED');
      expect(message.data.tripId).toBe('t1');
    });

    it('prevents duplicate sends through the bus lock flag', async () => {
      mockSupabaseClient.rpc.mockResolvedValueOnce({ data: { success: true, acquired: false }, error: null });

      const result = await notifyRoute({ routeId: 'r1', tripId: 't2', routeName: 'Morning', busId: 'b1' });

      expect(result.skipped).toBe('duplicate');
      expect(result.success).toBe(false);
      expect(result.successCount).toBe(0);
      expect(mockSendTopic).not.toHaveBeenCalled();
    });

    it('reports an unavailable dispatch claim separately from a duplicate', async () => {
      mockSupabaseClient.rpc.mockResolvedValueOnce({ data: null, error: { code: '58000' } });
      const result = await notifyRoute({ routeId: 'r1', tripId: 't1', routeName: 'Morning', busId: 'b1' });
      expect(result).toMatchObject({ success: false, successCount: 0, error: 'FCM_LOCK_ERROR' });
      expect(result.skipped).toBeUndefined();
      expect(mockMulticast).not.toHaveBeenCalled();
      expect(mockSendTopic).not.toHaveBeenCalled();
    });

    it('counts provider acceptance and keeps the topic fallback off after a partial multicast', async () => {
      mockTokens.mockResolvedValue([{ token: 'first' }, { token: 'second' }]);
      mockMulticast.mockResolvedValue({ successCount: 1, failureCount: 1, responses: [{ success: true }, { success: false }] });
      const result = await notifyRoute({ routeId: 'r1', tripId: 't1', routeName: 'Morning', busId: 'b1' });
      expect(result).toMatchObject({ success: true, successCount: 1, failureCount: 1, totalTokens: 2, batchCount: 1 });
      expect(mockSendTopic).not.toHaveBeenCalled();
    });

    it('counts only confirmed removals for the rejected recipients', async () => {
      mockTokens.mockResolvedValue([
        { token: 'first', studentId: 'student-1' },
        { token: 'second', studentId: 'student-2' },
        { token: 'third', studentId: 'student-3' },
      ]);
      const rejected = { success: false, error: { code: 'messaging/registration-token-not-registered' } };
      mockMulticast.mockResolvedValue({
        successCount: 1, failureCount: 2, responses: [{ success: true }, rejected, rejected],
      });
      mockDeleteToken.mockResolvedValueOnce(true).mockRejectedValueOnce(new Error('Cleanup unavailable'));
      const result = await notifyRoute({ routeId: 'r1', tripId: 't1', routeName: 'Morning', busId: 'b1' });
      expect(result).toMatchObject({ successCount: 1, failureCount: 2, invalidTokensRemoved: 1 });
      expect(mockDeleteToken.mock.calls).toEqual([
        ['student-2', 'hash-of-second'],
        ['student-3', 'hash-of-third'],
      ]);
      const multicastPayload = mockMulticast.mock.calls[0][0];
      expect(multicastPayload.data.eventId).toBe('t1:TRIP_STARTED');
      expect(multicastPayload.data.routeName).toBe('Morning');
      expect(multicastPayload.android.notification.channelId).toBe('bus_alerts');
      expect(multicastPayload.android.notification.tag).toBe('trip_t1_TRIP_STARTED');
      expect(multicastPayload.apns.headers['apns-priority']).toBe('10');
      expect(mockSendTopic).not.toHaveBeenCalled();
    });

    it('never sends non-HTTPS http:// URLs in webpush.fcmOptions.link', async () => {
      const prevUrl = process.env.NEXT_PUBLIC_APP_URL;
      process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3000';
      try {
        mockTokens.mockResolvedValue([{ token: 'web-tok', studentId: 'student-1' }]);
        mockMulticast.mockResolvedValue({ successCount: 1, failureCount: 0, responses: [{ success: true }] });
        await notifyRoute({ routeId: 'route_6', tripId: 't-http', routeName: 'route_6', busId: 'bus_6' });
        const payload = mockMulticast.mock.calls[0][0];
        expect(payload.webpush.fcmOptions.link).toBe('/student/track-bus');
      } finally {
        if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
        else process.env.NEXT_PUBLIC_APP_URL = prevUrl;
      }
    });

    it('uses topic fallback and preserves direct failures when no direct message was accepted', async () => {
      mockTokens.mockResolvedValue([{ token: 'first' }]);
      mockMulticast.mockRejectedValue(new Error('Provider request failed'));
      const result = await notifyRoute({ routeId: 'r1', tripId: 't1', routeName: 'Morning', busId: 'b1' });
      expect(result).toMatchObject({ success: true, successCount: 1, failureCount: 1, totalTokens: 1, batchCount: 2 });
      expect(mockSendTopic).toHaveBeenCalledTimes(1);
    });

    it('prepares assigned recipients before the durable handoff and never broadens an uncertain send', async () => {
      const beginHandoff = vi.fn().mockResolvedValue(true);
      const getTokens = vi.fn().mockResolvedValue([{ token: 'assigned', studentId: 'student', platform: 'web' }]);
      mockMulticast.mockRejectedValue(new Error('Provider response unavailable'));
      const outcome = await notifyRoute({
        routeId: 'r1', tripId: 't1', routeName: 'Route', busId: 'b1',
        assignedDelivery: { getTokens, beginHandoff },
      });
      expect(getTokens.mock.invocationCallOrder[0]).toBeLessThan(beginHandoff.mock.invocationCallOrder[0]);
      expect(beginHandoff.mock.invocationCallOrder[0]).toBeLessThan(mockMulticast.mock.invocationCallOrder[0]);
      expect(outcome).toMatchObject({ success: false, successCount: 0, unconfirmedCount: 1, failureCount: 0 });
      expect(mockSendTopic).not.toHaveBeenCalled();
      expect(mockSupabaseClient.rpc).not.toHaveBeenCalled();
    });

    it('leaves a failed recipient read before the handoff boundary', async () => {
      const beginHandoff = vi.fn();
      await expect(notifyRoute({
        routeId: 'r1', tripId: 't1', routeName: 'Route', busId: 'b1',
        assignedDelivery: { getTokens: vi.fn().mockRejectedValue(new Error('Read unavailable')), beginHandoff },
      })).rejects.toThrow('Read unavailable');
      expect(beginHandoff).not.toHaveBeenCalled();
      expect(mockMulticast).not.toHaveBeenCalled();
    });

    it('supports trip-ended topic payloads', async () => {
      mockRunTransaction.mockImplementationOnce(async (fn: (tx: unknown) => Promise<void>) => fn({
        get: vi.fn().mockResolvedValue({
          exists: true,
          data: () => ({ activeTripLock: { tripId: 't3' } }),
        }),
        update: vi.fn(),
      }));

      const result = await notifyRoute({
        routeId: 'r1',
        tripId: 't3',
        routeName: 'Morning',
        busId: 'b1',
        eventType: 'TRIP_ENDED',
      });

      expect(result.success).toBe(true);
      const message = mockSendTopic.mock.calls[0][0];
      expect(message.notification.title).toContain('Trip Ended');
      expect(message.data.type).toBe('TRIP_ENDED');
    });

    it('skips idempotency check when requested', async () => {
      const result = await notifyRoute({
        routeId: 'r1',
        tripId: 't4',
        routeName: 'Morning',
        busId: 'b1',
        skipIdempotencyCheck: true,
      });

      expect(result.successCount).toBe(1);
      expect(mockRunTransaction).not.toHaveBeenCalled();
    });
  });

  describe('verifyDriverRouteBinding', () => {
    it('authorizes a driver assigned to the bus via active_trips', async () => {
      const mockMaybeSingle = vi.fn().mockResolvedValue({
        data: { bus_id: 'b1', driver_id: 'd1' },
        error: null,
      });
      mockSupabaseClient.from.mockImplementation((table: string) => {
        const chain = {
          select: vi.fn(() => chain),
          eq: vi.fn(() => chain),
          in: vi.fn(() => chain),
          limit: vi.fn(() => chain),
          maybeSingle: mockMaybeSingle,
        };
        return chain;
      });

      expect((await verifyDriverRouteBinding('d1', 'r1', 'b1')).authorized).toBe(true);
    });

    it('authorizes an active driver via driver_profiles', async () => {
      mockSupabaseClient.from.mockImplementation((table: string) => {
        const chain: Record<string, any> = {
          select: vi.fn(() => chain),
          eq: vi.fn(() => chain),
          or: vi.fn(() => chain),
          in: vi.fn(() => chain),
          limit: vi.fn(() => chain),
          maybeSingle: vi.fn(),
        };
        if (table === 'active_trips') {
          chain.maybeSingle.mockResolvedValue({ data: null, error: null });
        } else if (table === 'driver_profiles') {
          chain.maybeSingle.mockResolvedValue({ data: { id: 'd1', status: 'active' }, error: null });
        } else {
          chain.maybeSingle.mockResolvedValue({ data: null, error: null });
        }
        return chain;
      });

      expect((await verifyDriverRouteBinding('d1', 'r1', 'b1')).authorized).toBe(true);
    });

    it('rejects when the driver is missing', async () => {
      mockSupabaseClient.from.mockImplementation((table: string) => {
        const chain: Record<string, any> = {
          select: vi.fn(() => chain),
          eq: vi.fn(() => chain),
          in: vi.fn(() => chain),
          limit: vi.fn(() => chain),
          maybeSingle: vi.fn(),
        };
        chain.maybeSingle.mockResolvedValue({ data: null, error: null });
        return chain;
      });

      const result = await verifyDriverRouteBinding('missing', 'r1', 'b1');
      expect(result.authorized).toBe(false);
    });
  });
});
