-- Disposable canonical-schema PostgreSQL only. One session and synthetic rows.
\set ON_ERROR_STOP on
BEGIN;
CREATE TEMP TABLE sample_buses AS
    SELECT i, 'snapshot-bench-' || i AS bus_id, gen_random_uuid() AS trip_id
    FROM generate_series(1,50) AS i;
INSERT INTO public.buses(id,bus_number,capacity)
    SELECT bus_id,bus_id,50 FROM sample_buses;
INSERT INTO public.active_trips(trip_id,bus_id,route_id,driver_id,shift,expires_at)
    SELECT trip_id,bus_id,'snapshot-route','snapshot-driver-' || i,'morning',now() + interval '1 hour' FROM sample_buses;
INSERT INTO public.waiting_flags(id,trip_id,bus_id,route_id,student_uid,student_name,expires_at,status)
    SELECT gen_random_uuid(),t.trip_id::text,t.bus_id,'snapshot-route','snapshot-student-' || t.i || '-' || j,
           'Snapshot fixture',now() + interval '10 minutes','raised'
    FROM sample_buses t CROSS JOIN generate_series(1,10) AS j;

CREATE TEMP TABLE latency (mode text, duration_us double precision);
DO $$
DECLARE
    t record;
    started timestamptz;
    i integer;
    row_count integer;
    sampled_trip uuid;
BEGIN
    FOR i IN 1..20 LOOP
        FOR t IN SELECT * FROM sample_buses LOOP
            started := clock_timestamp();
            SELECT l.trip_id INTO sampled_trip FROM public.current_trip_live_locations l WHERE l.bus_id=t.bus_id;
            SELECT jsonb_array_length(jsonb_agg(to_jsonb(f))) INTO row_count
            FROM (SELECT id,trip_id,student_uid,status,expires_at FROM public.waiting_flags
                  WHERE trip_id=sampled_trip::text AND bus_id=t.bus_id
                    AND status IN ('waiting','raised','acknowledged') AND expires_at > clock_timestamp()) f;
            INSERT INTO latency VALUES ('two statements', extract(epoch FROM clock_timestamp()-started)*1000000);
            IF row_count IS DISTINCT FROM 10 THEN RAISE EXCEPTION 'Unexpected legacy snapshot'; END IF;

            started := clock_timestamp();
            SELECT jsonb_array_length(s.pickups) INTO row_count FROM public.bus_recovery_snapshots s WHERE s.bus_id=t.bus_id;
            INSERT INTO latency VALUES ('one versioned snapshot', extract(epoch FROM clock_timestamp()-started)*1000000);
            IF row_count IS DISTINCT FROM 10 THEN RAISE EXCEPTION 'Unexpected versioned snapshot'; END IF;
        END LOOP;
    END LOOP;
END;
$$;
SELECT mode,count(*) AS calls,
    round((percentile_cont(0.50) WITHIN GROUP (ORDER BY duration_us))::numeric,1) AS p50_us,
    round((percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_us))::numeric,1) AS p95_us,
    round((percentile_cont(0.99) WITHIN GROUP (ORDER BY duration_us))::numeric,1) AS p99_us
FROM latency GROUP BY mode ORDER BY mode;
ROLLBACK;
