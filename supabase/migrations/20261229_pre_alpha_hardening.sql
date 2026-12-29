-- ============================================================================
-- ADTU ITMS — Ordered Incremental Pre-Alpha Hardening Migration
-- File: supabase/migrations/20261229_pre_alpha_hardening.sql
--
-- DO NOT APPLY TO PRODUCTION AUTOMATICALLY. Run on staging / disposable PG16
-- first and verify every step passes before scheduling production rollout.
--
-- STRICT EXECUTION ORDER (avoids breaking /api/cron/retention-cleanup):
--   1. Preserve legacy audit tables (do NOT drop existing production tables).
--   2. Fix process_payment_refund_atomic() (0-indexed month -> SQL 1-indexed + leap year).
--   3. Pin SET search_path TO 'public', 'pg_temp' on all 6 SECURITY INVOKER helpers/triggers.
--   4. Update run_retention_cleanup_batch() FIRST so it no longer deletes from
--      audit_events or stop_dwell_logs (prevents transaction rollback when triggers activate).
--   5. Install authorized pseudonymize_audit_events_pii() RPC (service_role only).
--   6. Enable immutability triggers on audit_events and stop_dwell_logs LAST.
--   7. Re-apply least-privilege table/column/function grants and RLS locks.
--
-- Repeatable / idempotent (IF NOT EXISTS / CREATE OR REPLACE / DROP ... IF EXISTS).
-- ============================================================================

BEGIN;

-- ── STEP 1: Preserve legacy audit tables (idempotent, never drops prod data) ──
CREATE TABLE IF NOT EXISTS public."academic_policy_reconciliation_log" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "application_id" text NOT NULL,
  "policy_revision_id" uuid NOT NULL,
  "actor" text NOT NULL,
  "reason" text NOT NULL,
  "reconciled_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
  CONSTRAINT "academic_policy_reconciliation_log_reason_check" CHECK ((length(TRIM(BOTH FROM reason)) >= 10)),
  CONSTRAINT "academic_policy_reconciliation_log_pkey" PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS public."pickup_block_audit" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "driver_uid" text NOT NULL,
  "student_uid" text NOT NULL,
  "actor_uid" text NOT NULL,
  "action" text NOT NULL,
  "reason" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "pickup_block_audit_action_check" CHECK ((action = ANY (ARRAY['block'::text, 'unblock'::text]))),
  CONSTRAINT "pickup_block_audit_pkey" PRIMARY KEY (id)
);

ALTER TABLE public."academic_policy_reconciliation_log" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."pickup_block_audit" ENABLE ROW LEVEL SECURITY;

