import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockInsert = vi.hoisted(() => vi.fn());
const mockFrom = vi.hoisted(() => vi.fn());
const mockPutPickupPoint = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const mockVerifyIdToken = vi.hoisted(() => vi.fn().mockResolvedValue({ uid: 'student_alpha_1', email: 'student@adtu.ac.in' }));

vi.mock('@/lib/supabase-server', () => ({
  getSupabaseServer: vi.fn(() => ({ from: mockFrom })),
}));

vi.mock('@/lib/firebase-admin', () => ({
  adminAuth: { verifyIdToken: mockVerifyIdToken },
}));

vi.mock('@/domains/student', () => ({
  getByUid: vi.fn(() =>
    Promise.resolve({
      fullName: 'Alpha Test Student',
      busId: 'bus_1',
      routeId: 'route_4',
      shift: 'Morning',
      stopName: 'Six Mile',
    })
  ),
}));

vi.mock('@/lib/entitlement/transport-entitlement', () => ({
  getTransportEntitlement: vi.fn(() => ({ entitled: true })),
}));

vi.mock('@/domains/realtime/event-emitter', () => ({
  emitEvent: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/lib/security/rate-limiter', () => ({
  RateLimits: { WAITING_FLAG: { windowMs: 1000, max: 100 }, READ: {} },
  applyRateLimit: vi.fn().mockResolvedValue({ allowed: true, headers: { 'X-RateLimit-Remaining': '99' } }),
  createRateLimitId: vi.fn(() => 'test'),
}));

vi.mock('@/lib/security/role-cache', () => ({
  resolveUserRole: vi.fn().mockResolvedValue({ role: 'student', name: 'Student' }),
}));

vi.mock('@/domains/gps/services/pickup-runtime', () => ({
  PICKUP_TTL_SECONDS: 900,
  putPickupPoint: mockPutPickupPoint,
  getPickupPoint: vi.fn().mockResolvedValue(null),
  deletePickupPoint: vi.fn().mockResolvedValue(undefined),
}));

import { POST } from '../route';
import { getByUid } from '@/domains/student';
import { getTransportEntitlement } from '@/lib/entitlement/transport-entitlement';

function makeChain(data: any) {
  const chain: any = {};
  chain.select = vi.fn(() => chain);
  chain.eq = vi.fn(() => chain);
  chain.in = vi.fn(() => chain);
  chain.gt = vi.fn(() => chain);
  chain.limit = vi.fn(() => chain);
  chain.maybeSingle = vi.fn().mockResolvedValue({ data, error: null });
  chain.single = mockInsert;
  mockInsert.mockResolvedValue({
    data: { id: 'flag_alpha_id', student_uid: 'student_alpha_1', bus_id: 'bus_1', status: 'raised' },
    error: null,
  });
  chain.insert = vi.fn(() => chain);
  chain.update = vi.fn(() => chain);
  return chain;
}

function makeRequest(bodyOverrides: Record<string, unknown> = {}) {
  return new Request('http://localhost/api/student/waiting-flag', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer test-token' },
    body: JSON.stringify({
      busId: 'bus_1',
      routeId: 'route_4',
      lat: 26.1433,
      lng: 91.855,
      accuracy: 10,
      ...bodyOverrides,
    }),
  });
}

