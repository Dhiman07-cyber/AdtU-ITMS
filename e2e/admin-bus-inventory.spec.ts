import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { firebaseAdmin } from '../scripts/staging/lib';
import { APP_URL, loadPersonas, signInBrowser, supabase } from './helpers';

test('admin creates an unassigned bus and saves a status-only edit', async ({ page }) => {
  test.setTimeout(120_000);
  if (!process.env.FIREBASE_AUTH_EMULATOR_HOST || new URL(APP_URL).hostname !== '127.0.0.1') {
    throw new Error('Use the disposable Auth Emulator and application fixture.');
  }

  const id = `sre-inventory-${randomUUID().slice(0, 8)}`;
  const routeId = loadPersonas()?.buses[0]?.routeId;
  if (!routeId) throw new Error('A route in the disposable persona fixture is required.');
  const db = supabase();
  const { data: route } = await db.from('routes').select('route_name').eq('id', routeId).single().throwOnError();
  if (!route) throw new Error('The fixture route is missing from PostgreSQL.');
  const email = `${id}@fixture.invalid`;
  const { uid } = await firebaseAdmin().createUser({ email, emailVerified: true });
  const readBus = async () => {
    const { data } = await db.from('buses').select('route_id, capacity, status, shift, assigned_driver_id')
      .eq('id', id).single().throwOnError();
    return data;
  };

  try {
    await db.from('users').insert({ uid, email, name: 'Fixture admin', role: 'admin' }).throwOnError();
    await db.from('admin_profiles').insert({ uid, email, full_name: 'Fixture admin', role: 'admin' }).throwOnError();

    await signInBrowser(page, uid);
    await page.goto(`${APP_URL}/admin/buses/add`);
    await page.locator('#busId').fill(id);
    await page.locator('#busNumber').fill(id);
    await page.locator('#capacity').fill('40');
    await page.locator('#routeId').click();
    await page.getByRole('option').filter({ hasText: route.route_name }).click({ timeout: 20_000 });
    await page.locator('#shift').click();
    await page.getByRole('option', { name: 'Morning', exact: true }).click();
    await expect(page.getByRole('link', { name: 'Driver Assignment' })).toHaveAttribute('href', '/moderator/driver-assignment');
    await page.getByRole('button', { name: 'Add Bus', exact: true }).click();
    await expect(page).toHaveURL(/\/admin\/buses$/, { timeout: 30_000 });
    expect(await readBus()).toEqual({ route_id: routeId, capacity: 40, status: 'active', shift: 'Morning', assigned_driver_id: null });

    const initialLoad = page.waitForResponse(response =>
      new URL(response.url()).pathname === `/api/buses/${id}` && response.request().method() === 'GET',
    );
    await page.goto(`${APP_URL}/admin/buses/edit/${id}`);
    expect(await (await initialLoad).json()).toMatchObject({ routeId, shift: 'Morning' });
    await page.locator('#status').click();
    await page.getByRole('option', { name: 'Maintenance' }).click();
    await page.getByRole('button', { name: 'Update Bus' }).click();
    await expect(page.getByRole('dialog')).toContainText('Status: active -> maintenance');
    await page.getByRole('button', { name: 'Confirm & Save' }).click();
    await expect(page).toHaveURL(/\/admin\/buses$/, { timeout: 30_000 });
    expect(await readBus()).toEqual({ route_id: routeId, capacity: 40, status: 'maintenance', shift: 'Morning', assigned_driver_id: null });
  } finally {
    await db.from('buses').delete().eq('bus_number', id).eq('route_id', routeId).throwOnError();
    await db.from('admin_profiles').delete().eq('uid', uid).throwOnError();
    await db.from('users').delete().eq('uid', uid).throwOnError();
    await firebaseAdmin().deleteUser(uid);
  }
});
