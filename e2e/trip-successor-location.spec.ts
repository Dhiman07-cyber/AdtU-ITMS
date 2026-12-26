import { expect, test, type WebSocketRoute } from '@playwright/test';
import { APP_URL, DriverAgent, loadPersonas, mintCustomToken, mintIdToken, WS_BASE } from './helpers';

test('a delayed location cannot restore the outgoing marker after a successor starts', async ({ page }) => {
  test.setTimeout(150_000);
  const personas = loadPersonas();
  const persona = personas?.drivers[0];
  const student = personas?.students.find(item => item.busId === persona?.busId);
  if (!persona?.busId || !persona.routeId || !student) throw new Error('A driver and assigned student fixture are required');

  const driver = new DriverAgent({
    label: persona.label, uid: persona.uid, busId: persona.busId, routeId: persona.routeId,
    idToken: await mintIdToken(persona.uid), autoAckFlags: false,
  });
  let current = driver;
  let outgoing: string | null = null;
  let delayed: { browser: WebSocketRoute; frame: string | Buffer } | undefined;
  let holdOutgoing = false;

  await page.routeWebSocket(url => url.origin === new URL(WS_BASE).origin && url.pathname === '/ws', browser => {
    const relay = browser.connectToServer();
    relay.onMessage(frame => {
      const message = JSON.parse(frame.toString());
      if (holdOutgoing && message.event === 'bus_location_update' && message.payload?.tripId === outgoing) {
        delayed ??= { browser, frame };
        return;
      }
      browser.send(frame);
    });
  });

  const displayedTrip = () => page.evaluate(() => (window as any).__itmsLastBusLocation?.tripId);
  const sendFix = async () => expect((await current.tick(Date.now()))?.httpStatus).toBe(200);
  try {
    await driver.startTrip();
    outgoing = driver.tripId;
    const token = await mintCustomToken(student.uid);
    await page.goto(`${APP_URL}/e2e-signin#token=${encodeURIComponent(token)}`);
    await expect(page.getByTestId('e2e-signin-status')).toHaveText(/^signed-in:/, { timeout: 30_000 });
    await page.goto(`${APP_URL}/student/track-bus`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('.maplibregl-map')).toBeVisible({ timeout: 45_000 });
    await sendFix();
    await expect.poll(displayedTrip, { timeout: 20_000 }).toBe(outgoing);

    holdOutgoing = true;
    await sendFix();
    await expect.poll(() => Boolean(delayed)).toBe(true);
    expect((await driver.endTrip()).status).toBe(200);

    current = new DriverAgent({
      label: persona.label, uid: persona.uid, busId: persona.busId, routeId: persona.routeId,
      idToken: driver.idToken, autoAckFlags: false,
    });
    const successorSnapshot = page.waitForResponse(async response => {
      if (!response.ok() || new URL(response.url()).pathname !== '/api/student/trip-status') return false;
      const { tripData } = await response.json();
      return Boolean(tripData?.tripId && tripData.tripId !== outgoing && tripData.current_location === null);
    }, { timeout: 45_000 });
    await current.startTrip();
    expect(current.tripId).not.toBe(outgoing);
    expect((await (await successorSnapshot).json()).tripData.tripId).toBe(current.tripId);
    await expect.poll(displayedTrip, { timeout: 20_000 }).toBeUndefined();
    await expect(page.getByRole('button', { name: 'Raise Waiting Flag', exact: true })).toBeVisible();
    const appliedBeforeFirstFix = await page.evaluate(() => (window as any).__itmsBusLocationHistory.length as number);
    delayed!.browser.send(delayed!.frame);
    await page.evaluate(() => new Promise(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(undefined)))));
    expect(await displayedTrip()).toBeUndefined();
    expect(await page.evaluate(() => (window as any).__itmsBusLocationHistory.length as number))
      .toBe(appliedBeforeFirstFix);

    await sendFix();
    await expect.poll(displayedTrip, { timeout: 20_000 }).toBe(current.tripId);
    delayed!.browser.send(delayed!.frame);

    // Give React and MapLibre a paint before verifying that the old frame
    // never entered the applied location history.
    await page.evaluate(() => new Promise(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(undefined)))));
    expect(await displayedTrip()).toBe(current.tripId);
    const appliedTripIds = await page.evaluate(() =>
      (window as any).__itmsBusLocationHistory.map((fix: { tripId: string }) => fix.tripId) as string[]);
    const firstSuccessor = appliedTripIds.indexOf(current.tripId!);
    expect(firstSuccessor).toBeGreaterThanOrEqual(0);
    expect(appliedTripIds.slice(firstSuccessor)).not.toContain(outgoing);
  } finally {
    if (current.tripId && current.running) await current.endTrip();
  }
});
