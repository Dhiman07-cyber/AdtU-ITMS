-- Use psql -X -v ON_ERROR_STOP=1 on a disposable itms_trip_test database
-- initialized with supabase/COMPLETE_SCHEMA.sql.
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'itms_trip_test' THEN
    RAISE EXCEPTION 'Use the disposable itms_trip_test database';
  END IF;
END $$;

INSERT INTO active_trips (trip_id, bus_id, driver_id, route_id, shift, device_id, expires_at)
SELECT md5('workstream-b-trip-' || i)::uuid, 'workstream-b-bus-' || i,
       'workstream-b-driver-' || i, 'synthetic-route', 'morning', 'synthetic-device',
       clock_timestamp() + interval '30 minutes'
FROM generate_series(1, 50) i;
ANALYZE active_trips;

EXPLAIN (ANALYZE, BUFFERS)
SELECT trip_id, bus_id, route_id, shift, device_id, start_time
FROM active_trips
WHERE trip_id = md5('workstream-b-trip-1')::uuid AND driver_id = 'workstream-b-driver-1'
  AND bus_id IN ('workstream-b-bus-1', 'bus_workstream-b-bus-1')
  AND status = 'active' AND expires_at > now();

CREATE TEMP TABLE ownership_samples (ms double precision) ON COMMIT DROP;
DO $$
DECLARE sample_start timestamptz; elapsed double precision; i integer; sample integer;
BEGIN
  FOR sample IN 1..3000 LOOP
    i := (sample - 1) % 50 + 1;
    sample_start := clock_timestamp();
    PERFORM trip_id, bus_id, route_id, shift, device_id, start_time FROM active_trips
    WHERE trip_id = md5('workstream-b-trip-' || i)::uuid AND driver_id = 'workstream-b-driver-' || i
      AND bus_id IN ('workstream-b-bus-' || i, 'bus_workstream-b-bus-' || i)
      AND status = 'active' AND expires_at > now();
    IF NOT FOUND THEN RAISE EXCEPTION 'Synthetic ownership row missing'; END IF;
    elapsed := extract(epoch FROM clock_timestamp() - sample_start) * 1000;
    INSERT INTO ownership_samples VALUES (elapsed);
  END LOOP;
END $$;
SELECT count(*) AS ownership_reads, avg(ms) AS mean_ms,
       percentile_cont(ARRAY[0.50, 0.95, 0.99]) WITHIN GROUP (ORDER BY ms) AS p50_p95_p99_ms
FROM ownership_samples;

-- Fixture setup makes each row eligible once. Subsequent calls share the window.
UPDATE active_trips SET last_heartbeat = clock_timestamp() - interval '50 seconds'
WHERE bus_id LIKE 'workstream-b-bus-%';
DO $$
DECLARE writes integer := 0; outcome jsonb; i integer; request integer;
BEGIN
  FOR request IN 1..100 LOOP
    i := (request - 1) % 50 + 1;
    outcome := public.extend_trip_lock(
      md5('workstream-b-trip-' || i)::uuid::text,
      'workstream-b-driver-' || i, 'workstream-b-bus-' || i, 7200
    );
    IF NOT (outcome->>'success')::boolean THEN RAISE EXCEPTION 'Heartbeat fixture failed'; END IF;
    IF (outcome->>'updated')::boolean THEN writes := writes + 1; END IF;
  END LOOP;
  IF writes <> 50 THEN RAISE EXCEPTION 'Unexpected heartbeat write count: %', writes; END IF;
  RAISE NOTICE '100 heartbeat RPCs, % row updates', writes;
END $$;
ROLLBACK;
