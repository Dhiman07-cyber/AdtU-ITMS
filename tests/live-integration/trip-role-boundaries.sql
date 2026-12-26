-- Run against a disposable database with the Supabase roles and auth claim helpers.
\set ON_ERROR_STOP on
BEGIN;

INSERT INTO public.buses(id,bus_number,capacity) VALUES
    ('trip-roles-a','trip-roles-a',40), ('trip-roles-b','trip-roles-b',40);
INSERT INTO public.users(uid,email,name,role) VALUES
    ('00000000-0000-4000-8000-000000000801','trip-roles-student@fixture.invalid','Fixture','student'),
    ('00000000-0000-4000-8000-000000000802','trip-roles-driver@fixture.invalid','Fixture','driver'),
    ('00000000-0000-4000-8000-000000000803','trip-roles-moderator@fixture.invalid','Fixture','moderator'),
    ('00000000-0000-4000-8000-000000000804','trip-roles-admin@fixture.invalid','Fixture','admin'),
    ('00000000-0000-4000-8000-000000000805','trip-roles-rider@fixture.invalid','Fixture','student');
INSERT INTO public.student_profiles(uid,bus_id,status,shift) VALUES
    ('00000000-0000-4000-8000-000000000801','trip-roles-a','active','Morning'),
    ('00000000-0000-4000-8000-000000000805','trip-roles-b','active','Morning');
SELECT public.acquire_trip_lock('00000000-0000-4000-8000-000000000811','trip-roles-a',
    '00000000-0000-4000-8000-000000000802','trip-roles-route-a','morning',900);
SELECT public.acquire_trip_lock('00000000-0000-4000-8000-000000000812','trip-roles-b',
    'trip-roles-other-driver','trip-roles-route-b','morning',900);
INSERT INTO public.waiting_flags(student_uid,student_name,bus_id,route_id,trip_id,dispatch_review) VALUES
    ('00000000-0000-4000-8000-000000000801','Fixture A','trip-roles-a','trip-roles-route-a','00000000-0000-4000-8000-000000000811',true),
    ('00000000-0000-4000-8000-000000000805','Fixture B','trip-roles-b','trip-roles-route-b','00000000-0000-4000-8000-000000000812',false);
UPDATE public.waiting_flags SET dispatch_review = true WHERE bus_id = 'trip-roles-a';
INSERT INTO public.stop_dwell_logs(trip_id,bus_id,driver_id,route_id,stop_id,stop_name,arrived_at)
VALUES ('00000000-0000-4000-8000-000000000811','trip-roles-a','00000000-0000-4000-8000-000000000802',
        'trip-roles-route-a','fixture-stop','Fixture Stop',now());

DO $$
BEGIN
    IF has_table_privilege('anon','public.active_trips','SELECT')
        OR has_table_privilege('anon','public.waiting_flags','SELECT')
        OR has_table_privilege('authenticated','public.waiting_flags','INSERT, UPDATE, DELETE, TRUNCATE')
        OR has_table_privilege('authenticated','public.device_sessions','INSERT, UPDATE, DELETE, TRUNCATE')
        OR has_function_privilege('authenticated','public.register_driver_location_session(text,text)','EXECUTE')
        OR has_function_privilege('authenticated','public.transition_pickup(uuid,text,text)','EXECUTE') THEN
        RAISE EXCEPTION 'Direct client privileges bypass the application boundary';
    END IF;
END $$;

SET LOCAL ROLE authenticated;
DO $$
DECLARE viewer record; visible_trips int; visible_waits int; visible_dwell int;
BEGIN
    FOR viewer IN SELECT * FROM (VALUES
        ('00000000-0000-4000-8000-000000000801','student',1,1,0),
        ('00000000-0000-4000-8000-000000000802','driver',1,0,1),
        ('00000000-0000-4000-8000-000000000803','moderator',2,2,1),
        ('00000000-0000-4000-8000-000000000804','admin',2,2,1)
    ) AS fixtures(uid,role,trips,waits,dwell) LOOP
        PERFORM set_config('request.jwt.claims',json_build_object('sub',viewer.uid,'role','authenticated')::text,true);
        SELECT count(*) INTO visible_trips FROM public.active_trips WHERE bus_id IN ('trip-roles-a','trip-roles-b');
        SELECT count(*) INTO visible_waits FROM public.waiting_flags WHERE bus_id IN ('trip-roles-a','trip-roles-b');
        SELECT count(*) INTO visible_dwell FROM public.stop_dwell_logs WHERE bus_id = 'trip-roles-a';
        IF (visible_trips,visible_waits,visible_dwell) IS DISTINCT FROM (viewer.trips,viewer.waits,viewer.dwell) THEN
            RAISE EXCEPTION 'Unexpected trip, pickup or dwell visibility for %: %, %, %',
                viewer.role,visible_trips,visible_waits,visible_dwell;
        END IF;
    END LOOP;
END $$;
ROLLBACK;
