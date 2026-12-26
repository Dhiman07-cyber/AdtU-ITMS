import { getSupabaseServer } from '@/lib/supabase-server';
import { getBusIdVariations } from '@/lib/utils';
import type { LastLocation, LocationUpdateNormalized } from './types';

interface CurrentTripLocation {
  trip_id: string;
  bus_id: string;
  driver_id: string;
  shift?: string | null;
  ownership_generation: number;
  fix_time: string;
  location: LastLocation;
}

export async function readCurrentTripLocation(busId: string, tripId?: string): Promise<CurrentTripLocation | null> {
  const query = getSupabaseServer().from('current_trip_live_locations')
    .select('trip_id, bus_id, driver_id, shift, ownership_generation, fix_time, location');
  const { data, error } = await (tripId
    ? query.eq('bus_id', busId).eq('trip_id', tripId)
    : query.in('bus_id', getBusIdVariations(busId))).maybeSingle();
  if (error) throw new Error('Current trip location is unavailable');
  return data?.location ? data as CurrentTripLocation : null;
}

export function toTripLocationEvent(current: CurrentTripLocation) {
  return {
    ...current.location,
    busId: current.bus_id,
    tripId: current.trip_id,
    driverUid: current.driver_id,
    ...(current.shift ? { shift: current.shift } : {}),
    ownershipGeneration: current.ownership_generation,
  };
}

export async function acceptTripLocation(location: LocationUpdateNormalized, deviceId: string | null) {
  const timestamp = location.timestamp.toISOString();
  const { data, error } = await getSupabaseServer().rpc('accept_trip_live_location', {
    p_trip_id: location.tripId,
    p_bus_id: location.busId,
    p_driver_uid: location.driverId,
    p_device_id: deviceId,
    p_ownership_generation: location.ownershipGeneration,
    p_fix_time: timestamp,
    p_location: {
      tripId: location.tripId,
      lat: location.lat,
      lng: location.lng,
      speed: location.speed,
      heading: location.heading,
      accuracy: location.accuracy,
      timestamp,
    },
  });
  return error || typeof data !== 'string' ? 'authority_unavailable' : data;
}