-- ── STEP 2: Fix 0-indexed month conversion & leap-year handling on refunds ────
CREATE OR REPLACE FUNCTION public.process_payment_refund_atomic(p_payment_id text, p_refund_id text, p_amount_paise bigint, p_authorized_by jsonb, p_reason text DEFAULT 'Processed refund'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_payment RECORD;
    v_student_rec RECORD;
    v_original_paise BIGINT;
    v_existing_history JSONB;
    v_trimmed_ref TEXT;
    v_already_processed BOOLEAN := FALSE;
    v_other_refunded_paise BIGINT := 0;
    v_new_cumulative_paise BIGINT;
    v_is_fully_refunded BOOLEAN;
    v_elem JSONB;
    v_updated_history JSONB := '[]'::JSONB;
    v_now TIMESTAMPTZ := clock_timestamp();
    v_now_iso TEXT := to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
    v_updated_metadata JSONB;
    v_actor JSONB;
    v_other_completed INTEGER := 0;
BEGIN
    -- Input sanitation
    v_trimmed_ref := TRIM(COALESCE(p_refund_id, ''));
    IF v_trimmed_ref = '' THEN
        RETURN jsonb_build_object('success', false, 'error', 'External refund reference is mandatory');
    END IF;

    IF p_amount_paise IS NULL OR p_amount_paise <= 0 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Refund amount in paise must be greater than zero');
    END IF;

    IF p_authorized_by IS NULL OR p_authorized_by->>'userId' IS NULL OR TRIM(p_authorized_by->>'userId') = '' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Authorized officer identifier is required');
    END IF;

    -- Concurrency control: Exclusive row-level lock on payments table
    SELECT * INTO v_payment
    FROM public.payments
    WHERE payment_id = p_payment_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', format('Payment record %s not found', p_payment_id));
    END IF;

    -- Status validation: refunds permitted from Completed, Duplicate_Pending_Refund, or Captured_Pending_Review
    IF v_payment.status NOT IN ('Completed', 'Duplicate_Pending_Refund', 'Captured_Pending_Review') THEN
        -- If already Refunded, check for idempotent replay of this specific refund
        IF v_payment.status = 'Refunded' THEN
            v_existing_history := COALESCE(v_payment.metadata->'refund_history', '[]'::JSONB);
            FOR v_elem IN SELECT * FROM jsonb_array_elements(v_existing_history)
            LOOP
                IF v_elem->>'refund_id' = v_trimmed_ref AND v_elem->>'status' = 'processed' THEN
                    RETURN jsonb_build_object(
                        'success', true,
                        'is_partial', false,
                        'cumulative_refunded', COALESCE((v_payment.metadata->>'refunded_amount')::NUMERIC, v_payment.amount),
                        'already_processed', true,
                        'prior_status', v_payment.status,
                        'student_uid', v_payment.student_uid
                    );
                END IF;
            END LOOP;
        END IF;

        RETURN jsonb_build_object(
            'success', false,
            'error', format('Payment %s has status ''%s''. Refunds can only be processed from Completed, Duplicate_Pending_Refund, or Captured_Pending_Review.', p_payment_id, v_payment.status)
        );
    END IF;

    v_original_paise := ROUND(COALESCE(v_payment.amount, 0) * 100)::BIGINT;
    IF v_original_paise <= 0 THEN
        RETURN jsonb_build_object('success', false, 'error', format('Payment %s has invalid or zero captured amount (%s)', p_payment_id, v_payment.amount));
    END IF;

    -- Format actor
    v_actor := jsonb_build_object(
        'type', COALESCE(p_authorized_by->>'type', CASE WHEN (p_authorized_by->>'userId') LIKE 'system:%' THEN 'system' ELSE 'admin' END),
        'userId', p_authorized_by->>'userId',
        'name', COALESCE(p_authorized_by->>'name', 'System'),
        'role', COALESCE(p_authorized_by->>'role', 'system')
    );
    IF p_authorized_by ? 'empId' THEN
        v_actor := v_actor || jsonb_build_object('empId', p_authorized_by->>'empId');
    END IF;

    -- Extract existing refund history
    v_existing_history := COALESCE(v_payment.metadata->'refund_history', '[]'::JSONB);

    -- Check for idempotent replay and accumulate other processed refunds
    FOR v_elem IN SELECT * FROM jsonb_array_elements(v_existing_history)
    LOOP
        IF v_elem->>'refund_id' = v_trimmed_ref AND v_elem->>'status' = 'processed' THEN
            v_already_processed := TRUE;
        ELSE
            v_updated_history := v_updated_history || jsonb_build_array(v_elem);
            IF v_elem->>'status' = 'processed' THEN
                IF v_elem ? 'amount_paise' AND (v_elem->>'amount_paise') IS NOT NULL THEN
                    v_other_refunded_paise := v_other_refunded_paise + (v_elem->>'amount_paise')::BIGINT;
                ELSE
                    v_other_refunded_paise := v_other_refunded_paise + ROUND(COALESCE((v_elem->>'amount')::NUMERIC, 0) * 100)::BIGINT;
                END IF;
            END IF;
        END IF;
    END LOOP;

    IF v_already_processed THEN
        RETURN jsonb_build_object(
            'success', true,
            'is_partial', (COALESCE((v_payment.metadata->>'refunded_amount')::NUMERIC, 0) < v_payment.amount),
            'cumulative_refunded', COALESCE((v_payment.metadata->>'refunded_amount')::NUMERIC, v_payment.amount),
            'already_processed', true,
            'prior_status', v_payment.status,
            'student_uid', v_payment.student_uid
        );
    END IF;

    -- Calculate new cumulative refund in paise
    v_new_cumulative_paise := v_other_refunded_paise + p_amount_paise;

    -- Invariant: cumulative refunded amount cannot exceed original captured amount
    IF v_new_cumulative_paise > v_original_paise THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', format('Cumulative refunded amount (%s) cannot exceed original payment amount (%s).', (v_new_cumulative_paise::NUMERIC / 100), (v_original_paise::NUMERIC / 100))
        );
    END IF;

    v_is_fully_refunded := (v_new_cumulative_paise >= v_original_paise);

    -- Append current refund record
    v_updated_history := v_updated_history || jsonb_build_array(jsonb_build_object(
        'refund_id', v_trimmed_ref,
        'amount', (p_amount_paise::NUMERIC / 100),
        'amount_paise', p_amount_paise,
        'status', 'processed',
        'authorized_by', v_actor,
        'reason', COALESCE(p_reason, 'Approved refund'),
        'processed_at', v_now_iso
    ));

    -- Construct metadata
    v_updated_metadata := COALESCE(v_payment.metadata, '{}'::JSONB) || jsonb_build_object(
        'prior_status', v_payment.status,
        'razorpay_refund_id', v_trimmed_ref,
        'external_refund_ref', v_trimmed_ref,
        'refund_id', v_trimmed_ref,
        'refund_authorized_by', v_actor,
        'refund_processed_at', v_now_iso,
        'refunded_amount', (v_new_cumulative_paise::NUMERIC / 100),
        'refunded_amount_paise', v_new_cumulative_paise,
        'remaining_amount', ((v_original_paise - v_new_cumulative_paise)::NUMERIC / 100),
        'remaining_amount_paise', (v_original_paise - v_new_cumulative_paise),
        'refund_status', CASE WHEN v_is_fully_refunded THEN 'fully_refunded' ELSE 'partial' END,
        'is_partially_refunded', NOT v_is_fully_refunded,
        'refund_history', v_updated_history,
        'refund_reason', COALESCE(p_reason, 'Approved refund')
    );

    IF v_is_fully_refunded THEN
        v_updated_metadata := v_updated_metadata || jsonb_build_object(
            'requires_refund_review', false,
            'requires_manual_review', false
        );

        UPDATE public.payments
        SET status = 'Refunded',
            approved_by = v_actor,
            approved_at = v_now,
            metadata = v_updated_metadata
        WHERE payment_id = p_payment_id;

        -- SEAM FIX 4: If payment was Completed, check if student has any other valid Completed payment covering active transit
        IF v_payment.status = 'Completed' AND v_payment.student_uid IS NOT NULL THEN
            SELECT COUNT(*) INTO v_other_completed
            FROM public.payments
            WHERE student_uid = v_payment.student_uid
              AND payment_id <> p_payment_id
              AND status = 'Completed'
              AND (
                  valid_until > v_now
                  OR (session_start_year = v_payment.session_start_year AND session_end_year = v_payment.session_end_year)
              );

            IF v_other_completed = 0 THEN
                SELECT uid, bus_id, shift, status, seat_released_at
                INTO v_student_rec
                FROM public.student_profiles
                WHERE uid = v_payment.student_uid
                FOR UPDATE;

                IF FOUND THEN
                    UPDATE public.student_profiles
                    SET status = 'soft_blocked',
                        soft_block = COALESCE(soft_block, v_now),
                        seat_released_at = COALESCE(seat_released_at, v_now),
                        updated_at = v_now
                    WHERE uid = v_payment.student_uid;

                    IF v_student_rec.seat_released_at IS NULL AND v_student_rec.bus_id IS NOT NULL THEN
                        PERFORM public.bus_decrement_capacity(v_student_rec.bus_id, COALESCE(v_student_rec.shift, 'Morning'));
                    END IF;
                END IF;
            ELSE
                -- Student still holds another valid Completed pass (e.g. current session).
                -- Restore profile validity, soft_block, and hard_block to that payment (never leaving
                -- the refunded session's future soft_block/hard_block intact, and never reactivating
                -- explicitly suspended/revoked/seat-released accounts).
                SELECT valid_until, session_end_year INTO v_student_rec
                FROM public.payments
                WHERE student_uid = v_payment.student_uid
                  AND payment_id <> p_payment_id
                  AND status = 'Completed'
                  AND valid_until > v_now
                ORDER BY valid_until DESC
                LIMIT 1;

                IF FOUND THEN
                    UPDATE public.student_profiles
                    SET valid_until = COALESCE(v_student_rec.valid_until, valid_until),
                        session_end_year = COALESCE(v_student_rec.session_end_year, session_end_year),
                        -- Convert 0-indexed academic_policy_snapshot months (0=Jan..11=Dec) to SQL 1-indexed months (1..12)
                        -- with exact Gregorian leap-year clamping and Jan 1 effectiveYear adjustment, matching
                        -- computeBlockDatesFromValidUntil() / deriveAcademicLifecycle() in src/lib/utils/deadline-computation.ts.
                        soft_block = CASE
                            WHEN v_student_rec.valid_until IS NOT NULL THEN
                                CASE
                                    WHEN academic_policy_snapshot ? 'softBlock'
                                         AND (academic_policy_snapshot->'softBlock'->>'month') ~ '^(0|[1-9]|1[01])$'
                                         AND (academic_policy_snapshot->'softBlock'->>'day') ~ '^([1-9]|[12][0-9]|3[01])$'
                                    THEN make_timestamptz(
                                        EXTRACT(YEAR FROM v_student_rec.valid_until AT TIME ZONE 'UTC')::INT
                                          + CASE
                                              WHEN (academic_policy_snapshot->'softBlock'->>'month')::INT = 0
                                                   AND (academic_policy_snapshot->'softBlock'->>'day')::INT = 1
                                              THEN 1 ELSE 0
                                            END,
                                        (academic_policy_snapshot->'softBlock'->>'month')::INT + 1,
                                        LEAST(
                                            (academic_policy_snapshot->'softBlock'->>'day')::INT,
                                            CASE
                                                WHEN (academic_policy_snapshot->'softBlock'->>'month')::INT = 1 THEN
                                                    CASE
                                                        WHEN (
                                                            (EXTRACT(YEAR FROM v_student_rec.valid_until AT TIME ZONE 'UTC')::INT % 4 = 0
                                                             AND EXTRACT(YEAR FROM v_student_rec.valid_until AT TIME ZONE 'UTC')::INT % 100 <> 0)
                                                            OR EXTRACT(YEAR FROM v_student_rec.valid_until AT TIME ZONE 'UTC')::INT % 400 = 0
                                                        ) THEN 29 ELSE 28
                                                    END
                                                WHEN (academic_policy_snapshot->'softBlock'->>'month')::INT IN (3, 5, 8, 10) THEN 30
                                                ELSE 31
                                            END
                                        ),
                                        0, 0, 0, 'UTC'
                                    )
                                    ELSE v_student_rec.valid_until
                                END
                            ELSE soft_block
                        END,
                        hard_block = CASE
                            WHEN v_student_rec.valid_until IS NOT NULL THEN
                                CASE
                                    WHEN academic_policy_snapshot ? 'hardDelete'
                                         AND (academic_policy_snapshot->'hardDelete'->>'month') ~ '^(0|[1-9]|1[01])$'
                                         AND (academic_policy_snapshot->'hardDelete'->>'day') ~ '^([1-9]|[12][0-9]|3[01])$'
                                    THEN make_timestamptz(
                                        EXTRACT(YEAR FROM v_student_rec.valid_until AT TIME ZONE 'UTC')::INT
                                          + CASE
                                              WHEN (academic_policy_snapshot->'softBlock'->>'month') ~ '^(0|[1-9]|1[01])$'
                                                   AND (academic_policy_snapshot->'softBlock'->>'month')::INT = 0
                                                   AND (academic_policy_snapshot->'softBlock'->>'day') ~ '^([1-9]|[12][0-9]|3[01])$'
                                                   AND (academic_policy_snapshot->'softBlock'->>'day')::INT = 1
                                              THEN 3 ELSE 2
                                            END,
                                        (academic_policy_snapshot->'hardDelete'->>'month')::INT + 1,
                                        LEAST(
                                            (academic_policy_snapshot->'hardDelete'->>'day')::INT,
                                            CASE
                                                WHEN (academic_policy_snapshot->'hardDelete'->>'month')::INT = 1 THEN
                                                    CASE
                                                        WHEN (
                                                            ((EXTRACT(YEAR FROM v_student_rec.valid_until AT TIME ZONE 'UTC')::INT
                                                              + CASE
                                                                  WHEN (academic_policy_snapshot->'softBlock'->>'month') ~ '^(0|[1-9]|1[01])$'
                                                                       AND (academic_policy_snapshot->'softBlock'->>'month')::INT = 0
                                                                       AND (academic_policy_snapshot->'softBlock'->>'day') ~ '^([1-9]|[12][0-9]|3[01])$'
                                                                       AND (academic_policy_snapshot->'softBlock'->>'day')::INT = 1
                                                                  THEN 3 ELSE 2
                                                                END) % 4 = 0
                                                             AND (EXTRACT(YEAR FROM v_student_rec.valid_until AT TIME ZONE 'UTC')::INT
                                                              + CASE
                                                                  WHEN (academic_policy_snapshot->'softBlock'->>'month') ~ '^(0|[1-9]|1[01])$'
                                                                       AND (academic_policy_snapshot->'softBlock'->>'month')::INT = 0
                                                                       AND (academic_policy_snapshot->'softBlock'->>'day') ~ '^([1-9]|[12][0-9]|3[01])$'
                                                                       AND (academic_policy_snapshot->'softBlock'->>'day')::INT = 1
                                                                  THEN 3 ELSE 2
                                                                END) % 100 <> 0)
                                                            OR (EXTRACT(YEAR FROM v_student_rec.valid_until AT TIME ZONE 'UTC')::INT
                                                              + CASE
                                                                  WHEN (academic_policy_snapshot->'softBlock'->>'month') ~ '^(0|[1-9]|1[01])$'
                                                                       AND (academic_policy_snapshot->'softBlock'->>'month')::INT = 0
                                                                       AND (academic_policy_snapshot->'softBlock'->>'day') ~ '^([1-9]|[12][0-9]|3[01])$'
                                                                       AND (academic_policy_snapshot->'softBlock'->>'day')::INT = 1
                                                                  THEN 3 ELSE 2
                                                                END) % 400 = 0
                                                        ) THEN 29 ELSE 28
                                                    END
                                                WHEN (academic_policy_snapshot->'hardDelete'->>'month')::INT IN (3, 5, 8, 10) THEN 30
                                                ELSE 31
                                            END
                                        ),
                                        0, 0, 0, 'UTC'
                                    )
                                    ELSE v_student_rec.valid_until + INTERVAL '2 years'
                                END
                            ELSE hard_block
                        END,
                        status = CASE
                            WHEN status IN ('suspended', 'revoked', 'inactive') OR seat_released_at IS NOT NULL THEN status
                            ELSE 'active'
                        END,
                        updated_at = v_now
                    WHERE uid = v_payment.student_uid;
                END IF;
            END IF;
        END IF;

    ELSE
        -- Partial refund: retain existing status
        UPDATE public.payments
        SET metadata = v_updated_metadata
        WHERE payment_id = p_payment_id;
    END IF;

    RETURN jsonb_build_object(
        'success',                   true,
        'is_partial',                NOT v_is_fully_refunded,
        'cumulative_refunded',       (v_new_cumulative_paise::NUMERIC / 100),
        'cumulative_refunded_paise', v_new_cumulative_paise,
        'prior_status',              v_payment.status,
        'student_uid',               v_payment.student_uid,
        'student_soft_blocked',      (v_is_fully_refunded AND v_payment.status = 'Completed' AND v_other_completed = 0),
        'session_start_year',        v_payment.session_start_year,
        'session_end_year',          v_payment.session_end_year
    );
