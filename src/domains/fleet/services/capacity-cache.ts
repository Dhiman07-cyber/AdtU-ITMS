import { getAllBuses } from '@/domains/fleet/services/fleet.service';
import { getAll as getAllRoutes } from '@/domains/route/services/route.service';

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

let cachedRoutes: CacheEntry<any[]> | null = null;
let cachedBuses: CacheEntry<any[]> | null = null;
const CACHE_TTL_MS = 30_000;

export function invalidateCapacityCache(): void {
  cachedRoutes = null;
  cachedBuses = null;
}

export const invalidateCapacityRouteCache = invalidateCapacityCache;

export async function getCachedRoutes(): Promise<any[]> {
  const now = Date.now();
  if (cachedRoutes && cachedRoutes.expiresAt > now) {
    return cachedRoutes.data;
  }
  const routes = await getAllRoutes();
  cachedRoutes = { data: routes, expiresAt: now + CACHE_TTL_MS };
  return routes;
}

export async function getCachedBuses(): Promise<any[]> {
  const now = Date.now();
  if (cachedBuses && cachedBuses.expiresAt > now) {
    return cachedBuses.data;
  }
  const buses = await getAllBuses();
  cachedBuses = { data: buses, expiresAt: now + CACHE_TTL_MS };
  return buses;
}
