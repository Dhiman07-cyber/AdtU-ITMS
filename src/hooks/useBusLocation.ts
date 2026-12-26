import type { WebSocketClient } from '@/domains/realtime/ws-client';
import { decideLocationPacket } from '@/domains/realtime/location-packet-guard';
import { isValidLatLng } from '@/lib/maps/location-display-guards';
import { isMatchingBusId } from '@/lib/utils';
import { useEffect, useState } from 'react';

interface BusLocation {
  busId: string;
  driverUid: string;
  lat: number;
  lng: number;
  speed: number;
  heading: number;
  accuracy?: number;
  timestamp: string;
  tripId: string;
  ownershipGeneration: number;
}

export function useBusLocation(busId: string, client: WebSocketClient | null) {
  const [currentLocation, setCurrentLocation] = useState<BusLocation | null>(null);
  useEffect(() => {
    setCurrentLocation(null);
    if (!busId || !client) return;
    client.setPresence({ busId });
    return client.subscribe(`bus_location_${busId}`, (payload: any) => {
      const data = payload?.payload || payload;
      const lat = Number(data?.lat);
      const lng = Number(data?.lng);
      if (!isValidLatLng(lat, lng) || !isMatchingBusId(data.busId, busId) ||
          typeof data.tripId !== 'string' || !Number.isSafeInteger(data.ownershipGeneration)) return;

      setCurrentLocation(previous => {
        const decision = decideLocationPacket(data, {
          isTripActive: Boolean(previous),
          activeTripId: previous?.tripId ?? null,
          endedTripId: null,
          lastTimestampMs: previous ? Date.parse(previous.timestamp) : 0,
          ownershipGeneration: previous?.ownershipGeneration,
        });
        if (!decision.apply) return previous;

        return {
          busId: data.busId, driverUid: data.driverUid || '', tripId: data.tripId,
          ownershipGeneration: data.ownershipGeneration,
          lat, lng, speed: Number(data.speed || 0), heading: Number(data.heading || 0),
          accuracy: data.accuracy, timestamp: new Date(decision.incomingTsMs).toISOString(),
        };
      });
    });
  }, [busId, client]);

  return currentLocation;
}
