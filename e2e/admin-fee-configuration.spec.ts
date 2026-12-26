import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { firebaseAdmin } from '../scripts/staging/lib';
import { APP_URL, apiCall, loadPersonas, mintIdToken, signInBrowser, supabase } from './helpers';

test('administrator updates the bus fee and the student receives the persisted announcement', async ({ page }) => {
  test.setTimeout(120_000);
  if (!process.env.FIREBASE_AUTH_EMULATOR_HOST || new URL(APP_URL).hostname !== '127.0.0.1') {
    throw new Error('Use the disposable Auth Emulator and application fixture.');
  }
  const student = loadPersonas()?.students[0];
  if (!student) throw new Error('A disposable student account is required.');
  const db = supabase();
  const feeSettings = () => db.from('system_settings').select('key,value,updated_at,updated_by')
    .eq('key', 'config').maybeSingle().throwOnError();
  const { data: original } = await feeSettings();
  const email = `fee-fixture-${randomUUID()}@fixture.invalid`;
  const { uid } = await firebaseAdmin().createUser({ email, emailVerified: true });
  const path = '/api/settings/bus-fees';
  let changed = false;

  try {
    await db.from('users').insert({ uid, email, name: 'Fee fixture admin', role: 'admin' }).throwOnError();
    await db.from('admin_profiles').insert({ uid, email, full_name: 'Fee fixture admin', role: 'admin' }).throwOnError();
    const studentToken = await mintIdToken(student.uid);
    expect((await apiCall('POST', path, studentToken, { amount: 9000 })).status).toBe(403);
    expect((await feeSettings()).data).toEqual(original);

    await signInBrowser(page, uid);
    await page.goto(`${APP_URL}/admin/settings`, { waitUntil: 'domcontentloaded' });
    const amountInput = page.getByLabel(/Bus Fees Amount/);
    const fee = original?.value?.busFee;
    if (fee?.amount) await expect(amountInput).toHaveValue(String(fee.amount));
    const amount = fee?.amount === 9000 ? 9400 : 9000;
    await amountInput.fill(String(amount));
    const saving = page.waitForResponse(r => new URL(r.url()).pathname === path && r.request().method() === 'POST');
    changed = true;
    await page.getByRole('button', { name: 'Update Bus Fees' }).click();
    const saved = await saving;
    expect(saved.status()).toBe(200);
    expect(await saved.json()).toMatchObject({ fees: amount, notificationSent: true });
    await expect(page.getByText('Bus fees saved. In-app announcement published.', { exact: true })).toBeVisible();

    expect((await feeSettings()).data).toMatchObject({
      updated_by: uid,
      value: { busFee: { amount, version: (fee?.version ?? 0) + 1 } },
    });
    const announcement = await db.from('notifications').select('id,title').eq('sender_user_id', uid)
      .eq('type', 'announcement').single().throwOnError();
    const notifications = await apiCall('GET', '/api/notifications?limit=50', studentToken);
    expect(notifications.status).toBe(200);
    expect(notifications.json.notifications).toEqual(expect.arrayContaining([expect.objectContaining({ id: announcement.data?.id })]));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(amountInput).toHaveValue(String(amount));
  } finally {
    if (changed && (await feeSettings()).data?.updated_by === uid) {
      if (original) await db.from('system_settings').upsert(original).throwOnError();
      else await db.from('system_settings').delete().eq('key', 'config').eq('updated_by', uid).throwOnError();
    }
    await db.from('notifications').delete().eq('sender_user_id', uid).throwOnError();
    await db.from('admin_profiles').delete().eq('uid', uid).throwOnError();
    await db.from('users').delete().eq('uid', uid).throwOnError();
    await firebaseAdmin().deleteUser(uid);
  }
});
