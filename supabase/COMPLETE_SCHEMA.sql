-- ============================================================================
-- ADTU ITMS — COMPLETE AUTHORITATIVE SUPABASE SCHEMA
-- ============================================================================
-- Verified end-to-end on disposable PostgreSQL 16 staging container.
-- Timestamp: 2026-12-26T09:08:59.246Z
--
-- PLATFORM PREREQUISITES (provided automatically by Supabase):
--   • Roles: anon, authenticated, service_role
--   • Schema: auth with auth.uid() and auth.role()
--   • Do NOT recreate or overwrite platform-managed auth/storage schemas.
--
-- FINAL OBJECTS:
--   • 32 tables (temporary_assignments & driver_location_updates removed)
--   • 4 views (all security_invoker=true, least-privilege grants)
--   • 109 app functions/RPCs (incl. run_retention_cleanup_batch)
--   • 28 triggers · 47 RLS policies (all 32 tables RLS enabled)
-- ============================================================================

-- ── 1. EXTENSIONS ────────────────────────────────────────────────────────────
CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- ── 2. STANDALONE SEQUENCES ──────────────────────────────────────────────────
CREATE SEQUENCE IF NOT EXISTS public."trip_ownership_generation_seq";

-- ── 3. PRE-TABLE CHECK HELPER FUNCTIONS ──────────────────────────────────────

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

-- ── 4. TABLES (COLUMNS, PRIMARY KEYS, UNIQUE & CHECK CONSTRAINTS) ──────────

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

CREATE TABLE IF NOT EXISTS public."academic_policy_revisions" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "academic_cycle_start_year" integer NOT NULL,
  "revision" integer NOT NULL,
  "status" text DEFAULT 'draft'::text NOT NULL,
  "effective_from" timestamp with time zone NOT NULL,
  "policy" jsonb NOT NULL,
  "created_by" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
  "draft_version" integer DEFAULT 1 NOT NULL,
  "updated_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
  "published_by" text,
  "published_at" timestamp with time zone,
  "previous_policy" jsonb,
  "notified_at" timestamp with time zone,
  CONSTRAINT "academic_policy_json_valid" CHECK (is_valid_academic_policy_json(policy)),
  CONSTRAINT "academic_policy_revisions_academic_cycle_start_year_check" CHECK (((academic_cycle_start_year >= 2000) AND (academic_cycle_start_year <= 2200))),
  CONSTRAINT "academic_policy_revisions_check" CHECK ((((status = 'draft'::text) AND (published_by IS NULL) AND (published_at IS NULL)) OR ((status = 'published'::text) AND (published_by IS NOT NULL) AND (published_at IS NOT NULL)))),
  CONSTRAINT "academic_policy_revisions_draft_version_check" CHECK ((draft_version > 0)),
  CONSTRAINT "academic_policy_revisions_policy_check" CHECK ((jsonb_typeof(policy) = 'object'::text)),
  CONSTRAINT "academic_policy_revisions_revision_check" CHECK ((revision > 0)),
  CONSTRAINT "academic_policy_revisions_status_check" CHECK ((status = ANY (ARRAY['draft'::text, 'published'::text]))),
  CONSTRAINT "academic_policy_revisions_pkey" PRIMARY KEY (id),
  CONSTRAINT "academic_policy_revisions_academic_cycle_start_year_id_key" UNIQUE (academic_cycle_start_year, id),
  CONSTRAINT "academic_policy_revisions_academic_cycle_start_year_revisio_key" UNIQUE (academic_cycle_start_year, revision)
);

CREATE TABLE IF NOT EXISTS public."active_trips" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "trip_id" uuid NOT NULL,
  "bus_id" text NOT NULL,
  "driver_id" text NOT NULL,
  "route_id" text NOT NULL,
  "shift" text NOT NULL,
  "status" text DEFAULT 'active'::text NOT NULL,
  "start_time" timestamp with time zone DEFAULT now() NOT NULL,
  "last_heartbeat" timestamp with time zone DEFAULT now() NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "end_time" timestamp with time zone,
  "metadata" text,
  "fcm_start_sent" boolean DEFAULT false NOT NULL,
  "fcm_end_sent" boolean DEFAULT false NOT NULL,
  "device_id" text,
  "ownership_generation" bigint DEFAULT nextval('trip_ownership_generation_seq'::regclass) NOT NULL,
  CONSTRAINT "active_trips_status_check" CHECK ((status = 'active'::text)),
  CONSTRAINT "active_trips_pkey" PRIMARY KEY (id),
  CONSTRAINT "active_trips_bus_id_key" UNIQUE (bus_id),
  CONSTRAINT "active_trips_driver_id_key" UNIQUE (driver_id),
  CONSTRAINT "active_trips_trip_id_key" UNIQUE (trip_id)
);

CREATE TABLE IF NOT EXISTS public."admin_profiles" (
  "uid" text NOT NULL,
  "email" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "full_name" text,
  "phone" text,
  "employee_id" text,
  "role" text,
  "years_of_service" text,
  "alt_phone" text,
  "dob" text,
  "profile_photo_url" text,
  "username" text,
  CONSTRAINT "admin_profiles_pkey" PRIMARY KEY (uid)
);

CREATE TABLE IF NOT EXISTS public."applications" (
  "application_id" text NOT NULL,
  "applicant_uid" text NOT NULL,
  "applicant_email" text,
  "email" text,
  "state" text DEFAULT 'draft'::text NOT NULL,
  "application_type" text DEFAULT 'fresh'::text NOT NULL,
  "form_data" jsonb DEFAULT '{}'::jsonb,
  "state_history" jsonb DEFAULT '[]'::jsonb,
  "target_session" jsonb,
  "pending_verifier" text,
  "verification_attempts" integer DEFAULT 0,
  "verified_at" timestamp with time zone,
  "verified_by" text,
  "verified_by_id" text,
  "submitted_at" timestamp with time zone,
  "submitted_by" text,
  "approved_at" timestamp with time zone,
  "approved_by" text,
  "approved_by_id" text,
  "application_version" text,
  "needs_capacity_review" boolean DEFAULT false,
  "reassignment_reason" text,
  "has_alternative_buses" boolean DEFAULT false,
  "payment_id" text,
  "eligible_approval" timestamp with time zone,
  "linked_student_uid" text,
  "verified_upcoming_at" timestamp with time zone,
  "verified_upcoming_by" text,
  "verified_upcoming_by_id" text,
  "pending_seat_allocation_at" timestamp with time zone,
  "assigned_driver_id" text,
  "assigned_driver_name" text,
  "expired_at" timestamp with time zone,
  "expiry_reason" text,
  "eligible_reminder_sent_at" timestamp with time zone,
  "bus_id" text,
  "route_id" text,
  "stop_name" text,
  "shift" text,
  "session_start_year" integer,
  "session_end_year" integer,
  "processing_lock" text,
  "processing_lease_expires_at" timestamp with time zone,
  "processing_started_at" timestamp with time zone,
  "processing_result" jsonb,
  "processing_completed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "created_by" text,
  "academic_policy_revision_id" uuid,
  "academic_policy_snapshot" jsonb,
  "academic_policy_bound_at" timestamp with time zone,
  CONSTRAINT "applications_application_type_check" CHECK ((application_type = ANY (ARRAY['fresh'::text, 'future'::text, 'renewal'::text, 'renewal_after_soft_block'::text, 'new'::text]))),
  CONSTRAINT "applications_state_check" CHECK ((state = ANY (ARRAY['draft'::text, 'awaiting_verification'::text, 'verified'::text, 'submitted'::text, 'verified_upcoming'::text, 'pending_seat_allocation'::text, 'approved'::text, 'rejected'::text, 'expired'::text]))),
  CONSTRAINT "applications_pkey" PRIMARY KEY (application_id)
);

CREATE TABLE IF NOT EXISTS public."audit_events" (
  "id" text DEFAULT (gen_random_uuid())::text NOT NULL,
  "action" text NOT NULL,
  "category" text NOT NULL,
  "severity" text DEFAULT 'low'::text NOT NULL,
  "summary" text,
  "actor_id" text NOT NULL,
  "actor_name" text,
  "actor_role" text DEFAULT 'system'::text NOT NULL,
  "target_type" text,
  "target_id" text,
  "target_name" text,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "actor_email" text,
  CONSTRAINT "audit_events_pkey" PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS public."bus_fee_revisions" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "academic_cycle_start_year" integer NOT NULL,
  "purpose" text NOT NULL,
  "revision" integer NOT NULL,
  "amount" numeric(10,2) NOT NULL,
  "currency" text DEFAULT 'INR'::text NOT NULL,
  "effective_from" timestamp with time zone NOT NULL,
  "created_by" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
  "previous_amount" numeric(10,2),
  "notified_at" timestamp with time zone,
  CONSTRAINT "bus_fee_revisions_academic_cycle_start_year_check" CHECK (((academic_cycle_start_year >= 2000) AND (academic_cycle_start_year <= 2200))),
  CONSTRAINT "bus_fee_revisions_amount_check" CHECK (((amount > (0)::numeric) AND ((amount * (100)::numeric) = round((amount * (100)::numeric))))),
  CONSTRAINT "bus_fee_revisions_currency_check" CHECK ((currency = 'INR'::text)),
  CONSTRAINT "bus_fee_revisions_purpose_check" CHECK ((purpose = ANY (ARRAY['all'::text, 'new_registration'::text, 'renewal'::text]))),
  CONSTRAINT "bus_fee_revisions_revision_check" CHECK ((revision > 0)),
  CONSTRAINT "bus_fee_revisions_pkey" PRIMARY KEY (id),
  CONSTRAINT "bus_fee_revisions_academic_cycle_start_year_purpose_effecti_key" UNIQUE (academic_cycle_start_year, purpose, effective_from),
  CONSTRAINT "bus_fee_revisions_academic_cycle_start_year_purpose_revisio_key" UNIQUE (academic_cycle_start_year, purpose, revision)
);

CREATE TABLE IF NOT EXISTS public."bus_trip_generations" (
  "bus_id" text NOT NULL,
  "trip_id" uuid NOT NULL,
  "ownership_generation" bigint NOT NULL,
  CONSTRAINT "bus_trip_generations_ownership_generation_check" CHECK ((ownership_generation > 0)),
  CONSTRAINT "bus_trip_generations_pkey" PRIMARY KEY (bus_id)
);

CREATE TABLE IF NOT EXISTS public."buses" (
  "id" text NOT NULL,
  "bus_number" text NOT NULL,
  "capacity" integer NOT NULL,
  "morning_load" integer DEFAULT 0 NOT NULL,
  "evening_load" integer DEFAULT 0 NOT NULL,
  "current_members" integer DEFAULT 0 NOT NULL,
  "model" text,
  "year" integer,
  "route_id" text,
  "route_name" text,
  "driver_uid" text,
  "driver_name" text,
  "primary_driver_uid" text,
  "shift" text DEFAULT 'Both'::text,
  "last_started_at" timestamp with time zone,
  "last_ended_at" timestamp with time zone,
  "status" text DEFAULT 'active'::text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "active_driver_id" text,
  "active_trip_id" text,
  "driver_device_session" text,
  CONSTRAINT "buses_capacity_check" CHECK ((capacity > 0)),
  CONSTRAINT "buses_current_members_check" CHECK ((current_members >= 0)),
  CONSTRAINT "buses_evening_load_check" CHECK ((evening_load >= 0)),
  CONSTRAINT "buses_morning_load_check" CHECK ((morning_load >= 0)),
  CONSTRAINT "buses_status_check" CHECK ((status = ANY (ARRAY['active'::text, 'inactive'::text, 'maintenance'::text]))),
  CONSTRAINT "buses_pkey" PRIMARY KEY (id),
  CONSTRAINT "buses_bus_number_key" UNIQUE (bus_number)
);

CREATE TABLE IF NOT EXISTS public."device_sessions" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "user_id" text NOT NULL,
  "device_id" text NOT NULL,
  "feature" text NOT NULL,
  "platform" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_active_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_active" timestamp with time zone DEFAULT now() NOT NULL,
  "expires_at" timestamp with time zone,
  CONSTRAINT "device_sessions_pkey" PRIMARY KEY (id),
  CONSTRAINT "unique_user_feature" UNIQUE (user_id, feature)
);

CREATE TABLE IF NOT EXISTS public."driver_profiles" (
  "uid" text NOT NULL,
  "email" text,
  "full_name" text,
  "phone" text,
  "alternate_phone" text,
  "license_number" text,
  "aadhar_number" text,
  "employee_id" text,
  "address" text,
  "profile_photo_url" text,
  "joining_date" text,
  "dob" text,
  "approved_by" text,
  "bus_id" text,
  "route_id" text,
  "status" text,
  "is_reserved" boolean DEFAULT false,
  "trip_active" boolean DEFAULT false,
  "active_trip_id" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "shift" text,
  "assigned_bus_id" text,
  "assigned_route_id" text,
  CONSTRAINT "driver_profiles_status_check" CHECK ((status = ANY (ARRAY['active'::text, 'inactive'::text, 'suspended'::text, 'reserved'::text]))),
  CONSTRAINT "driver_profiles_pkey" PRIMARY KEY (uid)
);

CREATE TABLE IF NOT EXISTS public."driver_trip_history" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "trip_id" uuid NOT NULL,
  "bus_id" text NOT NULL,
  "driver_id" text NOT NULL,
  "route_id" text NOT NULL,
  "shift" text NOT NULL,
  "status" text NOT NULL,
  "start_time" timestamp with time zone NOT NULL,
  "end_time" timestamp with time zone NOT NULL,
  "duration_seconds" integer,
  "stop_events" jsonb DEFAULT '[]'::jsonb,
  "ended_reason" text DEFAULT 'completed'::text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "fcm_end_claimed" boolean DEFAULT false NOT NULL,
  CONSTRAINT "driver_trip_history_ended_reason_check" CHECK ((ended_reason = ANY (ARRAY['completed'::text, 'completed_stale'::text, 'cancelled'::text, 'force_ended'::text, 'short_trip'::text]))),
  CONSTRAINT "driver_trip_history_status_check" CHECK ((status = ANY (ARRAY['completed'::text, 'cancelled'::text, 'terminated_early'::text]))),
  CONSTRAINT "driver_trip_history_pkey" PRIMARY KEY (id),
  CONSTRAINT "driver_trip_history_trip_id_key" UNIQUE (trip_id)
);

CREATE TABLE IF NOT EXISTS public."fcm_tokens" (
  "token" text NOT NULL,
  "user_id" text NOT NULL,
  "role" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "id" text DEFAULT (gen_random_uuid())::text,
  "token_hash" text,
  "platform" text,
  "last_seen" timestamp with time zone,
  "valid" boolean,
  CONSTRAINT "fcm_tokens_pkey" PRIMARY KEY (token)
);

CREATE TABLE IF NOT EXISTS public."moderator_profiles" (
  "uid" text NOT NULL,
  "email" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "full_name" text,
  "phone" text,
  "employee_id" text,
  "team_name" text,
  "status" text,
  "profile_photo_url" text,
  "role" text,
  "created_by" text,
  "faculty" text,
  "permissions_updated_at" timestamp with time zone,
  "permissions_updated_by" text,
  "permissions" jsonb DEFAULT '{}'::jsonb,
  CONSTRAINT "moderator_profiles_pkey" PRIMARY KEY (uid)
);

CREATE TABLE IF NOT EXISTS public."notifications" (
  "id" text DEFAULT (gen_random_uuid())::text NOT NULL,
  "title" text NOT NULL,
  "type" text NOT NULL,
  "priority" text DEFAULT 'normal'::text NOT NULL,
  "recipient_ids" text[] DEFAULT '{}'::text[],
  "sender_user_id" text,
  "sender_name" text,
  "sender_role" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "content" text,
  "auto_injected_recipient_ids" text[],
  "read_by_user_ids" text[],
  "hidden_for_user_ids" text[],
  "is_edited" boolean,
  "is_deleted_globally" boolean,
  "deleted_by_user_id" text,
  "deleted_at" timestamp with time zone,
  "expires_at" timestamp with time zone DEFAULT (now() + '90 days'::interval),
  "sender" jsonb,
  "target" jsonb,
  "metadata" jsonb DEFAULT '{}'::jsonb,
  "edit_history" jsonb DEFAULT '[]'::jsonb,
  CONSTRAINT "notifications_pkey" PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS public."payments" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "student_uid" text NOT NULL,
  "amount" numeric(10,2) NOT NULL,
  "currency" text DEFAULT 'INR'::text NOT NULL,
  "method" text,
  "status" text DEFAULT 'Pending'::text NOT NULL,
  "order_id" text,
  "payment_id" text,
  "razorpay_payment_id" text,
  "razorpay_order_id" text,
  "receipt_id" text,
  "session_start_year" integer,
  "session_end_year" integer,
  "duration_years" integer,
  "transaction_date" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "notes" text,
  "student_name" text,
  "student_id" text,
  "offline_transaction_id" text,
  "document_signature" text,
  "approved_by" jsonb,
  "approved_at" timestamp with time zone,
  "bus_id" text,
  "route_id" text,
  "stop_name" text,
  "shift" text,
  "application_id" text,
  "valid_until" timestamp with time zone,
  "metadata" jsonb,
  "rejected_by" text,
  "rejected_at" timestamp with time zone,
  "purpose" text,
  CONSTRAINT "chk_payments_completed_session" CHECK (((status <> 'Completed'::text) OR ((session_start_year IS NOT NULL) AND (session_end_year IS NOT NULL)))),
  CONSTRAINT "payments_pkey" PRIMARY KEY (id),
  CONSTRAINT "payments_payment_id_key" UNIQUE (payment_id)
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

CREATE TABLE IF NOT EXISTS public."pickup_boarding_outcomes" (
  "flag_id" uuid NOT NULL,
  "trip_id" uuid NOT NULL,
  "student_uid" text NOT NULL,
  "recorded_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
  CONSTRAINT "pickup_boarding_outcomes_pkey" PRIMARY KEY (flag_id)
);

CREATE TABLE IF NOT EXISTS public."pickup_driver_blocks" (
  "driver_uid" text NOT NULL,
  "student_uid" text NOT NULL,
  "active" boolean DEFAULT true NOT NULL,
  "reason" text NOT NULL,
  "updated_by" text NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "expires_at" timestamp with time zone,
  CONSTRAINT "pickup_driver_blocks_reason_check" CHECK (((length(reason) >= 1) AND (length(reason) <= 500))),
  CONSTRAINT "pickup_driver_blocks_pkey" PRIMARY KEY (driver_uid, student_uid)
);

CREATE INDEX IF NOT EXISTS "idx_pickup_driver_blocks_updated_at" ON public."pickup_driver_blocks" (updated_at DESC);

CREATE TABLE IF NOT EXISTS public."pickup_runtime_cleanup" (
  "flag_id" uuid NOT NULL,
  "bus_id" text NOT NULL,
  "queued_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
  "lease" uuid,
  "retry_at" timestamp with time zone DEFAULT '-infinity'::timestamp with time zone NOT NULL,
  CONSTRAINT "pickup_runtime_cleanup_pkey" PRIMARY KEY (flag_id)
);

CREATE TABLE IF NOT EXISTS public."processed_operations" (
  "operation_key" text NOT NULL,
  "type" text NOT NULL,
  "status" text NOT NULL,
  "actor_uid" text NOT NULL,
  "renewal_count" integer,
  "results" jsonb,
  "summary" jsonb,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "processed_operations_pkey" PRIMARY KEY (operation_key)
);

CREATE TABLE IF NOT EXISTS public."processed_payments" (
  "payment_id" text NOT NULL,
  "order_id" text,
  "processed_at" timestamp with time zone DEFAULT now() NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "amount" numeric,
  "enrollment_id" text,
  "user_id" text,
  "source" text DEFAULT 'system'::text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "processed_payments_pkey" PRIMARY KEY (payment_id)
);

CREATE TABLE IF NOT EXISTS public."reassignment_logs" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "operation_id" text NOT NULL,
  "type" text NOT NULL,
  "actor_id" text NOT NULL,
  "actor_label" text NOT NULL,
  "logged_at" timestamp with time zone DEFAULT now() NOT NULL,
  "status" text DEFAULT 'pending'::text NOT NULL,
  "records_count" integer DEFAULT 0 NOT NULL,
  "summary" text,
  "changes" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "rollback_of" text,
  "bus_id" text,
  "driver_id" text,
  "route_id" text,
  "can_rollback" boolean DEFAULT true NOT NULL,
  "rolled_back_at" timestamp with time zone,
  "rolled_back_by" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "details" jsonb,
  CONSTRAINT "reassignment_logs_pkey" PRIMARY KEY (id),
  CONSTRAINT "reassignment_logs_operation_id_key" UNIQUE (operation_id)
);

CREATE TABLE IF NOT EXISTS public."routes" (
  "id" text NOT NULL,
  "route_name" text NOT NULL,
  "stops" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "buses" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "total_stops" integer,
  "estimated_time" text,
  "status" text,
  CONSTRAINT "routes_pkey" PRIMARY KEY (id),
  CONSTRAINT "routes_route_name_key" UNIQUE (route_name)
);

CREATE TABLE IF NOT EXISTS public."stop_dwell_logs" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "trip_id" text NOT NULL,
  "bus_id" text NOT NULL,
  "driver_id" text NOT NULL,
  "route_id" text NOT NULL,
  "stop_id" text NOT NULL,
  "stop_name" text NOT NULL,
  "arrived_at" timestamp with time zone NOT NULL,
  "departed_at" timestamp with time zone,
  "dwell_seconds" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "stop_dwell_logs_dwell_seconds_check" CHECK ((dwell_seconds >= 0)),
  CONSTRAINT "stop_dwell_logs_pkey" PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS public."student_profiles" (
  "uid" text NOT NULL,
  "email" text,
  "full_name" text,
  "phone" text,
  "alt_phone" text,
  "parent_name" text,
  "parent_phone" text,
  "faculty" text,
  "department" text,
  "gender" text,
  "dob" text,
  "enrollment_id" text,
  "blood_group" text,
  "address" text,
  "profile_photo_url" text,
  "bus_id" text,
  "route_id" text,
  "stop_name" text,
  "shift" text,
  "status" text,
  "session_duration" text,
  "session_start_year" integer,
  "session_end_year" integer,
  "semester" text,
  "valid_until" timestamp with time zone,
  "soft_block" timestamp with time zone,
  "hard_block" timestamp with time zone,
  "approved_by" text,
  "approved_at" timestamp with time zone,
  "last_processed_application_id" text,
  "seat_released_at" timestamp with time zone,
  "pending_profile_update" text,
  "expiry_reminder_count" integer DEFAULT 0,
  "last_expiry_reminder_sent_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "stop_id" text,
  "academic_policy_revision_id" uuid,
  "academic_policy_snapshot" jsonb,
  "academic_policy_bound_at" timestamp with time zone,
  CONSTRAINT "student_profiles_shift_check" CHECK ((shift = ANY (ARRAY['Morning'::text, 'Evening'::text]))),
  CONSTRAINT "student_profiles_status_check" CHECK ((status = ANY (ARRAY['active'::text, 'inactive'::text, 'suspended'::text, 'soft_blocked'::text, 'pending_deletion'::text, 'expired'::text]))),
  CONSTRAINT "student_profiles_pkey" PRIMARY KEY (uid)
);

CREATE TABLE IF NOT EXISTS public."system_settings" (
  "key" text NOT NULL,
  "value" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_by" text,
  CONSTRAINT "system_settings_pkey" PRIMARY KEY (key)
);

CREATE TABLE IF NOT EXISTS public."trip_live_locations" (
  "trip_id" uuid NOT NULL,
  "fix_time" timestamp with time zone NOT NULL,
  "location" jsonb NOT NULL,
  CONSTRAINT "trip_live_locations_pkey" PRIMARY KEY (trip_id)
);

CREATE TABLE IF NOT EXISTS public."trip_notification_jobs" (
  "trip_id" uuid NOT NULL,
  "event" text NOT NULL,
  "bus_id" text NOT NULL,
  "route_id" text NOT NULL,
  "shift" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
  "retry_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
  "lease" uuid,
  "status" text DEFAULT 'pending'::text NOT NULL,
  "accepted" integer,
  "rejected" integer,
  "unconfirmed" integer,
  CONSTRAINT "trip_notification_jobs_event_check" CHECK ((event = ANY (ARRAY['start'::text, 'end'::text]))),
  CONSTRAINT "trip_notification_jobs_status_check" CHECK ((status = ANY (ARRAY['pending'::text, 'handing_off'::text, 'finished'::text, 'no_recipients'::text, 'obsolete'::text]))),
  CONSTRAINT "trip_notification_jobs_pkey" PRIMARY KEY (trip_id, event)
);

CREATE TABLE IF NOT EXISTS public."unauth_users" (
  "uid" text NOT NULL,
  "email" text,
  "name" text,
  "role" text DEFAULT 'student'::text NOT NULL,
  "status" text DEFAULT 'pending'::text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "display_name" text,
  "photo_url" text,
  "needs_application" boolean,
  "last_login_at" timestamp with time zone,
  CONSTRAINT "unauth_users_pkey" PRIMARY KEY (uid)
);

CREATE TABLE IF NOT EXISTS public."users" (
  "uid" text NOT NULL,
  "email" text NOT NULL,
  "name" text NOT NULL,
  "role" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_login_at" timestamp with time zone,
  CONSTRAINT "users_role_check" CHECK ((role = ANY (ARRAY['admin'::text, 'moderator'::text, 'driver'::text, 'student'::text]))),
  CONSTRAINT "users_pkey" PRIMARY KEY (uid)
);

CREATE TABLE IF NOT EXISTS public."waiting_flags" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "student_uid" text NOT NULL,
  "student_name" text NOT NULL,
  "bus_id" text NOT NULL,
  "route_id" text NOT NULL,
  "stop_name" text,
  "stop_lat" double precision,
  "stop_lng" double precision,
  "lat" double precision,
  "lng" double precision,
  "ack_sent" boolean DEFAULT false NOT NULL,
  "shift" text,
  "status" text DEFAULT 'raised'::text NOT NULL,
  "message" text,
  "trip_id" text,
  "created_at" timestamp with time zone DEFAULT now(),
  "expires_at" timestamp with time zone,
  "ack_by_driver_uid" text,
  "stop_id" text,
  "student_profile_photo" text,
  "student_id" text,
  "dispatch_review" boolean DEFAULT false NOT NULL,
  CONSTRAINT "waiting_flags_status_check" CHECK ((status = ANY (ARRAY['raised'::text, 'acknowledged'::text, 'waiting'::text, 'boarded'::text, 'expired'::text, 'cancelled'::text, 'removed'::text]))),
  CONSTRAINT "waiting_flags_pkey" PRIMARY KEY (id)
);

-- ── 5. FOREIGN KEYS ──────────────────────────────────────────────────────────

ALTER TABLE public."academic_policy_reconciliation_log" DROP CONSTRAINT IF EXISTS "academic_policy_reconciliation_log_application_id_fkey";
ALTER TABLE public."academic_policy_reconciliation_log" ADD CONSTRAINT "academic_policy_reconciliation_log_application_id_fkey" FOREIGN KEY (application_id) REFERENCES applications(application_id) ON DELETE RESTRICT;
ALTER TABLE public."academic_policy_reconciliation_log" DROP CONSTRAINT IF EXISTS "academic_policy_reconciliation_log_policy_revision_id_fkey";
ALTER TABLE public."academic_policy_reconciliation_log" ADD CONSTRAINT "academic_policy_reconciliation_log_policy_revision_id_fkey" FOREIGN KEY (policy_revision_id) REFERENCES academic_policy_revisions(id) ON DELETE RESTRICT;
ALTER TABLE public."applications" DROP CONSTRAINT IF EXISTS "applications_academic_policy_revision_fk";
ALTER TABLE public."applications" ADD CONSTRAINT "applications_academic_policy_revision_fk" FOREIGN KEY (session_start_year, academic_policy_revision_id) REFERENCES academic_policy_revisions(academic_cycle_start_year, id) NOT VALID;
ALTER TABLE public."bus_trip_generations" DROP CONSTRAINT IF EXISTS "bus_trip_generations_bus_id_fkey";
ALTER TABLE public."bus_trip_generations" ADD CONSTRAINT "bus_trip_generations_bus_id_fkey" FOREIGN KEY (bus_id) REFERENCES buses(id) ON DELETE CASCADE;
ALTER TABLE public."student_profiles" DROP CONSTRAINT IF EXISTS "student_profiles_academic_policy_revision_fk";
ALTER TABLE public."student_profiles" ADD CONSTRAINT "student_profiles_academic_policy_revision_fk" FOREIGN KEY (academic_policy_revision_id) REFERENCES academic_policy_revisions(id) NOT VALID;
ALTER TABLE public."trip_live_locations" DROP CONSTRAINT IF EXISTS "trip_live_locations_trip_id_fkey";
ALTER TABLE public."trip_live_locations" ADD CONSTRAINT "trip_live_locations_trip_id_fkey" FOREIGN KEY (trip_id) REFERENCES active_trips(trip_id) ON DELETE CASCADE;

-- ── 6. FUNCTIONS & RPCS ──────────────────────────────────────────────────────

SET check_function_bodies = false;

CREATE OR REPLACE FUNCTION public.accept_trip_live_location(p_trip_id uuid, p_bus_id text, p_driver_uid text, p_device_id text, p_ownership_generation bigint, p_fix_time timestamp with time zone, p_location jsonb)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    t public.active_trips;
    v_now timestamptz;
BEGIN
    SELECT * INTO t FROM public.active_trips WHERE trip_id=p_trip_id FOR SHARE;
    v_now := clock_timestamp();
    IF NOT FOUND OR t.bus_id IS DISTINCT FROM p_bus_id OR t.driver_id IS DISTINCT FROM p_driver_uid
        OR t.status <> 'active' OR t.expires_at <= v_now
        OR t.ownership_generation IS DISTINCT FROM p_ownership_generation
        OR NULLIF(btrim(p_device_id),'') IS NULL OR t.device_id IS DISTINCT FROM p_device_id THEN
        RETURN 'superseded';
    END IF;
    IF p_fix_time IS NULL OR p_fix_time < v_now - interval '30 seconds' OR p_fix_time > v_now + interval '5 seconds' THEN
        RETURN 'stale_raw';
    END IF;
    PERFORM 1 FROM public.device_sessions WHERE user_id=p_driver_uid AND feature='driver_location_share'
        AND device_id=p_device_id AND expires_at > v_now FOR SHARE;
    IF NOT FOUND THEN RETURN 'device_revoked'; END IF;

    INSERT INTO public.trip_live_locations AS latest (trip_id, fix_time, location)
    VALUES (p_trip_id, p_fix_time, p_location)
    ON CONFLICT (trip_id) DO UPDATE SET fix_time=EXCLUDED.fix_time, location=EXCLUDED.location
    WHERE latest.fix_time <= EXCLUDED.fix_time;
    IF NOT FOUND THEN RETURN 'out_of_order'; END IF;
    RETURN 'ok';
END;
$function$;

