import { NextRequest, NextResponse } from 'next/server';
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { verifyApiAuth } from '@/lib/security/api-auth';
import { getSupabaseServer } from '@/lib/supabase-server';
import { GET } from './route';

vi.mock('@/lib/security/api-auth', () => ({ verifyApiAuth: vi.fn() }));
const { fleetQuery } = vi.hoisted(() => ({ fleetQuery: vi.fn() }));
vi.mock('@/lib/supabase-server', () => ({
  getSupabaseServer: vi.fn(() => ({
    rpc: fleetQuery,
  })),
}));
vi.mock('@/lib/observability/infrastructure/node', () => ({
  nodeRuntimeCollector: { collect: vi.fn() },
}));
vi.mock('node:net', () => ({
  createConnection: () => {
    const socket = new EventEmitter();
    queueMicrotask(() => socket.emit('error', new Error('Redis unavailable in this test')));
    return socket;
  },
}));

describe('Prometheus metrics authorization', () => {
  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31_000);
    fleetQuery.mockReturnValue({
      abortSignal: () => ({ single: async () => ({ data: null, error: { code: 'offline' } }) }),
    });
    vi.stubEnv('METRICS_SECRET', 'fixture-scrape-token');
    vi.stubEnv('AM_WEBHOOK_SECRET', '');
    vi.mocked(verifyApiAuth).mockResolvedValue({
      authenticated: false,
      response: new NextResponse(null, { status: 401 }),
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  it('requires authentication even when an internal address is reported', async () => {
    const request = new NextRequest('http://localhost/api/metrics', { headers: { 'x-real-ip': '127.0.0.1' } });
    expect((await GET(request)).status).toBe(401);
    expect(verifyApiAuth).toHaveBeenCalledWith(request, ['admin']);
    expect(getSupabaseServer).not.toHaveBeenCalled();
  });

  it('returns metrics to an authenticated scraper', async () => {
    const request = new NextRequest('http://localhost/api/metrics', {
      headers: { Authorization: 'Bearer fixture-scrape-token' },
    });
    const response = await GET(request);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('process_cpu_seconds_total');
    expect(verifyApiAuth).not.toHaveBeenCalled();
  });

  it.each([
    { registered: 0, operational: 0, on_trip: 0 },
    { registered: 1, operational: 1, on_trip: 1 },
    { registered: 8, operational: 6, on_trip: 3 },
  ])('exposes and coalesces a fleet sample of $registered buses', async (sample) => {
    // Advance past the prior test's cached scrape.
    vi.mocked(Date.now).mockReturnValue(new Date('2027-02-01').getTime() + sample.registered * 31_000);
    fleetQuery.mockReturnValue({
      abortSignal: () => ({ single: async () => ({ data: sample, error: null }) }),
    });
    const request = new NextRequest('http://localhost/api/metrics', {
      headers: { Authorization: 'Bearer fixture-scrape-token' },
    });

    const responses = await Promise.all([GET(request), GET(request)]);
    for (const response of responses) {
      const body = await response.text();
      expect(body).toContain(`itms_buses_total ${sample.registered}\n`);
      expect(body).toContain(`itms_buses_operational ${sample.operational}\n`);
      expect(body).toContain(`itms_buses_on_trip ${sample.on_trip}\n`);
      expect(body).toContain('itms_fleet_sample_timestamp_seconds ');
    }
    expect(fleetQuery).toHaveBeenCalledExactlyOnceWith('fleet_utilization_counts');
  });

  it('omits fleet series when its refresh fails', async () => {
    vi.mocked(Date.now).mockReturnValue(new Date('2027-02-02').getTime());
    const response = await GET(new NextRequest('http://localhost/api/metrics', {
      headers: { Authorization: 'Bearer fixture-scrape-token' },
    }));
    expect(response.status).toBe(200);
    expect(await response.text()).not.toMatch(/itms_(buses_|fleet_sample_timestamp)/);
  });

  it('denies an invalid non-ASCII bearer token cleanly', async () => {
    vi.stubEnv('METRICS_SECRET', 'aa');
    const request = new NextRequest('http://localhost/api/metrics', { headers: { Authorization: 'Bearer éé' } });
    expect((await GET(request)).status).toBe(401);
  });
});
