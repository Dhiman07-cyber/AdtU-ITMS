import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { firebaseAdmin } from '../scripts/staging/lib';
import { formatIdForDisplay } from '../src/lib/utils';
import { getPickupPoint } from '../src/domains/gps/services/pickup-runtime';
import { APP_URL, apiCall, dbActiveTrips, loadPersonas, mintIdToken, readApplied, signInBrowser, supabase } from './helpers';

test('driver, students, moderator and administrator reconcile a browser-operated pickup trip', async ({ browser }) => {
  test.setTimeout(240_000);
  if (!process.env.FIREBASE_AUTH_EMULATOR_HOST || new URL(APP_URL).hostname !== '127.0.0.1' ||
      new URL(process.env.PICKUP_REDIS_URL ?? 'redis://invalid').hostname !== '127.0.0.1') {
    throw new Error('Use the disposable application, Auth Emulator and private Redis fixture.');
  }
  const personas = loadPersonas();
  const driver = personas?.drivers[0];
  const otherDriver = personas?.drivers.find(item => item.busId !== driver?.busId);
  const student = personas?.students.find(item => item.busId === driver?.busId);
  const otherStudent = personas?.students.find(item => item.busId === otherDriver?.busId);
  if (!driver?.busId || !otherDriver?.busId || !student || !otherStudent) throw new Error('Two assigned buses and four rider/driver identities are required');

  const db = supabase();
  const busId = driver.busId;
  const driverToken = await mintIdToken(driver.uid);
  const staff: { uid: string; role: 'admin' | 'moderator' }[] = [];
  const geo = { latitude: 26.1486, longitude: 91.7358, accuracy: 12 };
  const driverContext = await browser.newContext({ permissions: ['geolocation'], geolocation: geo });
  const studentContext = await browser.newContext({ permissions: ['geolocation'], geolocation: { ...geo, latitude: geo.latitude + 0.001 } });
  const driverPage = await driverContext.newPage();
  const studentPage = await studentContext.newPage();
  const otherStudentPage = await browser.newPage();
  const moderatorPage = await browser.newPage();
  const adminPage = await browser.newPage();
  let started: { tripId: string; ownershipGeneration: number } | undefined;
  let deviceId: string | undefined;
  let blockCreated = false;
  let allowGps = false;

  async function createStaff(role: 'admin' | 'moderator') {
    const email = `acceptance-${role}-${randomUUID()}@fixture.invalid`;
    const { uid } = await firebaseAdmin().createUser({ email, emailVerified: true });
    staff.push({ uid, role });
    await db.from('users').insert({ uid, email, name: `Fixture ${role}`, role }).throwOnError();
    await db.from(`${role}_profiles`).insert({ uid, email, full_name: `Fixture ${role}`, role,
      ...(role === 'moderator' ? { status: 'active', permissions: { routes: { canView: true }, buses: { canView: true } } } : {}),
    }).throwOnError();
    return uid;
  }

  const dispatchPanel = async (page: typeof adminPage) => {
    await page.getByRole('button', { name: /Dispatch Review & Pickup Blocks/ }).click();
  };

  await driverPage.route('**/api/location/update', async route => {
    if (allowGps) await route.continue();
    else await route.fulfill({ status: 503, json: { error: 'Disposable GPS interruption' } });
  });
  driverPage.on('request', request => {
    if (new URL(request.url()).pathname === '/api/driver/initiate-trip') deviceId = request.postDataJSON().deviceId;
  });

  try {
    expect(await dbActiveTrips([busId, otherDriver.busId])).toHaveLength(0);
    const [admin, moderator] = await Promise.all([createStaff('admin'), createStaff('moderator')]);
    const { data: inventory } = await db.from('buses').select('bus_number, route_id').eq('id', busId).single().throwOnError();
    expect(inventory?.route_id).toBe(driver.routeId);
    const busLabel = formatIdForDisplay(inventory!.bus_number);
    await Promise.all([
      signInBrowser(adminPage, admin), signInBrowser(moderatorPage, moderator), signInBrowser(driverPage, driver.uid),
      signInBrowser(studentPage, student.uid), signInBrowser(otherStudentPage, otherStudent.uid),
    ]);
    await adminPage.goto(`${APP_URL}/admin/buses/view/${busId}`);
    await expect(adminPage.getByText(busLabel, { exact: false }).first()).toBeVisible({ timeout: 35_000 });
    await driverPage.goto(`${APP_URL}/driver/trip/start`);
    await driverPage.getByRole('button').filter({ has: driverPage.getByText(busLabel, { exact: true }) }).click();
    await driverPage.getByRole('button', { name: /Morning Shift/ }).click();
    const start = driverPage.waitForResponse(r => new URL(r.url()).pathname === '/api/driver/initiate-trip');
    await driverPage.getByRole('button', { name: 'Confirm & Start Trip' }).click();
    const startResponse = await start;
    expect(startResponse.ok()).toBe(true);
    started = await startResponse.json();
    const tripId = started!.tripId;
    const trip = await db.from('active_trips').select('device_id, bus_id, driver_id, ownership_generation')
      .eq('trip_id', tripId).single().throwOnError();
    expect(trip.data).toMatchObject({ device_id: deviceId, bus_id: busId, driver_id: driver.uid,
      ownership_generation: started!.ownershipGeneration });

    await expect(driverPage.getByRole('status').filter({ hasText: /accepted GPS fix|GPS connection interrupted/ }))
      .toBeVisible({ timeout: 35_000 });
    await driverPage.bringToFront();
    await driverContext.setGeolocation({ ...geo, latitude: geo.latitude + 0.00005 });
    await expect(driverPage.getByText('GPS connection interrupted', { exact: true })).toBeVisible({ timeout: 35_000 });
    expect(await db.from('trip_live_locations').select('trip_id').eq('trip_id', tripId).maybeSingle().throwOnError()).toMatchObject({ data: null });
    await Promise.all([
      studentPage.goto(`${APP_URL}/student/track-bus`),
      otherStudentPage.goto(`${APP_URL}/student/track-bus`),
    ]);
    await driverPage.bringToFront();
    const accepted = driverPage.waitForResponse(r => new URL(r.url()).pathname === '/api/location/update' && r.ok());
    allowGps = true;
    await driverContext.setGeolocation({ ...geo, latitude: geo.latitude + 0.0001 });
    expect((await accepted).ok()).toBe(true);
    await expect(driverPage.getByText('Live GPS Broadcast', { exact: true })).toBeVisible();
    await expect.poll(async () => (await readApplied(studentPage))?.driverUid, { timeout: 35_000 }).toBe(driver.uid);
    await expect(otherStudentPage.getByText('No Active Trip', { exact: true })).toBeVisible({ timeout: 35_000 });
    expect(await readApplied(otherStudentPage)).toBeNull();
    const currentFix = await db.from('trip_live_locations').select('trip_id').eq('trip_id', tripId).single().throwOnError();
    expect(currentFix.data?.trip_id).toBe(tripId);

    await driverContext.setOffline(true);
    await expect(driverPage.getByRole('status').filter({ hasText: 'GPS connection interrupted' })).toBeVisible();
    await driverContext.setOffline(false);
    await driverPage.bringToFront();
    await driverContext.setGeolocation({ ...geo, latitude: geo.latitude + 0.00015 });
    await expect(driverPage.getByRole('status').filter({ hasText: 'Live GPS Broadcast' })).toBeVisible({ timeout: 30_000 });

    await studentPage.bringToFront();
    await studentContext.setGeolocation({ ...geo, latitude: geo.latitude + 0.001 });
    const raised = studentPage.waitForResponse(r => new URL(r.url()).pathname === '/api/student/waiting-flag' && r.request().method() === 'POST');
    await studentPage.getByRole('button', { name: 'Raise Waiting Flag', exact: true }).click();
    const raiseResponse = await raised;
    const { flagId, code, error } = await raiseResponse.json();
    expect(raiseResponse.ok(), `Pickup POST ${raiseResponse.status()} ${code ?? ''} ${error ?? ''}`).toBe(true);
    const flag = async () => (await db.from('waiting_flags').select('student_name, student_uid, trip_id, status, dispatch_review, lat, lng')
      .eq('id', flagId).single().throwOnError()).data!;
    const created = await flag();
    expect(created).toMatchObject({ student_uid: student.uid, trip_id: tripId, lat: null, lng: null });
    expect(await getPickupPoint(flagId)).toMatchObject({ studentUid: student.uid, tripId });
    const wrongStudent = await apiCall('GET', '/api/dispatch/pickup-review', await mintIdToken(otherStudent.uid));
    expect(wrongStudent.status).toBe(403);
    expect((await apiCall('POST', '/api/driver/ack-flag', await mintIdToken(otherDriver.uid), { flagId })).status).toBe(403);

    await driverPage.getByRole('button', { name: 'Cockpit', exact: true }).click();
    await driverPage.getByRole('button', { name: 'Block', exact: true }).click({ timeout: 30_000 });
    blockCreated = true;
    await expect.poll(async () => (await flag()).dispatch_review).toBe(true);
    await moderatorPage.goto(`${APP_URL}/moderator/fleet-map`);
    await dispatchPanel(moderatorPage);
    await moderatorPage.getByText(created.student_name, { exact: true }).locator('xpath=../..')
      .getByRole('button', { name: 'Approve' }).click();
    await expect.poll(async () => (await flag()).dispatch_review).toBe(false);
    const review = await db.from('audit_events').select('actor_id').eq('target_id', flagId)
      .eq('action', 'approve_review').single().throwOnError();
    expect(review.data?.actor_id).toBe(moderator);

    await adminPage.goto(`${APP_URL}/admin/fleet-map`);
    await dispatchPanel(adminPage);
    await adminPage.getByRole('button', { name: 'Unblock', exact: true }).click();
    await expect.poll(async () => (await db.from('pickup_driver_blocks').select('active')
      .eq('student_uid', student.uid).eq('driver_uid', driver.uid).single().throwOnError()).data?.active).toBe(false);
    const blockAudit = await db.from('pickup_block_audit').select('actor_uid')
      .eq('student_uid', student.uid).eq('driver_uid', driver.uid).eq('actor_uid', admin).throwOnError();
    expect(blockAudit.data).toEqual([{ actor_uid: admin }]);
    await driverPage.getByRole('button', { name: 'Ack', exact: true }).click({ timeout: 30_000 });
    await expect.poll(async () => (await flag()).status).toBe('acknowledged');
    await expect(studentPage.getByText('Driver Acknowledged Your Request', { exact: true })).toBeVisible({ timeout: 30_000 });
    await studentPage.reload({ waitUntil: 'domcontentloaded' });
    await expect(studentPage.getByText('Driver Acknowledged Your Request', { exact: true })).toBeVisible({ timeout: 30_000 });
    await driverPage.getByRole('button', { name: 'Boarded', exact: true }).click();
    await expect.poll(async () => (await flag()).status).toBe('boarded');
    await expect(studentPage.getByText('Marked Boarded by Driver', { exact: true })).toBeVisible({ timeout: 30_000 });
    await studentPage.reload({ waitUntil: 'domcontentloaded' });
    await expect(studentPage.getByText('Marked Boarded by Driver', { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => getPickupPoint(flagId)).toBeNull();

    await driverPage.getByRole('button', { name: 'End Trip', exact: true }).click();
    await driverPage.getByRole('button', { name: 'Yes, End Trip', exact: true }).click();
    await expect(driverPage.getByRole('button', { name: 'Start Trip', exact: true })).toBeVisible();
    await expect.poll(() => dbActiveTrips([busId])).toHaveLength(0);
    await expect(studentPage.getByText('No Active Trip', { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => readApplied(studentPage)).toBeNull();
    await driverPage.reload();
    await expect(driverPage.getByRole('button', { name: 'Start Trip', exact: true })).toBeVisible();
    const archive = await db.rpc('get_archived_pickup_boarding', { p_flag_id: flagId, p_student_uid: student.uid }).throwOnError();
    expect(archive.data).toMatchObject([{ flag_id: flagId, trip_id: tripId }]);
  } finally {
    if (blockCreated) await apiCall('DELETE', '/api/driver/pickup-blocks', driverToken, { studentUid: student.uid });
    if (started && deviceId && (await dbActiveTrips([busId])).some(item => item.trip_id === started?.tripId)) {
      await apiCall('POST', '/api/driver/end-journey-v2', driverToken, { busId, tripId: started.tripId, deviceId });
    }
    await Promise.all([driverContext.close(), studentContext.close(), otherStudentPage.close(), moderatorPage.close(), adminPage.close()]);
    for (const { uid, role } of staff) {
      await db.from(`${role}_profiles`).delete().eq('uid', uid).throwOnError();
      await db.from('users').delete().eq('uid', uid).throwOnError();
      await firebaseAdmin().deleteUser(uid);
    }
  }
});
