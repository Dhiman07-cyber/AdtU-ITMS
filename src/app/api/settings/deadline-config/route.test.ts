import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { mockFrom, mockUpdateConfig, mockAuth } = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockUpdateConfig: vi.fn(),
  mockAuth: vi.fn(),
}));

vi.mock('@/lib/supabase-server', () => ({
  getSupabaseServer: () => ({ from: mockFrom }),
}));
vi.mock('@/lib/deadline-config-service', () => ({
  getDeadlineConfig: vi.fn(),
  updateDeadlineConfig: mockUpdateConfig,
}));
vi.mock('@/lib/security/api-auth', () => ({ verifyApiAuth: mockAuth }));
vi.mock('@/lib/security/rate-limiter', () => ({
  checkRateLimit: vi.fn().mockReturnValue({ allowed: true, resetIn: 0 }),
  createRateLimitId: vi.fn().mockReturnValue('admin:deadline-config'),
  RateLimits: { UPDATE: { maxRequests: 4, windowMs: 1000 } },
}));
vi.mock('@/domains/admin', () => ({ invalidateConfigCache: vi.fn() }));
vi.mock('@/domains/calendar', () => ({ invalidateActiveConfigCache: vi.fn() }));

import { POST } from './route';

describe('deadline config API writes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuth.mockResolvedValue({ authenticated: true, uid: 'admin-1' });
    mockFrom.mockImplementation((table: string) => {
      const result = { count: table === 'student_profiles' ? 1 : 0 };
      const builder: any = {
        select: vi.fn(() => builder),
        in: vi.fn(() => builder),
        eq: vi.fn(() => builder),
        limit: vi.fn(() => Promise.resolve(result)),
      };
      return builder;
    });
  });

  it('rejects a direct API update while a live student depends on the global policy', async () => {
    const request = new NextRequest('http://localhost/api/settings/deadline-config', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ config: { academicSessionStart: { month: 6, day: 1 } } }),
    });

    const response = await POST(request);
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('ACADEMIC_POLICY_REVISION_REQUIRED');
    expect(mockUpdateConfig).not.toHaveBeenCalled();
  });
});