describe('Alpha V1 Waiting Flag Validation (No Static Route Geometry)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getByUid).mockResolvedValue({
      fullName: 'Alpha Test Student',
      busId: 'bus_1',
      routeId: 'route_4',
      shift: 'Morning',
      stopName: 'Six Mile',
    } as any);
    vi.mocked(getTransportEntitlement).mockReturnValue({ entitled: true } as any);
    mockFrom.mockImplementation((table: string) => {
      if (table === 'active_trips') {
        return makeChain({ trip_id: 'trip_active_123', bus_id: 'bus_1', route_id: 'route_4', shift: 'Morning' });
      }
      if (table === 'waiting_flags') {
        return makeChain(null);
      }
      return makeChain(null);
    });
  });

  it('accepts a valid student submitting far off the old static route corridor (no bus GPS required)', async () => {
    const res = await POST(makeRequest({ lat: 26.19, lng: 91.92, accuracy: 12 }));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.flagId).toBe('flag_alpha_id');
    expect(mockPutPickupPoint).toHaveBeenCalledWith(expect.objectContaining({
      busId: 'bus_1',
      tripId: 'trip_active_123',
      lat: 26.19,
      lng: 91.92,
      approximate: false,
    }));
  });

  it('ignores stale/drifted client timestamps and uses server receipt time', async () => {
    const res = await POST(makeRequest({ timestamp: Date.now() - 3600_000 }));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
  });

  it('accepts poor-accuracy GPS and marks location as approximate', async () => {
    const res = await POST(makeRequest({ accuracy: 450 }));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.flag.approximate).toBe(true);
    expect(mockPutPickupPoint).toHaveBeenCalledWith(expect.objectContaining({ approximate: true, accuracy: 450 }));
  });

  it('accepts a request when GPS coordinates are unavailable (noLocation=true)', async () => {
    const req = new Request('http://localhost/api/student/waiting-flag', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer test-token' },
      body: JSON.stringify({ busId: 'bus_1', routeId: 'route_4' }),
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.flag.lat).toBeNull();
    expect(json.flag.lng).toBeNull();
    expect(json.flag.locationAvailable).toBe(false);
    expect(mockPutPickupPoint).toHaveBeenCalledWith(expect.objectContaining({
      lat: null,
      lng: null,
      noLocation: true,
    }));
  });

  it('rejects partial coordinates (lat without lng) with 400 INVALID_COORDINATES', async () => {
    const res = await POST(makeRequest({ lat: 26.15, lng: undefined }));
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.code).toBe('INVALID_COORDINATES');
  });

  it('rejects coordinates outside the operating region with 400 OUT_OF_OPERATING_REGION', async () => {
    const res = await POST(makeRequest({ lat: 19.076, lng: 72.8777 }));
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.code).toBe('OUT_OF_OPERATING_REGION');
  });

  it('still rejects students without active transport entitlement (403)', async () => {
    vi.mocked(getTransportEntitlement).mockReturnValueOnce({ entitled: false } as any);
    const res = await POST(makeRequest());
    expect(res.status).toBe(403);
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it('still rejects cross-shift waiting flag requests (403 SHIFT_MISMATCH)', async () => {
    mockFrom.mockImplementation((table: string) => {
      if (table === 'active_trips') {
        return makeChain({ trip_id: 'trip_eve', bus_id: 'bus_1', route_id: 'route_4', shift: 'evening' });
      }
      return makeChain(null);
    });
    const res = await POST(makeRequest());
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe('SHIFT_MISMATCH');
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it('still enforces the 30-second cooldown with HTTP 429 FLAG_COOLDOWN_ACTIVE (PT429)', async () => {
    mockInsert.mockResolvedValueOnce({ data: null, error: { code: 'PT429' } });
    const res = await POST(makeRequest());
    expect(res.status).toBe(429);
    const json = await res.json();
    expect(json.code).toBe('FLAG_COOLDOWN_ACTIVE');
  });

  it('still matches canonical bus IDs ("01" vs "bus_01")', async () => {
    vi.mocked(getByUid).mockResolvedValueOnce({
      fullName: 'Canonical Bus Student',
      busId: '01',
      routeId: 'route_4',
      shift: 'morning',
    } as any);
    mockFrom.mockImplementation((table: string) => {
      if (table === 'active_trips') {
        return makeChain({ trip_id: 'trip_active_123', bus_id: 'bus_01', route_id: 'route_4', shift: 'morning' });
      }
      return makeChain(null);
    });
    const res = await POST(makeRequest({ busId: 'bus_01' }));
    expect(res.status).toBe(200);
    expect((await res.json()).success).toBe(true);
  });
});
