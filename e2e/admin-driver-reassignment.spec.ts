import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { firebaseAdmin } from '../scripts/staging/lib';
import { APP_URL, apiCall, loadPersonas, mintIdToken, signInBrowser, supabase } from './helpers';

test('administrator reassigns a driver and unsupported rollback leaves the committed assignment intact', async ({ page, browser }) => {
  test.setTimeout(120_000);
  if (!process.env.FIREBASE_AUTH_EMULATOR_HOST || new URL(APP_URL).hostname !== '127.0.0.1') {
    throw new Error('Use the disposable Auth Emulator and application fixture.');
  }
  const routeId = loadPersonas()?.buses[0]?.routeId;
  if (!routeId) throw new Error('A disposable route is required.');
  const id = randomUUID().slice(0, 8);
  const previousBus = `fixture-driver-old-${id}`;
  const targetBus = `fixture-driver-new-${id}`;
  const missingBus = `fixture-driver-missing-${id}`;
  const targetNumber = `Fixture New ${id}`;
  const db = supabase();
  const identities: { uid: string; role: 'admin' | 'driver' }[] = [];
  const driverPage = await browser.newPage();

  async function seedIdentity(role: 'admin' | 'driver') {
    const name = `Fixture ${role} ${id}`;
    const email = `${role}-${id}@fixture.invalid`;
    const { uid } = await firebaseAdmin().createUser({ email, emailVerified: true });
    identities.push({ uid, role });
    await db.from('users').insert({ uid, email, name, role }).throwOnError();
    return { uid, full_name: name, email };
  }

  try {
    const admin = await seedIdentity('admin');
    const driver = await seedIdentity('driver');
    await db.from('admin_profiles').insert({ ...admin, role: 'admin' }).throwOnError();
    await db.from('buses').insert([
      { id: previousBus, bus_number: `Fixture Old ${id}`, route_id: routeId, capacity: 20, shift: 'Morning',
        status: 'active', primary_driver_uid: driver.uid, driver_uid: driver.uid },
      { id: targetBus, bus_number: targetNumber, route_id: routeId, capacity: 20, shift: 'Morning', status: 'active' },
    ]).throwOnError();
    await db.from('driver_profiles').insert({
      ...driver, employee_id: `FIX-${id}`, bus_id: previousBus, route_id: routeId, shift: 'Morning', status: 'active',
    }).throwOnError();

    const adminToken = await mintIdToken(admin.uid);
    const invalidTarget = await apiCall('POST', '/api/fleet/assign-drivers', adminToken, {
      netChanges: [{ busId: targetBus, busLabel: targetNumber, prevAssignedDriverId: null, newAssignedDriverId: driver.uid }],
      driverFinalState: [{ driverId: driver.uid, driverName: driver.full_name, finalBusId: missingBus, finalRouteId: routeId, isReserved: false }],
    });
    expect(invalidTarget.status).toBe(409);
    expect((await db.from('driver_profiles').select('bus_id,route_id').eq('uid', driver.uid).single().throwOnError()).data)
      .toMatchObject({ bus_id: previousBus, route_id: routeId });
    const beforeCommit = await db.from('buses').select('id,primary_driver_uid,driver_uid')
      .in('id', [previousBus, targetBus]).throwOnError();
    expect(beforeCommit.data).toEqual(expect.arrayContaining([
      { id: previousBus, primary_driver_uid: driver.uid, driver_uid: driver.uid },
      { id: targetBus, primary_driver_uid: null, driver_uid: null },
    ]));

    await signInBrowser(page, admin.uid);
    await page.goto(`${APP_URL}/moderator/driver-assignment`, { waitUntil: 'domcontentloaded' });
    await test.step('stage a driver assignment from the browser', async () => {
      await page.getByText(driver.full_name, { exact: true }).click({ timeout: 30_000 });
      await page.getByText(targetNumber, { exact: true }).click();
      await expect(page.getByText('1 assignment staged', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Confirm', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Confirm Assignments' })).toBeVisible();
      await page.getByRole('button', { name: 'Proceed to Finalize', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Reassignment Ready' })).toBeVisible();
    });

    const commit = page.waitForResponse(
      response => new URL(response.url()).pathname === '/api/fleet/assign-drivers' && response.request().method() === 'POST',
      { timeout: 20_000 },
    );
    await page.getByRole('heading', { name: 'Reassignment Ready' })
      .locator('xpath=../../../..').getByRole('button', { name: 'Confirm', exact: true }).click({ timeout: 5_000 });
    const response = await commit;
    expect(response.status()).toBe(200);
    expect(await response.json()).toMatchObject({ success: true, updatedDrivers: [driver.uid] });

    const assigned = async () => (await db.from('driver_profiles').select('bus_id,route_id,is_reserved')
      .eq('uid', driver.uid).single().throwOnError()).data;
    expect(await assigned()).toMatchObject({ bus_id: targetBus, route_id: routeId, is_reserved: false });
    const buses = await db.from('buses').select('id,primary_driver_uid,driver_uid').in('id', [previousBus, targetBus]).throwOnError();
    expect(buses.data).toEqual(expect.arrayContaining([
      { id: previousBus, primary_driver_uid: null, driver_uid: null },
      { id: targetBus, primary_driver_uid: driver.uid, driver_uid: driver.uid },
    ]));
    const history = await db.from('reassignment_logs').select('operation_id,status,actor_id')
      .eq('actor_id', admin.uid).eq('type', 'driver_reassignment').single().throwOnError();
    expect(history.data).toMatchObject({ status: 'committed', actor_id: admin.uid });
    const operationId = history.data!.operation_id;
    const rollbackPath = '/api/reassignment-logs/rollback';
    expect((await apiCall('GET', `${rollbackPath}?operationId=${operationId}`, adminToken)).json)
      .toMatchObject({ canRollback: false });
    expect((await apiCall('POST', rollbackPath, adminToken, { operationId })).status).toBe(409);
    expect((await apiCall('POST', '/api/admin/rollback-reassignment', adminToken, { operationId })).status).toBe(409);
    expect(await assigned()).toMatchObject({ bus_id: targetBus, route_id: routeId });
    expect(await db.from('reassignment_logs').select('status').eq('operation_id', operationId).single().throwOnError())
      .toMatchObject({ data: { status: 'committed' } });

    await signInBrowser(driverPage, driver.uid);
    await driverPage.goto(`${APP_URL}/driver/trip/start`, { waitUntil: 'domcontentloaded' });
    const targetCard = driverPage.getByText(targetNumber, { exact: true });
    await expect(targetCard).toBeVisible({ timeout: 30_000 });
    await driverPage.reload({ waitUntil: 'domcontentloaded' });
    await expect(targetCard).toBeVisible({ timeout: 30_000 });
  } finally {
    await driverPage.close();
    await db.from('buses').delete().in('id', [previousBus, targetBus, missingBus]).throwOnError();
    for (const { uid, role } of identities) {
      await db.from('reassignment_logs').delete().eq('actor_id', uid).throwOnError();
      await db.from(`${role}_profiles`).delete().eq('uid', uid).throwOnError();
      await db.from('users').delete().eq('uid', uid).throwOnError();
      await firebaseAdmin().deleteUser(uid);
    }
  }
});
