\set ON_ERROR_STOP on
BEGIN;

INSERT INTO public.buses(id,bus_number,capacity)
VALUES ('boarding-fixture-bus','boarding-fixture-bus',40);
SELECT public.acquire_trip_lock(
    '00000000-0000-4000-8000-000000000291','boarding-fixture-bus','boarding-fixture-driver',
    'boarding-fixture-route','morning',900
);
INSERT INTO public.waiting_flags(id,student_uid,student_name,bus_id,route_id,trip_id)
VALUES ('00000000-0000-4000-8000-000000000292','boarding-fixture-student','Fixture',
        'boarding-fixture-bus','boarding-fixture-route','00000000-0000-4000-8000-000000000291');

INSERT INTO public.waiting_flags(id,student_uid,student_name,bus_id,route_id,trip_id)
VALUES ('00000000-0000-4000-8000-000000000296','cooldown-fixture-student','Cooldown fixture',
        'boarding-fixture-bus','boarding-fixture-route','00000000-0000-4000-8000-000000000291');
UPDATE public.waiting_flags SET status='cancelled'
 WHERE id='00000000-0000-4000-8000-000000000296';
DO $$
BEGIN
    BEGIN
        INSERT INTO public.waiting_flags(id,student_uid,student_name,bus_id,route_id,trip_id)
        VALUES ('00000000-0000-4000-8000-000000000297','cooldown-fixture-student','Cooldown fixture',
                'boarding-fixture-bus','boarding-fixture-route','00000000-0000-4000-8000-000000000291');
        RAISE EXCEPTION 'Second request unexpectedly passed the cooldown';
    EXCEPTION WHEN SQLSTATE 'PT429' THEN
        NULL;
    END;
END $$;

DO $$
DECLARE flag uuid := '00000000-0000-4000-8000-000000000292'; result jsonb;
BEGIN
    result := public.transition_pickup(flag,'boarding-fixture-driver','board');
    IF result->>'changed' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Boarding failed: %', result; END IF;
    result := public.transition_pickup(flag,'boarding-fixture-driver','board');
    IF result->>'changed' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'Duplicate boarding changed state'; END IF;
    result := public.transition_pickup(flag,'boarding-fixture-driver','dismiss');
    IF result->>'error' IS DISTINCT FROM 'CONFLICT' THEN RAISE EXCEPTION 'Dismissal modified a terminal outcome'; END IF;
    IF EXISTS (SELECT 1 FROM public.get_archived_pickup_boarding(flag,'boarding-fixture-student')) THEN
        RAISE EXCEPTION 'Live boarding exposed through historical read';
    END IF;
END $$;

SELECT public.end_trip_atomically('00000000-0000-4000-8000-000000000291','boarding-fixture-bus','boarding-fixture-driver');

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM public.waiting_flags WHERE id='00000000-0000-4000-8000-000000000292') THEN
        RAISE EXCEPTION 'Live record was not cleared';
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public'
        AND table_name='pickup_boarding_outcomes' AND column_name NOT IN ('flag_id','trip_id','student_uid','recorded_at')) THEN
        RAISE EXCEPTION 'Unexpected durable data';
    END IF;
    IF has_table_privilege('authenticated','public.pickup_boarding_outcomes','SELECT')
        OR has_table_privilege('service_role','public.pickup_boarding_outcomes','SELECT')
        OR has_function_privilege('anon','public.get_archived_pickup_boarding(uuid,text)','EXECUTE')
        OR has_function_privilege('authenticated','public.get_archived_pickup_boarding(uuid,text)','EXECUTE') THEN
        RAISE EXCEPTION 'Historical boarding permissions are too broad';
    END IF;
END $$;

SET LOCAL ROLE service_role;
DO $$
DECLARE flag uuid := '00000000-0000-4000-8000-000000000292';
BEGIN
    IF (SELECT count(*) FROM public.get_archived_pickup_boarding(flag,'boarding-fixture-student')) <> 1
        OR EXISTS (SELECT 1 FROM public.get_archived_pickup_boarding(flag,'different-student')) THEN
        RAISE EXCEPTION 'Historical boarding scope or persistence failed';
    END IF;
END $$;
ROLLBACK;
