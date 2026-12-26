import { writeEphemeralPickupData } from './pickup-runtime';
import type { LocationUpdateNormalized } from './types';

export const ROUTE_TRACE_SECONDS = 72 * 60 * 60;
export const ROUTE_TRACE_SAMPLE_SECONDS = 15;
export const ROUTE_TRACE_MAX_TRIPS = 128;
export const ROUTE_TRACE_MAX_SAMPLES = 1200;
export const ROUTE_TRACE_INDEX = 'route-trace:trips';
const tripKey = (tripId: string) => `route-trace:trip:${tripId}`;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const APPEND_TRACE = `
local serverTime = tonumber(redis.call('TIME')[1])
local ttl = tonumber(ARGV[1])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', serverTime - ttl)
local exists = redis.call('EXISTS', KEYS[2])
if exists == 0 and redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[2]) then return 0 end
if redis.call('HLEN', KEYS[2]) >= tonumber(ARGV[3]) then return 0 end
local written = redis.call('HSETNX', KEYS[2], ARGV[4], ARGV[5])
if written == 1 and exists == 0 then
  redis.call('EXPIRE', KEYS[2], ttl)
  redis.call('ZADD', KEYS[1], serverTime, KEYS[2])
  redis.call('EXPIRE', KEYS[1], ttl)
end
return written
`;

type TraceFix = Pick<LocationUpdateNormalized, 'tripId' | 'busId' | 'routeId' | 'shift' | 'lat' | 'lng' | 'accuracy' | 'timestamp'>;

export async function captureConfiguredRouteFix(fix: TraceFix): Promise<boolean> {
  const routeIds = process.env.ITMS_TRACE_ROUTE_IDS?.split(',').map(id => id.trim());
  const capturedMs = fix.timestamp.getTime();
  if (!routeIds?.includes(fix.routeId) || !UUID.test(fix.tripId) || !fix.busId ||
      (fix.shift !== 'morning' && fix.shift !== 'evening') ||
      !Number.isFinite(fix.lat) || !Number.isFinite(fix.lng) ||
      !Number.isFinite(capturedMs) || fix.accuracy == null || !Number.isFinite(fix.accuracy) ||
      fix.accuracy <= 0 || fix.accuracy > 40) return false;

  const sample = {
    busId: fix.busId, routeId: fix.routeId, reportedShift: fix.shift, lat: fix.lat, lng: fix.lng,
    capturedAt: fix.timestamp.toISOString(), accuracy: fix.accuracy,
  };
  const slot = Math.floor(capturedMs / (ROUTE_TRACE_SAMPLE_SECONDS * 1000));
  const result = await writeEphemeralPickupData([
    'EVAL', APPEND_TRACE, '2', ROUTE_TRACE_INDEX, tripKey(fix.tripId), String(ROUTE_TRACE_SECONDS),
    String(ROUTE_TRACE_MAX_TRIPS), String(ROUTE_TRACE_MAX_SAMPLES), String(slot), JSON.stringify(sample),
  ]);
  return result === 1;
}
