-- ============================================================================
-- ADTU ITMS — Rollback Script for 20261229_pre_alpha_hardening.sql
--
-- WARNING: Does NOT drop academic_policy_reconciliation_log or pickup_block_audit
-- (preserves production audit data). Does NOT weaken SECURITY DEFINER revokes
-- or restore PUBLIC/anon access to system_settings or RPCs.
-- Use ONLY if the new immutability triggers or pseudonymization RPC must be
-- rolled back in an emergency before re-deploying a patched version.
-- ============================================================================

BEGIN;

DROP TRIGGER IF EXISTS trg_guard_audit_events_immutable ON public.audit_events;
DROP TRIGGER IF EXISTS trg_guard_stop_dwell_logs_immutable ON public.stop_dwell_logs;
DROP FUNCTION IF EXISTS public.pseudonymize_audit_events_pii(integer, integer);
DROP FUNCTION IF EXISTS public.guard_audit_events_immutable();
DROP FUNCTION IF EXISTS public.guard_stop_dwell_logs_immutable();

-- Reset search_path on the 6 SECURITY INVOKER functions only if strictly required
-- (leaving public, pg_temp pinned is safe and recommended).

COMMIT;
