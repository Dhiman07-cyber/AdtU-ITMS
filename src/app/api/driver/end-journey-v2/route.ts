import * as tripService from '@/domains/trip';
import { withSecurity } from '@/lib/security/api-security';
import { RateLimits } from '@/lib/security/rate-limiter';
import { EndTripSchema } from '@/lib/security/validation-schemas';
import { NextResponse } from 'next/server';
import type { z } from 'zod';

export const POST = withSecurity(
  async (request, { auth, body }) => {
    const startTime = Date.now();
    const { busId, tripId } = body as z.infer<typeof EndTripSchema>;
    const driverUid = auth.uid;

    const deviceId = body.deviceId || request.headers.get('x-device-id');
    if (!deviceId) return NextResponse.json({ error: 'A registered device is required' }, { status: 409 });
    const result = await tripService.endTrip({ driverId: driverUid, busId, tripId, deviceId });

    if (!result.success) {
      const status = result.status ?? 503;
      const error = status === 503 ? 'Trip termination is temporarily unavailable. Please retry.' : result.reason;
      return NextResponse.json({ error }, { status });
    }

    return NextResponse.json({
      success: true,
      message: 'Journey ended successfully',
      tripId: result.tripId,
      busId,
      cleanupStats: { activeTrips: result.tripId ? 1 : 0, totalTime: Date.now() - startTime },
      timestamp: new Date().toISOString(),
    });
  },
  {
    requiredRoles: ['driver'],
    schema: EndTripSchema,
    rateLimit: RateLimits.CREATE,
    allowBodyToken: true,
  }
);
