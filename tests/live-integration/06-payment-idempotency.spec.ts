/**
 * tests/live-integration/06-payment-idempotency.spec.ts
 *
 * STAGE 7: PAYMENT CAPTURE IDEMPOTENCY BATTERY
 *
 * Verifies the capture handler against disposable Supabase PostgreSQL:
 * 1. Five concurrent calls in one process share the successful result.
 * 2. Exactly one completed ledger row exists.
 * 3. A late sequential retry returns already_processed.
 * 4. The immutable payment stays in the disposable database.
 */

import * as dotenv from 'dotenv';
import * as path from 'path';

const ROOT = path.join(__dirname, '..', '..');
dotenv.config({ path: path.join(ROOT, '.env.local') });
dotenv.config({ path: path.join(ROOT, '.env') });

import { processCapturedPayment } from '../../src/lib/payment/payment.service';
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;

if (!supabaseUrl || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(supabaseUrl).hostname)) {
  throw new Error('The payment replay test requires disposable loopback Supabase because ledger rows are permanent');
}

const supabase = createClient(supabaseUrl, serviceKey, {
  auth: { persistSession: false },
});

async function main() {
  console.log('\n===============================================================');
  console.log('  STAGE 7: PAYMENT CAPTURE IDEMPOTENCY BATTERY');
  console.log('===============================================================\n');

  let passCount = 0;
  let failCount = 0;

  function assert(name: string, condition: boolean, extra?: string) {
    if (condition) {
      console.log(`  [PASS] ${name}`);
      passCount++;
    } else {
      console.error(`  [FAIL] ${name} ${extra || ''}`);
      failCount++;
    }
  }

  const ts = Date.now();
  const paymentId = `TEST_PAY_IDEMP_${ts}`;
  const orderId = `TEST_ORDER_${ts}`;
  const studentUid = `TEST_STU_PAY_${ts}`;

  // 1. Create temporary test student user & profile so foreign keys and lookups succeed
  console.log('--- 1. Setting up test student in Supabase ---');
  const { error: userError } = await supabase.from('users').upsert({
    uid: studentUid,
    email: `${studentUid.toLowerCase()}@itms-staging.local`,
    name: 'Payment Test Student',
    role: 'student',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });
  if (userError) throw new Error(`Could not seed the payment user: ${userError.message}`);

  const { error: profileError } = await supabase.from('student_profiles').upsert({
    uid: studentUid,
    email: `${studentUid.toLowerCase()}@itms-staging.local`,
    full_name: 'Payment Test Student',
    status: 'active',
    valid_until: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString(),
    session_start_year: 2025,
    session_end_year: 2026,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });
  if (profileError) throw new Error(`Could not seed the payment profile: ${profileError.message}`);

  // 2. Exercise the same capture handler used by the webhook route.
  console.log(`--- 2. Replaying 5 concurrent capture callbacks for ${paymentId} ---`);
  const paymentDetails = {
    paymentId,
    orderId,
    amount: 15000,
    method: 'upi',
    notes: {
      purpose: 'new_registration',
      userId: studentUid,
      enrollmentId: 'ENR_STAGE7_001',
      studentName: 'Payment Test Student',
      durationYears: '1',
      sessionStartYear: '2025',
      sessionEndYear: '2026',
    },
  };

  const results = await Promise.all(
    [1, 2, 3, 4, 5].map((workerId) =>
      processCapturedPayment({
        ...paymentDetails,
        source: `webhook_concurrent_worker_${workerId}`,
      })
    )
  );

  console.log('Concurrent webhook results:');
  results.forEach((r, idx) => {
    console.log(`  Worker ${idx + 1}: status = ${r.status}${r.error ? ' error: ' + r.error : ''}`);
  });

  const successCount = results.filter((r) => r.status === 'success').length;
  assert('All five callers received the shared successful result', successCount === 5, `got ${successCount}`);

  // 3. Inspect PostgreSQL payments table for duplicate records
  console.log('\n--- 3. Verifying Ledger Immutability in Supabase PostgreSQL ---');
  const { data: rows, error: queryErr } = await supabase
    .from('payments')
    .select('payment_id, razorpay_payment_id, razorpay_order_id, amount, status')
    .or(`payment_id.eq.${paymentId},razorpay_payment_id.eq.${paymentId}`);

  assert('Query to payments table succeeded', !queryErr, queryErr?.message);
  assert('Exactly ONE ledger row exists in Supabase (0 duplicates)', rows?.length === 1, `found ${rows?.length} rows`);

  if (rows && rows.length > 0) {
    const row = rows[0];
    assert('Payment status is Completed', row.status === 'Completed');
    assert('Payment amount matches 15000', Number(row.amount) === 15000);
    assert('Order ID is bound correctly', row.razorpay_order_id === orderId);
  }

  // 4. Sequential 6th webhook replay (simulating late Razorpay retry)
  console.log('\n--- 4. Sequential Replay Check (Late Webhook Retry) ---');
  const replayResult = await processCapturedPayment({
    ...paymentDetails,
    source: 'webhook_late_retry',
  });
  assert('Late replay cleanly returns already_processed', replayResult.status === 'already_processed', JSON.stringify(replayResult));

  const { error: removeProfileError } = await supabase.from('student_profiles').delete().eq('uid', studentUid);
  const { error: removeUserError } = await supabase.from('users').delete().eq('uid', studentUid);
  assert('Disposable identity cleanup succeeded', !removeProfileError && !removeUserError,
    removeProfileError?.message || removeUserError?.message);
  console.log('The immutable ledger row is retained for the lifetime of this disposable database.');

  console.log('\n=== STAGE 7 SUMMARY ===');
  console.log(`Passed: ${passCount}`);
  console.log(`Failed: ${failCount}`);

  if (failCount > 0) {
    console.error('\n>>> [FAIL] STAGE 7 PAYMENT IDEMPOTENCY FAILED <<<');
    process.exit(1);
  } else {
    console.log('\n>>> [PASS] STAGE 7 PAYMENT IDEMPOTENCY CONFIRMED (ZERO DOUBLE ALLOCATIONS) <<<');
    process.exit(0);
  }
}

main().catch((err) => {
  console.error('Stage 7 unhandled error:', err);
  process.exit(1);
});