CREATE OR REPLACE FUNCTION public.acquire_fcm_lock(p_trip_id text, p_bus_id text, p_lock_type text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_trip_id uuid;
    v_already_claimed boolean;
BEGIN
    IF p_trip_id IS NULL OR p_bus_id IS NULL OR p_lock_type IS NULL OR p_lock_type NOT IN ('start', 'end') THEN
        RETURN jsonb_build_object('success', false, 'error', 'FCM_LOCK_INVALID');
    END IF;
    BEGIN
        v_trip_id := p_trip_id::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
        RETURN jsonb_build_object('success', false, 'error', 'FCM_LOCK_INVALID');
    END;

    IF p_lock_type = 'start' THEN
        UPDATE public.active_trips SET fcm_start_sent = true
        WHERE trip_id = v_trip_id AND bus_id = p_bus_id AND status = 'active'
            AND expires_at > clock_timestamp() AND NOT fcm_start_sent;
        IF FOUND THEN RETURN jsonb_build_object('success', true, 'acquired', true); END IF;
        SELECT fcm_start_sent INTO v_already_claimed FROM public.active_trips
        WHERE trip_id = v_trip_id AND bus_id = p_bus_id AND status = 'active'
            AND expires_at > clock_timestamp();
    ELSE
        UPDATE public.driver_trip_history SET fcm_end_claimed = true
        WHERE trip_id = v_trip_id AND bus_id = p_bus_id AND NOT fcm_end_claimed;
        IF FOUND THEN RETURN jsonb_build_object('success', true, 'acquired', true); END IF;
        SELECT fcm_end_claimed INTO v_already_claimed FROM public.driver_trip_history
        WHERE trip_id = v_trip_id AND bus_id = p_bus_id;
    END IF;

    IF v_already_claimed IS TRUE THEN
        RETURN jsonb_build_object('success', true, 'acquired', false);
    END IF;
    RETURN jsonb_build_object('success', false, 'error', 'FCM_LOCK_NOT_FOUND');
END;
$function$;

CREATE OR REPLACE FUNCTION public.acquire_registered_trip_lock(p_trip_id text, p_bus_id text, p_driver_id text, p_route_id text, p_shift text, p_ttl_seconds integer, p_device_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    result jsonb;
    driver public.driver_profiles;
    assigned_bus text;
    generation bigint;
BEGIN
    IF NULLIF(btrim(p_device_id),'') IS NULL THEN
        RETURN jsonb_build_object('success',false,'error','DEVICE_SESSION_CONFLICT');
    END IF;
    result := public.acquire_trip_lock(p_trip_id,p_bus_id,p_driver_id,p_route_id,p_shift,p_ttl_seconds,p_device_id);
    IF result->>'success' IS DISTINCT FROM 'true' THEN RETURN result; END IF;

    IF result->>'alreadyActive'='true' THEN
        UPDATE public.active_trips SET device_id=p_device_id
        WHERE trip_id=(result->>'tripId')::uuid AND driver_id=p_driver_id AND device_id IS NULL;
        IF FOUND THEN
            UPDATE public.buses SET driver_device_session=p_device_id
            WHERE id=result->>'busId' AND active_trip_id=result->>'tripId';
        END IF;
    END IF;

    -- Acquisition holds the bus and, for a new trip, writes the driver's
    -- profile pointer. Recheck against the locked profile before committing.
    SELECT * INTO driver FROM public.driver_profiles WHERE uid=p_driver_id FOR SHARE;
    IF FOUND THEN
        assigned_bus := COALESCE(NULLIF(driver.assigned_bus_id,''),NULLIF(driver.bus_id,''));
        IF lower(btrim(COALESCE(driver.status,''))) NOT IN ('active','reserved')
            OR (assigned_bus IS NOT NULL AND NOT COALESCE(driver.is_reserved,false)
                AND btrim(regexp_replace(assigned_bus,'^bus_','','i'))
                    IS DISTINCT FROM btrim(regexp_replace(result->>'busId','^bus_','','i'))) THEN
            RAISE EXCEPTION USING ERRCODE='PT422', MESSAGE='Driver assignment changed before trip start';
        END IF;
    END IF;

    PERFORM 1 FROM public.device_sessions WHERE user_id=p_driver_id AND feature='driver_location_share'
        AND device_id=p_device_id AND expires_at > clock_timestamp() FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Registered trip device required';
    END IF;
    SELECT ownership_generation INTO STRICT generation FROM public.active_trips
    WHERE trip_id=(result->>'tripId')::uuid;
    RETURN result || jsonb_build_object('ownershipGeneration', generation);
EXCEPTION
    WHEN SQLSTATE 'PT422' THEN
        RETURN jsonb_build_object('success',false,'error','DRIVER_ASSIGNMENT_CONFLICT');
    WHEN SQLSTATE 'PT409' THEN
        RETURN jsonb_build_object('success',false,'error','DEVICE_SESSION_CONFLICT');
END;
$function$;

CREATE OR REPLACE FUNCTION public.acquire_trip_lock(p_trip_id text, p_bus_id text, p_driver_id text, p_route_id text, p_shift text, p_ttl_seconds integer DEFAULT 1800, p_device_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_now TIMESTAMPTZ := NOW();
    v_expires_at TIMESTAMPTZ := NOW() + (p_ttl_seconds || ' seconds')::INTERVAL;
    v_existing RECORD;
    v_bus_status TEXT;
    v_route_id TEXT;
    v_bus_id TEXT;
    v_handover_occurred BOOLEAN := false;
    v_previous_driver_id TEXT := NULL;
    v_previous_trip_id TEXT := NULL;
    v_prior_bus_id TEXT;
    v_previous_trips JSONB := '[]'::jsonb;
    v_ended JSONB;
BEGIN
    -- 0. Resolve the CANONICAL buses.id from whatever bus identifier was passed in.
    --    The app's preflight (tripStartPreflight) resolves the bus via the tolerant
    --    getBusIdVariations() helper, so callers legitimately send 'bus_6', bare '6',
    --    or a padded form. This RPC previously matched WHERE id = p_bus_id EXACTLY, so
    --    preflight would authorize the trip but this function then returned
    --    "Bus not found" — the root cause of the production "Bus not found" toast on
    --    trip start. Resolve once here and use the canonical id for every lookup/write.
    SELECT b.id, b.status INTO v_bus_id, v_bus_status
    FROM buses b
    WHERE b.id IN (
        p_bus_id,
        REPLACE(p_bus_id, 'bus_', ''),
        'bus_' || REPLACE(p_bus_id, 'bus_', '')
    )
    ORDER BY (b.id = p_bus_id) DESC
    LIMIT 1;
    IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'Bus not found'); END IF;

    SELECT bus_id INTO v_prior_bus_id FROM public.active_trips WHERE driver_id = p_driver_id;
    -- Every lifecycle writer locks buses before active trips. A move may need both buses.
    PERFORM id FROM public.buses WHERE id IN (v_bus_id, v_prior_bus_id) ORDER BY id FOR UPDATE;
    SELECT status, COALESCE(NULLIF(route_id, ''), p_route_id) INTO v_bus_status, v_route_id FROM public.buses WHERE id = v_bus_id;
    IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'Bus not found'); END IF;
    IF v_bus_status IN ('inactive', 'maintenance') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Bus is currently ' || v_bus_status || ' and cannot start a trip');
    END IF;

    v_now := clock_timestamp();
    v_expires_at := v_now + make_interval(secs => p_ttl_seconds);

    -- 1. Check if the calling driver ALREADY has an active trip on this bus (Idempotent re-entry)
    SELECT trip_id, device_id, route_id, shift INTO v_existing FROM active_trips
    WHERE bus_id = v_bus_id AND driver_id = p_driver_id AND status = 'active' AND expires_at > v_now;
    IF FOUND THEN
        IF v_existing.device_id IS NOT NULL AND v_existing.device_id IS DISTINCT FROM p_device_id THEN
            RETURN jsonb_build_object('success', false, 'error', 'DEVICE_SESSION_CONFLICT');
        END IF;
        RETURN jsonb_build_object('success', true, 'tripId', v_existing.trip_id::text, 'alreadyActive', true, 'handover', false, 'busId', v_bus_id, 'routeId', v_existing.route_id, 'shift', v_existing.shift);
    END IF;

    -- A driver might have moved while we waited for the bus locks.
    IF EXISTS (
        SELECT 1 FROM public.active_trips
        WHERE driver_id = p_driver_id AND bus_id <> v_bus_id
          AND (bus_id IS DISTINCT FROM v_prior_bus_id OR expires_at > v_now)
    ) THEN
        RETURN jsonb_build_object('success', false, 'error', 'LOCKED_BY_OTHER');
    END IF;

    FOR v_existing IN
        SELECT trip_id, bus_id, driver_id FROM public.active_trips
        WHERE bus_id = v_bus_id
           OR (driver_id = p_driver_id AND bus_id = v_prior_bus_id AND expires_at <= v_now)
        ORDER BY bus_id, trip_id
        FOR UPDATE
    LOOP
        v_ended := public.end_trip_atomically(
            v_existing.trip_id::text, v_existing.bus_id, v_existing.driver_id, 0, 'completed_stale'
        );
        IF NOT COALESCE((v_ended->>'success')::boolean, false) THEN
            RAISE EXCEPTION 'Could not archive the outgoing trip';
        END IF;
        v_previous_trips := v_previous_trips || jsonb_build_array(v_ended);
        IF v_existing.bus_id = v_bus_id AND v_existing.driver_id <> p_driver_id THEN
            v_handover_occurred := true;
            v_previous_driver_id := v_existing.driver_id;
            v_previous_trip_id := v_existing.trip_id::text;
        END IF;
    END LOOP;

        INSERT INTO active_trips (trip_id, bus_id, driver_id, route_id, shift, device_id, status, start_time, last_heartbeat, expires_at)
        VALUES (p_trip_id::uuid, v_bus_id, p_driver_id, v_route_id, p_shift, p_device_id, 'active', v_now, v_now, v_expires_at);

        -- FIX 4: Purge leftover public.waiting_flags inside public.acquire_trip_lock
        DELETE FROM public.waiting_flags
        WHERE bus_id = v_bus_id AND trip_id IS NULL;

        -- Update driver_profiles active trip pointer
        UPDATE driver_profiles
        SET trip_active = true, active_trip_id = p_trip_id, updated_at = v_now
        WHERE uid = p_driver_id;

        -- Update buses record with active driver and device session
        UPDATE buses
        SET driver_device_session = COALESCE(p_device_id, driver_device_session),
            active_driver_id = p_driver_id,
            active_trip_id = p_trip_id,
            last_started_at = v_now,
            updated_at = v_now
        WHERE id = v_bus_id;

        RETURN jsonb_build_object(
            'success', true,
            'tripId', p_trip_id,
            'busId', v_bus_id,
            'previousTrips', v_previous_trips,
            'routeId', v_route_id,
            'alreadyActive', false,
            'handover', v_handover_occurred,
            'previousDriverId', v_previous_driver_id,
            'previousTripId', v_previous_trip_id
        );
EXCEPTION WHEN unique_violation THEN
    RETURN jsonb_build_object('success', false, 'error', 'LOCKED_BY_OTHER');
END;
$function$;

CREATE OR REPLACE FUNCTION public.activate_session_batch(p_session_year integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_app            RECORD;
    v_processed      INTEGER := 0;
    v_pending        INTEGER := 0;
    v_failed         INTEGER := 0;
    v_errors         JSONB   := '[]'::jsonb;
    v_locked         INTEGER;
BEGIN
    -- Iterate all verified_upcoming applications for this session year.
    -- Each is locked for update to prevent concurrent processing.
    FOR v_app IN
        SELECT application_id, applicant_uid, state, target_session, form_data, application_type
        FROM public.applications
        WHERE state = 'verified_upcoming'
          AND (
              target_session IS NULL
              OR target_session->>'startYear' IS NULL
              OR (target_session->>'startYear')::INTEGER = p_session_year
          )
        FOR UPDATE SKIP LOCKED   -- skip any already being processed
    LOOP
        BEGIN
            -- Attempt to lock the application for processing
            UPDATE public.applications
            SET processing_lock             = 'session_activation',
                processing_started_at       = NOW(),
                processing_lease_expires_at = NOW() + INTERVAL '10 minutes'
            WHERE application_id = v_app.application_id
              AND state = 'verified_upcoming'
              AND (processing_lock IS NULL OR processing_lease_expires_at < NOW());
            GET DIAGNOSTICS v_locked = ROW_COUNT;

            IF v_locked = 1 THEN
                -- Application locked — TypeScript service will pick it up
                -- and call finalize_application_approval when done.
                -- We count it as "will be processed" here.
                v_processed := v_processed + 1;
            ELSE
                -- Already locked by another process (concurrent activation)
                v_pending := v_pending + 1;
            END IF;

        EXCEPTION WHEN OTHERS THEN
            v_failed  := v_failed + 1;
            v_errors  := v_errors || jsonb_build_object(
                'applicationId', v_app.application_id,
                'error',         SQLERRM
            );
        END;
    END LOOP;

    RETURN jsonb_build_object(
        'success',   true,
        'processed', v_processed,
        'pending',   v_pending,
        'failed',    v_failed,
        'errors',    v_errors
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.advance_rebound_trip_generation()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    IF ROW(NEW.device_id, NEW.driver_id, NEW.bus_id)
        IS DISTINCT FROM ROW(OLD.device_id, OLD.driver_id, OLD.bus_id) THEN
        NEW.ownership_generation := nextval('public.trip_ownership_generation_seq');
        DELETE FROM public.trip_live_locations WHERE trip_id=OLD.trip_id;
    END IF;
    RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.approve_application(p_application_id text, p_approver_uid text, p_lease_minutes integer DEFAULT 5)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_app JSONB;
BEGIN
    v_app := validate_application_for_approval(p_application_id, p_approver_uid, p_lease_minutes);
    IF v_app IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Application not found or already being processed', 'status', 409);
    END IF;
    RETURN jsonb_build_object('success', true, 'application', v_app);
END;
$function$;

CREATE OR REPLACE FUNCTION public.approve_renewal_with_seat(p_application_id text, p_student_uid text, p_bus_id text, p_shift text, p_valid_until timestamp with time zone, p_session_end_year integer, p_session_duration text, p_approver_uid text DEFAULT NULL::text, p_approved_by text DEFAULT NULL::text, p_soft_block timestamp with time zone DEFAULT NULL::timestamp with time zone, p_hard_block timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_normalized_shift TEXT;
    v_bus              RECORD;
    v_student          RECORD;
    v_new_morning      INTEGER;
    v_new_evening      INTEGER;
    v_student_updated  INTEGER;
    v_app_updated      INTEGER;
    v_effective_actor  TEXT;
    v_skip_increment   BOOLEAN := false;
BEGIN
    v_effective_actor := COALESCE(p_approver_uid, p_approved_by, 'system');

    -- 1. Validate shift
    v_normalized_shift := LOWER(TRIM(COALESCE(p_shift, 'Morning')));
    IF v_normalized_shift NOT IN ('morning', 'evening', 'both') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Invalid shift: ' || COALESCE(p_shift, 'NULL'));
    END IF;

    -- 2. Lock student profile row to preserve exact original state for rollback compensation
    SELECT uid, status, valid_until, session_end_year, session_duration, soft_block, hard_block, seat_released_at, last_processed_application_id, bus_id, route_id, shift
    INTO v_student
    FROM student_profiles
    WHERE uid = p_student_uid
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Student profile not found: ' || p_student_uid);
    END IF;

    -- 3. Lock bus row and check shift compatibility + capacity atomically
    SELECT id, capacity, morning_load, evening_load, shift, route_id
    INTO v_bus
    FROM buses
    WHERE id = p_bus_id OR bus_number = p_bus_id
    FOR UPDATE
    LIMIT 1;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Bus ' || p_bus_id || ' not found');
    END IF;

    IF (LOWER(TRIM(COALESCE(v_bus.shift, 'both'))) = 'morning' AND v_normalized_shift IN ('evening', 'both'))
       OR (LOWER(TRIM(COALESCE(v_bus.shift, 'both'))) = 'evening' AND v_normalized_shift IN ('morning', 'both')) THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'SHIFT_MISMATCH: Bus ' || v_bus.id || ' operates in ' || COALESCE(v_bus.shift, 'Both') || ' shift and cannot serve ' || p_shift || ' shift'
        );
    END IF;

    -- FIX 16: Check whether the student already holds an unreleased active seat on the target bus and shift
    IF (
        v_student.status = 'active'
        AND v_student.seat_released_at IS NULL
        AND (v_student.bus_id = v_bus.id OR v_student.bus_id = p_bus_id)
        AND LOWER(COALESCE(v_student.shift, 'morning')) = v_normalized_shift
    ) THEN
        v_skip_increment := true;
        v_new_morning := v_bus.morning_load;
        v_new_evening := v_bus.evening_load;
    END IF;

    IF NOT v_skip_increment THEN
        -- 4. Verify capacity has room
        IF v_normalized_shift = 'morning' THEN
            IF v_bus.morning_load >= v_bus.capacity THEN
                RETURN jsonb_build_object('success', false, 'error', 'CAPACITY_FULL', 'busId', p_bus_id, 'shift', p_shift);
            END IF;
            v_new_morning := v_bus.morning_load + 1;
            v_new_evening := v_bus.evening_load;
        ELSIF v_normalized_shift = 'evening' THEN
            IF v_bus.evening_load >= v_bus.capacity THEN
                RETURN jsonb_build_object('success', false, 'error', 'CAPACITY_FULL', 'busId', p_bus_id, 'shift', p_shift);
            END IF;
            v_new_morning := v_bus.morning_load;
            v_new_evening := v_bus.evening_load + 1;
        ELSE -- 'both'
            IF v_bus.morning_load >= v_bus.capacity OR v_bus.evening_load >= v_bus.capacity THEN
                RETURN jsonb_build_object('success', false, 'error', 'CAPACITY_FULL', 'busId', p_bus_id, 'shift', p_shift);
            END IF;
            v_new_morning := v_bus.morning_load + 1;
            v_new_evening := v_bus.evening_load + 1;
        END IF;

        -- 5. Increment bus capacity
        UPDATE buses
        SET morning_load = v_new_morning,
            evening_load = v_new_evening,
            current_members = v_new_morning + v_new_evening,
            updated_at = NOW()
        WHERE id = v_bus.id;
    END IF;

    -- 6. Update student profile (re-activate, sync override bus/route, extend validity, clear seat_released_at)
    UPDATE student_profiles SET
        status           = 'active',
        bus_id           = v_bus.id,
        route_id         = COALESCE(v_bus.route_id, route_id),
        valid_until      = p_valid_until,
        session_end_year = p_session_end_year,
        session_duration = p_session_duration,
        soft_block       = p_soft_block,
        hard_block       = p_hard_block,
        seat_released_at = NULL,
        last_processed_application_id = p_application_id,
        updated_at       = NOW()
    WHERE uid = p_student_uid;
    GET DIAGNOSTICS v_student_updated = ROW_COUNT;

    IF v_student_updated <> 1 THEN
        IF NOT v_skip_increment THEN
            -- Compensate bus capacity
            UPDATE buses
            SET morning_load = v_bus.morning_load,
                evening_load = v_bus.evening_load,
                current_members = v_bus.morning_load + v_bus.evening_load,
                updated_at = NOW()
            WHERE id = v_bus.id;
        END IF;
        RETURN jsonb_build_object('success', false, 'error', 'Student profile not found or not updated: ' || p_student_uid);
    END IF;

    -- 7. Finalize application → approved using the actual application schema (JSONB-safe processing_result)
    UPDATE public.applications SET
        state                       = 'approved',
        approved_at                 = NOW(),
        approved_by                 = v_effective_actor,
        approved_by_id              = v_effective_actor,
        processing_lock             = NULL,
        processing_started_at       = NULL,
        processing_lease_expires_at = NULL,
        processing_result           = to_jsonb('success'::text),
        processing_completed_at     = NOW(),
        updated_at                  = NOW()
    WHERE application_id = p_application_id;
    GET DIAGNOSTICS v_app_updated = ROW_COUNT;

    IF v_app_updated <> 1 THEN
        -- Rollback compensation: restore exact previous values
        UPDATE student_profiles SET
            status                        = v_student.status,
            bus_id                        = v_student.bus_id,
            route_id                      = v_student.route_id,
            valid_until                   = v_student.valid_until,
            session_end_year              = v_student.session_end_year,
            session_duration              = v_student.session_duration,
            soft_block                    = v_student.soft_block,
            hard_block                    = v_student.hard_block,
            seat_released_at              = v_student.seat_released_at,
            last_processed_application_id = v_student.last_processed_application_id,
            updated_at                    = NOW()
        WHERE uid = p_student_uid;

        IF NOT v_skip_increment THEN
            UPDATE buses
            SET morning_load = v_bus.morning_load,
                evening_load = v_bus.evening_load,
                current_members = v_bus.morning_load + v_bus.evening_load,
                updated_at = NOW()
            WHERE id = v_bus.id;
        END IF;

        RETURN jsonb_build_object('success', false, 'error', 'Application not found or update failed: ' || p_application_id);
    END IF;

    RETURN jsonb_build_object(
        'success',        true,
        'studentUid',     p_student_uid,
        'busId',          v_bus.id,
        'shift',          p_shift,
        'skippedIncrement', v_skip_increment,
        'newMorningLoad', v_new_morning,
        'newEveningLoad', v_new_evening,
        'capacity',       v_bus.capacity
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.assign_drivers_atomically(p_bus_updates jsonb, p_driver_updates jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_bus_rec JSONB; v_driver_rec JSONB; v_is_reserved BOOLEAN;
    v_driver_uid TEXT; v_old_bus_id TEXT; v_new_bus_id TEXT; v_affected_bus_id TEXT;
    v_updated_buses TEXT[] := '{}'; v_updated_drivers TEXT[] := '{}';
BEGIN
    -- Lock driver rows first so an assignment's old bus cannot change while we
    -- collect and lock every source and destination bus in deterministic order.
    PERFORM uid FROM public.driver_profiles
    WHERE uid IN (SELECT DISTINCT elem->>'driver_uid' FROM jsonb_array_elements(p_driver_updates) AS elem WHERE elem->>'driver_uid' IS NOT NULL)
    ORDER BY uid ASC
    FOR UPDATE;

    IF EXISTS (
        SELECT 1
        FROM jsonb_array_elements(p_driver_updates) AS elem
        LEFT JOIN public.driver_profiles AS driver ON driver.uid = elem->>'driver_uid'
        WHERE driver.uid IS NULL
    ) THEN
        RETURN jsonb_build_object('success', false, 'error', 'A driver has been deleted', 'status', 409);
    END IF;

    -- Include current buses from locked profiles as well as every requested
    -- source and destination. A driver move must update both sides atomically.
    PERFORM bus.id
    FROM public.buses AS bus
    WHERE bus.id IN (
        SELECT DISTINCT elem->>'bus_id'
        FROM jsonb_array_elements(p_bus_updates) AS elem
        WHERE NULLIF(elem->>'bus_id', '') IS NOT NULL
        UNION
        SELECT COALESCE(NULLIF(driver.bus_id, ''), NULLIF(driver.assigned_bus_id, ''))
        FROM public.driver_profiles AS driver
        WHERE driver.uid IN (SELECT DISTINCT elem->>'driver_uid' FROM jsonb_array_elements(p_driver_updates) AS elem)
        UNION
        SELECT NULLIF(elem->>'new_bus_id', '')
        FROM jsonb_array_elements(p_driver_updates) AS elem
    )
    ORDER BY bus.id ASC
    FOR UPDATE;

    -- Active Trip Guard: check each source and destination bus in the locked set.
    FOR v_affected_bus_id IN
        SELECT candidate.id
        FROM (
            SELECT elem->>'bus_id' AS id
            FROM jsonb_array_elements(p_bus_updates) AS elem
            UNION
            SELECT COALESCE(NULLIF(driver.bus_id, ''), NULLIF(driver.assigned_bus_id, '')) AS id
            FROM public.driver_profiles AS driver
            WHERE driver.uid IN (SELECT DISTINCT elem->>'driver_uid' FROM jsonb_array_elements(p_driver_updates) AS elem)
            UNION
            SELECT NULLIF(elem->>'new_bus_id', '') AS id
            FROM jsonb_array_elements(p_driver_updates) AS elem
        ) AS candidate
        WHERE NULLIF(candidate.id, '') IS NOT NULL
        ORDER BY candidate.id
    LOOP
        IF EXISTS (
            SELECT 1 FROM active_trips
            WHERE (bus_id = v_affected_bus_id
               OR bus_id = REPLACE(v_affected_bus_id, 'bus_', '')
               OR bus_id = 'bus_' || REPLACE(v_affected_bus_id, 'bus_', ''))
              AND status IN ('active', 'SCHEDULED', 'IN_TRANSIT', 'started', 'in_progress')
              AND expires_at > NOW()
        ) THEN
            RETURN jsonb_build_object(
                'success', false,
                'error', 'Cannot reassign bus or driver while an active trip is in progress. Please wait for the trip to end.',
                'status', 409
            );
        END IF;
    END LOOP;

    -- Active Trip Guard: check if any target driver is actively running a trip
    FOR v_driver_rec IN SELECT * FROM jsonb_array_elements(p_driver_updates) LOOP
        IF EXISTS (
            SELECT 1 FROM active_trips
            WHERE driver_id = v_driver_rec->>'driver_uid'
              AND status IN ('active', 'SCHEDULED', 'IN_TRANSIT', 'started', 'in_progress')
              AND expires_at > NOW()
        ) THEN
            RETURN jsonb_build_object(
                'success', false,
                'error', 'Cannot reassign bus or driver while an active trip is in progress. Please wait for the trip to end.',
                'status', 409
            );
        END IF;
    END LOOP;

    -- Validate every destination before clearing any source attribution. A
    -- failure is returned as JSON, so returning after a write would commit it.
    FOR v_bus_rec IN SELECT * FROM jsonb_array_elements(p_bus_updates) LOOP
        PERFORM 1 FROM public.buses WHERE id = v_bus_rec->>'bus_id';
        IF NOT FOUND THEN
            RETURN jsonb_build_object('success', false, 'error', 'Bus ' || COALESCE(v_bus_rec->>'bus_label', v_bus_rec->>'bus_id') || ' has been deleted', 'status', 409);
        END IF;
    END LOOP;

    IF EXISTS (
        SELECT 1
        FROM jsonb_array_elements(p_driver_updates) AS elem
        WHERE NULLIF(elem->>'new_bus_id', '') IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM public.buses AS bus WHERE bus.id = elem->>'new_bus_id')
    ) THEN
        RETURN jsonb_build_object('success', false, 'error', 'A destination bus has been deleted', 'status', 409);
    END IF;

    -- Clear the previous bus attribution when a driver moves or is reserved.
    FOR v_driver_rec IN SELECT * FROM jsonb_array_elements(p_driver_updates) LOOP
        v_driver_uid := v_driver_rec->>'driver_uid';
        v_new_bus_id := NULLIF(v_driver_rec->>'new_bus_id', '');
        SELECT COALESCE(NULLIF(driver.bus_id, ''), NULLIF(driver.assigned_bus_id, ''))
        INTO v_old_bus_id
        FROM public.driver_profiles AS driver
        WHERE driver.uid = v_driver_uid;

        IF v_old_bus_id IS NOT NULL AND v_old_bus_id IS DISTINCT FROM v_new_bus_id THEN
            UPDATE public.buses AS bus SET
                primary_driver_uid = CASE WHEN bus.primary_driver_uid = v_driver_uid THEN NULL ELSE bus.primary_driver_uid END,
                driver_uid = CASE WHEN bus.driver_uid = v_driver_uid THEN NULL ELSE bus.driver_uid END,
                driver_name = CASE WHEN bus.primary_driver_uid = v_driver_uid OR bus.driver_uid = v_driver_uid THEN NULL ELSE bus.driver_name END,
                updated_at = NOW()
            WHERE bus.id = v_old_bus_id
              AND (bus.primary_driver_uid = v_driver_uid OR bus.driver_uid = v_driver_uid)
            RETURNING bus.id INTO v_old_bus_id;

            IF v_old_bus_id IS NOT NULL THEN
                v_updated_buses := array_append(v_updated_buses, v_old_bus_id);
            END IF;
        END IF;
    END LOOP;

    -- Update buses with primary driver attribution
    FOR v_bus_rec IN SELECT * FROM jsonb_array_elements(p_bus_updates) LOOP
        v_driver_uid := NULLIF(v_bus_rec->>'new_driver_uid', '');
        UPDATE public.buses SET
            primary_driver_uid = v_driver_uid,
            driver_uid = v_driver_uid,
            driver_name = CASE WHEN v_driver_uid IS NULL THEN NULL ELSE (
                SELECT NULLIF(driver.full_name, '') FROM public.driver_profiles AS driver WHERE driver.uid = v_driver_uid
            ) END,
            updated_at = NOW()
        WHERE id = v_bus_rec->>'bus_id';
        v_updated_buses := array_append(v_updated_buses, v_bus_rec->>'bus_id');
    END LOOP;

    -- Update driver profiles with bus/route and reserved relief pool status
    FOR v_driver_rec IN SELECT * FROM jsonb_array_elements(p_driver_updates) LOOP
        v_is_reserved := COALESCE((v_driver_rec->>'is_reserved')::boolean, false);
        UPDATE public.driver_profiles SET
            bus_id = NULLIF(v_driver_rec->>'new_bus_id', ''),
            assigned_bus_id = NULLIF(v_driver_rec->>'new_bus_id', ''),
            route_id = NULLIF(v_driver_rec->>'new_route_id', ''),
            assigned_route_id = NULLIF(v_driver_rec->>'new_route_id', ''),
            is_reserved = v_is_reserved,
            status = CASE WHEN v_is_reserved THEN 'reserved' ELSE 'active' END,
            updated_at = NOW()
        WHERE uid = v_driver_rec->>'driver_uid';
        v_updated_drivers := array_append(v_updated_drivers, v_driver_rec->>'driver_uid');
    END LOOP;

    -- Auto-reserve any driver displaced from a bus in p_bus_updates who was not explicitly reassigned
    -- in p_driver_updates, so two drivers can never silently own the same bus simultaneously.
    FOR v_bus_rec IN SELECT * FROM jsonb_array_elements(p_bus_updates) LOOP
        v_driver_uid := NULLIF(v_bus_rec->>'new_driver_uid', '');
        UPDATE public.driver_profiles AS dp
        SET bus_id = NULL,
            assigned_bus_id = NULL,
            route_id = NULL,
            assigned_route_id = NULL,
            is_reserved = true,
            status = 'reserved',
            updated_at = NOW()
        WHERE (dp.bus_id = v_bus_rec->>'bus_id' OR dp.assigned_bus_id = v_bus_rec->>'bus_id')
          AND dp.uid IS DISTINCT FROM v_driver_uid
          AND NOT (dp.uid = ANY(v_updated_drivers));
    END LOOP;

    SELECT COALESCE(array_agg(DISTINCT item ORDER BY item), ARRAY[]::TEXT[])
    INTO v_updated_buses
    FROM unnest(v_updated_buses) AS item;

    RETURN jsonb_build_object('success', true, 'updatedBuses', to_jsonb(v_updated_buses), 'updatedDrivers', to_jsonb(v_updated_drivers));
END;
$function$;

CREATE OR REPLACE FUNCTION public.assign_routes_atomically(p_bus_updates jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_bus_rec JSONB; v_current TEXT; v_updated_buses TEXT[] := '{}';
BEGIN
    -- Deterministic bus row locking (ORDER BY id ASC) prevents deadlocks under concurrent route edits.
    PERFORM id FROM public.buses
    WHERE id IN (
        SELECT DISTINCT elem->>'bus_id'
        FROM jsonb_array_elements(p_bus_updates) AS elem
        WHERE NULLIF(elem->>'bus_id', '') IS NOT NULL
    )
    ORDER BY id ASC
    FOR UPDATE;

    -- Active Trip Guard: check if any target bus is actively running a trip
    FOR v_bus_rec IN SELECT * FROM jsonb_array_elements(p_bus_updates) LOOP
        IF EXISTS (
            SELECT 1 FROM active_trips
            WHERE (bus_id = v_bus_rec->>'bus_id'
               OR bus_id = REPLACE(v_bus_rec->>'bus_id', 'bus_', '')
               OR bus_id = 'bus_' || REPLACE(v_bus_rec->>'bus_id', 'bus_', ''))
              AND status IN ('active', 'SCHEDULED', 'IN_TRANSIT', 'started', 'in_progress')
              AND expires_at > NOW()
        ) THEN
            RETURN jsonb_build_object(
                'success', false,
                'error', 'Cannot reassign bus or driver while an active trip is in progress. Please wait for the trip to end.',
                'status', 409
            );
        END IF;
    END LOOP;

    FOR v_bus_rec IN SELECT * FROM jsonb_array_elements(p_bus_updates) LOOP
        SELECT route_id INTO v_current FROM buses WHERE id = v_bus_rec->>'bus_id';
        IF NOT FOUND THEN
            RETURN jsonb_build_object('success', false, 'error', 'Bus ' || COALESCE(v_bus_rec->>'bus_label', v_bus_rec->>'bus_id') || ' has been deleted', 'status', 409);
        END IF;
        IF v_current IS DISTINCT FROM v_bus_rec->>'prev_route_id' THEN
            RETURN jsonb_build_object('success', false, 'error', 'Conflict: ' || COALESCE(v_bus_rec->>'bus_label', v_bus_rec->>'bus_id') || ' is now on route "' || COALESCE(v_current, 'none') || '" (expected: "' || COALESCE(v_bus_rec->>'prev_route_id', 'none') || '")', 'status', 409);
        END IF;
    END LOOP;

    FOR v_bus_rec IN SELECT * FROM jsonb_array_elements(p_bus_updates) LOOP
        UPDATE buses SET route_id = v_bus_rec->>'new_route_id', route_name = v_bus_rec->>'new_route_name', updated_at = NOW()
        WHERE id = v_bus_rec->>'bus_id';

        -- Synchronize student_profiles and driver_profiles route_id with their bus's new route
        UPDATE student_profiles
        SET route_id = v_bus_rec->>'new_route_id',
            updated_at = NOW()
        WHERE bus_id = v_bus_rec->>'bus_id';

        UPDATE driver_profiles
        SET route_id = v_bus_rec->>'new_route_id',
            assigned_route_id = v_bus_rec->>'new_route_id',
            updated_at = NOW()
        WHERE bus_id = v_bus_rec->>'bus_id' OR assigned_bus_id = v_bus_rec->>'bus_id';

        v_updated_buses := array_append(v_updated_buses, v_bus_rec->>'bus_id');
    END LOOP;

    RETURN jsonb_build_object('success', true, 'updatedBuses', to_jsonb(v_updated_buses));
END;
$function$;

CREATE OR REPLACE FUNCTION public.begin_trip_notification_handoff(p_trip_id uuid, p_event text, p_lease uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE j public.trip_notification_jobs; claim jsonb;
BEGIN
    SELECT * INTO j FROM public.trip_notification_jobs
    WHERE trip_id=p_trip_id AND event=p_event AND lease=p_lease AND status='pending'
      AND retry_at > clock_timestamp()
    FOR UPDATE;
    IF NOT FOUND THEN RETURN false; END IF;
    IF EXISTS (SELECT 1 FROM public.bus_trip_generations g WHERE g.bus_id=j.bus_id AND g.trip_id=p_trip_id) THEN
        claim := public.acquire_fcm_lock(p_trip_id::text,j.bus_id,p_event);
    END IF;
    UPDATE public.trip_notification_jobs
    SET status=CASE WHEN claim->>'acquired'='true' THEN 'handing_off' ELSE 'obsolete' END
    WHERE trip_id=p_trip_id AND event=p_event;
    RETURN claim->>'acquired' IS NOT DISTINCT FROM 'true';
END;
$function$;

CREATE OR REPLACE FUNCTION public.bind_application_academic_policy(p_application_id text, p_applicant_uid text, p_cycle_start_year integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_application public.applications%ROWTYPE;
  v_policy public.academic_policy_revisions%ROWTYPE;
BEGIN
  SELECT * INTO v_application FROM public.applications
  WHERE application_id = p_application_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'code', 'APPLICATION_NOT_FOUND'); END IF;
  IF v_application.applicant_uid <> p_applicant_uid THEN
    RETURN jsonb_build_object('success', false, 'code', 'APPLICATION_OWNER_MISMATCH');
  END IF;
  IF v_application.state NOT IN ('draft', 'awaiting_verification') THEN
    RETURN jsonb_build_object('success', false, 'code', 'APPLICATION_POLICY_ALREADY_COMMITTED');
  END IF;
  IF v_application.academic_policy_revision_id IS NOT NULL THEN
    IF v_application.session_start_year <> p_cycle_start_year THEN
      RETURN jsonb_build_object('success', false, 'code', 'APPLICATION_CYCLE_IMMUTABLE');
    END IF;
    SELECT * INTO v_policy FROM public.academic_policy_revisions WHERE id = v_application.academic_policy_revision_id;
    RETURN jsonb_build_object('success', true, 'id', v_policy.id, 'revision', v_policy.revision,
      'cycleStartYear', v_policy.academic_cycle_start_year, 'policy', v_application.academic_policy_snapshot,
      'boundAt', v_application.academic_policy_bound_at);
  END IF;

  RETURN jsonb_build_object('success', false, 'code', 'ACADEMIC_POLICY_RECONCILIATION_REQUIRED',
                            'cycleStartYear', v_application.session_start_year);
END $function$;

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

CREATE OR REPLACE FUNCTION public.bus_check_capacity(p_bus_id text, p_shift text DEFAULT 'Morning'::text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object(
    'busId', b.id, 'capacity', b.capacity, 'morningLoad', b.morning_load,
    'eveningLoad', b.evening_load, 'currentMembers', b.current_members,
    'shiftLoad', CASE
        WHEN LOWER(p_shift) = 'evening' THEN b.evening_load
        ELSE b.morning_load END,
    'available', CASE
        WHEN LOWER(p_shift) = 'evening' THEN b.evening_load < b.capacity
        ELSE b.morning_load < b.capacity END
  ) FROM buses b WHERE b.id = p_bus_id;
$function$;

CREATE OR REPLACE FUNCTION public.bus_decrement_capacity(p_bus_id text, p_shift text DEFAULT 'Morning'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_normalized TEXT := LOWER(TRIM(COALESCE(p_shift, 'Morning')));
    v_bus RECORD; v_new_morning INTEGER; v_new_evening INTEGER;
BEGIN
    IF v_normalized NOT IN ('morning', 'evening', 'both') THEN
        RETURN jsonb_build_object('error', 'Invalid student shift: ' || COALESCE(p_shift, 'NULL') || ' (must be Morning, Evening, or Both)');
    END IF;
    SELECT id, capacity, morning_load, evening_load INTO v_bus FROM buses WHERE id = p_bus_id OR bus_number = p_bus_id FOR UPDATE LIMIT 1;
    IF NOT FOUND THEN RETURN jsonb_build_object('error', 'Bus ' || p_bus_id || ' not found'); END IF;
    v_new_morning := GREATEST(0, COALESCE(v_bus.morning_load, 0) - CASE WHEN v_normalized IN ('morning', 'both') THEN 1 ELSE 0 END);
    v_new_evening := GREATEST(0, COALESCE(v_bus.evening_load, 0) - CASE WHEN v_normalized IN ('evening', 'both') THEN 1 ELSE 0 END);
    UPDATE buses SET morning_load = v_new_morning, evening_load = v_new_evening, current_members = v_new_morning + v_new_evening, updated_at = NOW()
    WHERE id = v_bus.id;
    RETURN jsonb_build_object('busId', v_bus.id, 'capacity', v_bus.capacity,
        'morningLoad', v_new_morning, 'eveningLoad', v_new_evening, 'currentMembers', v_new_morning + v_new_evening,
        'oldShiftLoad', CASE WHEN v_normalized = 'evening' THEN v_bus.evening_load ELSE v_bus.morning_load END,
        'newShiftLoad', CASE WHEN v_normalized = 'evening' THEN v_new_evening ELSE v_new_morning END,
        'shift', p_shift, 'success', true);
END;
$function$;

CREATE OR REPLACE FUNCTION public.bus_increment_capacity(p_bus_id text, p_shift text DEFAULT 'Morning'::text, p_enforce_capacity boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_normalized TEXT := LOWER(TRIM(COALESCE(p_shift, 'Morning')));
    v_bus RECORD; v_new_morning INTEGER; v_new_evening INTEGER;
    v_capacity INTEGER; v_morning_load INTEGER; v_evening_load INTEGER;
BEGIN
    IF v_normalized NOT IN ('morning', 'evening', 'both') THEN
        RETURN jsonb_build_object('error', 'Invalid student shift: ' || COALESCE(p_shift, 'NULL') || ' (must be Morning, Evening, or Both)');
    END IF;
    SELECT id, capacity, morning_load, evening_load INTO v_bus FROM buses WHERE id = p_bus_id OR bus_number = p_bus_id FOR UPDATE LIMIT 1;
    IF NOT FOUND THEN RETURN jsonb_build_object('error', 'Bus ' || p_bus_id || ' not found'); END IF;
    
    v_capacity := COALESCE(v_bus.capacity, 0);
    v_morning_load := COALESCE(v_bus.morning_load, 0);
    v_evening_load := COALESCE(v_bus.evening_load, 0);

    IF p_enforce_capacity THEN
        IF v_normalized IN ('morning', 'both') AND v_morning_load >= v_capacity THEN
            RETURN jsonb_build_object('error', 'Bus ' || p_bus_id || ' is at full capacity for morning shift (' || v_morning_load || '/' || v_capacity || ')');
        END IF;
        IF v_normalized IN ('evening', 'both') AND v_evening_load >= v_capacity THEN
            RETURN jsonb_build_object('error', 'Bus ' || p_bus_id || ' is at full capacity for evening shift (' || v_evening_load || '/' || v_capacity || ')');
        END IF;
    END IF;

    v_new_morning := v_morning_load + CASE WHEN v_normalized IN ('morning', 'both') THEN 1 ELSE 0 END;
    v_new_evening := v_evening_load + CASE WHEN v_normalized IN ('evening', 'both') THEN 1 ELSE 0 END;
    UPDATE buses SET morning_load = v_new_morning, evening_load = v_new_evening, current_members = v_new_morning + v_new_evening, updated_at = NOW()
    WHERE id = v_bus.id;

    RETURN jsonb_build_object('busId', v_bus.id, 'capacity', v_bus.capacity,
        'morningLoad', v_new_morning, 'eveningLoad', v_new_evening, 'currentMembers', v_new_morning + v_new_evening,
        'oldShiftLoad', CASE WHEN v_normalized = 'evening' THEN v_bus.evening_load ELSE v_bus.morning_load END,
        'newShiftLoad', CASE WHEN v_normalized = 'evening' THEN v_new_evening ELSE v_new_morning END,
        'shift', p_shift, 'success', true);
END;
$function$;

CREATE OR REPLACE FUNCTION public.cancel_pending_academic_policy_revision(p_revision_id uuid, p_cycle_start_year integer, p_actor text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_target public.academic_policy_revisions%ROWTYPE;
BEGIN
  IF p_revision_id IS NULL OR
     p_cycle_start_year NOT BETWEEN 2000 AND 2200 OR
     COALESCE(length(trim(p_actor)), 0) = 0 THEN
    RETURN jsonb_build_object('success', false, 'code', 'INVALID_ACADEMIC_POLICY');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('academic-policy:' || p_cycle_start_year::TEXT, 0));

  SELECT * INTO v_target
  FROM public.academic_policy_revisions
  WHERE id = p_revision_id
    AND academic_cycle_start_year = p_cycle_start_year
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'ACADEMIC_POLICY_NOT_FOUND');
  END IF;

  IF v_target.status = 'published' AND v_target.effective_from <= v_now THEN
    RETURN jsonb_build_object('success', false, 'code', 'ACADEMIC_POLICY_ALREADY_ACTIVE');
  END IF;

  IF EXISTS (SELECT 1 FROM public.student_profiles WHERE academic_policy_revision_id = p_revision_id) OR
     EXISTS (SELECT 1 FROM public.applications WHERE academic_policy_revision_id = p_revision_id) THEN
    RETURN jsonb_build_object('success', false, 'code', 'ACADEMIC_POLICY_REFERENCED');
  END IF;

  PERFORM set_config('itms.allow_policy_revision_maintenance', 'on', true);
  DELETE FROM public.academic_policy_revisions WHERE id = p_revision_id;

  RETURN jsonb_build_object(
    'success', true,
    'cancelledId', v_target.id,
    'cancelledRevision', v_target.revision,
    'cancelledEffectiveFrom', v_target.effective_from
  );
END $function$;

CREATE OR REPLACE FUNCTION public.cancel_pending_bus_fee_revision(p_revision_id uuid, p_cycle_start_year integer, p_purpose text, p_actor text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_target public.bus_fee_revisions%ROWTYPE;
BEGIN
  IF p_revision_id IS NULL OR
     p_cycle_start_year NOT BETWEEN 2000 AND 2200 OR
     p_purpose NOT IN ('all', 'new_registration', 'renewal') OR
     COALESCE(length(trim(p_actor)), 0) = 0 THEN
    RETURN jsonb_build_object('success', false, 'code', 'INVALID_FEE_REVISION');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('bus-fee:' || p_cycle_start_year::TEXT || ':' || p_purpose, 0));

  SELECT * INTO v_target
  FROM public.bus_fee_revisions
  WHERE id = p_revision_id
    AND academic_cycle_start_year = p_cycle_start_year
    AND purpose = p_purpose
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'FEE_REVISION_NOT_FOUND');
  END IF;

  IF v_target.effective_from <= v_now THEN
    RETURN jsonb_build_object('success', false, 'code', 'FEE_REVISION_ALREADY_ACTIVE');
  END IF;

  PERFORM set_config('itms.allow_fee_revision_maintenance', 'on', true);
  DELETE FROM public.bus_fee_revisions WHERE id = p_revision_id;

  RETURN jsonb_build_object(
    'success', true,
    'cancelledId', v_target.id,
    'cancelledAmount', v_target.amount,
    'cancelledRevision', v_target.revision,
    'cancelledEffectiveFrom', v_target.effective_from
  );
END $function$;

CREATE OR REPLACE FUNCTION public.check_bus_lock(p_bus_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_trip RECORD;
BEGIN
    SELECT trip_id, driver_id, shift, status, start_time, last_heartbeat, expires_at,
           fcm_start_sent, fcm_end_sent INTO v_trip
    FROM active_trips WHERE bus_id = p_bus_id AND status = 'active' LIMIT 1;
    IF NOT FOUND THEN RETURN jsonb_build_object('active', false); END IF;
    RETURN jsonb_build_object('active', true, 'tripId', v_trip.trip_id, 'driverId', v_trip.driver_id,
        'shift', v_trip.shift, 'startTime', v_trip.start_time, 'lastHeartbeat', v_trip.last_heartbeat,
        'expiresAt', v_trip.expires_at, 'fcmStartSent', v_trip.fcm_start_sent, 'fcmEndSent', v_trip.fcm_end_sent);
END;
$function$;

CREATE OR REPLACE FUNCTION public.claim_application_for_activation(p_application_id text, p_lock_id text, p_lease_minutes integer DEFAULT 5)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_app JSONB;
BEGIN
    UPDATE public.applications
    SET processing_lock = p_lock_id,
        processing_started_at = NOW(),
        processing_lease_expires_at = NOW() + (p_lease_minutes || ' minutes')::INTERVAL
    WHERE application_id = p_application_id
      AND state IN ('verified_upcoming', 'pending_seat_allocation')
      AND (processing_lock IS NULL OR processing_lease_expires_at < NOW())
    RETURNING to_jsonb(public.applications.*) INTO v_app;

    RETURN v_app;
END;
$function$;

CREATE OR REPLACE FUNCTION public.claim_due_academic_policy_notifications()
 RETURNS TABLE(id uuid, academic_cycle_start_year integer, revision integer, effective_from timestamp with time zone, policy jsonb, previous_policy jsonb, created_by text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
BEGIN
  PERFORM set_config('itms.allow_policy_revision_maintenance', 'on', true);

  WITH ranked AS (
    SELECT r.id,
           ROW_NUMBER() OVER (PARTITION BY r.academic_cycle_start_year ORDER BY r.effective_from DESC, r.revision DESC) AS rn
    FROM public.academic_policy_revisions r
    WHERE r.status = 'published'
      AND r.effective_from <= v_now
      AND r.notified_at IS NULL
  )
  UPDATE public.academic_policy_revisions p
  SET notified_at = v_now
  FROM ranked rk
  WHERE p.id = rk.id
    AND rk.rn > 1;

  RETURN QUERY
  WITH due AS (
    SELECT r.id
    FROM public.academic_policy_revisions r
    WHERE r.status = 'published'
      AND r.effective_from <= v_now
      AND r.notified_at IS NULL
      AND r.previous_policy IS NOT NULL
    ORDER BY r.effective_from DESC, r.revision DESC
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.academic_policy_revisions p
  SET notified_at = v_now
  FROM due
  WHERE p.id = due.id
  RETURNING p.id, p.academic_cycle_start_year, p.revision, p.effective_from, p.policy, p.previous_policy, p.created_by;
END $function$;

CREATE OR REPLACE FUNCTION public.claim_due_bus_fee_notifications(p_cycle_start_year integer DEFAULT NULL::integer, p_purpose text DEFAULT NULL::text)
 RETURNS TABLE(id uuid, academic_cycle_start_year integer, purpose text, revision integer, amount numeric, previous_amount numeric, effective_from timestamp with time zone, created_by text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
BEGIN
  PERFORM set_config('itms.allow_fee_revision_maintenance', 'on', true);

  -- Mark any superseded matured rows silently first.
  WITH ranked AS (
    SELECT r.id,
           ROW_NUMBER() OVER (PARTITION BY r.academic_cycle_start_year, r.purpose ORDER BY r.effective_from DESC, r.revision DESC) AS rn
    FROM public.bus_fee_revisions r
    WHERE r.effective_from <= v_now
      AND r.notified_at IS NULL
      AND (p_cycle_start_year IS NULL OR r.academic_cycle_start_year = p_cycle_start_year)
      AND (p_purpose IS NULL OR r.purpose = p_purpose)
  )
  UPDATE public.bus_fee_revisions b
  SET notified_at = v_now
  FROM ranked rk
  WHERE b.id = rk.id
    AND rk.rn > 1;

  -- Claim ONLY the active matured row for notification.
  RETURN QUERY
  WITH due AS (
    SELECT r.id
    FROM public.bus_fee_revisions r
    WHERE r.effective_from <= v_now
      AND r.notified_at IS NULL
      AND r.previous_amount IS NOT NULL
      AND (p_cycle_start_year IS NULL OR r.academic_cycle_start_year = p_cycle_start_year)
      AND (p_purpose IS NULL OR r.purpose = p_purpose)
    ORDER BY r.effective_from DESC, r.revision DESC
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.bus_fee_revisions b
  SET notified_at = v_now
  FROM due
  WHERE b.id = due.id
  RETURNING b.id, b.academic_cycle_start_year, b.purpose, b.revision, b.amount, b.previous_amount, b.effective_from, b.created_by;
END $function$;

CREATE OR REPLACE FUNCTION public.claim_pickup_runtime_cleanup()
 RETURNS TABLE(flag_id uuid, bus_id text, lease uuid)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
    WITH pending AS (
        SELECT q.flag_id FROM public.pickup_runtime_cleanup q
        WHERE q.retry_at <= clock_timestamp()
        ORDER BY q.queued_at, q.flag_id
        LIMIT 48 FOR UPDATE SKIP LOCKED
    )
    UPDATE public.pickup_runtime_cleanup q
    SET lease = gen_random_uuid(), retry_at = clock_timestamp() + interval '2 minutes'
    FROM pending p WHERE q.flag_id = p.flag_id
    RETURNING q.flag_id, q.bus_id, q.lease
$function$;

CREATE OR REPLACE FUNCTION public.cleanup_abandoned_application_locks()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_cleaned INTEGER;
BEGIN
    UPDATE public.applications
    SET processing_lock = NULL,
        processing_started_at = NULL,
        processing_lease_expires_at = NULL,
        processing_result = to_jsonb('expired'::text),
        processing_completed_at = NOW()
    WHERE processing_lock IS NOT NULL
      AND processing_lease_expires_at < NOW()
      AND processing_completed_at IS NULL;
    GET DIAGNOSTICS v_cleaned = ROW_COUNT;
    RETURN jsonb_build_object('cleaned', v_cleaned);
END;
$function$;

CREATE OR REPLACE FUNCTION public.cleanup_old_reassignment_logs()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  deleted_count INTEGER := 0;
BEGIN
  WITH ranked AS (
    SELECT id, operation_id, type, created_at,
           ROW_NUMBER() OVER (PARTITION BY type ORDER BY created_at DESC) AS rn
    FROM public.reassignment_logs
  )
  DELETE FROM public.reassignment_logs 
  WHERE id IN (SELECT id FROM ranked WHERE rn > 3);
  
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count;
END;
$function$;

CREATE OR REPLACE FUNCTION public.cleanup_old_trip_history(retention_days integer DEFAULT 365)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  deleted_count INTEGER;
  v_days INTEGER := GREATEST(30, COALESCE(retention_days, 365));
BEGIN
  WITH doomed AS (
    SELECT ctid FROM public.driver_trip_history
    WHERE COALESCE(end_time, created_at) < NOW() - make_interval(days => v_days)
    LIMIT 2000
  )
  DELETE FROM public.driver_trip_history h USING doomed d WHERE h.ctid = d.ctid;
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count;
END;
$function$;

CREATE OR REPLACE FUNCTION public.cleanup_stale_device_sessions()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  deleted_count INTEGER;
BEGIN
  DELETE FROM public.device_sessions
  WHERE (expires_at IS NOT NULL AND expires_at < NOW())
     OR (last_active_at < NOW() - INTERVAL '24 hours')
     OR (last_active < NOW() - INTERVAL '24 hours');
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count;
END;
$function$;

CREATE OR REPLACE FUNCTION public.confirm_pickup_runtime_cleanup(p_flag_id uuid, p_lease uuid)
 RETURNS boolean
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
    WITH confirmed AS (
        DELETE FROM public.pickup_runtime_cleanup q
        WHERE q.flag_id = p_flag_id AND q.lease = p_lease
        RETURNING 1
    )
    SELECT EXISTS (SELECT 1 FROM confirmed)
$function$;

CREATE OR REPLACE FUNCTION public.create_academic_policy_draft(p_cycle_start_year integer, p_effective_from timestamp with time zone, p_policy jsonb, p_actor text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_revision INTEGER;
  v_id UUID;
BEGIN
  IF p_cycle_start_year NOT BETWEEN 2000 AND 2200 OR p_effective_from IS NULL
     OR NOT public.is_valid_academic_policy_json(p_policy) OR COALESCE(length(trim(p_actor)), 0) = 0 THEN
    RETURN jsonb_build_object('success', false, 'code', 'INVALID_ACADEMIC_POLICY');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('academic-policy:' || p_cycle_start_year::TEXT, 0));
  IF EXISTS (SELECT 1 FROM public.academic_policy_revisions
             WHERE academic_cycle_start_year = p_cycle_start_year AND status = 'draft') THEN
    RETURN jsonb_build_object('success', false, 'code', 'ACADEMIC_DRAFT_EXISTS');
  END IF;
  SELECT COALESCE(MAX(revision), 0) + 1 INTO v_revision
  FROM public.academic_policy_revisions
  WHERE academic_cycle_start_year = p_cycle_start_year;

  INSERT INTO public.academic_policy_revisions (
    academic_cycle_start_year, revision, status, effective_from, policy, created_by
  ) VALUES (
    p_cycle_start_year, v_revision, 'draft', p_effective_from, p_policy, p_actor
  ) RETURNING id INTO v_id;

  RETURN jsonb_build_object('success', true, 'id', v_id, 'revision', v_revision, 'draftVersion', 1);
END $function$;

CREATE OR REPLACE FUNCTION public.create_application_draft_with_policy(p_application jsonb, p_cycle_start_year integer, p_policy_revision_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_application public.applications%ROWTYPE;
  v_policy public.academic_policy_revisions%ROWTYPE;
BEGIN
  IF p_cycle_start_year NOT BETWEEN 2000 AND 2200 THEN
    RETURN jsonb_build_object('success', false, 'code', 'INVALID_ACADEMIC_CYCLE');
  END IF;
  v_application := jsonb_populate_record(NULL::public.applications, p_application);
  IF COALESCE(v_application.application_id, '') = '' OR COALESCE(v_application.applicant_uid, '') = '' THEN
    RETURN jsonb_build_object('success', false, 'code', 'INVALID_APPLICATION');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('academic-policy:' || p_cycle_start_year::TEXT, 0));
  IF p_policy_revision_id IS NULL THEN
    SELECT * INTO v_policy
    FROM public.academic_policy_revisions
    WHERE academic_cycle_start_year = p_cycle_start_year
      AND status = 'published' AND effective_from <= transaction_timestamp()
    ORDER BY effective_from DESC, revision DESC LIMIT 1;
  ELSE
    SELECT * INTO v_policy
    FROM public.academic_policy_revisions
    WHERE id = p_policy_revision_id AND academic_cycle_start_year = p_cycle_start_year
      AND status = 'published' AND effective_from <= transaction_timestamp();
  END IF;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'ACADEMIC_POLICY_MISSING', 'cycleStartYear', p_cycle_start_year);
  END IF;

  v_application.session_start_year := p_cycle_start_year;
  v_application.academic_policy_revision_id := v_policy.id;
  v_application.academic_policy_snapshot := v_policy.policy;
  v_application.academic_policy_bound_at := transaction_timestamp();
  INSERT INTO public.applications SELECT v_application.*;

  RETURN jsonb_build_object('success', true, 'applicationId', v_application.application_id,
    'policyRevisionId', v_policy.id, 'policyRevision', v_policy.revision,
    'policy', v_policy.policy, 'effectiveFrom', v_policy.effective_from);
EXCEPTION WHEN unique_violation THEN
  RETURN jsonb_build_object('success', false, 'code', 'APPLICATION_ALREADY_EXISTS');
END $function$;

CREATE OR REPLACE FUNCTION public.delete_route_cascade_v1(p_route_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_buses_cleaned    INTEGER := 0;
    v_students_cleaned INTEGER := 0;
    v_route_deleted    INTEGER := 0;
    v_affected_buses   TEXT[];
    v_bus_id           TEXT;
BEGIN
    IF p_route_id IS NULL OR p_route_id = '' THEN
        RETURN jsonb_build_object('success', false, 'error', 'p_route_id is required');
    END IF;

    -- F-FLT-03: Block route deletion while any active trip is running on this route or its buses
    IF EXISTS (
        SELECT 1 FROM public.active_trips t
        WHERE t.status = 'active'
          AND t.expires_at > NOW()
          AND (
              t.route_id = p_route_id
              OR t.bus_id IN (SELECT b.id FROM public.buses b WHERE b.route_id = p_route_id)
          )
    ) THEN
        RETURN jsonb_build_object(
            'success', false,
            'status', 409,
            'error', 'Cannot delete route while an active trip is in progress on this route.'
        );
    END IF;

    -- H-6 FIX: Block route deletion while active seat-holding students remain assigned to this route or its buses
    IF EXISTS (
        SELECT 1 FROM public.student_profiles sp
        WHERE sp.status = 'active'
          AND sp.seat_released_at IS NULL
          AND (
              sp.route_id = p_route_id
              OR sp.bus_id IN (SELECT b.id FROM public.buses b WHERE b.route_id = p_route_id)
          )
    ) THEN
        RETURN jsonb_build_object(
            'success', false,
            'status', 409,
            'error', 'Cannot delete route while active seat-holding students are assigned to it. Reassign students first.'
        );
    END IF;

    SELECT ARRAY_AGG(id) INTO v_affected_buses FROM public.buses WHERE route_id = p_route_id;

    UPDATE public.buses
    SET route_id = NULL, route_name = NULL, updated_at = NOW()
    WHERE route_id = p_route_id;
    GET DIAGNOSTICS v_buses_cleaned = ROW_COUNT;

    UPDATE public.driver_profiles
    SET route_id = NULL, assigned_route_id = NULL, updated_at = NOW()
    WHERE route_id = p_route_id OR assigned_route_id = p_route_id;

    UPDATE public.student_profiles
    SET route_id = NULL, bus_id = NULL, stop_name = NULL, updated_at = NOW()
    WHERE route_id = p_route_id;
    GET DIAGNOSTICS v_students_cleaned = ROW_COUNT;

    -- Recalculate loads on affected buses so capacity counters do not stay inflated
    IF v_affected_buses IS NOT NULL THEN
        FOREACH v_bus_id IN ARRAY v_affected_buses LOOP
            UPDATE public.buses b
            SET morning_load = COALESCE((
                    SELECT COUNT(*) FROM public.student_profiles sp
                    WHERE sp.bus_id = b.id AND sp.status = 'active' AND sp.seat_released_at IS NULL
                      AND LOWER(COALESCE(sp.shift, 'morning')) IN ('morning', 'both')
                ), 0),
                evening_load = COALESCE((
                    SELECT COUNT(*) FROM public.student_profiles sp
                    WHERE sp.bus_id = b.id AND sp.status = 'active' AND sp.seat_released_at IS NULL
                      AND LOWER(COALESCE(sp.shift, 'morning')) IN ('evening', 'both')
                ), 0),
                updated_at = NOW()
            WHERE b.id = v_bus_id;

            UPDATE public.buses SET current_members = morning_load + evening_load WHERE id = v_bus_id;
        END LOOP;
    END IF;

    DELETE FROM public.routes WHERE id = p_route_id;
    GET DIAGNOSTICS v_route_deleted = ROW_COUNT;

    IF v_route_deleted = 0 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Route not found: ' || p_route_id);
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'routeId', p_route_id,
        'busesCleaned', v_buses_cleaned,
        'studentsCleaned', v_students_cleaned
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.delete_student_cascade_v1(p_student_uid text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_notifications_deleted  INTEGER := 0;
    v_waiting_flags_deleted  INTEGER := 0;
    v_fcm_deleted            INTEGER := 0;
    v_applications_deleted   INTEGER := 0;
    v_student_deleted        INTEGER := 0;
    v_user_deleted           INTEGER := 0;
    v_student_bus_id         TEXT;
    v_student_shift          TEXT;
    v_student_seat_released  TIMESTAMPTZ;
    v_student_status         TEXT;
    v_student_valid_until    TIMESTAMPTZ;
BEGIN
    IF p_student_uid IS NULL OR p_student_uid = '' THEN
        RETURN jsonb_build_object('success', false, 'error', 'p_student_uid is required');
    END IF;

    -- 1. Acquire row lock FOR UPDATE first to serialize against concurrent renewal transactions (CRON-02)
    SELECT bus_id, shift, seat_released_at, status, valid_until
    INTO v_student_bus_id, v_student_shift, v_student_seat_released, v_student_status, v_student_valid_until
    FROM public.student_profiles 
    WHERE uid = p_student_uid 
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', true, 'already_deleted', true);
    END IF;

    -- 2. Concurrency guard (CRON-02): Check the authoritative locked row state.
    -- If a renewal committed immediately before or during this RPC, abort to prevent account destruction.
    IF v_student_status = 'active' AND (v_student_valid_until IS NULL OR v_student_valid_until > NOW()) THEN
        RETURN jsonb_build_object('success', false, 'error', 'ACTIVE_STUDENT_ABORT_DELETE');
    END IF;

    -- 3. Also check if an active renewal application exists under row lock
    IF EXISTS (
        SELECT 1 FROM public.applications 
        WHERE applicant_uid = p_student_uid 
          AND application_type IN ('renewal', 'renewal_after_soft_block')
          AND state IN ('approved', 'submitted', 'verified')
    ) THEN
        RETURN jsonb_build_object('success', false, 'error', 'ACTIVE_RENEWAL_APP_ABORT_DELETE');
    END IF;

    -- 4. Decrement bus capacity atomically if student held an unreleased seat (CRON-05)
    IF v_student_bus_id IS NOT NULL AND v_student_seat_released IS NULL THEN
        UPDATE public.buses
        SET morning_load   = GREATEST(0, morning_load - CASE WHEN LOWER(TRIM(COALESCE(v_student_shift, 'Morning'))) = 'morning' THEN 1 ELSE 0 END),
            evening_load   = GREATEST(0, evening_load - CASE WHEN LOWER(TRIM(COALESCE(v_student_shift, 'Morning'))) = 'evening' THEN 1 ELSE 0 END),
            current_members = GREATEST(0, current_members - 1),
            updated_at     = NOW()
        WHERE id = v_student_bus_id OR bus_number = v_student_bus_id;
    END IF;

    -- 1. Notifications (recipient or sender)
    DELETE FROM public.notifications
    WHERE sender_user_id = p_student_uid
       OR recipient_ids @> ARRAY[p_student_uid];
    GET DIAGNOSTICS v_notifications_deleted = ROW_COUNT;

    -- 2. Waiting flags
    DELETE FROM public.waiting_flags WHERE student_uid = p_student_uid;
    GET DIAGNOSTICS v_waiting_flags_deleted = ROW_COUNT;

    -- 3. FCM tokens
    DELETE FROM public.fcm_tokens WHERE user_id = p_student_uid;
    GET DIAGNOSTICS v_fcm_deleted = ROW_COUNT;

    -- 4. Applications
    DELETE FROM public.applications WHERE applicant_uid = p_student_uid;
    GET DIAGNOSTICS v_applications_deleted = ROW_COUNT;

    -- 5. Student profile
    DELETE FROM public.student_profiles WHERE uid = p_student_uid;
    GET DIAGNOSTICS v_student_deleted = ROW_COUNT;

    -- 6. User record (last — FK target)
    DELETE FROM public.users WHERE uid = p_student_uid;
    GET DIAGNOSTICS v_user_deleted = ROW_COUNT;

    RETURN jsonb_build_object(
        'success',              true,
        'student_uid',          p_student_uid,
        'notifications_deleted', v_notifications_deleted,
        'waiting_flags_deleted', v_waiting_flags_deleted,
        'fcm_deleted',          v_fcm_deleted,
        'applications_deleted', v_applications_deleted,
        'student_deleted',      v_student_deleted,
        'user_deleted',         v_user_deleted
    );
EXCEPTION WHEN OTHERS THEN
    RAISE;
END;
$function$;

CREATE OR REPLACE FUNCTION public.end_registered_trip(p_trip_id text, p_bus_id text, p_driver_id text, p_min_duration_seconds integer, p_ended_reason text, p_device_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_bus text; t public.active_trips;
BEGIN
    IF NULLIF(btrim(p_device_id),'') IS NULL THEN
        RETURN jsonb_build_object('success',false,'error','A registered device is required','status',409);
    END IF;
    SELECT bus_id INTO v_bus FROM public.active_trips WHERE trip_id::text=p_trip_id;
    IF FOUND THEN
        PERFORM id FROM public.buses WHERE id=v_bus FOR UPDATE;
        SELECT * INTO t FROM public.active_trips WHERE trip_id::text=p_trip_id AND bus_id=v_bus FOR UPDATE;
        IF FOUND THEN
            IF t.driver_id IS DISTINCT FROM p_driver_id OR (t.device_id IS NOT NULL AND t.device_id IS DISTINCT FROM p_device_id) THEN
                RETURN jsonb_build_object('success',false,'error','The device does not own this trip','status',409);
            END IF;
            PERFORM 1 FROM public.device_sessions WHERE user_id=p_driver_id AND feature='driver_location_share'
                AND device_id=p_device_id AND expires_at > clock_timestamp() FOR SHARE;
            IF NOT FOUND THEN
                RETURN jsonb_build_object('success',false,'error','The device registration is missing, expired, or revoked','status',409);
            END IF;
        END IF;
    END IF;
    RETURN public.end_trip_atomically(p_trip_id,p_bus_id,p_driver_id,p_min_duration_seconds,p_ended_reason);
END;
$function$;

CREATE OR REPLACE FUNCTION public.end_trip_atomically(p_trip_id text, p_bus_id text, p_driver_id text DEFAULT NULL::text, p_min_duration_seconds integer DEFAULT 0, p_ended_reason text DEFAULT 'completed'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_trip          RECORD;
    v_now           TIMESTAMPTZ := NOW();
    v_dur_sec       INTEGER;
    v_status        TEXT := 'completed';
    v_reason        TEXT := COALESCE(NULLIF(p_ended_reason, ''), 'completed');
    v_removed_flags jsonb;
    v_bus_id text;
    v_trip_id uuid;
BEGIN
    IF NULLIF(p_trip_id, '') IS NOT NULL THEN
        IF p_trip_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
            RETURN jsonb_build_object('success', false, 'error', 'Invalid trip identifier', 'status', 409);
        END IF;
        v_trip_id := p_trip_id::uuid;
        SELECT bus_id INTO v_bus_id FROM public.active_trips WHERE trip_id = v_trip_id;
    ELSE
        SELECT id INTO v_bus_id FROM public.buses
        WHERE id IN (p_bus_id, REPLACE(p_bus_id, 'bus_', ''), 'bus_' || REPLACE(p_bus_id, 'bus_', ''))
        ORDER BY (id = p_bus_id) DESC, id LIMIT 1;
    END IF;

    IF v_bus_id IS NULL THEN
        RETURN jsonb_build_object('success', true, 'alreadyEnded', true);
    END IF;
    IF NULLIF(p_bus_id, '') IS NOT NULL AND v_bus_id NOT IN (
        p_bus_id, REPLACE(p_bus_id, 'bus_', ''), 'bus_' || REPLACE(p_bus_id, 'bus_', '')
    ) THEN
        RETURN jsonb_build_object('success', false, 'error', 'Trip mismatch for this bus', 'status', 409);
    END IF;

    PERFORM id FROM public.buses WHERE id = v_bus_id FOR UPDATE;
    SELECT * INTO v_trip FROM public.active_trips
    WHERE bus_id = v_bus_id AND (v_trip_id IS NULL OR trip_id = v_trip_id)
    FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', true, 'alreadyEnded', true);
    END IF;
    v_now := clock_timestamp();

    -- F-TRP-01: Validate driver ownership when p_driver_id is supplied
    IF p_driver_id IS NOT NULL AND p_driver_id <> '' AND v_trip.driver_id <> p_driver_id THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Forbidden: trip is owned by a different driver',
            'status', 403
        );
    END IF;

    v_dur_sec := GREATEST(0, EXTRACT(EPOCH FROM (v_now - v_trip.start_time))::INTEGER);
    IF p_min_duration_seconds > 0 AND v_dur_sec < p_min_duration_seconds THEN
        v_status := 'cancelled';
    END IF;

    DELETE FROM public.active_trips WHERE trip_id = v_trip.trip_id;

    WITH removed AS (
        DELETE FROM public.waiting_flags WHERE trip_id = v_trip.trip_id::text
        RETURNING id, student_uid, bus_id, status
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'student_uid', student_uid, 'bus_id', bus_id)), '[]'::jsonb)
    INTO v_removed_flags
    FROM removed
    WHERE status IN ('raised', 'waiting', 'acknowledged');

    UPDATE public.driver_profiles
    SET trip_active = false, active_trip_id = NULL, updated_at = v_now
    WHERE uid = v_trip.driver_id AND active_trip_id = v_trip.trip_id::text;

    UPDATE public.buses
    SET active_driver_id = NULL,
        active_trip_id   = NULL,
        last_ended_at    = v_now,
        updated_at       = v_now
    WHERE id = v_trip.bus_id AND active_trip_id = v_trip.trip_id::text;

    INSERT INTO public.driver_trip_history (
        trip_id, bus_id, driver_id, route_id, shift, status,
        start_time, end_time, duration_seconds, ended_reason, created_at
    ) VALUES (
        v_trip.trip_id, v_trip.bus_id, v_trip.driver_id, v_trip.route_id, v_trip.shift,
        v_status, v_trip.start_time, v_now, v_dur_sec, v_reason, v_now
    ) ON CONFLICT (trip_id) DO NOTHING;

    RETURN jsonb_build_object(
        'success', true,
        'tripId', v_trip.trip_id,
        'busId', v_trip.bus_id,
        'driverId', v_trip.driver_id,
        'routeId', v_trip.route_id,
        'removedFlags', v_removed_flags,
        'durationSeconds', v_dur_sec,
        'status', v_status
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.enqueue_trip_notification()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_event text := TG_ARGV[0];
BEGIN
    IF v_event='end' THEN
        IF COALESCE(NEW.ended_reason,'') NOT IN ('completed', 'short_trip') THEN RETURN NEW; END IF;
    END IF;
    INSERT INTO public.trip_notification_jobs (trip_id,event,bus_id,route_id,shift)
    VALUES (NEW.trip_id,v_event,NEW.bus_id,NEW.route_id,NEW.shift)
    ON CONFLICT DO NOTHING;
    RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.execute_reassignment_rollback(p_operation_id text, p_actor_id text, p_actor_label text, p_changes jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_orig_status     TEXT;
    v_orig_changes    JSONB;
    v_changes_array   JSONB;
    v_change          JSONB;
    v_collection      TEXT;
    v_doc_id          TEXT;
    v_before          JSONB;
    v_after           JSONB;
    v_student_row     RECORD;
    v_target_route_id TEXT;
    v_reverted_docs   TEXT[] := ARRAY[]::TEXT[];
    v_affected_buses  TEXT[] := ARRAY[]::TEXT[];
    v_bus_id_item     TEXT;
    v_row_updated     INTEGER;
    v_morning_load    INTEGER;
    v_evening_load    INTEGER;
    v_bus_capacity    INTEGER;
    v_rolled_back_count INTEGER := 0;
BEGIN
    IF jsonb_typeof(p_changes) = 'string' THEN
        v_changes_array := (p_changes#>>'{}')::jsonb;
    ELSE
        v_changes_array := p_changes;
    END IF;

    SELECT status, changes INTO v_orig_status, v_orig_changes
    FROM public.reassignment_logs
    WHERE operation_id = p_operation_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Original reassignment log not found');
    END IF;

    IF v_orig_status = 'rolled_back' THEN
        RETURN jsonb_build_object('success', true, 'message', 'Reassignment already rolled back', 'reverted_docs', '[]'::jsonb);
    END IF;

    IF v_orig_status <> 'committed' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Only committed reassignments can be rolled back');
    END IF;

    -- Collect all affected bus IDs across before and after snapshots
    FOR v_change IN SELECT jsonb_array_elements(v_changes_array) LOOP
        v_before := v_change->'before';
        v_after := v_change->'after';
        IF v_before ? 'busId' OR v_before ? 'bus_id' THEN
            v_affected_buses := array_append(v_affected_buses, COALESCE(v_before->>'busId', v_before->>'bus_id'));
        END IF;
        IF v_after ? 'busId' OR v_after ? 'bus_id' THEN
            v_affected_buses := array_append(v_affected_buses, COALESCE(v_after->>'busId', v_after->>'bus_id'));
        END IF;
    END LOOP;

    -- FIX 7: Step 3 (Lock Students First): Lock all affected student_profiles rows in ascending uid order
    PERFORM uid
    FROM public.student_profiles
    WHERE uid IN (
        SELECT DISTINCT elem->>'docId'
        FROM jsonb_array_elements(v_changes_array) AS elem
        WHERE elem->>'collection' = 'students' AND elem->>'docId' IS NOT NULL
    )
    ORDER BY uid ASC
    FOR UPDATE;

    -- FIX 7: Step 4 (Lock Buses Second): Lock all affected buses rows in ascending id order
    IF v_affected_buses IS NOT NULL AND array_length(v_affected_buses, 1) > 0 THEN
        PERFORM id
        FROM buses
        WHERE id IN (SELECT DISTINCT x FROM unnest(v_affected_buses) AS x WHERE x IS NOT NULL AND x <> '')
        ORDER BY id ASC
        FOR UPDATE;
    END IF;

    -- Verify preconditions for all target students
    FOR v_change IN SELECT jsonb_array_elements(v_changes_array) LOOP
        v_collection := v_change->>'collection';
        v_doc_id := v_change->>'docId';
        v_after := v_change->'after';

        IF v_collection = 'students' THEN
            SELECT bus_id, shift INTO v_student_row
            FROM public.student_profiles
            WHERE uid = v_doc_id
            FOR UPDATE;

            IF NOT FOUND THEN
                RETURN jsonb_build_object('success', false, 'error', 'Precondition failed: Student ' || v_doc_id || ' no longer exists');
            END IF;

            IF (v_after ? 'busId' OR v_after ? 'bus_id') AND COALESCE(v_student_row.bus_id, '') <> COALESCE(v_after->>'busId', v_after->>'bus_id', '') THEN
                RETURN jsonb_build_object('success', false, 'error', 'Precondition failed: Student ' || v_doc_id || ' busId has changed since the reassignment');
            END IF;
        END IF;
    END LOOP;

    -- Perform rollback on student records (verify bus still supports restored shift)
    FOR v_change IN SELECT jsonb_array_elements(v_changes_array) LOOP
        v_collection := v_change->>'collection';
        v_doc_id := v_change->>'docId';
        v_before := v_change->'before';

        IF v_collection = 'students' THEN
            DECLARE
                v_restore_bus_id TEXT := COALESCE(v_before->>'busId', v_before->>'bus_id');
                v_restore_shift  TEXT := LOWER(TRIM(COALESCE(v_before->>'shift', '')));
                v_bus_shift      TEXT;
            BEGIN
                SELECT route_id, shift INTO v_target_route_id, v_bus_shift FROM buses WHERE id = v_restore_bus_id;
                IF NOT FOUND THEN
                    RAISE EXCEPTION 'ROLLBACK_BUS_NOT_FOUND: Original bus % no longer exists', v_restore_bus_id;
                END IF;
                IF v_restore_shift IN ('morning', 'evening') AND (
                    (LOWER(TRIM(COALESCE(v_bus_shift, 'both'))) = 'morning' AND v_restore_shift = 'evening')
                    OR (LOWER(TRIM(COALESCE(v_bus_shift, 'both'))) = 'evening' AND v_restore_shift = 'morning')
                ) THEN
                    RAISE EXCEPTION 'SHIFT_MISMATCH: Bus % no longer operates in % shift for rollback', v_restore_bus_id, v_restore_shift;
                END IF;

                UPDATE public.student_profiles
                SET bus_id = v_restore_bus_id,
                    route_id = COALESCE(v_target_route_id, v_before->>'routeId', v_before->>'route_id', route_id),
                    shift = COALESCE(v_before->>'shift', shift),
                    stop_name = COALESCE(v_before->>'stopName', v_before->>'stop_name', stop_name),
                    updated_at = NOW()
                WHERE uid = v_doc_id;
            END;

            GET DIAGNOSTICS v_row_updated = ROW_COUNT;
            IF v_row_updated > 0 THEN
                v_reverted_docs := array_append(v_reverted_docs, v_doc_id);
                v_rolled_back_count := v_rolled_back_count + 1;
            END IF;
        END IF;
    END LOOP;

    -- Recalculate capacity loads and enforce capacity limits for all affected buses (prevents rollback overbooking)
    IF v_affected_buses IS NOT NULL AND array_length(v_affected_buses, 1) > 0 THEN
        FOREACH v_bus_id_item IN ARRAY (SELECT ARRAY_AGG(DISTINCT x) FROM unnest(v_affected_buses) AS x WHERE x IS NOT NULL AND x <> '') LOOP
            SELECT
                COUNT(*) FILTER (WHERE LOWER(TRIM(shift)) = 'morning' AND seat_released_at IS NULL AND status IN ('active', 'soft_blocked', 'pending_deletion')),
                COUNT(*) FILTER (WHERE LOWER(TRIM(shift)) = 'evening' AND seat_released_at IS NULL AND status IN ('active', 'soft_blocked', 'pending_deletion'))
            INTO v_morning_load, v_evening_load
            FROM public.student_profiles
            WHERE bus_id = v_bus_id_item;

            SELECT capacity INTO v_bus_capacity FROM public.buses WHERE id = v_bus_id_item;

            IF v_bus_capacity IS NOT NULL AND v_bus_capacity > 0 THEN
                IF v_morning_load > v_bus_capacity OR v_evening_load > v_bus_capacity THEN
                    RAISE EXCEPTION 'CAPACITY_EXCEEDED: Rollback aborted because bus % would exceed capacity (%/% morning, %/% evening)',
                        v_bus_id_item, v_morning_load, v_bus_capacity, v_evening_load, v_bus_capacity;
                END IF;
            END IF;

            UPDATE public.buses
            SET morning_load = v_morning_load,
                evening_load = v_evening_load,
                current_members = v_morning_load + v_evening_load,
                updated_at = NOW()
            WHERE id = v_bus_id_item;
        END LOOP;
    END IF;

    -- Mark reassignment log as rolled_back
    UPDATE public.reassignment_logs
    SET status = 'rolled_back',
        rolled_back_at = NOW(),
        rolled_back_by = p_actor_id,
        meta = jsonb_set(
            jsonb_set(COALESCE(meta, '{}'::jsonb), '{rolledBackAt}', to_jsonb(NOW())),
            '{actorLabel}', to_jsonb(p_actor_label)
        ),
        updated_at = NOW()
    WHERE operation_id = p_operation_id;

    RETURN jsonb_build_object(
        'success', true,
        'rolled_back_count', v_rolled_back_count,
        'reverted_docs', to_jsonb(v_reverted_docs)
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.expire_waiting_flag_batch()
 RETURNS TABLE(id uuid, bus_id text, student_uid text)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
    WITH eligible AS (
        SELECT f.id FROM public.waiting_flags f
        WHERE f.status IN ('raised','waiting','acknowledged')
          AND (f.expires_at < now() OR f.created_at < now() - interval '2 hours')
        ORDER BY f.created_at, f.id
        LIMIT 48 FOR UPDATE SKIP LOCKED
    )
    UPDATE public.waiting_flags f SET status = 'expired'
    FROM eligible e WHERE f.id = e.id
    RETURNING f.id, f.bus_id, f.student_uid
$function$;

CREATE OR REPLACE FUNCTION public.expire_waiting_flags()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_expired INTEGER;
BEGIN
  UPDATE public.waiting_flags
  SET status = 'expired'
  WHERE status IN ('raised', 'waiting', 'acknowledged')
     AND (
       (expires_at IS NOT NULL AND expires_at < NOW())
       OR (created_at < NOW() - INTERVAL '2 hours')
     );
  GET DIAGNOSTICS v_expired = ROW_COUNT;
  RETURN v_expired;
END;
$function$;

CREATE OR REPLACE FUNCTION public.extend_registered_trip_lock(p_trip_id text, p_driver_id text, p_bus_id text, p_ttl_seconds integer, p_device_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE t public.active_trips;
BEGIN
    SELECT * INTO t FROM public.active_trips WHERE trip_id::text=p_trip_id FOR UPDATE;
    IF NOT FOUND OR t.driver_id IS DISTINCT FROM p_driver_id OR t.device_id IS DISTINCT FROM p_device_id
        OR NULLIF(btrim(p_device_id),'') IS NULL THEN
        RETURN jsonb_build_object('success',false,'error','The device does not own this trip','status',409);
    END IF;
    PERFORM 1 FROM public.device_sessions WHERE user_id=p_driver_id AND feature='driver_location_share'
        AND device_id=p_device_id AND expires_at > clock_timestamp() FOR SHARE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success',false,'error','The device registration is missing, expired, or revoked','status',409);
    END IF;
    RETURN public.extend_trip_lock(p_trip_id,p_driver_id,p_bus_id,p_ttl_seconds);
END;
$function$;

CREATE OR REPLACE FUNCTION public.extend_trip_lock(p_trip_id text, p_driver_id text, p_bus_id text, p_ttl_seconds integer DEFAULT 600)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_trip RECORD;
    v_now TIMESTAMPTZ;
    v_updated BOOLEAN := false;
BEGIN
    IF p_trip_id IS NULL OR p_trip_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Active trip not found');
    END IF;

    SELECT trip_id, bus_id, device_id, last_heartbeat, expires_at INTO v_trip
    FROM public.active_trips
    WHERE trip_id = p_trip_id::uuid
      AND driver_id = p_driver_id
      AND bus_id IN (p_bus_id, REPLACE(p_bus_id, 'bus_', ''), 'bus_' || REPLACE(p_bus_id, 'bus_', ''))
      AND status = 'active'
    FOR UPDATE;
    v_now := clock_timestamp();

    IF NOT FOUND OR v_trip.expires_at <= v_now THEN
        RETURN jsonb_build_object('success', false, 'error', 'Active trip not found');
    END IF;

    IF v_trip.last_heartbeat <= v_now - interval '45 seconds' THEN
        UPDATE public.active_trips
        SET last_heartbeat = v_now,
            expires_at = GREATEST(expires_at, v_now + make_interval(secs => p_ttl_seconds))
        WHERE trip_id = v_trip.trip_id
        RETURNING last_heartbeat, expires_at INTO v_trip.last_heartbeat, v_trip.expires_at;
        v_updated := true;
    END IF;
    RETURN jsonb_build_object(
        'success', true, 'updated', v_updated,
        'busId', v_trip.bus_id, 'deviceId', v_trip.device_id,
        'lastHeartbeat', v_trip.last_heartbeat, 'expiresAt', v_trip.expires_at
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.finalize_application_approval(p_application_id text, p_approver_uid text, p_student_data jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_app RECORD;
    v_updated INTEGER;
    v_deleted INTEGER;
    v_student_updated INTEGER;
BEGIN
    SELECT application_id, application_type, applicant_uid,
           processing_lock, processing_lease_expires_at
    INTO v_app
    FROM applications
    WHERE application_id = p_application_id
      AND processing_lock = p_approver_uid
      AND processing_lease_expires_at > NOW();

    IF v_app IS NULL THEN
        IF EXISTS(SELECT 1 FROM applications WHERE application_id = p_application_id) THEN
            IF EXISTS(SELECT 1 FROM applications
                WHERE application_id = p_application_id AND state = 'approved'
                  AND application_type IN ('renewal', 'renewal_after_soft_block'))
            THEN
                RETURN jsonb_build_object('success', true, 'finalized', false, 'already_finalized', true, 'application_id', p_application_id);
            END IF;
            RETURN jsonb_build_object('success', false, 'status', 409, 'error', 'Invalid or expired processing lease');
        ELSE
            RETURN jsonb_build_object('success', true, 'finalized', false, 'already_finalized', true, 'application_id', p_application_id);
        END IF;
    END IF;

    IF v_app.application_type IN ('renewal', 'renewal_after_soft_block') THEN
        IF p_student_data IS NOT NULL AND v_app.applicant_uid IS NOT NULL THEN
            UPDATE student_profiles SET
                valid_until = COALESCE((p_student_data->>'valid_until')::TIMESTAMPTZ, valid_until),
                status = COALESCE(p_student_data->>'status', status),
                session_end_year = COALESCE((p_student_data->>'session_end_year')::INTEGER, session_end_year),
                session_duration = COALESCE(p_student_data->>'session_duration', session_duration),
                soft_block = COALESCE((p_student_data->>'soft_block')::TIMESTAMPTZ, soft_block),
                hard_block = COALESCE((p_student_data->>'hard_block')::TIMESTAMPTZ, hard_block),
                last_processed_application_id = p_application_id
            WHERE uid = v_app.applicant_uid;
            GET DIAGNOSTICS v_student_updated = ROW_COUNT;
            IF v_student_updated != 1 THEN
                RAISE EXCEPTION 'Expected to update exactly 1 student_profiles row for uid=%, got %', v_app.applicant_uid, v_student_updated;
            END IF;
        END IF;

        UPDATE applications SET state = 'approved', approved_at = NOW(), approved_by = p_approver_uid,
            processing_lock = NULL, processing_started_at = NULL, processing_lease_expires_at = NULL,
            processing_result = to_jsonb('success'::text), processing_completed_at = NOW()
        WHERE application_id = p_application_id AND processing_lock = p_approver_uid;
        GET DIAGNOSTICS v_updated = ROW_COUNT;
        IF v_updated != 1 THEN
            RAISE EXCEPTION 'Expected to update exactly 1 application row for id=%, got %', p_application_id, v_updated;
        END IF;

        RETURN jsonb_build_object('success', true, 'finalized', true, 'already_finalized', false,
            'application_id', p_application_id, 'student_updated', p_student_data IS NOT NULL, 'action', 'state_updated_to_approved');
    ELSE
        DELETE FROM applications WHERE application_id = p_application_id AND processing_lock = p_approver_uid;
        GET DIAGNOSTICS v_deleted = ROW_COUNT;
        IF v_deleted = 1 THEN
            RETURN jsonb_build_object('success', true, 'finalized', true, 'already_finalized', false, 'application_id', p_application_id, 'action', 'deleted');
        ELSE
            RETURN jsonb_build_object('success', false, 'status', 409, 'error', 'Failed to delete application');
        END IF;
    END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.finalize_application_rejection(p_application_id text, p_rejector_uid text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_deleted INTEGER; v_exists BOOLEAN;
BEGIN
    DELETE FROM applications WHERE application_id = p_application_id AND processing_lock = p_rejector_uid AND processing_lease_expires_at > NOW();
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    IF v_deleted = 1 THEN
        RETURN jsonb_build_object('success', true, 'finalized', true, 'already_finalized', false, 'application_id', p_application_id);
    END IF;
    SELECT EXISTS(SELECT 1 FROM applications WHERE application_id = p_application_id) INTO v_exists;
    IF NOT v_exists THEN
        RETURN jsonb_build_object('success', true, 'finalized', false, 'already_finalized', true, 'application_id', p_application_id);
    END IF;
    RETURN jsonb_build_object('success', false, 'status', 409, 'error', 'Invalid or expired processing lease');
END;
$function$;

CREATE OR REPLACE FUNCTION public.fleet_utilization_counts()
 RETURNS TABLE(registered bigint, operational bigint, on_trip bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
    SELECT count(*),
           count(*) FILTER (WHERE b.status = 'active'),
           count(*) FILTER (WHERE b.status = 'active' AND t.trip_id IS NOT NULL)
    FROM public.buses b
    LEFT JOIN public.active_trips t
        ON t.trip_id::text = b.active_trip_id
        AND t.bus_id = b.id
        AND t.status = 'active'
        AND t.expires_at > statement_timestamp();
$function$;

CREATE OR REPLACE FUNCTION public.get_application_counts()
 RETURNS TABLE(pending_apps bigint, verification_apps bigint, renewal_apps bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
    SELECT
        COUNT(*) FILTER (WHERE state IN ('draft', 'submitted'))                               AS pending_apps,
        COUNT(*) FILTER (WHERE state IN ('awaiting_verification', 'verified'))                AS verification_apps,
        COUNT(*) FILTER (WHERE application_type IN ('renewal', 'renewal_after_soft_block')
                           AND state NOT IN ('approved', 'rejected'))                         AS renewal_apps
    FROM public.applications;
$function$;

CREATE OR REPLACE FUNCTION public.get_archived_pickup_boarding(p_flag_id uuid, p_student_uid text)
 RETURNS TABLE(flag_id uuid, trip_id uuid, recorded_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
    SELECT o.flag_id,o.trip_id,o.recorded_at FROM public.pickup_boarding_outcomes o
    JOIN public.driver_trip_history h ON h.trip_id=o.trip_id
    WHERE o.flag_id=p_flag_id AND o.student_uid=p_student_uid
$function$;

CREATE OR REPLACE FUNCTION public.get_payment_analytics_aggregates()
 RETURNS TABLE(total_payments bigint, completed_payments bigint, pending_payments bigint, duplicate_refund_count bigint, unresolved_review_count bigint, refund_denied_count bigint, total_revenue numeric, online_payments bigint, offline_payments bigint)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.payments
    WHERE (status = 'Completed' OR LOWER(status) = 'completed')
      AND (
        amount IS NULL OR amount <= 0 OR amount * 100 <> ROUND(amount * 100)
        OR LOWER(COALESCE(currency, '')) <> 'inr'
        OR LOWER(COALESCE(method, '')) NOT IN ('online', 'offline')
      )
  ) THEN
    RAISE EXCEPTION 'INVALID_COMPLETED_PAYMENT_LEDGER';
  END IF;

  RETURN QUERY
  SELECT
    COUNT(*)::BIGINT,
    COUNT(*) FILTER (WHERE status = 'Completed' OR LOWER(status) = 'completed')::BIGINT,
    COUNT(*) FILTER (WHERE status = 'Pending' OR LOWER(status) = 'pending')::BIGINT,
    COUNT(*) FILTER (WHERE status = 'Duplicate_Pending_Refund' OR LOWER(status) = 'duplicate_pending_refund')::BIGINT,
    COUNT(*) FILTER (WHERE status = 'Captured_Pending_Review' OR LOWER(status) = 'captured_pending_review')::BIGINT,
    COUNT(*) FILTER (WHERE status = 'Refund_Denied' OR LOWER(status) = 'refund_denied')::BIGINT,
    COALESCE(SUM(amount) FILTER (WHERE status = 'Completed' OR LOWER(status) = 'completed'), 0)::NUMERIC,
    COUNT(*) FILTER (WHERE (status = 'Completed' OR LOWER(status) = 'completed') AND LOWER(method) = 'online')::BIGINT,
    COUNT(*) FILTER (WHERE (status = 'Completed' OR LOWER(status) = 'completed') AND LOWER(method) = 'offline')::BIGINT
  FROM public.payments;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_reassignment_logs(p_limit integer DEFAULT 50, p_offset integer DEFAULT 0, p_type text DEFAULT NULL::text, p_bus_id text DEFAULT NULL::text, p_driver_id text DEFAULT NULL::text, p_status text DEFAULT NULL::text)
 RETURNS TABLE(operation_id text, type text, actor_id text, actor_label text, logged_at timestamp with time zone, status text, records_count integer, details jsonb, bus_id text, driver_id text, route_id text, can_rollback boolean, total_count bigint)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  RETURN QUERY
  WITH filtered AS (
    SELECT l.*
    FROM public.reassignment_logs l
    WHERE (p_type IS NULL OR l.type = p_type)
      AND (p_bus_id IS NULL OR l.bus_id = p_bus_id)
      AND (p_driver_id IS NULL OR l.driver_id = p_driver_id)
      AND (p_status IS NULL OR l.status = p_status)
  ),
  counted AS (
    SELECT COUNT(*) AS cnt FROM filtered
  )
  SELECT 
    f.operation_id,
    f.type,
    f.actor_id,
    f.actor_label,
    f.logged_at,
    f.status,
    f.records_count,
    f.details,
    f.bus_id,
    f.driver_id,
    f.route_id,
    f.can_rollback,
    c.cnt AS total_count
  FROM filtered f
  CROSS JOIN counted c
  ORDER BY f.logged_at DESC
  LIMIT p_limit
  OFFSET p_offset;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_stale_locks(p_threshold_seconds integer DEFAULT 300)
 RETURNS TABLE(bus_id text, driver_id text, trip_id uuid, last_heartbeat timestamp with time zone, age_seconds double precision)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  RETURN QUERY
  SELECT 
    t.bus_id,
    t.driver_id,
    t.trip_id,
    t.last_heartbeat,
    ROUND(EXTRACT(EPOCH FROM (NOW() - t.last_heartbeat))::NUMERIC, 2)::DOUBLE PRECISION AS age_seconds
  FROM public.active_trips t
  WHERE t.status = 'active'
    AND t.last_heartbeat < NOW() - (p_threshold_seconds || ' seconds')::INTERVAL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_student_profile_counts()
 RETURNS TABLE(total_students bigint, active_students bigint, morning_students bigint, evening_students bigint, expired_students bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
    SELECT
        COUNT(*)                                                        AS total_students,
        COUNT(*) FILTER (WHERE status = 'active')                       AS active_students,
        COUNT(*) FILTER (WHERE LOWER(shift) = 'morning')                AS morning_students,
        COUNT(*) FILTER (WHERE LOWER(shift) = 'evening')                AS evening_students,
        COUNT(*) FILTER (WHERE status IN ('soft_blocked', 'expired'))   AS expired_students
    FROM public.student_profiles;
$function$;

CREATE OR REPLACE FUNCTION public.get_trip_notification_tokens(p_bus_id text, p_shift text)
 RETURNS TABLE(token text, platform text, "studentId" text, status text, "softBlock" timestamp with time zone, "validUntil" timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
    SELECT f.token,f.platform,s.uid,s.status,s.soft_block,s.valid_until
    FROM public.student_profiles s JOIN public.fcm_tokens f ON f.user_id=s.uid
    WHERE s.bus_id IN (p_bus_id, CASE WHEN left(p_bus_id,4)='bus_' THEN substring(p_bus_id FROM 5) ELSE 'bus_'||p_bus_id END)
      AND (LOWER(TRIM(s.status))='active' OR s.status IS NULL) AND (f.valid IS NOT FALSE)
      AND (LOWER(TRIM(s.shift))=LOWER(TRIM(p_shift)) OR LOWER(TRIM(s.shift))='both' OR (LOWER(TRIM(p_shift))='both' AND LOWER(TRIM(s.shift)) IN ('morning', 'evening', 'both')))
$function$;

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

CREATE OR REPLACE FUNCTION public.guard_active_bus_assignment()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    IF TG_OP = 'UPDATE' AND ROW(NEW.route_id, NEW.driver_uid, NEW.primary_driver_uid)
        IS NOT DISTINCT FROM ROW(OLD.route_id, OLD.driver_uid, OLD.primary_driver_uid) THEN
        RETURN NEW;
    END IF;
    -- UPDATE and DELETE already hold the same canonical bus row used by trip start.
    IF EXISTS (SELECT 1 FROM public.active_trips
        WHERE bus_id=OLD.id AND status='active' AND expires_at > clock_timestamp()) THEN
        RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Bus assignment cannot change during an active trip';
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END;
$function$;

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

CREATE OR REPLACE FUNCTION public.guard_live_driver_assignment()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    IF ROW(NEW.bus_id, NEW.route_id, NEW.assigned_bus_id, NEW.assigned_route_id, NEW.is_reserved)
       IS DISTINCT FROM ROW(OLD.bus_id, OLD.route_id, OLD.assigned_bus_id, OLD.assigned_route_id, OLD.is_reserved)
       AND EXISTS (
           SELECT 1 FROM public.active_trips
           WHERE driver_id=OLD.uid AND status='active' AND expires_at > clock_timestamp()
       ) THEN
        RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Driver assignment cannot change during an active trip';
    END IF;
    RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.identity_activate_student(p_uid text, p_email text, p_full_name text, p_student_data jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_already_existed BOOLEAN;
    v_bus_id TEXT;
    v_route_id TEXT;
    v_stop_name TEXT;
    v_shift TEXT;
    v_full_name TEXT;
    v_email TEXT;
    v_enrollment_id TEXT;
    v_session_duration TEXT;
    v_last_processed_app_id TEXT;
    v_valid_until TIMESTAMPTZ;
    v_soft_block TIMESTAMPTZ;
    v_hard_block TIMESTAMPTZ;
BEGIN
    IF p_uid IS NULL OR p_uid = '' THEN
        RETURN jsonb_build_object('success', false, 'error', 'p_uid is required');
    END IF;

    v_email := COALESCE(NULLIF(p_email, ''), NULLIF(p_student_data->>'email', ''), '');
    v_full_name := COALESCE(NULLIF(p_full_name, ''), NULLIF(p_student_data->>'fullName', ''), NULLIF(p_student_data->>'full_name', ''), '');
    v_enrollment_id := COALESCE(
        NULLIF(p_student_data->>'enrollmentId', ''),
        NULLIF(p_student_data->>'enrollment_id', ''),
        ''
    );

    v_bus_id := COALESCE(p_student_data->>'busId', p_student_data->>'bus_id');
    v_route_id := COALESCE(p_student_data->>'routeId', p_student_data->>'route_id');
    v_stop_name := COALESCE(p_student_data->>'stop_name', p_student_data->>'selectedStop');
    v_shift := COALESCE(p_student_data->>'shift', 'Morning');

    v_session_duration := COALESCE(
        NULLIF(p_student_data->>'sessionDuration', ''),
        NULLIF(p_student_data->>'durationYears', ''),
        (COALESCE((p_student_data->>'sessionEndYear')::INTEGER, 2027) - COALESCE((p_student_data->>'sessionStartYear')::INTEGER, 2026))::TEXT
    );
    v_last_processed_app_id := COALESCE(
        NULLIF(p_student_data->>'applicationId', ''),
        NULLIF(p_student_data->>'lastProcessedApplicationId', ''),
        NULLIF(p_student_data->>'application_id', '')
    );

    v_valid_until := CASE WHEN p_student_data->>'validUntil' IS NOT NULL AND p_student_data->>'validUntil' <> '' THEN (p_student_data->>'validUntil')::TIMESTAMPTZ ELSE NULL END;
    v_soft_block  := CASE WHEN p_student_data->>'softBlock' IS NOT NULL AND p_student_data->>'softBlock' <> '' THEN (p_student_data->>'softBlock')::TIMESTAMPTZ ELSE NULL END;
    v_hard_block  := CASE WHEN p_student_data->>'hardBlock' IS NOT NULL AND p_student_data->>'hardBlock' <> '' THEN (p_student_data->>'hardBlock')::TIMESTAMPTZ ELSE NULL END;

    SELECT EXISTS(SELECT 1 FROM users WHERE uid = p_uid) INTO v_already_existed;

    INSERT INTO users (uid, email, name, role, created_at, updated_at)
    VALUES (p_uid, v_email, v_full_name, 'student', NOW(), NOW())
    ON CONFLICT (uid) DO UPDATE SET
        email = EXCLUDED.email,
        name = EXCLUDED.name,
        role = CASE WHEN users.role IS NULL OR users.role = '' THEN 'student' ELSE users.role END,
        updated_at = NOW();

    INSERT INTO student_profiles (
        uid, email, full_name, phone, alt_phone, parent_name, parent_phone,
        faculty, department, gender, dob, enrollment_id, blood_group, address,
        profile_photo_url, bus_id, route_id,
        stop_name, shift, status, session_duration, session_start_year, session_end_year, semester,
        valid_until, soft_block, hard_block, last_processed_application_id, approved_by, approved_at, created_at, updated_at
    ) VALUES (
        p_uid, v_email, v_full_name,
        p_student_data->>'phone', p_student_data->>'altPhone',
        p_student_data->>'parentName', p_student_data->>'parentPhone',
        p_student_data->>'faculty', p_student_data->>'department',
        p_student_data->>'gender', p_student_data->>'dob',
        v_enrollment_id, p_student_data->>'bloodGroup',
        p_student_data->>'address', p_student_data->>'profilePhotoUrl',
        v_bus_id, v_route_id,
        v_stop_name, v_shift, 'active',
        v_session_duration,
        (p_student_data->>'sessionStartYear')::INTEGER,
        (p_student_data->>'sessionEndYear')::INTEGER,
        p_student_data->>'semester',
        v_valid_until, v_soft_block, v_hard_block,
        v_last_processed_app_id,
        p_student_data->>'approvedBy', NOW(), NOW(), NOW()
    )
    ON CONFLICT (uid) DO UPDATE SET
        email = COALESCE(NULLIF(EXCLUDED.email, ''), student_profiles.email),
        full_name = COALESCE(NULLIF(EXCLUDED.full_name, ''), student_profiles.full_name),
        phone = COALESCE(EXCLUDED.phone, student_profiles.phone),
        alt_phone = COALESCE(EXCLUDED.alt_phone, student_profiles.alt_phone),
        parent_name = COALESCE(EXCLUDED.parent_name, student_profiles.parent_name),
        parent_phone = COALESCE(EXCLUDED.parent_phone, student_profiles.parent_phone),
        faculty = COALESCE(EXCLUDED.faculty, student_profiles.faculty),
        department = COALESCE(EXCLUDED.department, student_profiles.department),
        gender = COALESCE(EXCLUDED.gender, student_profiles.gender),
        dob = COALESCE(EXCLUDED.dob, student_profiles.dob),
        enrollment_id = COALESCE(NULLIF(EXCLUDED.enrollment_id, ''), student_profiles.enrollment_id),
        blood_group = COALESCE(EXCLUDED.blood_group, student_profiles.blood_group),
        address = COALESCE(EXCLUDED.address, student_profiles.address),
        profile_photo_url = COALESCE(EXCLUDED.profile_photo_url, student_profiles.profile_photo_url),
        bus_id = COALESCE(EXCLUDED.bus_id, student_profiles.bus_id),
        route_id = COALESCE(EXCLUDED.route_id, student_profiles.route_id),
        stop_name = COALESCE(EXCLUDED.stop_name, student_profiles.stop_name),
        shift = COALESCE(EXCLUDED.shift, student_profiles.shift),
        status = 'active',
        session_duration = COALESCE(EXCLUDED.session_duration, student_profiles.session_duration),
        session_start_year = COALESCE(EXCLUDED.session_start_year, student_profiles.session_start_year),
        session_end_year = COALESCE(EXCLUDED.session_end_year, student_profiles.session_end_year),
        semester = COALESCE(EXCLUDED.semester, student_profiles.semester),
        valid_until = COALESCE(EXCLUDED.valid_until, student_profiles.valid_until),
        soft_block = COALESCE(EXCLUDED.soft_block, student_profiles.soft_block),
        hard_block = COALESCE(EXCLUDED.hard_block, student_profiles.hard_block),
        last_processed_application_id = COALESCE(EXCLUDED.last_processed_application_id, student_profiles.last_processed_application_id),
        approved_by = COALESCE(EXCLUDED.approved_by, student_profiles.approved_by),
        approved_at = COALESCE(EXCLUDED.approved_at, student_profiles.approved_at),
        updated_at = NOW();

    RETURN jsonb_build_object('success', true, 'already_activated', v_already_existed, 'uid', p_uid);
END;
$function$;

CREATE OR REPLACE FUNCTION public.identity_activate_student_with_capacity(p_bus_id text, p_shift text, p_uid text, p_email text, p_full_name text, p_student_data jsonb DEFAULT '{}'::jsonb, p_enforce_capacity boolean DEFAULT true, p_application_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_normalized    TEXT := LOWER(TRIM(COALESCE(p_shift, 'Morning')));
    v_bus           RECORD;
    v_existing_student RECORD;
    v_new_morning   INTEGER;
    v_new_evening   INTEGER;
    v_target_load   INTEGER;
    v_capacity      INTEGER;
    v_activate_result JSONB;
    v_last_processed_app_id TEXT;
BEGIN
    -- ── 1. Validate shift ───────────────────────────────────────────────────
    IF v_normalized NOT IN ('morning', 'evening') THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Invalid shift: ' || COALESCE(p_shift, 'NULL') || ' (must be Morning or Evening)'
        );
    END IF;

    -- ── 2. Lock student row FOR UPDATE first to establish consistent global lock hierarchy: STUDENT -> BUS ──
    SELECT bus_id, shift, status, seat_released_at
    INTO v_existing_student
    FROM student_profiles
    WHERE uid = p_uid
    FOR UPDATE;

    -- ── 3. Lock bus row + shift compatibility & capacity check (FOR UPDATE prevents concurrent race) ──
    SELECT id, capacity, morning_load, evening_load, shift, route_id
    INTO v_bus
    FROM buses
    WHERE id = p_bus_id OR bus_number = p_bus_id
    FOR UPDATE
    LIMIT 1;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Bus ' || p_bus_id || ' not found');
    END IF;

    IF (LOWER(TRIM(COALESCE(v_bus.shift, 'both'))) = 'morning' AND v_normalized = 'evening')
       OR (LOWER(TRIM(COALESCE(v_bus.shift, 'both'))) = 'evening' AND v_normalized = 'morning') THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'SHIFT_MISMATCH: Bus ' || v_bus.id || ' operates in ' || COALESCE(v_bus.shift, 'Both') || ' shift and cannot serve ' || p_shift || ' shift'
        );
    END IF;

    v_target_load := CASE WHEN v_normalized = 'morning' THEN v_bus.morning_load ELSE v_bus.evening_load END;
    v_capacity    := COALESCE(v_bus.capacity, 0);

    -- ── 4. Check if student already holds an active seat on this bus for this shift (idempotent retry guard) ──
    IF v_existing_student.status = 'active'
       AND v_existing_student.seat_released_at IS NULL
       AND (v_existing_student.bus_id = v_bus.id OR v_existing_student.bus_id = p_bus_id)
       AND LOWER(TRIM(COALESCE(v_existing_student.shift, 'Morning'))) = v_normalized THEN
        v_new_morning := v_bus.morning_load;
        v_new_evening := v_bus.evening_load;
    ELSE
        IF p_enforce_capacity AND v_target_load >= v_capacity THEN
            RETURN jsonb_build_object(
                'success', false,
                'error', 'Bus ' || p_bus_id || ' is at full capacity for ' || v_normalized
                         || ' shift (' || v_target_load || '/' || v_capacity || ')'
            );
        END IF;

        v_new_morning := v_bus.morning_load + CASE WHEN v_normalized = 'morning' THEN 1 ELSE 0 END;
        v_new_evening := v_bus.evening_load + CASE WHEN v_normalized = 'evening' THEN 1 ELSE 0 END;

        UPDATE buses
        SET morning_load   = v_new_morning,
            evening_load   = v_new_evening,
            current_members = v_new_morning + v_new_evening,
            updated_at     = NOW()
        WHERE id = v_bus.id;
    END IF;

    -- ── 4. Activate student identity (users + student_profiles upsert) ──────
    SELECT public.identity_activate_student(p_uid, p_email, p_full_name, p_student_data)
    INTO v_activate_result;

    IF NOT (v_activate_result->>'success')::boolean THEN
        RAISE EXCEPTION 'identity_activate_student failed: %', v_activate_result->>'error';
    END IF;

    UPDATE student_profiles
    SET bus_id = v_bus.id,
        route_id = COALESCE(v_bus.route_id, route_id),
        seat_released_at = NULL,
        updated_at = NOW()
    WHERE uid = p_uid;

    -- ── 5. Atomic Fresh Application & Staging Cleanup (Single-Transaction Invariant) ──
    v_last_processed_app_id := COALESCE(p_application_id, p_student_data->>'applicationId', p_student_data->>'lastProcessedApplicationId');
    IF v_last_processed_app_id IS NOT NULL AND v_last_processed_app_id <> '' THEN
        DELETE FROM public.applications
        WHERE application_id = v_last_processed_app_id
          AND application_type NOT IN ('renewal', 'renewal_after_soft_block');

        DELETE FROM public.unauth_users
        WHERE uid = p_uid;
    END IF;

    RETURN jsonb_build_object(
        'success',          true,
        'uid',              p_uid,
        'busId',            v_bus.id,
        'shift',            p_shift,
        'morningLoad',      v_new_morning,
        'eveningLoad',      v_new_evening,
        'currentMembers',   v_new_morning + v_new_evening,
        'already_activated', (v_activate_result->>'already_activated')::boolean
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.increment_expiry_reminder_count(p_uid text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_last_sent TIMESTAMPTZ;
    v_today     DATE := CURRENT_DATE;  -- UTC date
BEGIN
    -- Lock the target row for the duration of this transaction.
    SELECT last_expiry_reminder_sent_at
      INTO v_last_sent
      FROM student_profiles
     WHERE uid = p_uid
       FOR UPDATE;

    -- If no row found, nothing to do.
    IF NOT FOUND THEN
        RETURN FALSE;
    END IF;

    -- Already reminded today -- idempotent, return FALSE so caller skips notification
    IF v_last_sent IS NOT NULL AND v_last_sent::DATE = v_today THEN
        RETURN FALSE;
    END IF;

    -- First reminder for today -- increment counter and stamp timestamp.
    UPDATE student_profiles
       SET expiry_reminder_count      = COALESCE(expiry_reminder_count, 0) + 1,
           last_expiry_reminder_sent_at = NOW(),
           updated_at                  = NOW()
     WHERE uid = p_uid;

    RETURN TRUE;
END;
$function$;

CREATE OR REPLACE FUNCTION public.is_faculty()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
    SELECT EXISTS (
        SELECT 1 FROM public.users
        WHERE uid = auth.uid()::text AND role = 'faculty'
    );
$function$;

CREATE OR REPLACE FUNCTION public.lease_trip_notifications(p_trip_id uuid DEFAULT NULL::uuid, p_event text DEFAULT NULL::text)
 RETURNS SETOF trip_notification_jobs
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    IF p_trip_id IS NULL THEN
        DELETE FROM public.trip_notification_jobs
        WHERE (trip_id,event) IN (
            SELECT trip_id,event FROM public.trip_notification_jobs
            WHERE created_at < clock_timestamp() - interval '1 day'
            ORDER BY created_at LIMIT 32 FOR UPDATE SKIP LOCKED
        );
    END IF;
    RETURN QUERY
    WITH candidates AS (
        SELECT j.trip_id,j.event FROM public.trip_notification_jobs j
        WHERE j.status='pending' AND j.retry_at <= clock_timestamp()
          AND j.created_at >= clock_timestamp() - interval '15 minutes'
          AND (p_trip_id IS NULL OR j.trip_id=p_trip_id AND j.event=p_event)
        ORDER BY j.retry_at LIMIT 8 FOR UPDATE SKIP LOCKED
    )
    UPDATE public.trip_notification_jobs j
    SET retry_at=clock_timestamp() + interval '1 minute', lease=gen_random_uuid()
    FROM candidates c WHERE j.trip_id=c.trip_id AND j.event=c.event RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.mark_notification_read(p_notification_id text, p_user_id text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_updated INTEGER;
BEGIN
    -- F-DB-07: Enforce caller identity unless invoked by service_role
    IF auth.role() <> 'service_role' AND (auth.uid() IS NULL OR p_user_id <> auth.uid()::text) THEN
        RAISE EXCEPTION 'Forbidden: cannot mark notification read for another user' USING ERRCODE = '42501';
    END IF;

    UPDATE public.notifications
    SET read_by_user_ids = CASE
            WHEN COALESCE(read_by_user_ids, '{}') @> ARRAY[p_user_id] THEN read_by_user_ids
            ELSE array_append(COALESCE(read_by_user_ids, '{}'), p_user_id)
        END,
        updated_at = NOW()
    WHERE id = p_notification_id
      AND NOT (COALESCE(read_by_user_ids, '{}') @> ARRAY[p_user_id]);
    GET DIAGNOSTICS v_updated = ROW_COUNT;
    RETURN v_updated > 0;
END;
$function$;

CREATE OR REPLACE FUNCTION public.mark_notifications_read(p_notification_ids text[], p_user_id text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_updated INTEGER;
BEGIN
    -- Enforce caller identity unless invoked by service_role
    IF auth.role() <> 'service_role' AND (auth.uid() IS NULL OR p_user_id <> auth.uid()::text) THEN
        RAISE EXCEPTION 'Forbidden: cannot mark notifications read for another user' USING ERRCODE = '42501';
    END IF;

    IF p_notification_ids IS NULL OR array_length(p_notification_ids, 1) IS NULL THEN
        RETURN 0;
    END IF;

    UPDATE public.notifications
    SET read_by_user_ids = array_append(COALESCE(read_by_user_ids, '{}'), p_user_id),
        updated_at = NOW()
    WHERE id = ANY(p_notification_ids)
      AND NOT (COALESCE(read_by_user_ids, '{}') @> ARRAY[p_user_id]);

    GET DIAGNOSTICS v_updated = ROW_COUNT;
    RETURN v_updated;
END;
$function$;

CREATE OR REPLACE FUNCTION public.release_bus_fee_notification_claim(p_revision_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    PERFORM set_config('itms.allow_fee_revision_maintenance', 'on', true);
    UPDATE public.bus_fee_revisions
    SET notified_at = NULL
    WHERE id = p_revision_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.release_academic_policy_notification_claim(p_revision_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    PERFORM set_config('itms.allow_policy_revision_maintenance', 'on', true);
    UPDATE public.academic_policy_revisions
    SET notified_at = NULL
    WHERE id = p_revision_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.mutate_driver_pickup_block(p_driver_uid text, p_student_uid text, p_action text, p_reason text, p_duration_hours integer DEFAULT 3)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    t public.active_trips;
    s public.student_profiles;
    b public.pickup_driver_blocks;
    v_bus text;
    v_reason text;
    v_hours integer := COALESCE(p_duration_hours, 3);
    v_expires_at timestamptz;
    v_changed boolean;
    v_flags jsonb := '[]'::jsonb;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.users WHERE uid=p_driver_uid AND role='driver') THEN
        RETURN jsonb_build_object('error', 'FORBIDDEN');
    END IF;

    IF p_action = 'unblock' THEN
        UPDATE public.pickup_driver_blocks
        SET active=false, expires_at=NULL, updated_by=p_driver_uid, updated_at=clock_timestamp()
        WHERE driver_uid=p_driver_uid AND student_uid=p_student_uid AND active
          AND (expires_at IS NULL OR expires_at > clock_timestamp());
        v_changed := FOUND;
        RETURN jsonb_build_object('success', true, 'changed', v_changed);
    END IF;

    v_reason := NULLIF(btrim(p_reason), '');
    IF p_action IS DISTINCT FROM 'block' OR v_reason IS NULL OR length(v_reason) > 500 THEN
        RETURN jsonb_build_object('error', 'INVALID_ACTION');
    END IF;

    IF v_hours NOT IN (3, 5, 24, 72, 120, 168) THEN
        RETURN jsonb_build_object('error', 'INVALID_DURATION');
    END IF;
    v_expires_at := clock_timestamp() + make_interval(hours => v_hours);

    SELECT * INTO s FROM public.student_profiles WHERE uid=p_student_uid;
    IF NOT FOUND THEN RETURN jsonb_build_object('error', 'NOT_FOUND'); END IF;

    -- Pickup insertion and transitions take the active trip row before the flag.
    SELECT * INTO t FROM public.active_trips WHERE driver_id=p_driver_uid
      AND status='active' AND expires_at > clock_timestamp() FOR UPDATE;
    IF t.expires_at <= clock_timestamp() THEN t := NULL; END IF;

    v_bus := t.bus_id;
    IF v_bus IS NULL THEN
        SELECT COALESCE(NULLIF(bus_id, ''), assigned_bus_id) INTO v_bus FROM public.driver_profiles WHERE uid=p_driver_uid;
    END IF;
    IF v_bus IS NULL OR s.bus_id IS NULL
      OR regexp_replace(v_bus, '^bus_', '', 'i') <> regexp_replace(s.bus_id, '^bus_', '', 'i') THEN
        IF t.trip_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.waiting_flags
            WHERE trip_id=t.trip_id::text AND bus_id=t.bus_id AND student_uid=p_student_uid) THEN
            RETURN jsonb_build_object('error', 'FORBIDDEN');
        END IF;
    END IF;

    INSERT INTO public.pickup_driver_blocks AS current_block (driver_uid, student_uid, active, reason, updated_by, updated_at, expires_at)
    VALUES (p_driver_uid, p_student_uid, true, v_reason, p_driver_uid, clock_timestamp(), v_expires_at)
    ON CONFLICT (driver_uid,student_uid) DO UPDATE
    SET active=true, reason=EXCLUDED.reason, updated_by=p_driver_uid, updated_at=clock_timestamp(), expires_at=EXCLUDED.expires_at
    RETURNING * INTO b;
    v_changed := FOUND;

    IF t.trip_id IS NOT NULL THEN
        WITH moved AS (
            UPDATE public.waiting_flags SET dispatch_review=true
            WHERE trip_id=t.trip_id::text AND bus_id=t.bus_id AND student_uid=p_student_uid
              AND status IN ('raised','waiting','acknowledged') AND NOT dispatch_review
              AND expires_at > clock_timestamp()
            RETURNING id, student_uid, student_name, bus_id, route_id, trip_id, status, created_at, expires_at, dispatch_review
        )
        SELECT COALESCE(jsonb_agg(to_jsonb(moved)), '[]'::jsonb) INTO v_flags FROM moved;
    END IF;

    RETURN jsonb_build_object('success', true, 'changed', v_changed,
        'block', jsonb_build_object('driver_uid', b.driver_uid, 'student_uid', b.student_uid,
            'studentName', COALESCE(s.full_name, s.uid), 'active', b.active, 'reason', b.reason,
            'updated_at', b.updated_at, 'expires_at', b.expires_at),
        'movedFlags', v_flags);
END;
$function$;

CREATE OR REPLACE FUNCTION public.patch_system_config_non_fee(p_patch jsonb, p_actor text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF jsonb_typeof(p_patch) <> 'object' OR p_patch ? 'busFee' OR COALESCE(length(trim(p_actor)), 0) = 0 THEN
    RAISE EXCEPTION 'INVALID_NON_FEE_SYSTEM_CONFIG_PATCH';
  END IF;
  INSERT INTO public.system_settings (key, value, updated_at, updated_by)
  VALUES ('config', p_patch, clock_timestamp(), p_actor)
  ON CONFLICT (key) DO UPDATE SET
    value = COALESCE(public.system_settings.value, '{}'::jsonb) || EXCLUDED.value,
    updated_at = EXCLUDED.updated_at,
    updated_by = EXCLUDED.updated_by;
  RETURN TRUE;
END $function$;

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

CREATE OR REPLACE FUNCTION public.processed_payments_acquire(p_payment_id text, p_order_id text DEFAULT NULL::text, p_amount numeric DEFAULT NULL::numeric, p_enrollment_id text DEFAULT NULL::text, p_user_id text DEFAULT NULL::text, p_source text DEFAULT 'system'::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    INSERT INTO public.processed_payments (payment_id, order_id, processed_at, expires_at, amount, enrollment_id, user_id, source)
    VALUES (p_payment_id, p_order_id, NOW(), NOW() + INTERVAL '7 days', p_amount, p_enrollment_id, p_user_id, p_source);
    RETURN TRUE;
EXCEPTION WHEN unique_violation THEN
    RETURN FALSE;
END;
$function$;

CREATE OR REPLACE FUNCTION public.processed_payments_cleanup()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE deleted_count INTEGER;
BEGIN
    DELETE FROM public.processed_payments WHERE expires_at < NOW();
    GET DIAGNOSTICS deleted_count = ROW_COUNT;
    RETURN deleted_count;
END;
$function$;

CREATE OR REPLACE FUNCTION public.processed_payments_release(p_payment_id text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    DELETE FROM public.processed_payments WHERE payment_id = p_payment_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.promote_and_prune_academic_policies(p_cycle_start_year integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_pruned INTEGER := 0;
  v_active public.academic_policy_revisions%ROWTYPE;
BEGIN
  IF p_cycle_start_year NOT BETWEEN 2000 AND 2200 THEN
    RETURN jsonb_build_object('success', false, 'code', 'INVALID_ACADEMIC_CYCLE');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('academic-policy:' || p_cycle_start_year::TEXT, 0));

  PERFORM set_config('itms.allow_policy_revision_maintenance', 'on', true);

  -- Delete ONLY matured published rows beyond Active + 2 Backups that have ZERO FK references.
  WITH ranked_effective AS (
    SELECT id,
           ROW_NUMBER() OVER (ORDER BY effective_from DESC, revision DESC) AS rn
    FROM public.academic_policy_revisions
    WHERE academic_cycle_start_year = p_cycle_start_year
      AND status = 'published'
      AND effective_from <= v_now
  )
  DELETE FROM public.academic_policy_revisions p
  USING ranked_effective re
  WHERE p.id = re.id
    AND re.rn > 3
    AND NOT EXISTS (SELECT 1 FROM public.student_profiles sp WHERE sp.academic_policy_revision_id = p.id)
    AND NOT EXISTS (SELECT 1 FROM public.applications a WHERE a.academic_policy_revision_id = p.id);

  GET DIAGNOSTICS v_pruned = ROW_COUNT;

  -- Keep legacy system_settings.deadline synced with the active policy for the CURRENTLY ACTIVE cycle.
  -- Match the cycle whose [sessionStart, nextSessionStart) window contains v_now (prevents Jan-Jun
  -- from prematurely syncing to next year's cycle when it is published early).
  IF p_cycle_start_year = COALESCE(
    (
      WITH latest_cycles AS (
        SELECT DISTINCT ON (academic_cycle_start_year)
               academic_cycle_start_year,
               COALESCE((policy->'academicSessionStart'->>'month')::INTEGER, 6) AS start_month,
               COALESCE((policy->'academicSessionStart'->>'day')::INTEGER, 1) AS start_day
        FROM public.academic_policy_revisions
        WHERE status = 'published'
          AND effective_from <= v_now
        ORDER BY academic_cycle_start_year, effective_from DESC, revision DESC
      )
      SELECT academic_cycle_start_year
      FROM latest_cycles
      WHERE v_now >= make_timestamptz(academic_cycle_start_year, start_month + 1, LEAST(start_day, 28), 0, 0, 0, 'UTC')
        AND v_now < make_timestamptz(academic_cycle_start_year + 1, start_month + 1, LEAST(start_day, 28), 0, 0, 0, 'UTC')
      ORDER BY academic_cycle_start_year DESC
      LIMIT 1
    ),
    (
      SELECT MAX(academic_cycle_start_year)
      FROM public.academic_policy_revisions
      WHERE status = 'published'
        AND effective_from <= v_now
        AND academic_cycle_start_year <= EXTRACT(YEAR FROM (v_now AT TIME ZONE 'Asia/Kolkata'))::INTEGER
    )
  ) THEN
    SELECT * INTO v_active
    FROM public.academic_policy_revisions
    WHERE academic_cycle_start_year = p_cycle_start_year
      AND status = 'published'
      AND effective_from <= v_now
    ORDER BY effective_from DESC, revision DESC
    LIMIT 1;

    IF FOUND THEN
      INSERT INTO public.system_settings (key, value, updated_at, updated_by)
      VALUES (
        'deadline',
        jsonb_build_object(
          'description', COALESCE(v_active.policy->>'description', 'Academic Calendar Configuration'),
          'version', COALESCE(v_active.policy->>'version', '1.0.0'),
          'academicSessionStart', v_active.policy->'academicSessionStart',
          'urgentWarningThreshold', COALESCE(v_active.policy->'urgentWarningThreshold', jsonb_build_object('days', 15)),
          'lastUpdated', v_active.effective_from,
          'lastUpdatedBy', COALESCE(v_active.published_by, v_active.created_by),
          'syncedCycleStartYear', v_active.academic_cycle_start_year,
          'syncedRevision', v_active.revision
        ),
        v_now,
        COALESCE(v_active.published_by, v_active.created_by)
      )
      ON CONFLICT (key) DO UPDATE SET
        value = EXCLUDED.value,
        updated_at = EXCLUDED.updated_at,
        updated_by = EXCLUDED.updated_by
      WHERE
        (public.system_settings.value->>'syncedRevision') IS DISTINCT FROM (EXCLUDED.value->>'syncedRevision')
        OR (public.system_settings.value->>'syncedCycleStartYear') IS DISTINCT FROM (EXCLUDED.value->>'syncedCycleStartYear')
        OR (public.system_settings.value->'academicSessionStart') IS DISTINCT FROM (EXCLUDED.value->'academicSessionStart')
        OR (public.system_settings.value->'urgentWarningThreshold') IS DISTINCT FROM (EXCLUDED.value->'urgentWarningThreshold');
    END IF;
  END IF;

  RETURN jsonb_build_object('success', true, 'pruned', v_pruned);
END $function$;

CREATE OR REPLACE FUNCTION public.promote_and_prune_bus_fee_revisions(p_cycle_start_year integer, p_purpose text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_pruned INTEGER := 0;
BEGIN
  IF p_cycle_start_year NOT BETWEEN 2000 AND 2200 OR
     p_purpose NOT IN ('all', 'new_registration', 'renewal') THEN
    RETURN jsonb_build_object('success', false, 'code', 'INVALID_FEE_SCOPE');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('bus-fee:' || p_cycle_start_year::TEXT || ':' || p_purpose, 0));

  -- Keep ONLY the 3 most recent effective rows (1 active + 2 backups).
  -- Pending rows (effective_from > v_now) are NEVER touched or counted here.
  PERFORM set_config('itms.allow_fee_revision_maintenance', 'on', true);
  WITH ranked_effective AS (
    SELECT id,
           ROW_NUMBER() OVER (ORDER BY effective_from DESC, revision DESC) AS rn
    FROM public.bus_fee_revisions
    WHERE academic_cycle_start_year = p_cycle_start_year
      AND purpose = p_purpose
      AND effective_from <= v_now
  )
  DELETE FROM public.bus_fee_revisions r
  USING ranked_effective re
  WHERE r.id = re.id
    AND re.rn > 3;

  GET DIAGNOSTICS v_pruned = ROW_COUNT;

  -- Mark any superseded unnotified rows as notified so we never spam stale notices.
  WITH ranked_effective AS (
    SELECT id,
           ROW_NUMBER() OVER (ORDER BY effective_from DESC, revision DESC) AS rn
    FROM public.bus_fee_revisions
    WHERE academic_cycle_start_year = p_cycle_start_year
      AND purpose = p_purpose
      AND effective_from <= v_now
  )
  UPDATE public.bus_fee_revisions r
  SET notified_at = v_now
  FROM ranked_effective re
  WHERE r.id = re.id
    AND re.rn > 1
    AND r.notified_at IS NULL;

  RETURN jsonb_build_object('success', true, 'pruned', v_pruned);
END $function$;

CREATE OR REPLACE FUNCTION public.protect_completed_payments()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    -- 1. DELETE PROTECTION: Forbid deleting any finalized, duplicate, unresolved, refunded, refund-denied, or rejected payment record
    IF TG_OP = 'DELETE' THEN
        IF OLD.status IN ('Completed', 'Duplicate_Pending_Refund', 'Captured_Pending_Review', 'Refunded', 'Refund_Denied', 'Rejected') THEN
            RAISE EXCEPTION 'Cannot delete finalized or audit payment record %', OLD.payment_id;
        END IF;
        RETURN OLD;
    ELSIF TG_OP = 'UPDATE' THEN
        -- 2. IMMUTABILITY OF IDENTITY & FINANCIAL FIELDS FOR FINALIZED / AUDIT RECORDS
        -- Uses NULL-safe IS DISTINCT FROM comparison for all fields including nullable provider identifiers
        IF OLD.status IN ('Completed', 'Duplicate_Pending_Refund', 'Refunded', 'Refund_Denied', 'Rejected') AND (
            NEW.amount IS DISTINCT FROM OLD.amount OR
            NEW.currency IS DISTINCT FROM OLD.currency OR
            NEW.method IS DISTINCT FROM OLD.method OR
            NEW.student_uid IS DISTINCT FROM OLD.student_uid OR
            NEW.student_id IS DISTINCT FROM OLD.student_id OR
            NEW.payment_id IS DISTINCT FROM OLD.payment_id OR
            NEW.razorpay_payment_id IS DISTINCT FROM OLD.razorpay_payment_id OR
            NEW.razorpay_order_id IS DISTINCT FROM OLD.razorpay_order_id OR
            NEW.offline_transaction_id IS DISTINCT FROM OLD.offline_transaction_id OR
            NEW.order_id IS DISTINCT FROM OLD.order_id OR
            NEW.receipt_id IS DISTINCT FROM OLD.receipt_id OR
            NEW.duration_years IS DISTINCT FROM OLD.duration_years OR
            NEW.valid_until IS DISTINCT FROM OLD.valid_until OR
            NEW.transaction_date IS DISTINCT FROM OLD.transaction_date OR
            NEW.application_id IS DISTINCT FROM OLD.application_id OR
            (OLD.document_signature IS NOT NULL AND NEW.document_signature IS DISTINCT FROM OLD.document_signature) OR
            NEW.session_start_year IS DISTINCT FROM OLD.session_start_year OR
            NEW.session_end_year IS DISTINCT FROM OLD.session_end_year
        ) THEN
            RAISE EXCEPTION 'Cannot mutate financial or identity fields of finalized/audit payment record % (current status: %)', OLD.payment_id, OLD.status;
        ELSIF OLD.status = 'Captured_Pending_Review' THEN
            -- Financial, method, and transaction identifiers are strictly immutable on Captured_Pending_Review
            IF (
                NEW.amount IS DISTINCT FROM OLD.amount OR
                NEW.currency IS DISTINCT FROM OLD.currency OR
                NEW.method IS DISTINCT FROM OLD.method OR
                NEW.student_uid IS DISTINCT FROM OLD.student_uid OR
                NEW.payment_id IS DISTINCT FROM OLD.payment_id OR
                NEW.razorpay_payment_id IS DISTINCT FROM OLD.razorpay_payment_id OR
                NEW.razorpay_order_id IS DISTINCT FROM OLD.razorpay_order_id
            ) THEN
                RAISE EXCEPTION 'Cannot mutate financial or provider identity fields of Captured_Pending_Review payment record %', OLD.payment_id;
            END IF;

            -- If remaining in Captured_Pending_Review, session years cannot be mutated without a formal status transition
            IF NEW.status = 'Captured_Pending_Review' AND (
                NEW.session_start_year IS DISTINCT FROM OLD.session_start_year OR
                NEW.session_end_year IS DISTINCT FROM OLD.session_end_year
            ) THEN
                RAISE EXCEPTION 'Cannot alter session fields of Captured_Pending_Review record % without reconciling to Completed', OLD.payment_id;
            END IF;
        END IF;

        -- 3. LIFECYCLE TRANSITION CONSTRAINTS
        -- A. Completed transition constraints:
        -- Completed may ONLY transition to 'Refunded' when a verified full refund is recorded with complete audit evidence.
        -- Any other status change is strictly forbidden.
        IF OLD.status = 'Completed' AND NEW.status IS DISTINCT FROM OLD.status THEN
            IF NEW.status = 'Refunded' THEN
                -- Explicit safe refund transition requirements:
                -- 1. Authorized actor recorded
                IF NEW.approved_by IS NULL THEN
                    RAISE EXCEPTION 'Cannot transition Completed payment % to Refunded without authorized actor (approved_by)', OLD.payment_id;
                END IF;
                -- 2. Timestamp recorded
                IF NEW.approved_at IS NULL THEN
                    RAISE EXCEPTION 'Cannot transition Completed payment % to Refunded without refund timestamp (approved_at)', OLD.payment_id;
                END IF;
                -- 3. External refund reference in metadata
                IF NEW.metadata IS NULL OR (
                    (NEW.metadata->>'refund_id' IS NULL OR TRIM(NEW.metadata->>'refund_id') = '') AND
                    (NEW.metadata->>'external_refund_ref' IS NULL OR TRIM(NEW.metadata->>'external_refund_ref') = '') AND
                    (NEW.metadata->>'razorpay_refund_id' IS NULL OR TRIM(NEW.metadata->>'razorpay_refund_id') = '')
                ) THEN
                    RAISE EXCEPTION 'Cannot transition Completed payment % to Refunded without external refund reference in metadata', OLD.payment_id;
                END IF;
                -- 4. Cumulative refunded amount must equal or exceed original captured amount
                IF NEW.metadata IS NULL OR NEW.metadata->>'refunded_amount' IS NULL OR
                   (NEW.metadata->>'refunded_amount')::NUMERIC < (OLD.amount - 0.01) THEN
                    RAISE EXCEPTION 'Cannot transition Completed payment % to Refunded: cumulative refunded amount (%) must equal or exceed original captured amount (%)',
                        OLD.payment_id, COALESCE(NEW.metadata->>'refunded_amount', '0'), OLD.amount;
                END IF;
            ELSE
                RAISE EXCEPTION 'Cannot mutate status of Completed payment record %: permitted transition is only to Refunded upon verified full refund (attempted: %)', OLD.payment_id, NEW.status;
            END IF;
        END IF;

        -- B. Duplicate_Pending_Refund may only transition to 'Refunded' or 'Refund_Denied' (manual audit outcomes)
        IF OLD.status = 'Duplicate_Pending_Refund' AND NEW.status IS DISTINCT FROM OLD.status THEN
            IF NEW.status NOT IN ('Refunded', 'Refund_Denied') THEN
                RAISE EXCEPTION 'Invalid status transition for Duplicate_Pending_Refund record %: permitted transitions are only Refunded or Refund_Denied (attempted: %)', OLD.payment_id, NEW.status;
            END IF;
        END IF;

        -- C. Captured_Pending_Review reconciliation transition:
        -- Permitted transitions are only: Completed, Duplicate_Pending_Refund, Refunded, or Refund_Denied
        IF OLD.status = 'Captured_Pending_Review' AND NEW.status IS DISTINCT FROM OLD.status THEN
            IF NEW.status = 'Completed' THEN
                -- Explicit safe reconciliation operation requirements:
                -- 1. Valid session bounds: start < end
                IF NEW.session_start_year IS NULL OR NEW.session_end_year IS NULL OR NEW.session_start_year >= NEW.session_end_year THEN
                    RAISE EXCEPTION 'Cannot resolve Captured_Pending_Review % to Completed without valid session boundaries (start < end)', OLD.payment_id;
                END IF;
                -- 2. Authorized actor recorded
                IF NEW.approved_by IS NULL THEN
                    RAISE EXCEPTION 'Cannot reconcile Captured_Pending_Review % to Completed without authorized actor (approved_by)', OLD.payment_id;
                END IF;
                -- 3. Timestamp recorded
                IF NEW.approved_at IS NULL THEN
                    RAISE EXCEPTION 'Cannot reconcile Captured_Pending_Review % to Completed without reconciliation timestamp (approved_at)', OLD.payment_id;
                END IF;
                -- 4. Audit evidence documented in metadata
                IF NEW.metadata IS NULL OR NEW.metadata->>'reconciliation_evidence' IS NULL OR TRIM(NEW.metadata->>'reconciliation_evidence') = '' THEN
                    RAISE EXCEPTION 'Cannot reconcile Captured_Pending_Review % to Completed without documented reconciliation_evidence in metadata', OLD.payment_id;
                END IF;
            ELSIF NEW.status NOT IN ('Duplicate_Pending_Refund', 'Refunded', 'Refund_Denied') THEN
                RAISE EXCEPTION 'Invalid status transition for Captured_Pending_Review record %: permitted transitions are Completed (with valid session and audit evidence), Duplicate_Pending_Refund, Refunded, or Refund_Denied (attempted: %)', OLD.payment_id, NEW.status;
            END IF;
        END IF;

        -- D. External refund verification requirement: transition to Refunded requires external refund reference and authorized actor
        IF NEW.status = 'Refunded' AND OLD.status <> 'Refunded' THEN
            IF NEW.approved_by IS NULL THEN
                RAISE EXCEPTION 'Cannot mark payment % as Refunded without authorized actor (approved_by)', OLD.payment_id;
            END IF;
            IF NEW.metadata IS NULL OR (
                (NEW.metadata->>'refund_id' IS NULL OR TRIM(NEW.metadata->>'refund_id') = '') AND
                (NEW.metadata->>'external_refund_ref' IS NULL OR TRIM(NEW.metadata->>'external_refund_ref') = '') AND
                (NEW.metadata->>'razorpay_refund_id' IS NULL OR TRIM(NEW.metadata->>'razorpay_refund_id') = '')
            ) THEN
                RAISE EXCEPTION 'Cannot mark payment % as Refunded without external refund reference in metadata (refund_id, external_refund_ref, or razorpay_refund_id)', OLD.payment_id;
            END IF;
        END IF;

        -- E. Refund denial audit requirement: transition to Refund_Denied requires denial reason and authorized actor
        IF NEW.status = 'Refund_Denied' AND OLD.status <> 'Refund_Denied' THEN
            IF NEW.approved_by IS NULL THEN
                RAISE EXCEPTION 'Cannot mark payment % as Refund_Denied without authorized actor (approved_by)', OLD.payment_id;
            END IF;
            IF NEW.metadata IS NULL OR (NEW.metadata->>'denial_reason' IS NULL OR TRIM(NEW.metadata->>'denial_reason') = '') THEN
                RAISE EXCEPTION 'Cannot mark payment % as Refund_Denied without documented denial_reason in metadata', OLD.payment_id;
            END IF;
        END IF;

        -- F. Refunded, Refund_Denied and Rejected are terminal: once marked, status cannot change
        IF OLD.status IN ('Refunded', 'Refund_Denied', 'Rejected') AND NEW.status IS DISTINCT FROM OLD.status THEN
            RAISE EXCEPTION 'Cannot mutate status of terminal payment record % (status: %)', OLD.payment_id, OLD.status;
        END IF;
    END IF;
    RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.publish_academic_policy_immediate(p_cycle_start_year integer, p_expected_current_revision integer, p_effective_from timestamp with time zone, p_policy jsonb, p_actor text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_min_effective TIMESTAMPTZ := v_now + interval '10 minutes';
  v_current_revision INTEGER;
  v_current_effective TIMESTAMPTZ;
  v_active public.academic_policy_revisions%ROWTYPE;
  v_pending public.academic_policy_revisions%ROWTYPE;
  v_revision INTEGER;
  v_id UUID;
BEGIN
  IF p_cycle_start_year NOT BETWEEN 2000 AND 2200 OR
     p_effective_from IS NULL OR
     COALESCE(length(trim(p_actor)), 0) = 0 OR
     NOT public.is_valid_academic_policy_json(p_policy) THEN
    RETURN jsonb_build_object('success', false, 'code', 'INVALID_ACADEMIC_POLICY');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('academic-policy:' || p_cycle_start_year::TEXT, 0));

  PERFORM public.promote_and_prune_academic_policies(p_cycle_start_year);

  -- Enforce at most 1 pending future published policy per cycle.
  SELECT * INTO v_pending
  FROM public.academic_policy_revisions
  WHERE academic_cycle_start_year = p_cycle_start_year
    AND status = 'published'
    AND effective_from > v_now
  ORDER BY effective_from DESC, revision DESC
  LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'PENDING_ACADEMIC_POLICY_EXISTS',
      'pendingPolicy', jsonb_build_object(
        'id', v_pending.id,
        'revision', v_pending.revision,
        'effectiveFrom', v_pending.effective_from,
        'policy', v_pending.policy
      )
    );
  END IF;

  IF p_effective_from < v_min_effective THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'MIN_LEAD_TIME_REQUIRED',
      'minEffectiveFrom', v_min_effective
    );
  END IF;

  SELECT COALESCE(MAX(revision), 0), MAX(effective_from)
    INTO v_current_revision, v_current_effective
  FROM public.academic_policy_revisions
  WHERE academic_cycle_start_year = p_cycle_start_year
    AND status = 'published';

  IF v_current_revision <> p_expected_current_revision THEN
    RETURN jsonb_build_object('success', false, 'code', 'STALE_ACADEMIC_POLICY', 'currentRevision', v_current_revision);
  END IF;

  IF v_current_effective IS NOT NULL AND p_effective_from <= v_current_effective THEN
    RETURN jsonb_build_object('success', false, 'code', 'AMBIGUOUS_ACADEMIC_EFFECTIVE_DATE', 'currentRevision', v_current_revision);
  END IF;

  SELECT * INTO v_active
  FROM public.academic_policy_revisions
  WHERE academic_cycle_start_year = p_cycle_start_year
    AND status = 'published'
    AND effective_from <= v_now
  ORDER BY effective_from DESC, revision DESC
  LIMIT 1;

  v_revision := v_current_revision + 1;
  INSERT INTO public.academic_policy_revisions (
    academic_cycle_start_year, revision, status, effective_from, policy, previous_policy, notified_at,
    created_by, published_by, published_at, draft_version, updated_at
  ) VALUES (
    p_cycle_start_year, v_revision, 'published', p_effective_from, p_policy, v_active.policy, NULL,
    p_actor, p_actor, v_now, 1, v_now
  ) RETURNING id INTO v_id;

  -- Do NOT prune backups or overwrite system_settings.deadline until effective_from arrives.
  RETURN jsonb_build_object(
    'success', true,
    'id', v_id,
    'revision', v_revision,
    'cycleStartYear', p_cycle_start_year,
    'effectiveFrom', p_effective_from
  );
END $function$;

CREATE OR REPLACE FUNCTION public.publish_academic_policy_revision(p_revision_id uuid, p_expected_current_revision integer, p_expected_draft_version integer, p_actor text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_draft public.academic_policy_revisions%ROWTYPE;
  v_current_revision INTEGER;
  v_current_effective TIMESTAMPTZ;
BEGIN
  SELECT * INTO v_draft FROM public.academic_policy_revisions WHERE id = p_revision_id;
  IF NOT FOUND OR v_draft.status <> 'draft' THEN
    RETURN jsonb_build_object('success', false, 'code', 'ACADEMIC_DRAFT_NOT_FOUND');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('academic-policy:' || v_draft.academic_cycle_start_year::TEXT, 0));
  SELECT * INTO v_draft FROM public.academic_policy_revisions WHERE id = p_revision_id FOR UPDATE;
  IF NOT FOUND OR v_draft.status <> 'draft' THEN
    RETURN jsonb_build_object('success', false, 'code', 'ACADEMIC_DRAFT_NOT_FOUND');
  END IF;
  IF v_draft.draft_version <> p_expected_draft_version THEN
    RETURN jsonb_build_object('success', false, 'code', 'STALE_ACADEMIC_DRAFT', 'currentDraftVersion', v_draft.draft_version);
  END IF;
  SELECT COALESCE(MAX(revision), 0), MAX(effective_from)
    INTO v_current_revision, v_current_effective
  FROM public.academic_policy_revisions
  WHERE academic_cycle_start_year = v_draft.academic_cycle_start_year AND status = 'published';

  IF v_current_revision <> p_expected_current_revision THEN
    RETURN jsonb_build_object('success', false, 'code', 'STALE_ACADEMIC_POLICY', 'currentRevision', v_current_revision);
  END IF;
  IF v_draft.revision <> v_current_revision + 1 THEN
    RETURN jsonb_build_object('success', false, 'code', 'ACADEMIC_DRAFT_ORDER_CONFLICT', 'currentRevision', v_current_revision);
  END IF;
  IF v_current_effective IS NOT NULL AND v_draft.effective_from <= v_current_effective THEN
    RETURN jsonb_build_object('success', false, 'code', 'AMBIGUOUS_ACADEMIC_EFFECTIVE_DATE', 'currentRevision', v_current_revision);
  END IF;
  IF COALESCE(length(trim(p_actor)), 0) = 0 THEN
    RETURN jsonb_build_object('success', false, 'code', 'INVALID_POLICY_PUBLISHER');
  END IF;
  IF NOT public.is_valid_academic_policy_json(v_draft.policy) THEN
    RETURN jsonb_build_object('success', false, 'code', 'INVALID_ACADEMIC_POLICY');
  END IF;

  UPDATE public.academic_policy_revisions
  SET status = 'published', published_by = p_actor, published_at = clock_timestamp()
  WHERE id = p_revision_id;

  RETURN jsonb_build_object('success', true, 'id', p_revision_id, 'revision', v_draft.revision,
                            'cycleStartYear', v_draft.academic_cycle_start_year,
                            'effectiveFrom', v_draft.effective_from);
END $function$;

CREATE OR REPLACE FUNCTION public.publish_bus_fee_revision(p_cycle_start_year integer, p_purpose text, p_expected_revision integer, p_amount numeric, p_effective_from timestamp with time zone, p_actor text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_min_effective TIMESTAMPTZ := v_now + interval '10 minutes';
  v_current_revision INTEGER;
  v_current_effective TIMESTAMPTZ;
  v_active public.bus_fee_revisions%ROWTYPE;
  v_pending public.bus_fee_revisions%ROWTYPE;
  v_revision INTEGER;
  v_id UUID;
BEGIN
  IF p_cycle_start_year NOT BETWEEN 2000 AND 2200 OR
     p_purpose NOT IN ('all', 'new_registration', 'renewal') OR
     p_amount IS NULL OR p_amount <= 0 OR p_amount * 100 <> ROUND(p_amount * 100) OR
     p_effective_from IS NULL OR COALESCE(length(trim(p_actor)), 0) = 0 THEN
    RETURN jsonb_build_object('success', false, 'code', 'INVALID_FEE_REVISION');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('bus-fee:' || p_cycle_start_year::TEXT || ':' || p_purpose, 0));

  -- Clean up any previously matured revisions beyond Active + 2 Backups.
  PERFORM public.promote_and_prune_bus_fee_revisions(p_cycle_start_year, p_purpose);

  -- Enforce at most 1 pending future revision per (cycle, purpose).
  SELECT * INTO v_pending
  FROM public.bus_fee_revisions
  WHERE academic_cycle_start_year = p_cycle_start_year
    AND purpose = p_purpose
    AND effective_from > v_now
  ORDER BY effective_from DESC, revision DESC
  LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'PENDING_FEE_REVISION_EXISTS',
      'pendingRevision', jsonb_build_object(
        'id', v_pending.id,
        'revision', v_pending.revision,
        'amount', v_pending.amount,
        'effectiveFrom', v_pending.effective_from,
        'createdBy', v_pending.created_by
      )
    );
  END IF;

  -- Enforce minimum 10-minute rollback grace window.
  IF p_effective_from < v_min_effective THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'MIN_LEAD_TIME_REQUIRED',
      'minEffectiveFrom', v_min_effective
    );
  END IF;

  SELECT COALESCE(MAX(revision), 0), MAX(effective_from)
    INTO v_current_revision, v_current_effective
  FROM public.bus_fee_revisions
  WHERE academic_cycle_start_year = p_cycle_start_year
    AND purpose = p_purpose;

  IF v_current_revision <> p_expected_revision THEN
    RETURN jsonb_build_object('success', false, 'code', 'STALE_FEE_REVISION', 'currentRevision', v_current_revision);
  END IF;

  IF v_current_effective IS NOT NULL AND p_effective_from <= v_current_effective THEN
    RETURN jsonb_build_object('success', false, 'code', 'AMBIGUOUS_FEE_EFFECTIVE_DATE', 'currentRevision', v_current_revision);
  END IF;

  SELECT * INTO v_active
  FROM public.bus_fee_revisions
  WHERE academic_cycle_start_year = p_cycle_start_year
    AND purpose = p_purpose
    AND effective_from <= v_now
  ORDER BY effective_from DESC, revision DESC
  LIMIT 1;

  IF FOUND AND v_active.amount = p_amount THEN
    RETURN jsonb_build_object('success', false, 'code', 'UNCHANGED_FEE_AMOUNT', 'activeAmount', v_active.amount);
  END IF;

  v_revision := v_current_revision + 1;
  INSERT INTO public.bus_fee_revisions (
    academic_cycle_start_year, purpose, revision, amount, effective_from, previous_amount, notified_at, created_by
  ) VALUES (
    p_cycle_start_year, p_purpose, v_revision, p_amount, p_effective_from, v_active.amount, NULL, p_actor
  )
  RETURNING id INTO v_id;

  -- Do NOT prune backups here — wait until p_effective_from actually arrives!
  RETURN jsonb_build_object(
    'success', true,
    'id', v_id,
    'cycleStartYear', p_cycle_start_year,
    'purpose', p_purpose,
    'revision', v_revision,
    'amount', p_amount,
    'previousAmount', v_active.amount,
    'effectiveFrom', p_effective_from
  );
END $function$;

CREATE OR REPLACE FUNCTION public.queue_pickup_runtime_cleanup()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    IF OLD.status IN ('raised','waiting','acknowledged') THEN
        IF TG_OP = 'DELETE' OR NEW.status NOT IN ('raised','waiting','acknowledged') THEN
            INSERT INTO public.pickup_runtime_cleanup (flag_id, bus_id) VALUES (OLD.id, OLD.bus_id)
            ON CONFLICT (flag_id) DO NOTHING;
        END IF;
    END IF;
    RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.reap_stale_trip_batch(p_heartbeat_timeout_seconds integer, p_limit integer)
 RETURNS TABLE(cleaned_trip_id uuid, cleaned_bus_id text, cleaned_driver_id text, removed_flags jsonb, eligibility_delay_ms double precision)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    candidate record;
    locked_trip record;
    cutoff timestamptz := clock_timestamp() - make_interval(secs => p_heartbeat_timeout_seconds);
    ended jsonb;
BEGIN
    FOR candidate IN
        SELECT b.id AS bus_id, t.trip_id
        FROM public.buses b JOIN public.active_trips t ON t.bus_id = b.id
        WHERE t.last_heartbeat < cutoff
        ORDER BY t.last_heartbeat, b.id
        LIMIT CASE WHEN p_limit IS NOT NULL THEN greatest(1, least(p_limit, 32)) END
        FOR UPDATE OF b SKIP LOCKED
    LOOP
        SELECT t.trip_id, t.bus_id, t.driver_id, t.last_heartbeat INTO locked_trip
        FROM public.active_trips t
        WHERE t.trip_id = candidate.trip_id AND t.bus_id = candidate.bus_id AND t.last_heartbeat < cutoff
        FOR UPDATE;
        IF NOT FOUND THEN CONTINUE; END IF;

        ended := public.end_trip_atomically(
            locked_trip.trip_id::text, locked_trip.bus_id, locked_trip.driver_id, 0, 'completed_stale'
        );
        IF NOT COALESCE((ended->>'success')::boolean, false) THEN
            RAISE EXCEPTION 'Could not reap the stale trip';
        END IF;
        RETURN QUERY SELECT locked_trip.trip_id, locked_trip.bus_id, locked_trip.driver_id,
            ended->'removedFlags',
            (EXTRACT(EPOCH FROM clock_timestamp() - locked_trip.last_heartbeat) * 1000
              - p_heartbeat_timeout_seconds * 1000)::double precision;
    END LOOP;
END;
$function$;

CREATE OR REPLACE FUNCTION public.reap_stale_trips(p_heartbeat_timeout_seconds integer DEFAULT 600)
 RETURNS TABLE(cleaned_trip_id uuid, cleaned_bus_id text, cleaned_driver_id text, removed_flags jsonb)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
    SELECT x.cleaned_trip_id, x.cleaned_bus_id, x.cleaned_driver_id, x.removed_flags
    FROM public.reap_stale_trip_batch(p_heartbeat_timeout_seconds, NULL) x
$function$;

CREATE OR REPLACE FUNCTION public.reassign_students_atomically(p_plans jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_plan           JSONB;
    v_student        RECORD;
    v_old_shift      TEXT;
    v_new_shift      TEXT;
    v_target_route_id TEXT;
    v_stop_name      TEXT;
    v_student_id     TEXT;
    v_from_bus_id    TEXT;
    v_to_bus_id      TEXT;
    v_bus_id_item    TEXT;
    v_processed      INTEGER := 0;
    v_cap_result     JSONB;
    v_affected_buses TEXT[] := ARRAY[]::TEXT[];
    v_morning_load   INTEGER;
    v_evening_load   INTEGER;
    v_bus_capacity   INTEGER;
BEGIN
    -- 1. Lock all target student_profiles rows in deterministic ascending uid order first
    PERFORM 1 FROM public.student_profiles
    WHERE uid IN (
        SELECT DISTINCT COALESCE(elem->>'studentUid', elem->>'studentId', elem->>'student_id')
        FROM jsonb_array_elements(p_plans) AS elem
        WHERE COALESCE(elem->>'studentUid', elem->>'studentId', elem->>'student_id') IS NOT NULL
    )
    ORDER BY uid ASC
    FOR UPDATE;

    -- 2. Lock all affected buses in deterministic ascending id order second (no FOR UPDATE with ARRAY_AGG)
    PERFORM id
    FROM public.buses
    WHERE id IN (
        SELECT DISTINCT COALESCE(plan->>'toBusId', plan->>'to_bus_id')
        FROM jsonb_array_elements(p_plans) AS plan
        WHERE COALESCE(plan->>'toBusId', plan->>'to_bus_id') IS NOT NULL
          AND COALESCE(plan->>'toBusId', plan->>'to_bus_id') <> ''
        UNION
        SELECT DISTINCT bus_id
        FROM public.student_profiles
        WHERE uid IN (
            SELECT DISTINCT COALESCE(elem->>'studentUid', elem->>'studentId', elem->>'student_id')
            FROM jsonb_array_elements(p_plans) AS elem
            WHERE COALESCE(elem->>'studentUid', elem->>'studentId', elem->>'student_id') IS NOT NULL
        )
        AND bus_id IS NOT NULL
    )
    ORDER BY id ASC
    FOR UPDATE;

    SELECT ARRAY_AGG(id ORDER BY id ASC)
    INTO v_affected_buses
    FROM public.buses
    WHERE id IN (
        SELECT DISTINCT COALESCE(plan->>'toBusId', plan->>'to_bus_id')
        FROM jsonb_array_elements(p_plans) AS plan
        WHERE COALESCE(plan->>'toBusId', plan->>'to_bus_id') IS NOT NULL
          AND COALESCE(plan->>'toBusId', plan->>'to_bus_id') <> ''
        UNION
        SELECT DISTINCT bus_id
        FROM public.student_profiles
        WHERE uid IN (
            SELECT DISTINCT COALESCE(elem->>'studentUid', elem->>'studentId', elem->>'student_id')
            FROM jsonb_array_elements(p_plans) AS elem
            WHERE COALESCE(elem->>'studentUid', elem->>'studentId', elem->>'student_id') IS NOT NULL
        )
        AND bus_id IS NOT NULL
    );

    FOR v_plan IN SELECT * FROM jsonb_array_elements(p_plans) LOOP
        v_student_id  := COALESCE(v_plan->>'studentUid', v_plan->>'studentId', v_plan->>'student_id');
        v_from_bus_id := COALESCE(v_plan->>'fromBusId', v_plan->>'from_bus_id');
        v_to_bus_id   := COALESCE(v_plan->>'toBusId', v_plan->>'to_bus_id');

        IF v_student_id IS NULL OR v_student_id = '' THEN CONTINUE; END IF;

        SELECT uid, shift, bus_id, stop_name, seat_released_at, status
        INTO v_student
        FROM student_profiles
        WHERE uid = v_student_id
        FOR UPDATE;

        IF NOT FOUND THEN CONTINUE; END IF;

        v_old_shift := LOWER(TRIM(COALESCE(v_student.shift, 'Morning')));
        IF v_old_shift NOT IN ('morning', 'evening') THEN v_old_shift := 'morning'; END IF;

        v_new_shift := LOWER(TRIM(COALESCE(v_plan->>'studentShift', v_plan->>'shift', v_student.shift, 'Morning')));
        IF v_new_shift NOT IN ('morning', 'evening') THEN
            RAISE EXCEPTION 'INVALID_SHIFT: Student % cannot be assigned unsupported shift %', v_student_id, COALESCE(v_plan->>'studentShift', v_plan->>'shift');
        END IF;

        v_stop_name := COALESCE(v_plan->>'stopName', v_plan->>'stop_name', v_student.stop_name);

        -- Lookup route_id and shift of destination bus & validate bus-shift compatibility
        DECLARE
            v_target_bus_shift TEXT;
        BEGIN
            SELECT route_id, shift INTO v_target_route_id, v_target_bus_shift FROM buses WHERE id = v_to_bus_id;
            IF NOT FOUND THEN
                RAISE EXCEPTION 'BUS_NOT_FOUND: Destination bus % does not exist', v_to_bus_id;
            END IF;
            IF (LOWER(TRIM(COALESCE(v_target_bus_shift, 'both'))) = 'morning' AND v_new_shift = 'evening')
               OR (LOWER(TRIM(COALESCE(v_target_bus_shift, 'both'))) = 'evening' AND v_new_shift = 'morning') THEN
                RAISE EXCEPTION 'SHIFT_MISMATCH: Destination bus % operates in % shift and cannot serve % shift',
                    v_to_bus_id, COALESCE(v_target_bus_shift, 'Both'), v_new_shift;
            END IF;
        END;

        -- Update student assignment
        UPDATE student_profiles SET
            bus_id           = v_to_bus_id,
            route_id         = COALESCE(v_target_route_id, route_id),
            shift            = CASE WHEN v_new_shift = 'evening' THEN 'Evening' ELSE 'Morning' END,
            stop_name        = v_stop_name,
            updated_at       = NOW()
        WHERE uid = v_student_id;

        v_processed := v_processed + 1;
    END LOOP;

    -- Recalculate loads for all locked buses (marker-aware seat ownership)
    IF v_affected_buses IS NOT NULL AND array_length(v_affected_buses, 1) > 0 THEN
        FOREACH v_bus_id_item IN ARRAY v_affected_buses LOOP
            SELECT
                COUNT(*) FILTER (WHERE LOWER(TRIM(shift)) = 'morning' AND seat_released_at IS NULL AND status IN ('active', 'soft_blocked', 'pending_deletion')),
                COUNT(*) FILTER (WHERE LOWER(TRIM(shift)) = 'evening' AND seat_released_at IS NULL AND status IN ('active', 'soft_blocked', 'pending_deletion'))
            INTO v_morning_load, v_evening_load
            FROM student_profiles
            WHERE bus_id = v_bus_id_item;

            SELECT capacity INTO v_bus_capacity FROM buses WHERE id = v_bus_id_item;

            IF v_bus_capacity IS NOT NULL THEN
                IF v_morning_load > v_bus_capacity OR v_evening_load > v_bus_capacity THEN
                    RAISE EXCEPTION 'CAPACITY_EXCEEDED: Bus % capacity is % but reassignment results in Morning: %, Evening: %',
                        v_bus_id_item, v_bus_capacity, v_morning_load, v_evening_load;
                END IF;
            END IF;

            UPDATE buses
            SET morning_load    = v_morning_load,
                evening_load    = v_evening_load,
                current_members = v_morning_load + v_evening_load,
                updated_at      = NOW()
            WHERE id = v_bus_id_item;
        END LOOP;
    END IF;

    RETURN jsonb_build_object('success', true, 'processed', v_processed);
END;
$function$;

CREATE OR REPLACE FUNCTION public.reassign_students_atomically(p_plans jsonb, p_operation_id text, p_actor_id text, p_actor_label text DEFAULT 'Admin'::text, p_reason text DEFAULT 'Smart Allocation'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_plan           JSONB;
    v_student        RECORD;
    v_student_id     TEXT;
    v_from_bus_id    TEXT;
    v_to_bus_id      TEXT;
    v_to_route_id    TEXT;
    v_shift          TEXT;
    v_affected_buses TEXT[];
    v_bus_id         TEXT;
    v_moved_count    INTEGER := 0;
    v_changes        JSONB := '[]'::jsonb;
BEGIN
    IF p_operation_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.processed_operations WHERE operation_id = p_operation_id
    ) THEN
        RETURN jsonb_build_object('success', true, 'idempotent', true, 'movedCount', 0);
    END IF;

    -- Lock target student rows in deterministic order
    PERFORM uid FROM public.student_profiles
    WHERE uid IN (
        SELECT DISTINCT COALESCE(elem->>'studentUid', elem->>'studentId', elem->>'student_id')
        FROM jsonb_array_elements(p_plans) AS elem
        WHERE COALESCE(elem->>'studentUid', elem->>'studentId', elem->>'student_id') IS NOT NULL
    )
    ORDER BY uid ASC
    FOR UPDATE;

    -- F-DB-04: Lock buses FOR UPDATE without aggregate function (avoids SQLSTATE 0A000)
    PERFORM id FROM public.buses
    WHERE id IN (
        SELECT DISTINCT COALESCE(plan->>'toBusId', plan->>'to_bus_id')
        FROM jsonb_array_elements(p_plans) AS plan
        WHERE COALESCE(plan->>'toBusId', plan->>'to_bus_id') IS NOT NULL
          AND COALESCE(plan->>'toBusId', plan->>'to_bus_id') <> ''
        UNION
        SELECT DISTINCT bus_id
        FROM public.student_profiles
        WHERE uid IN (
            SELECT DISTINCT COALESCE(elem->>'studentUid', elem->>'studentId', elem->>'student_id')
            FROM jsonb_array_elements(p_plans) AS elem
            WHERE COALESCE(elem->>'studentUid', elem->>'studentId', elem->>'student_id') IS NOT NULL
        )
        AND bus_id IS NOT NULL
    )
    ORDER BY id ASC
    FOR UPDATE;

    SELECT ARRAY_AGG(id ORDER BY id ASC)
    INTO v_affected_buses
    FROM public.buses
    WHERE id IN (
        SELECT DISTINCT COALESCE(plan->>'toBusId', plan->>'to_bus_id')
        FROM jsonb_array_elements(p_plans) AS plan
        WHERE COALESCE(plan->>'toBusId', plan->>'to_bus_id') IS NOT NULL
          AND COALESCE(plan->>'toBusId', plan->>'to_bus_id') <> ''
        UNION
        SELECT DISTINCT bus_id
        FROM public.student_profiles
        WHERE uid IN (
            SELECT DISTINCT COALESCE(elem->>'studentUid', elem->>'studentId', elem->>'student_id')
            FROM jsonb_array_elements(p_plans) AS elem
            WHERE COALESCE(elem->>'studentUid', elem->>'studentId', elem->>'student_id') IS NOT NULL
        )
        AND bus_id IS NOT NULL
    );

    FOR v_plan IN SELECT * FROM jsonb_array_elements(p_plans) LOOP
        v_student_id  := COALESCE(v_plan->>'studentUid', v_plan->>'studentId', v_plan->>'student_id');
        v_to_bus_id   := COALESCE(v_plan->>'toBusId', v_plan->>'to_bus_id');
        v_to_route_id := COALESCE(v_plan->>'toRouteId', v_plan->>'to_route_id');

        IF v_student_id IS NULL OR v_student_id = '' OR v_to_bus_id IS NULL OR v_to_bus_id = '' THEN
            CONTINUE;
        END IF;

        SELECT uid, shift, bus_id, route_id, stop_name, seat_released_at
        INTO v_student
        FROM public.student_profiles
        WHERE uid = v_student_id;

        IF NOT FOUND THEN CONTINUE; END IF;

        v_from_bus_id := v_student.bus_id;
        v_shift := LOWER(TRIM(COALESCE(v_student.shift, 'morning')));
        IF v_shift NOT IN ('morning', 'evening') THEN
            RAISE EXCEPTION 'INVALID_SHIFT: student % has unsupported shift %', v_student_id, v_student.shift;
        END IF;

        DECLARE
            v_target_bus_shift TEXT;
            v_bus_route_id TEXT;
        BEGIN
            SELECT route_id, shift INTO v_bus_route_id, v_target_bus_shift FROM public.buses WHERE id = v_to_bus_id;
            IF NOT FOUND THEN
                RAISE EXCEPTION 'BUS_NOT_FOUND: Destination bus % does not exist', v_to_bus_id;
            END IF;
            IF (LOWER(TRIM(COALESCE(v_target_bus_shift, 'both'))) = 'morning' AND v_shift = 'evening')
               OR (LOWER(TRIM(COALESCE(v_target_bus_shift, 'both'))) = 'evening' AND v_shift = 'morning') THEN
                RAISE EXCEPTION 'SHIFT_MISMATCH: Destination bus % operates in % shift and cannot serve % shift',
                    v_to_bus_id, COALESCE(v_target_bus_shift, 'Both'), v_shift;
            END IF;
            IF v_to_route_id IS NULL OR v_to_route_id = '' THEN
                v_to_route_id := v_bus_route_id;
            END IF;
        END;

        UPDATE public.student_profiles
        SET bus_id = v_to_bus_id,
            route_id = COALESCE(v_to_route_id, route_id),
            updated_at = NOW()
        WHERE uid = v_student_id;

        v_moved_count := v_moved_count + 1;
        v_changes := v_changes || jsonb_build_array(jsonb_build_object(
            'docId', v_student_id,
            'fromBusId', v_from_bus_id,
            'toBusId', v_to_bus_id,
            'fromRouteId', v_student.route_id,
            'toRouteId', v_to_route_id
        ));
    END LOOP;

    -- Recalculate loads and enforce capacity on all affected buses
    IF v_affected_buses IS NOT NULL THEN
        FOREACH v_bus_id IN ARRAY v_affected_buses LOOP
            UPDATE public.buses b
            SET morning_load = COALESCE((
                    SELECT COUNT(*) FROM public.student_profiles sp
                    WHERE sp.bus_id = b.id AND sp.status IN ('active', 'soft_blocked', 'pending_deletion')
                      AND sp.seat_released_at IS NULL AND LOWER(COALESCE(sp.shift, 'morning')) IN ('morning', 'both')
                ), 0),
                evening_load = COALESCE((
                    SELECT COUNT(*) FROM public.student_profiles sp
                    WHERE sp.bus_id = b.id AND sp.status IN ('active', 'soft_blocked', 'pending_deletion')
                      AND sp.seat_released_at IS NULL AND LOWER(COALESCE(sp.shift, 'morning')) IN ('evening', 'both')
                ), 0),
                updated_at = NOW()
            WHERE b.id = v_bus_id;

            UPDATE public.buses
            SET current_members = morning_load + evening_load
            WHERE id = v_bus_id;

            IF EXISTS (
                SELECT 1 FROM public.buses
                WHERE id = v_bus_id AND (morning_load > capacity OR evening_load > capacity)
            ) THEN
                RAISE EXCEPTION 'CAPACITY_EXCEEDED: bus % exceeded capacity during reassignment', v_bus_id;
            END IF;
        END LOOP;
    END IF;

    IF p_operation_id IS NOT NULL THEN
        INSERT INTO public.processed_operations (operation_id, operation_type, actor_id, created_at)
        VALUES (p_operation_id, 'student_reassignment', p_actor_id, NOW())
        ON CONFLICT (operation_id) DO NOTHING;
    END IF;

    RETURN jsonb_build_object('success', true, 'movedCount', v_moved_count, 'changes', v_changes);
END;
$function$;

CREATE OR REPLACE FUNCTION public.reconcile_application_academic_policy(p_application_id text, p_policy_revision_id uuid, p_actor text, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_application public.applications%ROWTYPE;
  v_policy public.academic_policy_revisions%ROWTYPE;
BEGIN
  SELECT * INTO v_application FROM public.applications
  WHERE application_id = p_application_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'code', 'APPLICATION_NOT_FOUND'); END IF;
  IF v_application.academic_policy_revision_id IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'APPLICATION_POLICY_ALREADY_BOUND');
  END IF;
  SELECT * INTO v_policy FROM public.academic_policy_revisions
  WHERE id = p_policy_revision_id AND status = 'published'
    AND effective_from <= COALESCE(v_application.submitted_at, v_application.created_at);
  IF NOT FOUND OR v_application.session_start_year IS NULL OR
     v_policy.academic_cycle_start_year <> v_application.session_start_year THEN
    RETURN jsonb_build_object('success', false, 'code', 'RECONCILIATION_CYCLE_MISMATCH');
  END IF;
  IF COALESCE(length(trim(p_actor)), 0) = 0 OR COALESCE(length(trim(p_reason)), 0) < 10 THEN
    RETURN jsonb_build_object('success', false, 'code', 'RECONCILIATION_AUDIT_REQUIRED');
  END IF;
  UPDATE public.applications SET academic_policy_revision_id = v_policy.id,
    academic_policy_snapshot = v_policy.policy, academic_policy_bound_at = clock_timestamp(),
    updated_at = clock_timestamp()
  WHERE application_id = p_application_id;
  RETURN jsonb_build_object('success', true, 'applicationId', p_application_id,
    'policyRevisionId', v_policy.id, 'revision', v_policy.revision);
END $function$;

CREATE OR REPLACE FUNCTION public.record_pickup_boarding()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    INSERT INTO public.pickup_boarding_outcomes (flag_id,trip_id,student_uid)
    SELECT NEW.id,t.trip_id,NEW.student_uid
    FROM public.active_trips t
    WHERE t.trip_id::text=NEW.trip_id AND t.bus_id=NEW.bus_id
      AND t.driver_id=NEW.ack_by_driver_uid AND t.status='active'
      AND NEW.student_uid IS NOT NULL
    ON CONFLICT (flag_id) DO NOTHING;
    RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.register_driver_location_session(p_driver_uid text, p_device_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE bound_device text; v_now timestamptz;
BEGIN
    IF NULLIF(btrim(p_device_id),'') IS NULL OR length(p_device_id) > 200 THEN
        RETURN jsonb_build_object('success',false,'error','Invalid device identifier');
    END IF;
    SELECT device_id INTO bound_device FROM public.active_trips
    WHERE driver_id=p_driver_uid AND status='active' AND expires_at > clock_timestamp() FOR UPDATE;
    IF bound_device IS NOT NULL AND bound_device IS DISTINCT FROM p_device_id THEN
        RETURN jsonb_build_object('success',false,'error','Another registered device owns the current trip');
    END IF;
    v_now := clock_timestamp();
    INSERT INTO public.device_sessions (user_id,feature,device_id,created_at,last_active_at,last_active,expires_at)
    VALUES (p_driver_uid,'driver_location_share',p_device_id,v_now,v_now,v_now,v_now + interval '24 hours')
    ON CONFLICT (user_id,feature) DO UPDATE SET
        device_id=EXCLUDED.device_id, created_at=EXCLUDED.created_at, last_active_at=EXCLUDED.last_active_at,
        last_active=EXCLUDED.last_active, expires_at=EXCLUDED.expires_at;
    RETURN jsonb_build_object('success',true);
END;
$function$;

CREATE OR REPLACE FUNCTION public.reject_application(p_application_id text, p_rejector_uid text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_app JSONB;
BEGIN
    v_app := validate_application_for_rejection(p_application_id, p_rejector_uid);
    IF v_app IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Application not found or not in rejectable state', 'status', 409);
    END IF;
    RETURN jsonb_build_object('success', true, 'application', v_app);
END;
$function$;

CREATE OR REPLACE FUNCTION public.release_application_activation_claim(p_application_id text, p_lock_id text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    UPDATE public.applications
    SET processing_lock = NULL,
        processing_started_at = NULL,
        processing_lease_expires_at = NULL
    WHERE application_id = p_application_id
      AND processing_lock = p_lock_id;

    RETURN FOUND;
END;
$function$;

CREATE OR REPLACE FUNCTION public.release_application_lock(p_application_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    UPDATE applications SET processing_lock = NULL, processing_started_at = NULL,
        processing_lease_expires_at = NULL, processing_result = NULL, processing_completed_at = NULL
    WHERE application_id = p_application_id;
    RETURN jsonb_build_object('success', true);
END;
$function$;

CREATE OR REPLACE FUNCTION public.release_trip_lock(p_trip_id text, p_bus_id text, p_driver_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_updated INTEGER := 0;
    v_bus_id text;
    v_is_valid_uuid BOOLEAN;
BEGIN
    v_is_valid_uuid := (p_trip_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');
    IF NOT v_is_valid_uuid THEN
        RETURN jsonb_build_object('success', false, 'released', false, 'error', 'Invalid trip_id UUID');
    END IF;

    SELECT bus_id INTO v_bus_id FROM public.active_trips WHERE trip_id = p_trip_id::uuid;
    PERFORM id FROM public.buses WHERE id = v_bus_id FOR UPDATE;

    DELETE FROM public.active_trips
    WHERE trip_id = p_trip_id::uuid
      AND bus_id IN (
          p_bus_id,
          REPLACE(p_bus_id, 'bus_', ''),
          'bus_' || REPLACE(p_bus_id, 'bus_', '')
      )
      AND driver_id = p_driver_id
      AND status = 'active';
    GET DIAGNOSTICS v_updated = ROW_COUNT;

    -- F-FLT-01: Only clear driver/bus pointers when this caller actually owned & deleted the active lock
    IF v_updated > 0 THEN
        UPDATE public.driver_profiles
        SET trip_active = false, active_trip_id = NULL, updated_at = NOW()
        WHERE uid = p_driver_id AND active_trip_id = p_trip_id::uuid::text;

        UPDATE public.buses
        SET active_driver_id = NULL,
            active_trip_id   = NULL,
            last_ended_at    = NOW(),
            updated_at       = NOW()
        WHERE id = v_bus_id AND active_trip_id = p_trip_id::uuid::text;
    END IF;

    RETURN jsonb_build_object('success', true, 'released', v_updated > 0);
END;
$function$;

CREATE OR REPLACE FUNCTION public.remember_trip_generation()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    INSERT INTO public.bus_trip_generations (bus_id, trip_id, ownership_generation)
    VALUES (NEW.bus_id, NEW.trip_id, NEW.ownership_generation)
    ON CONFLICT (bus_id) DO UPDATE SET trip_id=EXCLUDED.trip_id, ownership_generation=EXCLUDED.ownership_generation
    WHERE public.bus_trip_generations.ownership_generation < EXCLUDED.ownership_generation;
    RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.resolve_academic_policy_revision(p_cycle_start_year integer, p_as_of timestamp with time zone DEFAULT transaction_timestamp())
 RETURNS TABLE(id uuid, academic_cycle_start_year integer, revision integer, effective_from timestamp with time zone, effective_until timestamp with time zone, policy jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT r.id, r.academic_cycle_start_year, r.revision, r.effective_from,
         (SELECT MIN(next_revision.effective_from)
          FROM public.academic_policy_revisions next_revision
          WHERE next_revision.academic_cycle_start_year = r.academic_cycle_start_year
            AND next_revision.status = 'published'
            AND next_revision.effective_from > r.effective_from) AS effective_until,
         r.policy
  FROM public.academic_policy_revisions r
  WHERE r.academic_cycle_start_year = p_cycle_start_year
    AND r.status = 'published'
    AND r.effective_from <= p_as_of
  ORDER BY r.effective_from DESC, r.revision DESC
  LIMIT 1
$function$;

CREATE OR REPLACE FUNCTION public.resolve_bus_fee_revision(p_cycle_start_year integer, p_purpose text, p_as_of timestamp with time zone DEFAULT transaction_timestamp())
 RETURNS TABLE(id uuid, academic_cycle_start_year integer, purpose text, revision integer, amount numeric, currency text, effective_from timestamp with time zone, created_by text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT r.id, r.academic_cycle_start_year, r.purpose, r.revision, r.amount, r.currency, r.effective_from, r.created_by
  FROM public.bus_fee_revisions r
  WHERE r.academic_cycle_start_year = p_cycle_start_year
    AND r.purpose IN (p_purpose, 'all')
    AND r.effective_from <= p_as_of
  ORDER BY (r.purpose = p_purpose) DESC, r.effective_from DESC, r.revision DESC
  LIMIT 1
$function$;

CREATE OR REPLACE FUNCTION public.resolve_dispatch_pickup_block(p_driver_uid text, p_student_uid text, p_actor text, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_actor_role text;
BEGIN
    SELECT role INTO v_actor_role FROM public.users
    WHERE uid = p_actor AND role IN ('admin', 'moderator');
    IF NOT FOUND THEN RETURN jsonb_build_object('error', 'FORBIDDEN'); END IF;

    UPDATE public.pickup_driver_blocks
    SET active = false, expires_at = NULL, updated_by = p_actor, updated_at = clock_timestamp()
    WHERE driver_uid = p_driver_uid AND student_uid = p_student_uid AND active
      AND (expires_at IS NULL OR expires_at > clock_timestamp());
    IF NOT FOUND THEN RETURN jsonb_build_object('success', true, 'changed', false); END IF;

    RETURN jsonb_build_object('success', true, 'changed', true);
END;
$function$;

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

CREATE OR REPLACE FUNCTION public.soft_block_student_with_seat_release(p_student_uid text, p_bus_id text, p_shift text, p_release_seat boolean, p_soft_blocked_at timestamp with time zone, p_seat_released_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_student          RECORD;
    v_effective_bus_id TEXT;
    v_effective_shift  TEXT;
    v_capacity_result  JSONB := '{}'::jsonb;
    v_should_release   BOOLEAN;
BEGIN
    SELECT uid, status, bus_id, shift, seat_released_at
    INTO v_student
    FROM public.student_profiles
    WHERE uid = p_student_uid
    FOR UPDATE;

    IF v_student IS NULL THEN
        RETURN jsonb_build_object('success', false, 'status', 404, 'error', 'Student not found');
    END IF;

    IF v_student.status <> 'active' THEN
        RETURN jsonb_build_object(
            'success', false, 'status', 409,
            'error', 'Student not active, already blocked or deleted',
            'current_status', v_student.status
        );
    END IF;

    -- F-FLT-02: Always use locked DB bus_id and shift instead of caller-supplied values
    v_effective_bus_id := v_student.bus_id;
    v_effective_shift  := LOWER(TRIM(COALESCE(v_student.shift, 'morning')));
    v_should_release   := p_release_seat AND v_student.seat_released_at IS NULL AND v_effective_bus_id IS NOT NULL;

    IF v_should_release THEN
        IF v_effective_shift = 'both' THEN
            PERFORM public.bus_decrement_capacity(v_effective_bus_id, 'morning');
            SELECT * FROM public.bus_decrement_capacity(v_effective_bus_id, 'evening') INTO v_capacity_result;
        ELSIF v_effective_shift IN ('morning', 'evening') THEN
            SELECT * FROM public.bus_decrement_capacity(v_effective_bus_id, v_effective_shift) INTO v_capacity_result;
        ELSE
            SELECT * FROM public.bus_decrement_capacity(v_effective_bus_id, 'morning') INTO v_capacity_result;
        END IF;
    END IF;

    UPDATE public.student_profiles SET
        status           = 'soft_blocked',
        soft_block       = COALESCE(p_soft_blocked_at, soft_block, NOW()),
        seat_released_at = CASE WHEN v_should_release THEN COALESCE(p_seat_released_at, NOW()) ELSE seat_released_at END,
        updated_at       = NOW()
    WHERE uid = p_student_uid;

    RETURN jsonb_build_object(
        'success',       true,
        'student_uid',   p_student_uid,
        'status',        'soft_blocked',
        'seat_released', v_should_release,
        'bus_id',        v_effective_bus_id,
        'capacity',      v_capacity_result
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.soft_block_student_with_seat_release(p_student_uid text, p_bus_id text, p_shift text, p_release_seat boolean, p_soft_blocked_at timestamp with time zone, p_seat_released_at timestamp with time zone, p_expected_soft_block timestamp with time zone, p_expected_valid_until timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_student          RECORD;
    v_effective_bus_id TEXT;
    v_effective_shift  TEXT;
    v_capacity_result  JSONB := '{}'::jsonb;
    v_should_release   BOOLEAN;
BEGIN
    SELECT uid, status, bus_id, shift, seat_released_at, soft_block, valid_until
    INTO v_student
    FROM public.student_profiles
    WHERE uid = p_student_uid
    FOR UPDATE;

    IF v_student IS NULL THEN
        RETURN jsonb_build_object('success', false, 'status', 404, 'error', 'Student not found');
    END IF;

    IF v_student.status <> 'active' THEN
        RETURN jsonb_build_object(
            'success', false, 'status', 409,
            'error', 'Student not active, already blocked or deleted',
            'current_status', v_student.status
        );
    END IF;

    IF v_student.soft_block IS DISTINCT FROM p_expected_soft_block
       OR v_student.valid_until IS DISTINCT FROM p_expected_valid_until THEN
        RETURN jsonb_build_object('success', false, 'status', 409, 'error', 'Student entitlement changed');
    END IF;

    -- F-FLT-02: Always use locked DB bus_id and shift instead of caller-supplied values
    v_effective_bus_id := v_student.bus_id;
    v_effective_shift  := LOWER(TRIM(COALESCE(v_student.shift, 'morning')));
    v_should_release   := p_release_seat AND v_student.seat_released_at IS NULL AND v_effective_bus_id IS NOT NULL;

    IF v_should_release THEN
        IF v_effective_shift = 'both' THEN
            PERFORM public.bus_decrement_capacity(v_effective_bus_id, 'morning');
            SELECT * FROM public.bus_decrement_capacity(v_effective_bus_id, 'evening') INTO v_capacity_result;
        ELSIF v_effective_shift IN ('morning', 'evening') THEN
            SELECT * FROM public.bus_decrement_capacity(v_effective_bus_id, v_effective_shift) INTO v_capacity_result;
        ELSE
            SELECT * FROM public.bus_decrement_capacity(v_effective_bus_id, 'morning') INTO v_capacity_result;
        END IF;
    END IF;

    UPDATE public.student_profiles SET
        status           = 'soft_blocked',
        soft_block       = COALESCE(p_soft_blocked_at, soft_block, NOW()),
        seat_released_at = CASE WHEN v_should_release THEN COALESCE(p_seat_released_at, NOW()) ELSE seat_released_at END,
        updated_at       = NOW()
    WHERE uid = p_student_uid;

    RETURN jsonb_build_object(
        'success',       true,
        'student_uid',   p_student_uid,
        'status',        'soft_blocked',
        'seat_released', v_should_release,
        'bus_id',        v_effective_bus_id,
        'capacity',      v_capacity_result
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.transition_application_state(p_application_id text, p_new_state text, p_actor_uid text, p_actor_role text DEFAULT NULL::text, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_app RECORD;
    v_valid_from TEXT[];
BEGIN
    SELECT state, applicant_uid, form_data INTO v_app FROM applications WHERE application_id = p_application_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Application not found', 'status', 404);
    END IF;

    -- Define valid transition matrix
    v_valid_from := CASE p_new_state
        WHEN 'awaiting_verification' THEN ARRAY['draft']
        WHEN 'verified'             THEN ARRAY['awaiting_verification']
        WHEN 'submitted'            THEN ARRAY['verified']
        WHEN 'approved'             THEN ARRAY['submitted', 'pending_seat_allocation']
        WHEN 'rejected'             THEN ARRAY['awaiting_verification', 'verified', 'submitted', 'pending_seat_allocation']
        WHEN 'verified_upcoming'    THEN ARRAY['verified']
        WHEN 'pending_seat_allocation' THEN ARRAY['submitted', 'verified_upcoming']
        WHEN 'expired'              THEN ARRAY['verified_upcoming', 'pending_seat_allocation', 'submitted']
        ELSE ARRAY[]::TEXT[]
    END;

    IF NOT (v_app.state = ANY(v_valid_from)) THEN
        RETURN jsonb_build_object('success', false, 'error', format('Invalid transition: %s to %s', v_app.state, p_new_state), 'status', 400);
    END IF;

    -- IDOR prevention: submitting a verified application requires the actor to be the applicant
    IF p_new_state = 'submitted' AND v_app.applicant_uid IS NOT NULL AND v_app.applicant_uid <> p_actor_uid THEN
        RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: applicant UID does not match actor', 'status', 403);
    END IF;

    UPDATE applications SET
        state = p_new_state, updated_at = NOW(),
        state_history = COALESCE(state_history, '[]'::jsonb) || jsonb_build_object('state', p_new_state, 'timestamp', NOW()::text, 'actor', p_actor_uid),
        submitted_at = CASE WHEN p_new_state = 'submitted' THEN NOW() ELSE submitted_at END,
        submitted_by = CASE WHEN p_new_state = 'submitted' THEN p_actor_uid ELSE submitted_by END,
        verified_at  = CASE WHEN p_new_state = 'verified' THEN NOW() ELSE verified_at END,
        verified_by  = CASE WHEN p_new_state = 'verified' THEN p_actor_uid ELSE verified_by END,
        verified_by_id = CASE WHEN p_new_state = 'verified' THEN p_actor_uid ELSE verified_by_id END,
        approved_at  = CASE WHEN p_new_state = 'approved' THEN NOW() ELSE approved_at END,
        approved_by  = CASE WHEN p_new_state = 'approved' THEN p_actor_uid ELSE approved_by END,
        approved_by_id = CASE WHEN p_new_state = 'approved' THEN p_actor_uid ELSE approved_by_id END,
        expired_at   = CASE WHEN p_new_state = 'expired' THEN NOW() ELSE expired_at END,
        expiry_reason = CASE WHEN p_new_state = 'expired' THEN COALESCE(p_reason, 'Automated expiration') ELSE expiry_reason END
    WHERE application_id = p_application_id;

    RETURN jsonb_build_object('success', true, 'application_id', p_application_id, 'new_state', p_new_state);
END;
$function$;

CREATE OR REPLACE FUNCTION public.transition_application_state(p_application_id text, p_new_state text, p_actor_uid text, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_app RECORD;
    v_valid_from TEXT[];
BEGIN
    SELECT state, applicant_uid, form_data INTO v_app FROM applications WHERE application_id = p_application_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Application not found', 'status', 404);
    END IF;

    -- Define valid transition matrix
    v_valid_from := CASE p_new_state
        WHEN 'awaiting_verification' THEN ARRAY['draft']
        WHEN 'verified'             THEN ARRAY['awaiting_verification']
        WHEN 'submitted'            THEN ARRAY['verified']
        WHEN 'approved'             THEN ARRAY['submitted', 'pending_seat_allocation']
        WHEN 'rejected'             THEN ARRAY['awaiting_verification', 'verified', 'submitted', 'pending_seat_allocation']
        WHEN 'verified_upcoming'    THEN ARRAY['verified']
        WHEN 'pending_seat_allocation' THEN ARRAY['submitted', 'verified_upcoming']
        WHEN 'expired'              THEN ARRAY['verified_upcoming', 'pending_seat_allocation', 'submitted']
        ELSE ARRAY[]::TEXT[]
    END;

    -- Authoritative transition guard: verify that current state (v_app.state) is in valid source states
    IF NOT (v_app.state = ANY(v_valid_from)) THEN
        RETURN jsonb_build_object('success', false, 'error', format('Invalid transition: %s to %s', v_app.state, p_new_state), 'status', 400);
    END IF;

    -- IDOR prevention: submitting a verified application requires the actor to be the applicant
    IF p_new_state = 'submitted' AND v_app.applicant_uid IS NOT NULL AND v_app.applicant_uid <> p_actor_uid THEN
        RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: applicant UID does not match actor', 'status', 403);
    END IF;

    UPDATE applications SET
        state = p_new_state, updated_at = NOW(),
        state_history = COALESCE(state_history, '[]'::jsonb) || jsonb_build_object('state', p_new_state, 'timestamp', NOW()::text, 'actor', p_actor_uid),
        submitted_at = CASE WHEN p_new_state = 'submitted' THEN NOW() ELSE submitted_at END,
        submitted_by = CASE WHEN p_new_state = 'submitted' THEN p_actor_uid ELSE submitted_by END,
        verified_at  = CASE WHEN p_new_state = 'verified' THEN NOW() ELSE verified_at END,
        verified_by  = CASE WHEN p_new_state = 'verified' THEN p_actor_uid ELSE verified_by END,
        verified_by_id = CASE WHEN p_new_state = 'verified' THEN p_actor_uid ELSE verified_by_id END,
        approved_at  = CASE WHEN p_new_state = 'approved' THEN NOW() ELSE approved_at END,
        approved_by  = CASE WHEN p_new_state = 'approved' THEN p_actor_uid ELSE approved_by END,
        approved_by_id = CASE WHEN p_new_state = 'approved' THEN p_actor_uid ELSE approved_by_id END,
        expired_at   = CASE WHEN p_new_state = 'expired' THEN NOW() ELSE expired_at END,
        expiry_reason = CASE WHEN p_new_state = 'expired' THEN COALESCE(p_reason, 'Automated expiration') ELSE expiry_reason END
    WHERE application_id = p_application_id;

    RETURN jsonb_build_object('success', true, 'application_id', p_application_id, 'new_state', p_new_state);
END;
$function$;

CREATE OR REPLACE FUNCTION public.transition_pickup(p_flag_id uuid, p_actor text, p_action text)
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
    SELECT public.transition_pickup(p_flag_id, p_actor, p_action, NULL::text);
$function$;

CREATE OR REPLACE FUNCTION public.transition_pickup(p_flag_id uuid, p_actor text, p_action text, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    f public.waiting_flags;
    t public.active_trips;
    v_actor_role text;
    v_now timestamptz;
    v_target text;
    v_dispatch boolean := p_action IN ('approve_review', 'dismiss_review');
BEGIN
    IF p_action IS NULL OR p_action NOT IN (
        'acknowledge', 'board', 'dismiss', 'auto_acknowledge', 'pass_by', 'approve_review', 'dismiss_review'
    ) THEN
        RETURN jsonb_build_object('error', 'INVALID_ACTION');
    END IF;

    IF v_dispatch THEN
        SELECT role INTO v_actor_role FROM public.users
        WHERE uid = p_actor AND role IN ('admin', 'moderator');
        IF NOT FOUND THEN RETURN jsonb_build_object('error', 'FORBIDDEN'); END IF;
    ELSIF NULLIF(p_actor, '') IS NULL THEN
        RETURN jsonb_build_object('error', 'FORBIDDEN');
    END IF;

    SELECT * INTO f FROM public.waiting_flags WHERE id = p_flag_id;
    IF NOT FOUND THEN RETURN jsonb_build_object('error', 'NOT_FOUND'); END IF;

    -- Same active-trip then flag order as trip cleanup and pickup creation.
    SELECT * INTO t FROM public.active_trips
    WHERE trip_id::text = f.trip_id AND bus_id = f.bus_id FOR UPDATE;
    IF NOT FOUND OR (NOT v_dispatch AND t.driver_id IS DISTINCT FROM p_actor) THEN
        RETURN jsonb_build_object('error', 'FORBIDDEN');
    END IF;

    SELECT * INTO f FROM public.waiting_flags WHERE id = p_flag_id FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('error', 'NOT_FOUND'); END IF;
    v_now := clock_timestamp();
    IF f.trip_id IS DISTINCT FROM t.trip_id::text OR f.bus_id IS DISTINCT FROM t.bus_id
        OR f.route_id IS DISTINCT FROM t.route_id OR t.status IS DISTINCT FROM 'active' OR t.expires_at <= v_now THEN
        RETURN jsonb_build_object('error', 'FORBIDDEN');
    END IF;
    IF f.dispatch_review IS DISTINCT FROM v_dispatch THEN
        RETURN jsonb_build_object('error', CASE WHEN v_dispatch THEN 'CONFLICT' ELSE 'FORBIDDEN' END);
    END IF;

    v_target := CASE p_action
        WHEN 'acknowledge' THEN 'acknowledged'
        WHEN 'auto_acknowledge' THEN 'acknowledged'
        WHEN 'board' THEN 'boarded'
        WHEN 'dismiss' THEN 'removed'
        WHEN 'dismiss_review' THEN 'removed'
        WHEN 'pass_by' THEN 'expired'
        ELSE f.status
    END;
    IF NOT v_dispatch AND f.status = v_target THEN
        RETURN jsonb_build_object('success', true, 'changed', false, 'flag', to_jsonb(f));
    END IF;
    IF COALESCE(f.expires_at, f.created_at + interval '4 hours', '-infinity'::timestamptz) <= v_now THEN
        RETURN jsonb_build_object('error', 'EXPIRED');
    END IF;
    IF f.status NOT IN ('raised', 'waiting', 'acknowledged') THEN
        RETURN jsonb_build_object('error', 'CONFLICT');
    END IF;

    UPDATE public.waiting_flags SET
        status = v_target,
        dispatch_review = false,
        ack_sent = CASE WHEN v_target IN ('acknowledged', 'boarded') AND NOT v_dispatch THEN true ELSE ack_sent END,
        ack_by_driver_uid = CASE WHEN NOT v_dispatch AND p_action IN ('acknowledge', 'auto_acknowledge', 'board')
            THEN p_actor ELSE ack_by_driver_uid END
    WHERE id = p_flag_id RETURNING * INTO f;

    IF v_dispatch THEN
        INSERT INTO public.audit_events (action, category, actor_id, actor_role, target_type, target_id, metadata)
        VALUES (p_action, 'pickup', p_actor, v_actor_role, 'waiting_flag', p_flag_id::text,
            jsonb_build_object('tripId', f.trip_id, 'busId', f.bus_id, 'reason', NULLIF(left(p_reason, 500), '')));
    END IF;

    RETURN jsonb_build_object('success', true, 'changed', true, 'flag', to_jsonb(f));
END;
$function$;

CREATE OR REPLACE FUNCTION public.transition_pickup_from_fix(p_flag_id uuid, p_actor text, p_action text, p_trip_id uuid, p_ownership_generation bigint, p_device_id text, p_fix_time timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE t public.active_trips;
BEGIN
    IF p_action IS NULL OR p_action NOT IN ('auto_acknowledge','pass_by') THEN
        RETURN jsonb_build_object('error','FORBIDDEN');
    END IF;
    SELECT * INTO t FROM public.active_trips WHERE trip_id=p_trip_id FOR UPDATE;
    IF NOT FOUND OR t.driver_id IS DISTINCT FROM p_actor OR t.ownership_generation IS DISTINCT FROM p_ownership_generation
      OR t.device_id IS DISTINCT FROM p_device_id OR NULLIF(btrim(p_device_id),'') IS NULL
      OR t.expires_at <= clock_timestamp() THEN
        RETURN jsonb_build_object('error','FORBIDDEN');
    END IF;
    PERFORM 1 FROM public.device_sessions WHERE user_id=p_actor AND feature='driver_location_share'
      AND device_id=p_device_id AND expires_at > clock_timestamp() FOR SHARE;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','FORBIDDEN'); END IF;
    IF p_fix_time IS NULL OR p_fix_time < clock_timestamp() - interval '30 seconds' OR NOT EXISTS (
        SELECT 1 FROM public.trip_live_locations WHERE trip_id=p_trip_id AND fix_time=p_fix_time
    ) OR NOT EXISTS (SELECT 1 FROM public.waiting_flags WHERE id=p_flag_id AND trip_id=p_trip_id::text) THEN
        RETURN jsonb_build_object('error','CONFLICT');
    END IF;
    RETURN public.transition_pickup(p_flag_id,p_actor,p_action,NULL::text);
END;
$function$;

CREATE OR REPLACE FUNCTION public.update_academic_policy_draft(p_revision_id uuid, p_expected_draft_version integer, p_effective_from timestamp with time zone, p_policy jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_draft public.academic_policy_revisions%ROWTYPE;
BEGIN
  SELECT * INTO v_draft FROM public.academic_policy_revisions WHERE id = p_revision_id;
  IF NOT FOUND OR v_draft.status <> 'draft' THEN
    RETURN jsonb_build_object('success', false, 'code', 'ACADEMIC_DRAFT_NOT_FOUND');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('academic-policy:' || v_draft.academic_cycle_start_year::TEXT, 0));
  SELECT * INTO v_draft FROM public.academic_policy_revisions WHERE id = p_revision_id FOR UPDATE;
  IF NOT FOUND OR v_draft.status <> 'draft' THEN
    RETURN jsonb_build_object('success', false, 'code', 'ACADEMIC_DRAFT_NOT_FOUND');
  END IF;
  IF v_draft.draft_version <> p_expected_draft_version THEN
    RETURN jsonb_build_object('success', false, 'code', 'STALE_ACADEMIC_DRAFT', 'currentDraftVersion', v_draft.draft_version);
  END IF;
  IF p_effective_from IS NULL OR NOT public.is_valid_academic_policy_json(p_policy) THEN
    RETURN jsonb_build_object('success', false, 'code', 'INVALID_ACADEMIC_POLICY');
  END IF;
  UPDATE public.academic_policy_revisions
  SET effective_from = p_effective_from, policy = p_policy,
      draft_version = draft_version + 1, updated_at = clock_timestamp()
  WHERE id = p_revision_id;
  RETURN jsonb_build_object('success', true, 'id', p_revision_id, 'revision', v_draft.revision,
                            'draftVersion', v_draft.draft_version + 1);
END $function$;

CREATE OR REPLACE FUNCTION public.update_bus_configuration(p_bus_id text, p_changes jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    b public.buses;
    v_capacity integer;
    v_morning integer;
    v_evening integer;
    v_shift text;
    v_route_id text;
    v_route_name text;
    v_route_changed boolean;
BEGIN
    SELECT * INTO b FROM public.buses WHERE id = p_bus_id FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('error', 'Bus not found', 'status', 404); END IF;
    IF b.active_trip_id IS NOT NULL OR EXISTS (
        SELECT 1 FROM public.active_trips
        WHERE bus_id = b.id AND status = 'active' AND expires_at > clock_timestamp()
    ) THEN
        RETURN jsonb_build_object('error', 'Cannot update bus configuration during an active trip.', 'status', 409);
    END IF;

    v_capacity := COALESCE((p_changes->>'capacity')::integer, b.capacity);
    -- H-5 FIX: Always compute authoritative shift loads strictly from student_profiles under lock;
    -- never trust caller-supplied morningLoad/eveningLoad values.
    SELECT
        COUNT(*) FILTER (WHERE LOWER(TRIM(COALESCE(shift, 'morning'))) IN ('morning', 'both')),
        COUNT(*) FILTER (WHERE LOWER(TRIM(COALESCE(shift, 'morning'))) IN ('evening', 'both'))
    INTO v_morning, v_evening
    FROM public.student_profiles
    WHERE bus_id = b.id
      AND seat_released_at IS NULL
      AND status IN ('active', 'soft_blocked', 'pending_deletion');
    v_morning := COALESCE(v_morning, 0);
    v_evening := COALESCE(v_evening, 0);
    v_shift := COALESCE(NULLIF(p_changes->>'shift', ''), b.shift);
    IF v_capacity <= 0 THEN
        RETURN jsonb_build_object('error', 'Capacity must be a positive integer.', 'status', 400);
    END IF;
    IF v_morning > v_capacity OR v_evening > v_capacity THEN
        RETURN jsonb_build_object('error', 'A shift load exceeds the new bus capacity.', 'status', 409);
    END IF;
    IF LOWER(TRIM(COALESCE(v_shift, ''))) NOT IN ('morning', 'evening', 'both') THEN
        RETURN jsonb_build_object('error', 'Invalid bus shift. Must be Morning, Evening, or Both.', 'status', 400);
    END IF;
    v_shift := CASE
        WHEN LOWER(TRIM(v_shift)) = 'morning' THEN 'Morning'
        WHEN LOWER(TRIM(v_shift)) = 'evening' THEN 'Evening'
        ELSE 'Both'
    END;
    IF (v_shift = 'Morning' AND v_evening > 0) OR (v_shift = 'Evening' AND v_morning > 0) THEN
        RETURN jsonb_build_object('error', 'The selected shift conflicts with existing student load.', 'status', 400);
    END IF;

    v_route_id := COALESCE(NULLIF(p_changes->>'routeId', ''), b.route_id);
    v_route_changed := v_route_id IS DISTINCT FROM b.route_id;
    v_route_name := b.route_name;
    IF v_route_changed THEN
        SELECT route_name INTO v_route_name FROM public.routes WHERE id = v_route_id;
        IF NOT FOUND THEN RETURN jsonb_build_object('error', 'Route not found', 'status', 404); END IF;
    END IF;

    UPDATE public.buses SET
        bus_number = COALESCE(NULLIF(p_changes->>'busNumber', ''), b.bus_number),
        status = COALESCE(NULLIF(lower(p_changes->>'status'), ''), b.status),
        capacity = v_capacity, morning_load = v_morning, evening_load = v_evening,
        current_members = v_morning + v_evening,
        shift = v_shift, route_id = v_route_id, route_name = v_route_name, updated_at = clock_timestamp()
    WHERE id = b.id;

    IF v_route_changed THEN
        UPDATE public.student_profiles SET route_id = v_route_id, updated_at = clock_timestamp()
        WHERE bus_id = b.id;
        UPDATE public.driver_profiles SET route_id = v_route_id, assigned_route_id = v_route_id, updated_at = clock_timestamp()
        WHERE bus_id = b.id OR assigned_bus_id = b.id;
    END IF;

    RETURN jsonb_build_object('success', true, 'routeChanged', v_route_changed);
EXCEPTION
    WHEN unique_violation THEN
        RETURN jsonb_build_object('error', 'That bus number is already in use.', 'status', 400);
    WHEN invalid_text_representation OR numeric_value_out_of_range OR check_violation THEN
        RETURN jsonb_build_object('error', 'Invalid bus configuration.', 'status', 400);
END;
$function$;

CREATE OR REPLACE FUNCTION public.update_payments_updated_at()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.update_reassignment_logs_updated_at()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.update_student_profile_atomic(p_uid text, p_patch jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_old public.student_profiles%ROWTYPE;
    v_new public.student_profiles%ROWTYPE;
    v_bus TEXT;
    v_columns TEXT;
    v_capacity_changed BOOLEAN;
BEGIN
    IF jsonb_typeof(p_patch) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid profile patch'; END IF;
    SELECT * INTO v_old FROM public.student_profiles WHERE uid = p_uid FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Student not found'; END IF;
    p_patch := p_patch - 'uid' - 'created_at';
    SELECT * INTO v_new FROM jsonb_populate_record(v_old, p_patch);
    IF v_old.seat_released_at IS NOT NULL AND v_new.status = 'active' THEN
        RAISE EXCEPTION 'Seat reclaim requires the renewal allocation workflow';
    END IF;
    IF v_new.shift IS DISTINCT FROM v_old.shift AND lower(v_new.shift) NOT IN ('morning','evening') THEN
        RAISE EXCEPTION 'Invalid student shift';
    END IF;
    v_capacity_changed := (v_old.bus_id, v_old.shift, v_old.status, v_old.seat_released_at)
        IS DISTINCT FROM (v_new.bus_id, v_new.shift, v_new.status, v_new.seat_released_at);
    IF v_capacity_changed THEN
        PERFORM id FROM public.buses WHERE id IN (v_old.bus_id, v_new.bus_id) ORDER BY id FOR UPDATE;
    END IF;
    IF v_new.bus_id IS NOT NULL THEN
        DECLARE
            v_bus_shift TEXT;
            v_bus_route TEXT;
            v_eff_shift TEXT := LOWER(TRIM(COALESCE(v_new.shift, 'morning')));
        BEGIN
            SELECT route_id, shift INTO v_bus_route, v_bus_shift FROM public.buses WHERE id = v_new.bus_id;
            IF NOT FOUND THEN
                RAISE EXCEPTION 'Assigned bus not found';
            END IF;
            IF (v_new.bus_id IS DISTINCT FROM v_old.bus_id OR v_new.shift IS DISTINCT FROM v_old.shift) AND (
                (LOWER(TRIM(COALESCE(v_bus_shift, 'both'))) = 'morning' AND v_eff_shift = 'evening')
                OR (LOWER(TRIM(COALESCE(v_bus_shift, 'both'))) = 'evening' AND v_eff_shift = 'morning')
            ) THEN
                RAISE EXCEPTION 'SHIFT_MISMATCH: Bus % operates in % shift and cannot serve % shift',
                    v_new.bus_id, COALESCE(v_bus_shift, 'Both'), v_eff_shift;
            END IF;
            IF v_new.bus_id IS DISTINCT FROM v_old.bus_id THEN
                v_new.route_id := v_bus_route;
                p_patch := p_patch || jsonb_build_object('route_id', v_new.route_id);
            END IF;
        END;
    END IF;
    SELECT string_agg(format('%I = candidate.%I', key, key), ', ' ORDER BY key)
    INTO v_columns FROM jsonb_object_keys(p_patch) key
    WHERE key IN (SELECT attname FROM pg_attribute WHERE attrelid='public.student_profiles'::regclass AND attnum>0 AND NOT attisdropped);
    IF v_columns IS NOT NULL THEN
        EXECUTE format('UPDATE public.student_profiles s SET %s FROM jsonb_populate_record(NULL::public.student_profiles, $1) candidate WHERE s.uid=$2',v_columns)
        USING to_jsonb(v_new),p_uid;
    END IF;
    IF NOT v_capacity_changed THEN RETURN jsonb_build_object('success',true); END IF;
    FOR v_bus IN SELECT DISTINCT id FROM public.buses WHERE id IN (v_old.bus_id,v_new.bus_id) ORDER BY id LOOP
        UPDATE public.buses b SET
            morning_load=(SELECT count(*) FROM public.student_profiles s WHERE s.bus_id=b.id AND s.status IN ('active','soft_blocked','pending_deletion') AND s.seat_released_at IS NULL AND lower(s.shift) IN ('morning','both')),
            evening_load=(SELECT count(*) FROM public.student_profiles s WHERE s.bus_id=b.id AND s.status IN ('active','soft_blocked','pending_deletion') AND s.seat_released_at IS NULL AND lower(s.shift) IN ('evening','both'))
        WHERE b.id=v_bus;
        IF EXISTS (SELECT 1 FROM public.buses WHERE id=v_bus AND (morning_load>capacity OR evening_load>capacity)) THEN
            RAISE EXCEPTION 'CAPACITY_EXCEEDED: bus %',v_bus;
        END IF;
        UPDATE public.buses SET current_members=morning_load+evening_load,updated_at=now() WHERE id=v_bus;
    END LOOP;
    RETURN jsonb_build_object('success',true);
END;
$function$;

CREATE OR REPLACE FUNCTION public.update_updated_at_column()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.user_has_role(p_uid text, p_role text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    -- F-DB-10: Prevent authenticated callers from enumerating arbitrary UIDs
    IF auth.role() <> 'service_role' AND (auth.uid() IS NULL OR p_uid <> auth.uid()::text) THEN
        RETURN FALSE;
    END IF;
    RETURN EXISTS (
        SELECT 1 FROM public.users WHERE uid = p_uid AND role = p_role
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_application_for_approval(p_application_id text, p_approver_uid text, p_lease_minutes integer DEFAULT 5)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_app JSONB;
BEGIN
    UPDATE applications
    SET processing_lock = p_approver_uid, processing_started_at = NOW(),
        processing_lease_expires_at = NOW() + (p_lease_minutes || ' minutes')::INTERVAL,
        processing_result = NULL, processing_completed_at = NULL
    WHERE application_id = p_application_id
      AND state IN ('submitted', 'pending_seat_allocation')
      AND (processing_lock IS NULL OR processing_lease_expires_at < NOW())
    RETURNING to_jsonb(applications.*) INTO v_app;
    RETURN v_app;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_application_for_rejection(p_application_id text, p_rejector_uid text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_app JSONB;
    v_rejectable_states TEXT[] := ARRAY['submitted','verified_upcoming','pending_seat_allocation'];
BEGIN
    UPDATE applications
    SET processing_lock = p_rejector_uid, processing_started_at = NOW(),
        processing_lease_expires_at = NOW() + INTERVAL '5 minutes',
        processing_result = NULL, processing_completed_at = NULL
    WHERE application_id = p_application_id AND state = ANY(v_rejectable_states)
      AND (processing_lock IS NULL OR processing_lease_expires_at < NOW())
    RETURNING to_jsonb(applications.*) INTO v_app;
    RETURN v_app;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_dynamic_pickup()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_driver text;
  v_trip_expires_at timestamptz;
BEGIN
  -- Serialize pickup creation against trip termination and other requests for this trip.
  SELECT driver_id, expires_at INTO v_driver, v_trip_expires_at FROM public.active_trips
   WHERE trip_id::text=NEW.trip_id AND bus_id=NEW.bus_id
     AND status='active' AND expires_at > clock_timestamp() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Trip no longer active'; END IF;
  UPDATE public.waiting_flags SET status='expired'
    WHERE student_uid=NEW.student_uid AND status IN ('raised','waiting','acknowledged')
      AND (expires_at IS NULL OR expires_at <= clock_timestamp());
  IF EXISTS (SELECT 1 FROM public.waiting_flags WHERE student_uid=NEW.student_uid
      AND status IN ('raised','waiting','acknowledged')) THEN
    RAISE EXCEPTION USING ERRCODE='23505', MESSAGE='Active pickup already exists';
  END IF;
  IF EXISTS (SELECT 1 FROM public.waiting_flags WHERE student_uid=NEW.student_uid
      AND created_at > clock_timestamp()-interval '30 seconds') THEN
    RAISE EXCEPTION USING ERRCODE='PT429', MESSAGE='Wait 30 seconds before another pickup request';
  END IF;
  NEW.dispatch_review := EXISTS (SELECT 1 FROM public.pickup_driver_blocks
    WHERE driver_uid=v_driver AND student_uid=NEW.student_uid AND active
      AND (expires_at IS NULL OR expires_at > clock_timestamp()));
  -- Align waiting flag lifetime with the active trip instead of expiring after 15 minutes mid-trip.
  NEW.expires_at := v_trip_expires_at;
  RETURN NEW;
END;
$function$;

SET check_function_bodies = true;

-- ── 7. VIEWS (ALL security_invoker = true) ───────────────────────────────────

CREATE OR REPLACE VIEW public."bus_stop_counts_view" WITH (security_invoker = true) AS
SELECT b.id AS bus_id,
    b.bus_number,
    r.id AS route_id,
    r.route_name,
    s.stop_name,
    s.shift,
    count(s.uid) AS student_count
   FROM ((buses b
     JOIN routes r ON (((r.buses @> jsonb_build_array(b.id)) OR (r.buses @> jsonb_build_array(b.bus_number)))))
     LEFT JOIN student_profiles s ON (((s.bus_id = b.id) AND (s.status = 'active'::text))))
  WHERE (s.stop_name IS NOT NULL)
  GROUP BY b.id, b.bus_number, r.id, r.route_name, s.stop_name, s.shift;

CREATE OR REPLACE VIEW public."current_trip_live_locations" WITH (security_invoker = true) AS
SELECT t.trip_id,
    t.bus_id,
    t.driver_id,
    t.ownership_generation,
    l.fix_time,
    l.location,
    t.route_id,
    t.shift,
    t.status,
    t.start_time,
    t.last_heartbeat,
    t.expires_at
   FROM (active_trips t
     LEFT JOIN trip_live_locations l USING (trip_id))
  WHERE ((t.status = 'active'::text) AND (t.expires_at > statement_timestamp()));

CREATE OR REPLACE VIEW public."bus_recovery_snapshots" WITH (security_invoker = true) AS
SELECT b.id AS bus_id,
    COALESCE(t.ownership_generation, g.ownership_generation, (0)::bigint) AS authority_generation,
    COALESCE(t.trip_id, g.trip_id) AS authority_trip_id,
    t.trip_id,
    t.ownership_generation,
    t.driver_id,
    t.route_id,
    t.shift,
    t.status,
    t.start_time,
    t.last_heartbeat,
    t.expires_at,
    t.location,
    COALESCE(f.pickups, '[]'::jsonb) AS pickups
   FROM (((buses b
     LEFT JOIN bus_trip_generations g ON ((g.bus_id = b.id)))
     LEFT JOIN current_trip_live_locations t ON ((t.bus_id = b.id)))
     LEFT JOIN LATERAL ( SELECT jsonb_agg(to_jsonb(latest.*)) AS pickups
           FROM ( SELECT DISTINCT ON (w.student_uid) w.id,
                    w.trip_id,
                    w.student_uid,
                    w.status,
                    w.expires_at
                   FROM waiting_flags w
                  WHERE ((w.bus_id = b.id) AND (w.trip_id = (t.trip_id)::text))
                  ORDER BY w.student_uid, w.created_at DESC, w.id DESC) latest) f ON (true));

-- ── 8. TRIGGERS ──────────────────────────────────────────────────────────────

DROP TRIGGER IF EXISTS "academic_policy_revision_mutation_guard" ON public."academic_policy_revisions";
CREATE TRIGGER academic_policy_revision_mutation_guard BEFORE DELETE OR UPDATE ON public.academic_policy_revisions FOR EACH ROW EXECUTE FUNCTION guard_academic_policy_revision_mutation();
DROP TRIGGER IF EXISTS "advance_rebound_trip_generation" ON public."active_trips";
CREATE TRIGGER advance_rebound_trip_generation BEFORE UPDATE OF device_id, driver_id, bus_id ON public.active_trips FOR EACH ROW EXECUTE FUNCTION advance_rebound_trip_generation();
DROP TRIGGER IF EXISTS "enqueue_start_notification" ON public."active_trips";
CREATE TRIGGER enqueue_start_notification AFTER INSERT ON public.active_trips FOR EACH ROW EXECUTE FUNCTION enqueue_trip_notification('start');
DROP TRIGGER IF EXISTS "remember_trip_generation" ON public."active_trips";
CREATE TRIGGER remember_trip_generation AFTER INSERT OR UPDATE OF ownership_generation, device_id, driver_id, bus_id ON public.active_trips FOR EACH ROW EXECUTE FUNCTION remember_trip_generation();
DROP TRIGGER IF EXISTS "trg_active_trips_updated_at" ON public."active_trips";
CREATE TRIGGER trg_active_trips_updated_at BEFORE UPDATE ON public.active_trips FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS "trg_admin_profiles_updated_at" ON public."admin_profiles";
CREATE TRIGGER trg_admin_profiles_updated_at BEFORE UPDATE ON public.admin_profiles FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS "application_policy_binding_guard" ON public."applications";
CREATE TRIGGER application_policy_binding_guard BEFORE INSERT OR UPDATE ON public.applications FOR EACH ROW EXECUTE FUNCTION guard_application_policy_binding();
DROP TRIGGER IF EXISTS "trg_applications_updated_at" ON public."applications";
CREATE TRIGGER trg_applications_updated_at BEFORE UPDATE ON public.applications FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS "bus_fee_revision_immutable" ON public."bus_fee_revisions";
CREATE TRIGGER bus_fee_revision_immutable BEFORE DELETE OR UPDATE ON public.bus_fee_revisions FOR EACH ROW EXECUTE FUNCTION guard_bus_fee_revision_immutable();
DROP TRIGGER IF EXISTS "guard_active_bus_assignment" ON public."buses";
CREATE TRIGGER guard_active_bus_assignment BEFORE DELETE OR UPDATE OF route_id, driver_uid, primary_driver_uid ON public.buses FOR EACH ROW EXECUTE FUNCTION guard_active_bus_assignment();
DROP TRIGGER IF EXISTS "trg_buses_updated_at" ON public."buses";
CREATE TRIGGER trg_buses_updated_at BEFORE UPDATE ON public.buses FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS "guard_live_driver_assignment" ON public."driver_profiles";
CREATE TRIGGER guard_live_driver_assignment BEFORE UPDATE OF bus_id, route_id, assigned_bus_id, assigned_route_id, is_reserved ON public.driver_profiles FOR EACH ROW EXECUTE FUNCTION guard_live_driver_assignment();
DROP TRIGGER IF EXISTS "trg_driver_profiles_updated_at" ON public."driver_profiles";
CREATE TRIGGER trg_driver_profiles_updated_at BEFORE UPDATE ON public.driver_profiles FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS "enqueue_end_notification" ON public."driver_trip_history";
CREATE TRIGGER enqueue_end_notification AFTER INSERT ON public.driver_trip_history FOR EACH ROW EXECUTE FUNCTION enqueue_trip_notification('end');
DROP TRIGGER IF EXISTS "trg_fcm_tokens_updated_at" ON public."fcm_tokens";
CREATE TRIGGER trg_fcm_tokens_updated_at BEFORE UPDATE ON public.fcm_tokens FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS "trg_moderator_profiles_updated_at" ON public."moderator_profiles";
CREATE TRIGGER trg_moderator_profiles_updated_at BEFORE UPDATE ON public.moderator_profiles FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS "trg_notifications_updated_at" ON public."notifications";
CREATE TRIGGER trg_notifications_updated_at BEFORE UPDATE ON public.notifications FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS "protect_completed_payments_trigger" ON public."payments";
CREATE TRIGGER protect_completed_payments_trigger BEFORE DELETE OR UPDATE ON public.payments FOR EACH ROW EXECUTE FUNCTION protect_completed_payments();
DROP TRIGGER IF EXISTS "update_payments_updated_at_trigger" ON public."payments";
CREATE TRIGGER update_payments_updated_at_trigger BEFORE UPDATE ON public.payments FOR EACH ROW EXECUTE FUNCTION update_payments_updated_at();
DROP TRIGGER IF EXISTS "trigger_update_reassignment_logs_updated_at" ON public."reassignment_logs";
CREATE TRIGGER trigger_update_reassignment_logs_updated_at BEFORE UPDATE ON public.reassignment_logs FOR EACH ROW EXECUTE FUNCTION update_reassignment_logs_updated_at();
DROP TRIGGER IF EXISTS "trg_routes_updated_at" ON public."routes";
CREATE TRIGGER trg_routes_updated_at BEFORE UPDATE ON public.routes FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS "student_profile_policy_from_application" ON public."student_profiles";
CREATE TRIGGER student_profile_policy_from_application BEFORE INSERT OR UPDATE ON public.student_profiles FOR EACH ROW EXECUTE FUNCTION bind_student_academic_policy_from_application();
DROP TRIGGER IF EXISTS "trg_student_profiles_updated_at" ON public."student_profiles";
CREATE TRIGGER trg_student_profiles_updated_at BEFORE UPDATE ON public.student_profiles FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS "trg_unauth_users_updated_at" ON public."unauth_users";
CREATE TRIGGER trg_unauth_users_updated_at BEFORE UPDATE ON public.unauth_users FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS "trg_users_updated_at" ON public."users";
CREATE TRIGGER trg_users_updated_at BEFORE UPDATE ON public.users FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS "pickup_boarded_outcome" ON public."waiting_flags";
CREATE TRIGGER pickup_boarded_outcome AFTER UPDATE OF status ON public.waiting_flags FOR EACH ROW WHEN (((new.status = 'boarded'::text) AND (old.status IS DISTINCT FROM new.status))) EXECUTE FUNCTION record_pickup_boarding();
DROP TRIGGER IF EXISTS "queue_pickup_runtime_cleanup" ON public."waiting_flags";
CREATE TRIGGER queue_pickup_runtime_cleanup AFTER DELETE OR UPDATE OF status ON public.waiting_flags FOR EACH ROW EXECUTE FUNCTION queue_pickup_runtime_cleanup();
DROP TRIGGER IF EXISTS "validate_dynamic_pickup" ON public."waiting_flags";
CREATE TRIGGER validate_dynamic_pickup BEFORE INSERT ON public.waiting_flags FOR EACH ROW EXECUTE FUNCTION validate_dynamic_pickup();

-- ── 9. INDEXES ───────────────────────────────────────────────────────────────

CREATE UNIQUE INDEX IF NOT EXISTS academic_policy_one_draft_per_cycle ON public.academic_policy_revisions USING btree (academic_cycle_start_year) WHERE (status = 'draft'::text);
CREATE UNIQUE INDEX IF NOT EXISTS academic_policy_one_published_start ON public.academic_policy_revisions USING btree (academic_cycle_start_year, effective_from) WHERE (status = 'published'::text);
CREATE INDEX IF NOT EXISTS idx_active_trips_status ON public.active_trips USING btree (status);
CREATE INDEX IF NOT EXISTS applications_policy_revision_idx ON public.applications USING btree (academic_policy_revision_id) WHERE (academic_policy_revision_id IS NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS idx_applications_active_student_session ON public.applications USING btree (applicant_uid, COALESCE(session_start_year, 0)) WHERE (state <> ALL (ARRAY['rejected'::text, 'cancelled'::text, 'expired'::text]));
CREATE INDEX IF NOT EXISTS idx_applications_applicant_state ON public.applications USING btree (applicant_uid, state);
CREATE INDEX IF NOT EXISTS idx_applications_applicant_uid ON public.applications USING btree (applicant_uid);
CREATE INDEX IF NOT EXISTS idx_applications_bus_id ON public.applications USING btree (bus_id);
CREATE INDEX IF NOT EXISTS idx_applications_created_at ON public.applications USING btree (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_applications_state ON public.applications USING btree (state);
CREATE INDEX IF NOT EXISTS idx_applications_state_type ON public.applications USING btree (state, application_type);
CREATE INDEX IF NOT EXISTS idx_audit_events_actor ON public.audit_events USING btree (actor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_events_category ON public.audit_events USING btree (category, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_events_created_at ON public.audit_events USING btree (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_events_metadata_opid ON public.audit_events USING btree (((metadata ->> 'operationId'::text))) WHERE ((metadata ->> 'operationId'::text) IS NOT NULL);
CREATE INDEX IF NOT EXISTS idx_audit_events_retention ON public.audit_events USING btree (severity, created_at);
CREATE INDEX IF NOT EXISTS idx_audit_events_target ON public.audit_events USING btree (target_type, target_id);
CREATE INDEX IF NOT EXISTS idx_buses_route_id ON public.buses USING btree (route_id);
CREATE INDEX IF NOT EXISTS idx_device_sessions_expires_at ON public.device_sessions USING btree (expires_at);
CREATE INDEX IF NOT EXISTS idx_device_sessions_user_id ON public.device_sessions USING btree (user_id);
CREATE INDEX IF NOT EXISTS idx_driver_profiles_is_reserved ON public.driver_profiles USING btree (is_reserved);
CREATE INDEX IF NOT EXISTS idx_driver_profiles_status ON public.driver_profiles USING btree (status);
CREATE INDEX IF NOT EXISTS idx_driver_trip_history_bus_id ON public.driver_trip_history USING btree (bus_id);
CREATE INDEX IF NOT EXISTS idx_driver_trip_history_created_at ON public.driver_trip_history USING btree (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_driver_trip_history_driver_id ON public.driver_trip_history USING btree (driver_id);
CREATE INDEX IF NOT EXISTS idx_fcm_tokens_user_id ON public.fcm_tokens USING btree (user_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_fcm_tokens_user_token_hash ON public.fcm_tokens USING btree (user_id, token_hash);
CREATE INDEX IF NOT EXISTS idx_notifications_created_at ON public.notifications USING btree (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_recipient_ids ON public.notifications USING gin (recipient_ids);
CREATE INDEX IF NOT EXISTS idx_notifications_auto_injected_recipient_ids ON public.notifications USING gin (auto_injected_recipient_ids);
CREATE INDEX IF NOT EXISTS idx_notifications_sender_user_id ON public.notifications USING btree (sender_user_id);
CREATE INDEX IF NOT EXISTS idx_notifications_sender_created ON public.notifications USING btree (sender_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_expires_at ON public.notifications USING btree (expires_at) WHERE (expires_at IS NOT NULL);
CREATE INDEX IF NOT EXISTS idx_payments_created_at ON public.payments USING btree (created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_one_completed_per_session ON public.payments USING btree (student_uid, session_start_year, session_end_year) WHERE (status = 'Completed'::text);
CREATE INDEX IF NOT EXISTS idx_payments_order_id ON public.payments USING btree (order_id);
CREATE INDEX IF NOT EXISTS idx_payments_razorpay_order_id ON public.payments USING btree (razorpay_order_id);
CREATE INDEX IF NOT EXISTS idx_payments_razorpay_payment_id ON public.payments USING btree (razorpay_payment_id);
CREATE INDEX IF NOT EXISTS idx_payments_status ON public.payments USING btree (status);
CREATE INDEX IF NOT EXISTS idx_payments_student_status ON public.payments USING btree (student_uid, status);
CREATE INDEX IF NOT EXISTS idx_payments_student_uid ON public.payments USING btree (student_uid);
CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_unique_offline_tx_id ON public.payments USING btree (lower(TRIM(BOTH FROM offline_transaction_id))) WHERE ((offline_transaction_id IS NOT NULL) AND (TRIM(BOTH FROM offline_transaction_id) <> ''::text) AND (status = ANY (ARRAY['Completed'::text, 'Pending'::text])));
CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_unique_razorpay_payment_id ON public.payments USING btree (razorpay_payment_id) WHERE (razorpay_payment_id IS NOT NULL);
CREATE INDEX IF NOT EXISTS idx_pickup_runtime_cleanup_queue ON public.pickup_runtime_cleanup USING btree (queued_at, flag_id);
CREATE INDEX IF NOT EXISTS idx_processed_operations_created_at ON public.processed_operations USING btree (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_processed_payments_expires_at ON public.processed_payments USING btree (expires_at);
CREATE INDEX IF NOT EXISTS idx_processed_payments_order_id ON public.processed_payments USING btree (order_id);
CREATE INDEX IF NOT EXISTS idx_reassignment_logs_logged_at ON public.reassignment_logs USING btree (logged_at DESC);
CREATE INDEX IF NOT EXISTS idx_reassignment_logs_rollback_of ON public.reassignment_logs USING btree (rollback_of);
CREATE INDEX IF NOT EXISTS idx_reassignment_logs_status ON public.reassignment_logs USING btree (status);
CREATE INDEX IF NOT EXISTS idx_stop_dwell_logs_bus_time ON public.stop_dwell_logs USING btree (bus_id, arrived_at DESC);
CREATE INDEX IF NOT EXISTS idx_stop_dwell_logs_created_at ON public.stop_dwell_logs USING btree (created_at);
CREATE INDEX IF NOT EXISTS idx_stop_dwell_logs_route_stop ON public.stop_dwell_logs USING btree (route_id, stop_name);
CREATE INDEX IF NOT EXISTS idx_stop_dwell_logs_trip_id ON public.stop_dwell_logs USING btree (trip_id);
CREATE INDEX IF NOT EXISTS idx_student_profiles_bus_id ON public.student_profiles USING btree (bus_id);
CREATE INDEX IF NOT EXISTS idx_student_profiles_enrollment_id ON public.student_profiles USING btree (enrollment_id);
CREATE INDEX IF NOT EXISTS idx_student_profiles_route_id ON public.student_profiles USING btree (route_id);
CREATE INDEX IF NOT EXISTS idx_student_profiles_seat_released ON public.student_profiles USING btree (bus_id, status) WHERE (seat_released_at IS NULL);
CREATE INDEX IF NOT EXISTS idx_student_profiles_shift ON public.student_profiles USING btree (shift);
CREATE INDEX IF NOT EXISTS idx_student_profiles_status ON public.student_profiles USING btree (status);
CREATE INDEX IF NOT EXISTS idx_student_profiles_status_uid ON public.student_profiles USING btree (status, uid);
CREATE INDEX IF NOT EXISTS idx_student_profiles_uid_status ON public.student_profiles USING btree (uid, status);
CREATE INDEX IF NOT EXISTS trip_notification_created ON public.trip_notification_jobs USING btree (created_at);
CREATE INDEX IF NOT EXISTS trip_notification_pending ON public.trip_notification_jobs USING btree (retry_at) WHERE (status = 'pending'::text);
CREATE INDEX IF NOT EXISTS idx_users_email ON public.users USING btree (email);
CREATE INDEX IF NOT EXISTS idx_users_role ON public.users USING btree (role);
CREATE INDEX IF NOT EXISTS idx_waiting_flags_bus_id ON public.waiting_flags USING btree (bus_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_waiting_flags_one_active ON public.waiting_flags USING btree (student_uid, bus_id) WHERE (status = ANY (ARRAY['raised'::text, 'acknowledged'::text, 'waiting'::text]));
CREATE UNIQUE INDEX IF NOT EXISTS idx_waiting_flags_one_active_student ON public.waiting_flags USING btree (student_uid) WHERE (status = ANY (ARRAY['raised'::text, 'acknowledged'::text, 'waiting'::text]));
CREATE INDEX IF NOT EXISTS idx_waiting_flags_route_id ON public.waiting_flags USING btree (route_id);
CREATE INDEX IF NOT EXISTS idx_waiting_flags_status ON public.waiting_flags USING btree (status);
CREATE INDEX IF NOT EXISTS idx_waiting_flags_status_created_at ON public.waiting_flags USING btree (status, created_at);
CREATE INDEX IF NOT EXISTS idx_waiting_flags_student_uid ON public.waiting_flags USING btree (student_uid);
CREATE INDEX IF NOT EXISTS idx_waiting_flags_trip ON public.waiting_flags USING btree (trip_id);
CREATE UNIQUE INDEX IF NOT EXISTS pickup_one_active_student ON public.waiting_flags USING btree (student_uid) WHERE (status = ANY (ARRAY['raised'::text, 'waiting'::text, 'acknowledged'::text]));

-- ── 10. ROW-LEVEL SECURITY ENABLEMENT ────────────────────────────────────────

ALTER TABLE public."academic_policy_revisions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."active_trips" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."admin_profiles" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."applications" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."audit_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."bus_fee_revisions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."bus_trip_generations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."buses" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."device_sessions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."driver_profiles" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."driver_trip_history" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."fcm_tokens" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."moderator_profiles" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."notifications" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."payments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."pickup_boarding_outcomes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."pickup_driver_blocks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."pickup_runtime_cleanup" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."processed_operations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."processed_payments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."reassignment_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."routes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."stop_dwell_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."student_profiles" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."system_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."trip_live_locations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."trip_notification_jobs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."unauth_users" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."users" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."waiting_flags" ENABLE ROW LEVEL SECURITY;

-- ── 11. ROW-LEVEL SECURITY POLICIES ──────────────────────────────────────────

DROP POLICY IF EXISTS "active_trips_select_authenticated" ON public."active_trips";
CREATE POLICY "active_trips_select_authenticated" ON public."active_trips" FOR SELECT TO authenticated USING (((status = 'active'::text) AND (expires_at > now()) AND ((driver_id = (( SELECT auth.uid() AS uid))::text) OR (EXISTS ( SELECT 1
   FROM student_profiles s
  WHERE ((s.uid = (( SELECT auth.uid() AS uid))::text) AND (s.bus_id = active_trips.bus_id) AND (s.status = 'active'::text) AND (NULLIF(btrim(COALESCE(s.shift, ''::text)), ''::text) IS NOT NULL) AND ((lower(btrim(COALESCE(active_trips.shift, ''::text))) = 'both'::text) OR (lower(btrim(COALESCE(s.shift, ''::text))) = 'both'::text) OR (lower(btrim(COALESCE(s.shift, ''::text))) = lower(btrim(COALESCE(active_trips.shift, ''::text)))))))) OR user_has_role((( SELECT auth.uid() AS uid))::text, 'admin'::text) OR user_has_role((( SELECT auth.uid() AS uid))::text, 'moderator'::text))));
DROP POLICY IF EXISTS "active_trips_service_role" ON public."active_trips";
CREATE POLICY "active_trips_service_role" ON public."active_trips" FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "admin_profiles_select" ON public."admin_profiles";
CREATE POLICY "admin_profiles_select" ON public."admin_profiles" FOR SELECT TO authenticated USING (((uid = (auth.uid())::text) OR user_has_role((auth.uid())::text, 'admin'::text)));
DROP POLICY IF EXISTS "service_role_bypass_admin_profiles" ON public."admin_profiles";
CREATE POLICY "service_role_bypass_admin_profiles" ON public."admin_profiles" FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "applications_select" ON public."applications";
CREATE POLICY "applications_select" ON public."applications" FOR SELECT TO authenticated USING (((applicant_uid = (auth.uid())::text) OR user_has_role((auth.uid())::text, 'moderator'::text) OR user_has_role((auth.uid())::text, 'admin'::text)));
DROP POLICY IF EXISTS "service_role_bypass_applications" ON public."applications";
CREATE POLICY "service_role_bypass_applications" ON public."applications" FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "service_role_bypass_audit_events" ON public."audit_events";
CREATE POLICY "service_role_bypass_audit_events" ON public."audit_events" FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "buses_select" ON public."buses";
CREATE POLICY "buses_select" ON public."buses" FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS "service_role_bypass_buses" ON public."buses";
CREATE POLICY "service_role_bypass_buses" ON public."buses" FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "device_sessions_select_own" ON public."device_sessions";
CREATE POLICY "device_sessions_select_own" ON public."device_sessions" FOR SELECT TO authenticated USING (((user_id = (auth.uid())::text) OR (auth.role() = 'service_role'::text)));
DROP POLICY IF EXISTS "driver_profiles_select" ON public."driver_profiles";
CREATE POLICY "driver_profiles_select" ON public."driver_profiles" FOR SELECT TO authenticated USING (((uid = (auth.uid())::text) OR user_has_role((auth.uid())::text, 'moderator'::text) OR user_has_role((auth.uid())::text, 'admin'::text)));
DROP POLICY IF EXISTS "service_role_bypass_driver_profiles" ON public."driver_profiles";
CREATE POLICY "service_role_bypass_driver_profiles" ON public."driver_profiles" FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "driver_trip_history_delete_service" ON public."driver_trip_history";
CREATE POLICY "driver_trip_history_delete_service" ON public."driver_trip_history" FOR DELETE TO service_role USING (true);
DROP POLICY IF EXISTS "driver_trip_history_insert_service" ON public."driver_trip_history";
CREATE POLICY "driver_trip_history_insert_service" ON public."driver_trip_history" FOR INSERT TO service_role WITH CHECK (true);
DROP POLICY IF EXISTS "driver_trip_history_select_scoped" ON public."driver_trip_history";
CREATE POLICY "driver_trip_history_select_scoped" ON public."driver_trip_history" FOR SELECT TO authenticated USING (((driver_id = (( SELECT auth.uid() AS uid))::text) OR user_has_role((( SELECT auth.uid() AS uid))::text, 'admin'::text) OR user_has_role((( SELECT auth.uid() AS uid))::text, 'moderator'::text)));
DROP POLICY IF EXISTS "fcm_tokens_select_own" ON public."fcm_tokens";
CREATE POLICY "fcm_tokens_select_own" ON public."fcm_tokens" FOR SELECT TO authenticated USING ((user_id = (auth.uid())::text));
DROP POLICY IF EXISTS "fcm_tokens_service_role" ON public."fcm_tokens";
CREATE POLICY "fcm_tokens_service_role" ON public."fcm_tokens" FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "moderator_profiles_select" ON public."moderator_profiles";
CREATE POLICY "moderator_profiles_select" ON public."moderator_profiles" FOR SELECT TO authenticated USING (((uid = (auth.uid())::text) OR user_has_role((auth.uid())::text, 'admin'::text)));
DROP POLICY IF EXISTS "service_role_bypass_moderator_profiles" ON public."moderator_profiles";
CREATE POLICY "service_role_bypass_moderator_profiles" ON public."moderator_profiles" FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "notifications_select_own" ON public."notifications";
CREATE POLICY "notifications_select_own" ON public."notifications" FOR SELECT TO authenticated USING (((COALESCE(is_deleted_globally, false) = false) AND (NOT (COALESCE(hidden_for_user_ids, '{}'::text[]) @> ARRAY[(auth.uid())::text])) AND ((sender_user_id = (auth.uid())::text) OR (recipient_ids @> ARRAY[(auth.uid())::text]) OR (auto_injected_recipient_ids @> ARRAY[(auth.uid())::text]) OR ((target ->> 'type'::text) = 'all_users'::text) OR user_has_role((auth.uid())::text, 'admin'::text) OR user_has_role((auth.uid())::text, 'moderator'::text) OR is_faculty())));
DROP POLICY IF EXISTS "service_role_bypass_notifications" ON public."notifications";
CREATE POLICY "service_role_bypass_notifications" ON public."notifications" FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "payments_insert_service" ON public."payments";
CREATE POLICY "payments_insert_service" ON public."payments" FOR INSERT TO service_role WITH CHECK (true);
DROP POLICY IF EXISTS "payments_no_delete" ON public."payments";
CREATE POLICY "payments_no_delete" ON public."payments" FOR DELETE TO public USING (false);
DROP POLICY IF EXISTS "payments_select_own" ON public."payments";
CREATE POLICY "payments_select_own" ON public."payments" FOR SELECT TO authenticated USING (((student_uid = (auth.uid())::text) OR (auth.role() = 'service_role'::text)));
DROP POLICY IF EXISTS "payments_update_service" ON public."payments";
CREATE POLICY "payments_update_service" ON public."payments" FOR UPDATE TO service_role USING (true);
DROP POLICY IF EXISTS "service_role_bypass_processed_operations" ON public."processed_operations";
CREATE POLICY "service_role_bypass_processed_operations" ON public."processed_operations" FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "processed_payments_service_role" ON public."processed_payments";
CREATE POLICY "processed_payments_service_role" ON public."processed_payments" FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "reassignment_logs_delete_service" ON public."reassignment_logs";
CREATE POLICY "reassignment_logs_delete_service" ON public."reassignment_logs" FOR DELETE TO service_role USING (true);
DROP POLICY IF EXISTS "reassignment_logs_insert_service" ON public."reassignment_logs";
CREATE POLICY "reassignment_logs_insert_service" ON public."reassignment_logs" FOR INSERT TO service_role WITH CHECK (true);
DROP POLICY IF EXISTS "reassignment_logs_select_service" ON public."reassignment_logs";
CREATE POLICY "reassignment_logs_select_service" ON public."reassignment_logs" FOR SELECT TO service_role USING (true);
DROP POLICY IF EXISTS "reassignment_logs_update_service" ON public."reassignment_logs";
CREATE POLICY "reassignment_logs_update_service" ON public."reassignment_logs" FOR UPDATE TO service_role USING (true);
DROP POLICY IF EXISTS "routes_select" ON public."routes";
CREATE POLICY "routes_select" ON public."routes" FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS "service_role_bypass_routes" ON public."routes";
CREATE POLICY "service_role_bypass_routes" ON public."routes" FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "stop_dwell_logs_select_scoped" ON public."stop_dwell_logs";
CREATE POLICY "stop_dwell_logs_select_scoped" ON public."stop_dwell_logs" FOR SELECT TO authenticated USING (((driver_id = (( SELECT auth.uid() AS uid))::text) OR user_has_role((( SELECT auth.uid() AS uid))::text, 'admin'::text) OR user_has_role((( SELECT auth.uid() AS uid))::text, 'moderator'::text)));
DROP POLICY IF EXISTS "stop_dwell_logs_service_role" ON public."stop_dwell_logs";
CREATE POLICY "stop_dwell_logs_service_role" ON public."stop_dwell_logs" FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "service_role_bypass_student_profiles" ON public."student_profiles";
CREATE POLICY "service_role_bypass_student_profiles" ON public."student_profiles" FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "student_profiles_select" ON public."student_profiles";
CREATE POLICY "student_profiles_select" ON public."student_profiles" FOR SELECT TO authenticated USING (((uid = (auth.uid())::text) OR user_has_role((auth.uid())::text, 'moderator'::text) OR user_has_role((auth.uid())::text, 'admin'::text)));
DROP POLICY IF EXISTS "system_settings_read_all" ON public."system_settings";
DROP POLICY IF EXISTS "system_settings_service_role" ON public."system_settings";
CREATE POLICY "system_settings_service_role" ON public."system_settings" FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "service_role_bypass_unauth_users" ON public."unauth_users";
CREATE POLICY "service_role_bypass_unauth_users" ON public."unauth_users" FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "unauth_users_select" ON public."unauth_users";
CREATE POLICY "unauth_users_select" ON public."unauth_users" FOR SELECT TO authenticated USING (((uid = (auth.uid())::text) OR user_has_role((auth.uid())::text, 'moderator'::text) OR user_has_role((auth.uid())::text, 'admin'::text)));
DROP POLICY IF EXISTS "service_role_bypass_users" ON public."users";
CREATE POLICY "service_role_bypass_users" ON public."users" FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "users_select" ON public."users";
CREATE POLICY "users_select" ON public."users" FOR SELECT TO authenticated USING (((uid = (auth.uid())::text) OR user_has_role((auth.uid())::text, 'moderator'::text) OR user_has_role((auth.uid())::text, 'admin'::text)));
DROP POLICY IF EXISTS "waiting_flags_select_authenticated" ON public."waiting_flags";
CREATE POLICY "waiting_flags_select_authenticated" ON public."waiting_flags" FOR SELECT TO authenticated USING (((student_uid = (( SELECT auth.uid() AS uid))::text) OR ((NOT dispatch_review) AND (EXISTS ( SELECT 1
   FROM active_trips t
  WHERE ((t.driver_id = (( SELECT auth.uid() AS uid))::text) AND (t.bus_id = waiting_flags.bus_id) AND ((t.trip_id)::text = waiting_flags.trip_id) AND (t.status = 'active'::text) AND (t.expires_at > now()))))) OR user_has_role((( SELECT auth.uid() AS uid))::text, 'admin'::text) OR user_has_role((( SELECT auth.uid() AS uid))::text, 'moderator'::text)));

-- ── 12. GRANTS & SECURITY DEFINER LOCKDOWN (F-DB-01 / F-DB-02 / F-DB-07) ────
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO service_role;

-- F-DB-01: Default-deny EVERY SECURITY DEFINER function in public to service_role only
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

-- Explicitly re-grant ONLY RLS helper functions required by authenticated SELECT policies (F-DB-02 / F-DB-10)
GRANT EXECUTE ON FUNCTION public.is_faculty() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.user_has_role(TEXT, TEXT) TO authenticated, service_role;

-- Lock down internal views & revision tables/RPCs from client roles
REVOKE ALL ON public.bus_recovery_snapshots, public.current_trip_live_locations FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.bus_recovery_snapshots, public.current_trip_live_locations TO service_role;
REVOKE ALL ON public.bus_stop_counts_view FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.bus_stop_counts_view TO authenticated, service_role;
-- Lock down public.buses column grants (exclude driver_device_session, active_driver_id, active_trip_id, driver_uid, driver_name, primary_driver_uid)
REVOKE ALL ON public.buses FROM PUBLIC, anon, authenticated;
GRANT SELECT (id, bus_number, model, year, capacity, current_members, morning_load, evening_load, route_id, route_name, shift, status, created_at, updated_at) ON public.buses TO authenticated;
GRANT SELECT ON public.routes, public.student_profiles TO authenticated;
-- Legacy audit tables retained for existing production data compatibility and E2E audits (do NOT drop in prod)
ALTER TABLE public."academic_policy_reconciliation_log" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."pickup_block_audit" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.academic_policy_revisions, public.bus_fee_revisions, public.academic_policy_reconciliation_log, public.pickup_block_audit FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.run_retention_cleanup_batch(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.run_retention_cleanup_batch(INTEGER) TO service_role;
REVOKE EXECUTE ON FUNCTION public.get_payment_analytics_aggregates() FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.get_payment_analytics_aggregates() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_payment_analytics_aggregates() TO service_role;
REVOKE ALL ON FUNCTION public.mark_notification_read(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_notification_read(TEXT, TEXT) TO service_role;
REVOKE ALL ON FUNCTION public.mark_notifications_read(TEXT[], TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_notifications_read(TEXT[], TEXT) TO service_role;
-- All public settings reads go through server API routes (/api/settings/*) using service_role;
-- revoking direct PostgREST access prevents anon from dumping internal cron markers & admin UIDs.
REVOKE ALL ON public.system_settings FROM PUBLIC, anon, authenticated;

-- ── 12b. IMMUTABLE PROOF TRIGGERS & AUTHORIZED AUDIT PII PSEUDONYMIZATION ────
-- Follows the repository's existing transaction-local GUC pattern (itms.allow_policy_revision_maintenance /
-- itms.allow_fee_revision_maintenance) rather than disabling triggers or changing session_replication_role.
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

-- Explicitly authorized service_role RPC for DPDP data minimization on aged audit_events PII
-- without deleting forensic audit history or disabling immutability triggers.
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

REVOKE ALL ON FUNCTION public.pseudonymize_audit_events_pii(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pseudonymize_audit_events_pii(integer, integer) TO service_role;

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

-- ── 13. MINIMAL REFERENCE SEEDS (IDEMPOTENT) ─────────────────────────────────
INSERT INTO public.system_settings (key, value, updated_at, updated_by) VALUES
  ('config', '{"appName":"AdtU ITMS","version":"v2.4.0","mapProvider":"guwahati","paymentExport":{"startYear":2026,"interval":1}}'::jsonb, clock_timestamp(), 'system_seed'),
  ('deadline', '{"version":"1.0.0","description":"Academic Calendar Configuration","academicSessionStart":{"month":6,"day":1},"urgentWarningThreshold":{"days":15}}'::jsonb, clock_timestamp(), 'system_seed')
ON CONFLICT (key) DO NOTHING;

-- END OF COMPLETE_SCHEMA.sql
