\set ON_ERROR_STOP on
BEGIN;

INSERT INTO public.pickup_runtime_cleanup(flag_id, bus_id, queued_at)
SELECT gen_random_uuid(), 'maintenance-fixture', clock_timestamp() - make_interval(secs => n)
FROM generate_series(1, 50) n;

DO $$
DECLARE
    first_batch uuid[];
    first_job uuid;
    abandoned_lease uuid;
    second_lease uuid;
BEGIN
    SELECT array_agg(flag_id) INTO first_batch FROM public.claim_pickup_runtime_cleanup();
    IF cardinality(first_batch) <> 48 THEN RAISE EXCEPTION 'Expected bounded first claim'; END IF;
    SELECT flag_id, lease INTO STRICT first_job, abandoned_lease
    FROM public.pickup_runtime_cleanup WHERE flag_id = ANY(first_batch)
    ORDER BY queued_at LIMIT 1;
    IF (SELECT count(*) FROM public.claim_pickup_runtime_cleanup()) <> 2 THEN
        RAISE EXCEPTION 'A second worker reclaimed leased work';
    END IF;
    IF EXISTS (SELECT 1 FROM public.claim_pickup_runtime_cleanup()) THEN
        RAISE EXCEPTION 'Workers drained overlapping claims';
    END IF;
    UPDATE public.pickup_runtime_cleanup SET retry_at = now() - interval '1 second'
    WHERE flag_id = first_job;
    SELECT lease INTO STRICT second_lease FROM public.claim_pickup_runtime_cleanup();
    IF second_lease = abandoned_lease OR public.confirm_pickup_runtime_cleanup(first_job, abandoned_lease) THEN
        RAISE EXCEPTION 'A former worker acknowledged reclaimed work';
    END IF;
    IF NOT public.confirm_pickup_runtime_cleanup(first_job, second_lease)
        OR public.confirm_pickup_runtime_cleanup(first_job, second_lease) THEN
        RAISE EXCEPTION 'Cleanup acknowledgement did not consume work exactly once';
    END IF;
    IF has_function_privilege('authenticated', 'public.claim_pickup_runtime_cleanup()', 'EXECUTE')
        OR has_function_privilege('anon', 'public.reap_stale_trip_batch(integer,integer)', 'EXECUTE') THEN
        RAISE EXCEPTION 'Maintenance is accessible outside the service role';
    END IF;
END;
$$;

INSERT INTO public.buses(id,bus_number,capacity)
VALUES ('maintenance-stale','maintenance-stale',40), ('maintenance-fresh','maintenance-fresh',40);
SELECT public.acquire_trip_lock('00000000-0000-4000-8000-000000000981',
    'maintenance-stale','maintenance-driver-a','maintenance-fixture-route','morning',900);
SELECT public.acquire_trip_lock('00000000-0000-4000-8000-000000000982',
    'maintenance-fresh','maintenance-driver-b','maintenance-fixture-route','morning',900);
UPDATE public.active_trips SET last_heartbeat=clock_timestamp()-interval '601 seconds'
WHERE bus_id='maintenance-stale';

DO $$
DECLARE lag double precision;
BEGIN
    SELECT eligibility_delay_ms INTO STRICT lag FROM public.reap_stale_trip_batch(600, 1);
    IF lag < 1000 OR EXISTS (SELECT 1 FROM public.reap_stale_trip_batch(600, 1)) THEN
        RAISE EXCEPTION 'Repeat reaper ended a fresh trip or missed the stale eligibility delay';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.active_trips WHERE bus_id='maintenance-fresh') THEN
        RAISE EXCEPTION 'Fresh trip disappeared';
    END IF;
END;
$$;
ROLLBACK;