END;
$function$;

-- ── STEP 3: Pin search_path on remaining 6 SECURITY INVOKER functions ─────────
CREATE OR REPLACE FUNCTION public.is_valid_academic_policy_date(p_policy jsonb, p_path text, p_month_key text, p_day_key text)
 RETURNS boolean
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_month_text TEXT;
  v_day_text TEXT;
  v_month INTEGER;
  v_day INTEGER;
BEGIN
  v_month_text := p_policy #>> ARRAY[p_path, p_month_key];
  v_day_text := p_policy #>> ARRAY[p_path, p_day_key];
  IF v_month_text !~ '^(0|[1-9]|1[01])$' OR v_day_text !~ '^([1-9]|[12][0-9]|3[01])$' THEN
    RETURN FALSE;
  END IF;
  v_month := v_month_text::INTEGER;
  v_day := v_day_text::INTEGER;
  IF v_month = 1 THEN RETURN v_day <= 29; END IF;
  IF v_month IN (3, 5, 8, 10) THEN RETURN v_day <= 30; END IF;
  RETURN v_day <= 31;
EXCEPTION WHEN OTHERS THEN
  RETURN FALSE;
END $function$;

CREATE OR REPLACE FUNCTION public.is_valid_academic_policy_json(p_policy jsonb)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE(jsonb_typeof(p_policy) = 'object'
    AND public.is_valid_academic_policy_date(p_policy, 'academicSessionStart', 'month', 'day')
    AND public.is_valid_academic_policy_date(p_policy, 'academicYear', 'anchorMonth', 'anchorDay')
    AND public.is_valid_academic_policy_date(p_policy, 'renewalDeadline', 'month', 'day')
    AND public.is_valid_academic_policy_date(p_policy, 'softBlock', 'month', 'day')
    AND public.is_valid_academic_policy_date(p_policy, 'hardDelete', 'month', 'day')
    AND p_policy #>> '{urgentWarningThreshold,days}' ~ '^(0|[1-9][0-9]*)$', FALSE)
$function$;

CREATE OR REPLACE FUNCTION public.bind_student_academic_policy_from_application()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_app public.applications%ROWTYPE;
  v_policy public.academic_policy_revisions%ROWTYPE;
BEGIN
  IF NEW.last_processed_application_id IS NULL OR NEW.last_processed_application_id = '' THEN
    IF TG_OP = 'INSERT' AND NEW.academic_policy_revision_id IS NOT NULL AND NEW.academic_policy_snapshot IS NOT NULL THEN
      SELECT * INTO v_policy
      FROM public.academic_policy_revisions
      WHERE id = NEW.academic_policy_revision_id AND status = 'published';
      IF NOT FOUND OR v_policy.policy IS DISTINCT FROM NEW.academic_policy_snapshot OR
         v_policy.academic_cycle_start_year IS DISTINCT FROM NEW.session_start_year THEN
        RAISE EXCEPTION 'STUDENT_ACADEMIC_POLICY_REQUIRES_PUBLISHED_REVISION';
      END IF;
      NEW.academic_policy_bound_at := COALESCE(NEW.academic_policy_bound_at, clock_timestamp());
      RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' AND
       NEW.academic_policy_revision_id IS NOT DISTINCT FROM OLD.academic_policy_revision_id AND
       NEW.academic_policy_snapshot IS NOT DISTINCT FROM OLD.academic_policy_snapshot AND
       NEW.academic_policy_bound_at IS NOT DISTINCT FROM OLD.academic_policy_bound_at THEN
      RETURN NEW;
    END IF;
    IF NEW.academic_policy_revision_id IS NOT NULL OR NEW.academic_policy_snapshot IS NOT NULL THEN
      RAISE EXCEPTION 'STUDENT_ACADEMIC_POLICY_REQUIRES_APPLICATION_BINDING';
    END IF;
    RETURN NEW;
  END IF;

  SELECT * INTO v_app
  FROM public.applications
  WHERE application_id = NEW.last_processed_application_id;

  IF NOT FOUND THEN
    IF NEW.academic_policy_revision_id IS DISTINCT FROM (CASE WHEN TG_OP = 'UPDATE' THEN OLD.academic_policy_revision_id ELSE NULL END) OR
       NEW.academic_policy_snapshot IS DISTINCT FROM (CASE WHEN TG_OP = 'UPDATE' THEN OLD.academic_policy_snapshot ELSE NULL END) THEN
      RAISE EXCEPTION 'STUDENT_ACADEMIC_POLICY_REQUIRES_APPLICATION_BINDING';
    END IF;
    RETURN NEW;
  END IF;
  IF v_app.academic_policy_revision_id IS NULL OR v_app.academic_policy_snapshot IS NULL THEN
    RAISE EXCEPTION 'APPLICATION_ACADEMIC_POLICY_REQUIRED';
  END IF;

  NEW.academic_policy_revision_id := v_app.academic_policy_revision_id;
  NEW.academic_policy_snapshot := v_app.academic_policy_snapshot;
  NEW.academic_policy_bound_at := COALESCE(v_app.academic_policy_bound_at, clock_timestamp());
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION public.guard_academic_policy_revision_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_allow TEXT := COALESCE(current_setting('itms.allow_policy_revision_maintenance', true), 'off');
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'published' AND v_allow <> 'on' THEN
      RAISE EXCEPTION 'PUBLISHED_ACADEMIC_POLICY_IMMUTABLE';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status = 'published' THEN
    IF v_allow = 'on' AND
       NEW.id IS NOT DISTINCT FROM OLD.id AND
       NEW.academic_cycle_start_year IS NOT DISTINCT FROM OLD.academic_cycle_start_year AND
       NEW.revision IS NOT DISTINCT FROM OLD.revision AND
       NEW.status IS NOT DISTINCT FROM OLD.status AND
       NEW.effective_from IS NOT DISTINCT FROM OLD.effective_from AND
       NEW.policy IS NOT DISTINCT FROM OLD.policy AND
       NEW.previous_policy IS NOT DISTINCT FROM OLD.previous_policy AND
       NEW.created_by IS NOT DISTINCT FROM OLD.created_by AND
       NEW.created_at IS NOT DISTINCT FROM OLD.created_at AND
       NEW.published_by IS NOT DISTINCT FROM OLD.published_by AND
       NEW.published_at IS NOT DISTINCT FROM OLD.published_at THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'PUBLISHED_ACADEMIC_POLICY_IMMUTABLE';
  END IF;

  IF NEW.status = 'published' AND (
    NEW.academic_cycle_start_year IS DISTINCT FROM OLD.academic_cycle_start_year OR
    NEW.revision IS DISTINCT FROM OLD.revision OR
    NEW.effective_from IS DISTINCT FROM OLD.effective_from OR
    NEW.policy IS DISTINCT FROM OLD.policy OR
    NEW.created_by IS DISTINCT FROM OLD.created_by OR
    NEW.created_at IS DISTINCT FROM OLD.created_at
  ) THEN
    RAISE EXCEPTION 'PUBLISH_DRAFT_WITHOUT_MUTATING_POLICY';
  END IF;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION public.guard_application_policy_binding()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.academic_policy_revision_id IS NOT NULL AND (
    NEW.academic_policy_revision_id IS DISTINCT FROM OLD.academic_policy_revision_id OR
    NEW.academic_policy_snapshot IS DISTINCT FROM OLD.academic_policy_snapshot OR
    NEW.session_start_year IS DISTINCT FROM OLD.session_start_year
  ) THEN
    RAISE EXCEPTION 'APPLICATION_ACADEMIC_POLICY_IMMUTABLE';
  END IF;
  IF NEW.state IN ('awaiting_verification', 'verified', 'submitted', 'verified_upcoming', 'pending_seat_allocation', 'approved')
     AND NEW.academic_policy_revision_id IS NULL THEN
    RAISE EXCEPTION 'APPLICATION_ACADEMIC_POLICY_REQUIRED';
  END IF;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION public.guard_bus_fee_revision_immutable()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_allow TEXT := COALESCE(current_setting('itms.allow_fee_revision_maintenance', true), 'off');
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF v_allow = 'on' THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'PUBLISHED_BUS_FEE_REVISION_IMMUTABLE';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF v_allow = 'on' AND
       NEW.id IS NOT DISTINCT FROM OLD.id AND
       NEW.academic_cycle_start_year IS NOT DISTINCT FROM OLD.academic_cycle_start_year AND
       NEW.purpose IS NOT DISTINCT FROM OLD.purpose AND
       NEW.revision IS NOT DISTINCT FROM OLD.revision AND
       NEW.amount IS NOT DISTINCT FROM OLD.amount AND
       NEW.currency IS NOT DISTINCT FROM OLD.currency AND
       NEW.effective_from IS NOT DISTINCT FROM OLD.effective_from AND
       NEW.previous_amount IS NOT DISTINCT FROM OLD.previous_amount AND
       NEW.created_by IS NOT DISTINCT FROM OLD.created_by AND
       NEW.created_at IS NOT DISTINCT FROM OLD.created_at THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'PUBLISHED_BUS_FEE_REVISION_IMMUTABLE';
  END IF;

  RAISE EXCEPTION 'PUBLISHED_BUS_FEE_REVISION_IMMUTABLE';
END $function$;

-- ── STEP 4: Update retention cleanup FIRST (BEFORE enabling immutability) ─────
CREATE OR REPLACE FUNCTION public.run_retention_cleanup_batch(p_batch_limit integer DEFAULT 500)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_limit INTEGER := GREATEST(1, LEAST(COALESCE(p_batch_limit, 500), 2000));
  v_now TIMESTAMPTZ := clock_timestamp();
  v_processed_payments INTEGER := 0;
  v_processed_ops INTEGER := 0;
  v_waiting_flags INTEGER := 0;
  v_notif_jobs INTEGER := 0;
  v_fcm_tokens INTEGER := 0;
  v_reassign_failed INTEGER := 0;
  v_reassign_old INTEGER := 0;
  v_audit_low INTEGER := 0;
  v_audit_old INTEGER := 0;
  v_stop_dwell INTEGER := 0;
  v_block_audit INTEGER := 0;
  v_boarding_outcomes INTEGER := 0;
BEGIN
  -- 1. processed_payments (7-day built-in expires_at)
  WITH doomed AS (
    SELECT payment_id FROM public.processed_payments
    WHERE expires_at < v_now
    LIMIT v_limit
  )
  DELETE FROM public.processed_payments p USING doomed d WHERE p.payment_id = d.payment_id;
  GET DIAGNOSTICS v_processed_payments = ROW_COUNT;

  -- 2. processed_operations (terminal only, > 14 days)
  WITH doomed AS (
    SELECT ctid FROM public.processed_operations
    WHERE status IN ('completed', 'done', 'failed')
      AND created_at < v_now - interval '14 days'
    LIMIT v_limit
  )
  DELETE FROM public.processed_operations t USING doomed d WHERE t.ctid = d.ctid;
  GET DIAGNOSTICS v_processed_ops = ROW_COUNT;

  -- 3. waiting_flags (terminal/expired only, > 14 days; matches waiting_flags_status_check)
  WITH doomed AS (
    SELECT id FROM public.waiting_flags
    WHERE status IN ('expired', 'boarded', 'cancelled', 'removed')
      AND created_at < v_now - interval '14 days'
    LIMIT v_limit
  )
  DELETE FROM public.waiting_flags w USING doomed d WHERE w.id = d.id;
  GET DIAGNOSTICS v_waiting_flags = ROW_COUNT;

  -- 4. trip_notification_jobs (terminal only, > 7 days; matches trip_notification_jobs_status_check)
  WITH doomed AS (
    SELECT ctid FROM public.trip_notification_jobs
    WHERE status IN ('finished', 'no_recipients', 'obsolete')
      AND created_at < v_now - interval '7 days'
    LIMIT v_limit
  )
  DELETE FROM public.trip_notification_jobs j USING doomed d WHERE j.ctid = d.ctid;
  GET DIAGNOSTICS v_notif_jobs = ROW_COUNT;

  -- 5. fcm_tokens (invalid or inactive > 90 days; join on PK `token`, not nullable `id`)
  WITH doomed AS (
    SELECT token FROM public.fcm_tokens
    WHERE valid = false
       OR COALESCE(last_seen, updated_at, created_at) < v_now - interval '90 days'
    LIMIT v_limit
  )
  DELETE FROM public.fcm_tokens f USING doomed d WHERE f.token = d.token;
  GET DIAGNOSTICS v_fcm_tokens = ROW_COUNT;

  -- 6. reassignment_logs (failed rollbacks > 30d; committed/rolled_back > 180d)
  WITH doomed AS (
    SELECT id FROM public.reassignment_logs
    WHERE type = 'rollback'
      AND status = 'failed'
      AND created_at < v_now - interval '30 days'
    LIMIT v_limit
  )
  DELETE FROM public.reassignment_logs r USING doomed d WHERE r.id = d.id;
  GET DIAGNOSTICS v_reassign_failed = ROW_COUNT;

  WITH doomed AS (
    SELECT id FROM public.reassignment_logs
    WHERE status IN ('committed', 'rolled_back')
      AND created_at < v_now - interval '180 days'
    LIMIT v_limit
  )
  DELETE FROM public.reassignment_logs r USING doomed d WHERE r.id = d.id;
  GET DIAGNOSTICS v_reassign_old = ROW_COUNT;

  -- 7 & 8. IMMUTABLE PROOF TABLES PRESERVED (INVARIANT #2 & AUDIT IMMUTABILITY):
  -- public.audit_events and public.stop_dwell_logs are NEVER deleted by automated retention cleanup.
  v_audit_low := 0;
  v_audit_old := 0;
  v_stop_dwell := 0;

  -- 9. pickup_driver_blocks (inactive or expired > 7 days)
  WITH doomed AS (
    SELECT driver_uid, student_uid FROM public.pickup_driver_blocks
    WHERE (NOT active OR (expires_at IS NOT NULL AND expires_at <= v_now))
      AND updated_at < v_now - interval '7 days'
    LIMIT v_limit
  )
  DELETE FROM public.pickup_driver_blocks b USING doomed d
  WHERE b.driver_uid = d.driver_uid AND b.student_uid = d.student_uid;
  GET DIAGNOSTICS v_block_audit = ROW_COUNT;

  -- 10. pickup_boarding_outcomes (> 90 days)
  WITH doomed AS (
    SELECT flag_id FROM public.pickup_boarding_outcomes
    WHERE recorded_at < v_now - interval '90 days'
    LIMIT v_limit
  )
  DELETE FROM public.pickup_boarding_outcomes o USING doomed d WHERE o.flag_id = d.flag_id;
  GET DIAGNOSTICS v_boarding_outcomes = ROW_COUNT;

  RETURN jsonb_build_object(
    'processed_payments', v_processed_payments,
    'processed_operations', v_processed_ops,
    'waiting_flags', v_waiting_flags,
    'trip_notification_jobs', v_notif_jobs,
    'fcm_tokens', v_fcm_tokens,
    'reassignment_logs_failed', v_reassign_failed,
    'reassignment_logs_old', v_reassign_old,
    'audit_events_low_medium', v_audit_low,
    'audit_events_expired', v_audit_old,
    'stop_dwell_logs', v_stop_dwell,
    'pickup_driver_blocks_expired', v_block_audit,
    'pickup_boarding_outcomes', v_boarding_outcomes
  );
END $function$;

-- ── STEP 5: Install authorized audit PII pseudonymization RPC ─────────────────
CREATE OR REPLACE FUNCTION public.pseudonymize_audit_events_pii(
    p_older_than_days integer DEFAULT 365,
    p_batch_limit integer DEFAULT 500
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_days INTEGER := GREATEST(90, COALESCE(p_older_than_days, 365));
    v_limit INTEGER := GREATEST(1, LEAST(COALESCE(p_batch_limit, 500), 2000));
    v_count INTEGER := 0;
BEGIN
    PERFORM set_config('itms.allow_audit_pii_pseudonymization', 'on', true);
    WITH target_rows AS (
        SELECT id FROM public.audit_events
        WHERE created_at < clock_timestamp() - make_interval(days => v_days)
          AND (
              actor_email IS NOT NULL
              OR actor_name IS DISTINCT FROM 'Pseudonymized'
              OR metadata ?| ARRAY['email', 'actor_email', 'phone', 'parent_phone', 'alt_phone', 'address', 'ip', 'ip_address', 'formData']
          )
        ORDER BY created_at ASC
        LIMIT v_limit
    )
    UPDATE public.audit_events a
    SET actor_email = NULL,
        actor_name = 'Pseudonymized',
        metadata = COALESCE(a.metadata, '{}'::jsonb)
          - ARRAY['email', 'actor_email', 'phone', 'parent_phone', 'alt_phone', 'address', 'ip', 'ip_address', 'formData']
          || jsonb_build_object('pii_pseudonymized_at', clock_timestamp())
    FROM target_rows t
    WHERE a.id = t.id;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    PERFORM set_config('itms.allow_audit_pii_pseudonymization', 'off', true);
    RETURN v_count;
END;
$function$;

-- ── STEP 6: Enable immutability triggers LAST ─────────────────────────────────
CREATE OR REPLACE FUNCTION public.guard_audit_events_immutable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_allow_pii TEXT := COALESCE(current_setting('itms.allow_audit_pii_pseudonymization', true), 'off');
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'audit_events records are strictly immutable (operation DELETE blocked)';
    END IF;
    -- Authorized PII pseudonymization ONLY (via public.pseudonymize_audit_events_pii):
    -- Permits clearing actor_email, redacting actor_name to 'Pseudonymized', and stripping PII keys
    -- from metadata while locking every forensic event identifier, timestamp, action, and target field.
    IF TG_OP = 'UPDATE' AND v_allow_pii = 'on' THEN
        IF NEW.id IS DISTINCT FROM OLD.id OR
           NEW.action IS DISTINCT FROM OLD.action OR
           NEW.category IS DISTINCT FROM OLD.category OR
           NEW.severity IS DISTINCT FROM OLD.severity OR
           NEW.summary IS DISTINCT FROM OLD.summary OR
           NEW.actor_id IS DISTINCT FROM OLD.actor_id OR
           NEW.actor_role IS DISTINCT FROM OLD.actor_role OR
           NEW.target_type IS DISTINCT FROM OLD.target_type OR
           NEW.target_id IS DISTINCT FROM OLD.target_id OR
           NEW.target_name IS DISTINCT FROM OLD.target_name OR
           NEW.created_at IS DISTINCT FROM OLD.created_at OR
           NEW.actor_email IS NOT NULL OR
           NEW.actor_name IS DISTINCT FROM 'Pseudonymized' THEN
            RAISE EXCEPTION 'Authorized audit PII pseudonymization may only redact actor_email, actor_name, and metadata PII keys';
        END IF;
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'audit_events records are strictly immutable (operation % blocked)', TG_OP;
END;
$function$;

DROP TRIGGER IF EXISTS trg_guard_audit_events_immutable ON public.audit_events;
CREATE TRIGGER trg_guard_audit_events_immutable
BEFORE UPDATE OR DELETE ON public.audit_events
FOR EACH ROW EXECUTE FUNCTION public.guard_audit_events_immutable();

CREATE OR REPLACE FUNCTION public.guard_stop_dwell_logs_immutable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'stop_dwell_logs records are immutable dispute proofs and cannot be deleted';
    END IF;
    -- On UPDATE: identity and arrival fields are strictly immutable; departed_at/dwell_seconds may only be finalized once
    IF NEW.id IS DISTINCT FROM OLD.id OR
       NEW.trip_id IS DISTINCT FROM OLD.trip_id OR
       NEW.bus_id IS DISTINCT FROM OLD.bus_id OR
       NEW.driver_id IS DISTINCT FROM OLD.driver_id OR
       NEW.route_id IS DISTINCT FROM OLD.route_id OR
       NEW.stop_id IS DISTINCT FROM OLD.stop_id OR
       NEW.stop_name IS DISTINCT FROM OLD.stop_name OR
       NEW.arrived_at IS DISTINCT FROM OLD.arrived_at OR
       NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION 'Cannot mutate immutable stop_dwell_logs arrival or identity fields';
    END IF;
    -- Dwell duration accumulates forward while a stop stay is open and cannot decrease.
    IF OLD.departed_at IS NULL AND NEW.dwell_seconds < OLD.dwell_seconds THEN
        RAISE EXCEPTION 'stop_dwell_logs dwell_seconds must be monotonically non-decreasing while open';
    END IF;
    IF OLD.departed_at IS NOT NULL AND (
       NEW.departed_at IS DISTINCT FROM OLD.departed_at OR
       NEW.dwell_seconds IS DISTINCT FROM OLD.dwell_seconds
    ) THEN
        RAISE EXCEPTION 'Cannot alter finalized stop_dwell_logs departure timestamp or dwell_seconds';
    END IF;
    RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_guard_stop_dwell_logs_immutable ON public.stop_dwell_logs;
CREATE TRIGGER trg_guard_stop_dwell_logs_immutable
BEFORE UPDATE OR DELETE ON public.stop_dwell_logs
FOR EACH ROW EXECUTE FUNCTION public.guard_stop_dwell_logs_immutable();

-- ── STEP 7: Enforce least-privilege grants & SECURITY DEFINER lockdown ────────
DO $$
DECLARE
    fn_sig TEXT;
BEGIN
    FOR fn_sig IN
        SELECT format('public.%I(%s)', p.proname, pg_get_function_identity_arguments(p.oid))
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.prosecdef = true
    LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', fn_sig);
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', fn_sig);
    END LOOP;
END $$;

-- Re-grant ONLY RLS helper functions used in authenticated SELECT policies
GRANT EXECUTE ON FUNCTION public.is_faculty() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.user_has_role(TEXT, TEXT) TO authenticated, service_role;

-- Explicit grants on retention & pseudonymization RPCs
REVOKE ALL ON FUNCTION public.run_retention_cleanup_batch(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.run_retention_cleanup_batch(INTEGER) TO service_role;
REVOKE ALL ON FUNCTION public.pseudonymize_audit_events_pii(INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pseudonymize_audit_events_pii(INTEGER, INTEGER) TO service_role;

-- Lock down system_settings, legacy audit tables, and sensitive buses columns
DROP POLICY IF EXISTS "system_settings_read_all" ON public."system_settings";
REVOKE ALL ON public.system_settings FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.academic_policy_reconciliation_log, public.pickup_block_audit FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.buses FROM PUBLIC, anon, authenticated;
GRANT SELECT (id, bus_number, model, year, capacity, current_members, morning_load, evening_load, route_id, route_name, shift, status, created_at, updated_at) ON public.buses TO authenticated;

COMMIT;
