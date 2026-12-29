import { createAuditEvent } from '@/domains/audit';
import { getAllBuses, updateBus } from '@/domains/fleet';
import { getBusOccupancyStats } from '@/domains/identity';
import { withSecurity } from '@/lib/security/api-security';
import { RateLimits } from '@/lib/security/rate-limiter';
import { EmptySchema } from '@/lib/security/validation-schemas';
import { NextResponse } from 'next/server';

export const POST = withSecurity(
  async (_request, { auth }) => {
    const buses = await getAllBuses();
    const { occupancy } = await getBusOccupancyStats();

    let totalSeatOccupyingStudents = 0;
    const updates: any[] = [];
    const failedBuses: string[] = [];
    const pendingUpdates: {
      busId: string;
      busNumber: string;
      oldCounts: any;
      newCounts: any;
      promise: Promise<boolean>;
    }[] = [];

    for (const bus of buses) {
      const busId = bus.busId || bus.id || '';
      const counts = occupancy[busId] || { total: 0, morning: 0, evening: 0 };
      totalSeatOccupyingStudents += counts.total;

      const oldCounts = {
        currentMembers: bus.currentMembers || 0,
        morningCount: bus.morningLoad || 0,
        eveningCount: bus.eveningLoad || 0,
      };

      const newCounts = {
        currentMembers: counts.total,
        morningCount: counts.morning,
        eveningCount: counts.evening,
      };

      // M7 FIX: Compare real DB columns only (buses table has no stop_counts column)
      if (
        oldCounts.currentMembers !== newCounts.currentMembers ||
        oldCounts.morningCount !== newCounts.morningCount ||
        oldCounts.eveningCount !== newCounts.eveningCount
      ) {
        pendingUpdates.push({
          busId,
          busNumber: bus.busNumber || busId,
          oldCounts,
          newCounts,
          promise: updateBus(busId, {
            currentMembers: newCounts.currentMembers,
            morningLoad: newCounts.morningCount,
            eveningLoad: newCounts.eveningCount,
          } as any),
        });
      }
    }

    const settled = await Promise.allSettled(pendingUpdates.map((p) => p.promise));
    settled.forEach((res, i) => {
      const p = pendingUpdates[i];
      if (res.status === 'fulfilled' && res.value === true) {
        updates.push({
          busId: p.busId,
          busNumber: p.busNumber,
          old: p.oldCounts,
          new: p.newCounts,
        });
      } else {
        failedBuses.push(p.busId);
        console.error(`Failed to update bus ${p.busId}:`, res.status === 'rejected' ? res.reason : 'updateBus returned false');
      }
    });

    if (updates.length > 0) {
      const { invalidateBusCache } = await import('@/domains/fleet');
      const { invalidateCapacityCache } = await import('@/domains/fleet/services/capacity-cache');
      invalidateBusCache();
      invalidateCapacityCache();

      void createAuditEvent({
        action: 'bus_counts_synchronized',
        category: 'system',
        severity: 'medium',
        summary: `Synchronized seat counts for ${updates.length} bus(es)`,
        actor_id: auth.uid,
        actor_name: auth.name || auth.email || 'Admin',
        actor_role: 'admin',
        target_type: 'fleet',
        target_id: 'fleet:sync-bus-counts',
        target_name: 'Fleet Occupancy Sync',
        metadata: { updatedCount: updates.length, failedBuses },
      });
    }

    return NextResponse.json({
      success: failedBuses.length === 0,
      message: `Synchronized ${updates.length} bus(es) with student data`,
      totalBuses: buses.length,
      totalStudents: totalSeatOccupyingStudents,
      updatedBuses: updates,
      failedBuses,
    }, { status: failedBuses.length > 0 ? 207 : 200 });
  },
  {
    requiredRoles: ['admin'],
    schema: EmptySchema,
    rateLimit: RateLimits.CREATE,
    allowBodyToken: true,
  }
);
