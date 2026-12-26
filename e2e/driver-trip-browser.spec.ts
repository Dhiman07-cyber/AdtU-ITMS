import { expect, test } from '@playwright/test';
import { formatIdForDisplay } from '../src/lib/utils';
import { APP_URL, apiCall, dbActiveTrips, loadPersonas, mintIdToken, signInBrowser, supabase } from './helpers';

test('driver reconciles committed starts and ends after the browser loses the response', async ({ page }) => {
  test.setTimeout(150_000);
  const personas = loadPersonas();
  const driver = personas?.drivers[0];
  const bus = personas?.buses.find(item => item.id === driver?.busId);
  if (!driver || !bus) throw new Error('An assigned synthetic driver and bus are required');
  expect(await dbActiveTrips([bus.id])).toHaveLength(0);

  let startRequests = 0;
  let endRequests = 0;
  let startedTrip: { tripId: string; busId: string; ownershipGeneration: number } | undefined;
  let deviceId: string | undefined;
  await page.route('**/api/driver/initiate-trip', async route => {
    startRequests++;
    deviceId = route.request().postDataJSON().deviceId;
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    startedTrip = await response.json();
    await route.abort('connectionreset');
  });
  await page.route('**/api/driver/end-journey-v2', async route => {
    endRequests++;
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    await route.abort('connectionreset');
  });

  try {
    await signInBrowser(page, driver.uid);
    await page.goto(`${APP_URL}/driver/trip/start`);
    const { data: inventory, error } = await supabase()
      .from('buses').select('bus_number').eq('id', bus.id).single();
    if (error) throw error;
    await page.getByRole('button').filter({ has: page.getByText(formatIdForDisplay(inventory.bus_number), { exact: true }) }).click();
    await page.getByRole('button', { name: /Morning Shift/ }).click();
    await page.getByRole('button', { name: 'Confirm & Start Trip' }).evaluate(button => {
      (button as HTMLButtonElement).click();
      (button as HTMLButtonElement).click();
    });

    await expect(page).toHaveURL(/\/driver\/live-tracking$/, { timeout: 45_000 });
    expect(startRequests).toBe(1);
    expect(startedTrip?.busId).toBe(bus.id);
    const trip = await supabase().from('active_trips').select('ownership_generation')
      .eq('trip_id', startedTrip!.tripId).single();
    expect(trip.error).toBeNull();
    expect(startedTrip?.ownershipGeneration).toBeGreaterThan(0);
    expect(startedTrip?.ownershipGeneration).toBe(trip.data?.ownership_generation);
    expect(await dbActiveTrips([bus.id])).toEqual([
      expect.objectContaining({ trip_id: startedTrip?.tripId, driver_id: driver.uid }),
    ]);
    const registration = await supabase().from('device_sessions').select('device_id')
      .eq('user_id', driver.uid).eq('feature', 'driver_location_share').single();
    expect(registration.error).toBeNull();
    expect(registration.data?.device_id).toBe(deviceId);

    await page.reload();
    await page.getByRole('button', { name: 'End Trip', exact: true }).click();
    await page.getByRole('button', { name: 'Yes, End Trip', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Start Trip', exact: true })).toBeVisible();
    expect(endRequests).toBe(1);
    expect(await dbActiveTrips([bus.id])).toHaveLength(0);
  } finally {
    if (startedTrip && deviceId && (await dbActiveTrips([bus.id])).some(t => t.trip_id === startedTrip?.tripId)) {
      const cleanup = await apiCall('POST', '/api/driver/end-journey-v2', await mintIdToken(driver.uid), {
        busId: bus.id, tripId: startedTrip.tripId, deviceId,
      });
      expect(cleanup.status).toBe(200);
    }
  }
});
