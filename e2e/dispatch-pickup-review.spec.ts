import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { firebaseAdmin } from '../scripts/staging/lib';
import { APP_URL, DriverAgent, apiCall, loadPersonas, mintIdToken, signInBrowser, supabase } from './helpers';

test('moderator approves a held pickup and administrator resolves the driver block', async ({ browser }) => {
  test.setTimeout(120_000);
  if (!process.env.FIREBASE_AUTH_EMULATOR_HOST || new URL(APP_URL).hostname !== '127.0.0.1') {
    throw new Error('This test requires the disposable auth and application fixture');
  }
  const personas = loadPersonas();
  const driver = personas?.drivers[0];
  const student = personas?.students.find(persona => persona.busId === driver?.busId);
  if (!driver?.busId || !driver.routeId || !student) throw new Error('Assigned driver and student fixtures are required');
  const db = supabase();
  const liveDriver = new DriverAgent({
    label: driver.label, uid: driver.uid, busId: driver.busId, routeId: driver.routeId,
    idToken: await mintIdToken(driver.uid), autoAckFlags: false,
  });
  const studentToken = await mintIdToken(student.uid);
  const moderatorPage = await browser.newPage();
  const adminPage = await browser.newPage();
  const staff: { uid: string; role: 'admin' | 'moderator' }[] = [];
  let testBlockCreated = false;
  async function createStaff(role: 'admin' | 'moderator') {
    const email = `closure-${role}-${randomUUID()}@itms-qualification.local`;
    const { uid } = await firebaseAdmin().createUser({ email, emailVerified: true });
    staff.push({ uid, role });
    const name = `Closure ${role}`;
    await db.from('users').insert({ uid, email, name, role }).throwOnError();
    await db.from(`${role}_profiles`).insert({
      uid, email, full_name: name, role,
      ...(role === 'moderator' ? { status: 'active', permissions: { routes: { canView: true }, buses: { canView: true } } } : {}),
    }).throwOnError();
    return uid;
  }
  try {
    const [moderator, admin] = await Promise.all([createStaff('moderator'), createStaff('admin')]);
    await liveDriver.startTrip();
    const fix = await liveDriver.tick(Date.now());
    expect(fix?.httpStatus).toBe(200);
    const pickup = await apiCall('POST', '/api/student/waiting-flag', studentToken, {
      busId: driver.busId, lat: fix!.lat + 0.001, lng: fix!.lng + 0.001, accuracy: 10, timestamp: Date.now(),
    });
    expect(pickup.status).toBe(200);
    const flagId = pickup.json.flagId;
    expect(typeof flagId).toBe('string');
    expect((await apiCall('POST', '/api/driver/pickup-blocks', liveDriver.idToken, { studentUid: student.uid })).status).toBe(200);
    testBlockCreated = true;
    expect((await apiCall('GET', '/api/dispatch/pickup-review', studentToken)).status).toBe(403);
    const readFlag = async () => (await db.from('waiting_flags').select('status, dispatch_review, student_name').eq('id', flagId).single().throwOnError()).data!;
    const held = await readFlag();
    expect(held.dispatch_review).toBe(true);

    await signInBrowser(moderatorPage, moderator);
    await moderatorPage.goto(`${APP_URL}/moderator/fleet-map`, { waitUntil: 'domcontentloaded' });
    await moderatorPage.getByRole('button', { name: /Dispatch Review & Pickup Blocks/ }).click();
    const reviewRow = moderatorPage.getByText(held.student_name, { exact: true }).locator('xpath=../..');
    await expect(reviewRow.getByRole('button', { name: 'Approve' })).toBeVisible();
    await reviewRow.getByRole('button', { name: 'Approve' }).click();
    await expect.poll(async () => (await readFlag()).dispatch_review).toBe(false);
    const reviewAudit = await db.from('audit_events').select('actor_id')
      .eq('action', 'approve_review').eq('target_id', flagId).throwOnError();
    expect(reviewAudit.data).toEqual([{ actor_id: moderator }]);

    await signInBrowser(adminPage, admin);
    await adminPage.goto(`${APP_URL}/admin/fleet-map`, { waitUntil: 'domcontentloaded' });
    await adminPage.getByRole('button', { name: /Dispatch Review & Pickup Blocks/ }).click();
    const blockRow = adminPage.getByText(new RegExp(`^${held.student_name} \\(by `)).locator('xpath=../..');
    await expect(blockRow.getByRole('button', { name: 'Unblock' })).toBeVisible();
    await blockRow.getByRole('button', { name: 'Unblock' }).click();
    await expect.poll(async () => (await db.from('pickup_driver_blocks').select('active')
      .eq('driver_uid', driver.uid).eq('student_uid', student.uid).single().throwOnError()).data?.active).toBe(false);
    const audit = await db.from('pickup_block_audit').select('actor_uid')
      .eq('driver_uid', driver.uid).eq('student_uid', student.uid).eq('actor_uid', admin).throwOnError();
    expect(audit.data).toHaveLength(1);

    expect((await apiCall('POST', '/api/driver/mark-boarded', liveDriver.idToken, { flagId })).status).toBe(200);
    await expect.poll(async () => (await readFlag()).status).toBe('boarded');
    expect((await liveDriver.endTrip()).status).toBe(200);
    const { data: archive } = await db.rpc('get_archived_pickup_boarding', { p_flag_id: flagId, p_student_uid: student.uid }).throwOnError();
    expect(archive).toMatchObject([{ flag_id: flagId, trip_id: liveDriver.tripId }]);
  } finally {
    if (testBlockCreated) {
      await apiCall('DELETE', '/api/driver/pickup-blocks', liveDriver.idToken, { studentUid: student.uid });
    }
    if (liveDriver.tripId && liveDriver.running) await liveDriver.endTrip();
    await Promise.all([moderatorPage.close(), adminPage.close()]);
    for (const { uid, role } of staff) {
      await db.from(`${role}_profiles`).delete().eq('uid', uid);
      await db.from('users').delete().eq('uid', uid);
      await firebaseAdmin().deleteUser(uid);
    }
  }
});
