-- Run on a disposable database initialized with COMPLETE_SCHEMA.sql.
-- One local PostgreSQL session, 50 synthetic buses and no client/network timing.
\set ON_ERROR_STOP on
BEGIN;

INSERT INTO public.buses (id, bus_number, capacity)
SELECT 'gps-acceptance-bench-' || i, 'gps-acceptance-bench-' || i, 40
FROM generate_series(1,50) AS i;

INSERT INTO public.device_sessions (user_id, feature, device_id, expires_at)
SELECT 'gps-acceptance-driver-' || i, 'driver_location_share', 'fixture-device', now() + interval '1 hour'
FROM generate_series(1,50) AS i;

CREATE TEMP TABLE fixture_trips (i integer PRIMARY KEY, trip_id uuid NOT NULL, generation bigint);
INSERT INTO fixture_trips (i, trip_id)
SELECT i, gen_random_uuid() FROM generate_series(1,50) AS i;

DO $$
DECLARE f record; result jsonb;
BEGIN
    FOR f IN SELECT * FROM fixture_trips ORDER BY i LOOP
        result := public.acquire_registered_trip_lock(f.trip_id::text, 'gps-acceptance-bench-' || f.i,
            'gps-acceptance-driver-' || f.i, 'gps-fixture-route', 'morning', 1800, 'fixture-device');
        IF result->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'GPS fixture trip failed'; END IF;
    END LOOP;
END;
$$;
UPDATE fixture_trips f SET generation = t.ownership_generation
FROM public.active_trips t WHERE t.trip_id=f.trip_id;

CREATE TEMP TABLE fix_timings (microseconds double precision, result text);
DO $$
DECLARE
    f record;
    iteration integer;
    started_at timestamptz;
    elapsed double precision;
    outcome text;
BEGIN
    FOR iteration IN 1..60 LOOP
        FOR f IN SELECT * FROM fixture_trips ORDER BY i LOOP
            started_at := clock_timestamp();
            outcome := public.accept_trip_live_location(f.trip_id, 'gps-acceptance-bench-' || f.i,
                'gps-acceptance-driver-' || f.i, 'fixture-device', f.generation, started_at,
                jsonb_build_object('tripId', f.trip_id, 'lat', 26.15, 'lng', 91.73, 'timestamp', started_at));
            elapsed := extract(epoch FROM clock_timestamp() - started_at) * 1000000;
            INSERT INTO fix_timings VALUES (elapsed, outcome);
        END LOOP;
    END LOOP;
END;
$$;

SELECT count(*) AS calls, count(*) FILTER (WHERE result = 'ok') AS accepted,
    round((percentile_cont(0.50) WITHIN GROUP (ORDER BY microseconds))::numeric,1) AS p50_us,
    round((percentile_cont(0.95) WITHIN GROUP (ORDER BY microseconds))::numeric,1) AS p95_us,
    round((percentile_cont(0.99) WITHIN GROUP (ORDER BY microseconds))::numeric,1) AS p99_us
FROM fix_timings;
SELECT count(*) AS current_rows FROM public.trip_live_locations WHERE trip_id IN (SELECT trip_id FROM fixture_trips);
ROLLBACK;
