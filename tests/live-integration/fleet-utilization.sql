\set ON_ERROR_STOP on
-- Run against an empty disposable database with the canonical schema applied.
BEGIN;

DO $$
BEGIN
    IF (SELECT row(registered, operational, on_trip)::text FROM public.fleet_utilization_counts()) <> '(0,0,0)' THEN
        RAISE EXCEPTION 'Expected an empty fleet';
    END IF;
    IF has_function_privilege('anon', 'public.fleet_utilization_counts()', 'EXECUTE')
        OR has_function_privilege('authenticated', 'public.fleet_utilization_counts()', 'EXECUTE') THEN
        RAISE EXCEPTION 'Fleet monitoring RPC exposed to application roles';
    END IF;
END;
$$;

INSERT INTO public.buses(id, bus_number, capacity)
VALUES ('util-active', 'util-active', 40);
SELECT public.acquire_trip_lock('00000000-0000-4000-8000-000000000697',
    'util-active', 'util-driver', 'util-route', 'morning', 900);

SET LOCAL ROLE service_role;
DO $$
BEGIN
    IF (SELECT row(registered, operational, on_trip)::text FROM public.fleet_utilization_counts()) <> '(1,1,1)' THEN
        RAISE EXCEPTION 'Expected one operational bus on a trip';
    END IF;
END;
$$;
RESET ROLE;

INSERT INTO public.buses(id, bus_number, capacity, status) VALUES
    ('util-idle', 'util-idle', 40, 'active'),
    ('util-retired', 'util-retired', 40, 'inactive'),
    ('util-repair', 'util-repair', 40, 'maintenance');

DO $$
BEGIN
    IF (SELECT row(registered, operational, on_trip)::text FROM public.fleet_utilization_counts()) <> '(4,2,1)' THEN
        RAISE EXCEPTION 'Inactive and maintenance buses must remain inventory only';
    END IF;
END;
$$;

UPDATE public.active_trips SET expires_at = clock_timestamp() - interval '1 second'
WHERE bus_id = 'util-active';
DELETE FROM public.buses WHERE id = 'util-retired';
DO $$
BEGIN
    IF (SELECT row(registered, operational, on_trip)::text FROM public.fleet_utilization_counts()) <> '(3,2,0)' THEN
        RAISE EXCEPTION 'Expired trips and removed inventory still count';
    END IF;
END;
$$;

ROLLBACK;
