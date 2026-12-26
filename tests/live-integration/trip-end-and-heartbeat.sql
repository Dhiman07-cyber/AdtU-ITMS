-- Run with psql -v ON_ERROR_STOP=1 against a disposable database with the trip schema.
BEGIN;

INSERT INTO public.buses (id, bus_number, capacity)
VALUES ('remediation-bus', 'Remediation bus', 24);

DO $$
DECLARE
    trip CONSTANT text := '00000000-0000-4000-8000-000000000042';
    outcome jsonb;
    original_heartbeat timestamptz;
BEGIN
    outcome := public.acquire_trip_lock(trip, 'remediation-bus', 'remediation-driver', 'remediation-route', 'morning', 1800, 'remediation-device');
    ASSERT outcome->>'success' = 'true';

    SELECT last_heartbeat INTO original_heartbeat FROM public.active_trips WHERE trip_id = trip::uuid;
    outcome := public.extend_trip_lock(trip, 'remediation-driver', 'remediation-bus', 1800);
    ASSERT outcome->>'success' = 'true';
    ASSERT (SELECT last_heartbeat FROM public.active_trips WHERE trip_id = trip::uuid) = original_heartbeat;

    UPDATE public.active_trips SET last_heartbeat = clock_timestamp() - interval '1 minute' WHERE trip_id = trip::uuid;
    outcome := public.extend_trip_lock(trip, 'remediation-driver', 'remediation-bus', 1800);
    ASSERT outcome->>'success' = 'true';
    ASSERT (SELECT last_heartbeat FROM public.active_trips WHERE trip_id = trip::uuid) > original_heartbeat;

    INSERT INTO public.waiting_flags (student_uid, student_name, bus_id, route_id, trip_id)
    VALUES ('remediation-student', 'Synthetic student', 'remediation-bus', 'remediation-route', trip);
    UPDATE public.active_trips SET expires_at = clock_timestamp() - interval '1 minute' WHERE trip_id = trip::uuid;
    outcome := public.extend_trip_lock(trip, 'remediation-driver', 'remediation-bus', 1800);
    ASSERT outcome->>'success' = 'false';

    BEGIN
        PERFORM public.end_trip_atomically(trip, 'remediation-bus', 'remediation-driver', 600, 'invalid-history-reason');
        RAISE EXCEPTION 'Expected history constraint failure';
    EXCEPTION WHEN check_violation THEN
        ASSERT EXISTS (SELECT 1 FROM public.active_trips WHERE trip_id = trip::uuid);
        ASSERT EXISTS (SELECT 1 FROM public.buses WHERE id = 'remediation-bus' AND active_trip_id = trip);
        ASSERT EXISTS (SELECT 1 FROM public.waiting_flags WHERE trip_id = trip);
    END;

    outcome := public.end_trip_atomically(trip, 'remediation-bus', 'remediation-driver', 600, 'completed');
    ASSERT outcome->>'success' = 'true';
    ASSERT outcome->>'routeId' = 'remediation-route';
    ASSERT jsonb_array_length(outcome->'removedFlags') = 1;
    ASSERT outcome#>>'{removedFlags,0,student_uid}' = 'remediation-student';
    ASSERT NOT EXISTS (SELECT 1 FROM public.active_trips WHERE trip_id = trip::uuid);
    ASSERT NOT EXISTS (SELECT 1 FROM public.waiting_flags WHERE trip_id = trip);
    ASSERT EXISTS (SELECT 1 FROM public.buses WHERE id = 'remediation-bus' AND active_trip_id IS NULL);

    outcome := public.end_trip_atomically(trip, 'remediation-bus', 'remediation-driver', 600, 'completed');
    ASSERT outcome->>'alreadyEnded' = 'true';
    ASSERT (SELECT count(*) FROM public.driver_trip_history WHERE trip_id = trip::uuid) = 1;
END;
$$;

ROLLBACK;
