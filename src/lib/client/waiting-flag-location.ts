export interface WaitingFlagLocation {
  lat: number;
  lng: number;
  accuracy: number;
  timestamp: number;
}

export function getWaitingFlagLocation(): Promise<WaitingFlagLocation> {
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    return Promise.reject(new Error('Location is unavailable on this device. Enable location services and retry.'));
  }

  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(
      ({ coords, timestamp }) => {
        if (!Number.isFinite(coords.latitude) || !Number.isFinite(coords.longitude) || !Number.isFinite(coords.accuracy)) {
          reject(new Error('Your device did not provide a valid GPS fix. Retry after location services are ready.'));
          return;
        }
        if (Math.abs(Date.now() - timestamp) > 60_000) {
          reject(new Error('Your GPS fix is stale. Retry to obtain a fresh location.'));
          return;
        }
        resolve({ lat: coords.latitude, lng: coords.longitude, accuracy: coords.accuracy, timestamp });
      },
      (error) => {
        const message = error.code === error.PERMISSION_DENIED
          ? 'Location permission was denied. Enable location access to request pickup.'
          : error.code === error.POSITION_UNAVAILABLE
            ? 'Your location is unavailable. Check GPS settings and retry.'
            : 'Location lookup timed out. Retry when GPS is available.';
        reject(new Error(message));
      },
      { enableHighAccuracy: true, maximumAge: 20_000, timeout: 12_000 },
    );
  });
}
