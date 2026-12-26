import type { User } from 'firebase/auth';
import { authApiFetch } from '@/lib/secure-api-client';

interface DriverTrip {
  tripId: string;
  busId: string;
  shift: string;
}

export async function readDriverTrip(user: User, deviceId: string) {
  const response = await authApiFetch(user, '/api/driver/check-active-trip', {
    method: 'POST',
    retries: 0,
    headers: { 'x-device-id': deviceId },
  });
  if (!response.ok) throw new Error('Trip status temporarily unavailable.');
  const status = await response.json();
  if (status.hasActiveTrip === false) return null;
  if (status.hasActiveTrip === true && status.tripData?.tripId) {
    return status.tripData as DriverTrip & { matchesDevice: boolean };
  }
  throw new Error('Trip status temporarily unavailable.');
}

export async function requestDriverTripStart(
  user: User, busId: string, shift: string, deviceId: string,
): Promise<DriverTrip> {
  let failure: string | undefined;
  try {
    const response = await authApiFetch(user, '/api/driver/initiate-trip', {
      method: 'POST',
      retries: 0,
      body: JSON.stringify({ busId, shift, deviceId }),
    });
    const result = await response.json();
    if (response.ok && result.success === true && result.tripId && result.busId) return result;
    if (response.status < 500 && !response.ok) {
      failure = result.error || 'Could not start the trip.';
    }
  } catch {
    // A failed response can follow a committed start.
  }
  if (failure) throw new Error(failure);

  const active = await readDriverTrip(user, deviceId).catch(() => null);
  if (active?.matchesDevice && active.busId === busId &&
      active.shift?.toLowerCase() === shift.toLowerCase()) {
    return active;
  }
  throw new Error('Could not confirm the start. Reopen live tracking to check the current trip.');
}
