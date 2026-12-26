import { randomUUID } from 'node:crypto';
import { expect, test as base } from '@playwright/test';
import { firebaseAdmin } from '../scripts/staging/lib';
import { APP_URL, apiCall, mintIdToken, signInBrowser, supabase } from './helpers';

const test = base.extend<{ admin: string; routeId: string }>({
  admin: async ({ page }, use) => {
    if (!process.env.FIREBASE_AUTH_EMULATOR_HOST || new URL(APP_URL).hostname !== '127.0.0.1') {
      throw new Error('Use the disposable Auth Emulator and application fixture.');
    }
    const email = `route-admin-${randomUUID()}@fixture.invalid`;
    const { uid } = await firebaseAdmin().createUser({ email, emailVerified: true });
    const db = supabase();
    try {
      await db.from('users').insert({ uid, email, name: 'Route fixture admin', role: 'admin' }).throwOnError();
      await db.from('admin_profiles').insert({ uid, email, full_name: 'Route fixture admin', role: 'admin' }).throwOnError();
      await signInBrowser(page, uid);
      await use(uid);
    } finally {
      await db.from('admin_profiles').delete().eq('uid', uid).throwOnError();
      await db.from('users').delete().eq('uid', uid).throwOnError();
      await firebaseAdmin().deleteUser(uid);
    }
  },
  routeId: async ({}, use) => {
    const id = `fixture-route-${randomUUID().slice(0, 8)}`;
    try {
      await use(id);
    } finally {
      await supabase().from('routes').delete().eq('id', id).throwOnError();
    }
  },
});

const readRoute = async (id: string) => (await supabase().from('routes')
  .select('route_name, stops, total_stops').eq('id', id).maybeSingle().throwOnError()).data;

test('administrator creates a route with ordered stops and deletes it through the route view', async ({ admin, routeId, page }) => {
  test.setTimeout(120_000);
  await page.goto(`${APP_URL}/admin/routes/add`, { waitUntil: 'domcontentloaded' });
  const name = `Fixture ${routeId}`;
  await page.getByPlaceholder('e.g. 15').fill(routeId);
  await page.getByPlaceholder('e.g. Route-1').fill(name);
  await page.getByRole('button', { name: 'Create Route' }).click();
  await expect(page.getByText('At least 2 stops required')).toBeVisible();
  expect(await readRoute(routeId)).toBeNull();

  for (const stop of ['Fixture North', 'Fixture South']) {
    await page.getByPlaceholder('Type stop name...').fill(stop);
    await page.getByRole('button', { name: 'Add stop' }).click();
  }
  const create = page.waitForResponse(r => new URL(r.url()).pathname === '/api/routes' && r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Create Route' }).click();
  const created = await create;
  expect(created.status()).toBe(201);
  expect(await created.json()).toMatchObject({ id: routeId, routeName: name });
  expect(await readRoute(routeId)).toMatchObject({
    route_name: name, total_stops: 2, stops: [
      { name: 'Fixture North', sequence: 1 },
      { name: 'Fixture South', sequence: 2 },
    ],
  });

  await page.goto(`${APP_URL}/admin/routes/view/${routeId}`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByText('Fixture North', { exact: true }).first()).toBeVisible();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByText('Fixture South', { exact: true }).first()).toBeVisible();

  const deleteRoute = page.waitForResponse(r => new URL(r.url()).pathname === `/api/routes/${routeId}/delete` && r.request().method() === 'DELETE');
  await page.getByRole('button', { name: 'Delete Route' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
  expect((await deleteRoute).status()).toBe(200);
  await expect(page).toHaveURL(/\/admin\/routes$/, { timeout: 30_000 });
  expect(await readRoute(routeId)).toBeNull();
  expect((await apiCall('GET', `/api/routes/${routeId}`, await mintIdToken(admin))).status).toBe(404);
});

test('administrator replaces a stop and retains coordinates and IDs on the remaining stops', async ({ admin, routeId, page }) => {
  test.setTimeout(120_000);
  const stops = [
    { stop_id: 'fixture-north', stop_name: 'north', name: 'Fixture North', sequence: 1, lat: 26.15, lng: 91.73 },
    { stop_id: 'fixture-middle', stop_name: 'middle', name: 'Fixture Middle', sequence: 2, coordinates: { lat: 26.16, lng: 91.74 } },
    { stop_id: 'fixture-south', stop_name: 'south', name: 'Fixture South', sequence: 3, lat: 26.17, lng: 91.75 },
  ];
  await supabase().from('routes').insert({ id: routeId, route_name: routeId, stops, total_stops: 3 }).throwOnError();

  const token = await mintIdToken(admin);
  const path = `/api/routes/${routeId}/update`;
  expect((await apiCall('PUT', path, token, { stops: [{ ...stops[0], lat: 0 }, stops[1]] })).status).toBe(400);
  expect((await readRoute(routeId))?.stops).toEqual(stops);

  await page.goto(`${APP_URL}/admin/routes/edit/${routeId}`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByLabel('Route ID')).toHaveValue(routeId, { timeout: 30_000 });
  await expect(page.getByLabel('Route ID')).not.toBeEditable();
  await page.getByLabel('Route Name').fill(`Edited ${routeId}`);
  await page.getByRole('button', { name: 'Remove Fixture Middle' }).click();
  await page.getByPlaceholder('Search or type new stop name...').fill('Fixture Terminus');
  await page.getByRole('button', { name: 'Add stop' }).click();
  const update = page.waitForResponse(r => new URL(r.url()).pathname === path && r.request().method() === 'PUT');
  await page.getByRole('button', { name: 'Update Route' }).click();
  expect((await update).status()).toBe(200);
  await expect(page).toHaveURL(/\/admin\/routes$/, { timeout: 30_000 });
  expect(await readRoute(routeId)).toMatchObject({
    route_name: `Edited ${routeId}`, total_stops: 3, stops: [
      stops[0],
      { ...stops[2], sequence: 2 },
      { name: 'Fixture Terminus', sequence: 3 },
    ],
  });
  await page.goto(`${APP_URL}/admin/routes/edit/${routeId}`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByLabel('Route Name')).toHaveValue(`Edited ${routeId}`, { timeout: 30_000 });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByLabel('Route Name')).toHaveValue(`Edited ${routeId}`, { timeout: 30_000 });
  await expect(page.getByText('Fixture Terminus', { exact: true })).toBeVisible();
  await expect(page.getByText('Fixture Middle', { exact: true })).toHaveCount(0);
});
