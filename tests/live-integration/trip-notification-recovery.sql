-- Disposable canonical PostgreSQL. No request is sent to a provider.
\set ON_ERROR_STOP on
BEGIN;
DO $$
DECLARE
    trip uuid := gen_random_uuid();
    successor uuid := gen_random_uuid();
    first_lease uuid;
    second_lease uuid;
    bus text := 'notice-fixture';
BEGIN
    INSERT INTO public.buses(id,bus_number,capacity) VALUES (bus,bus,40);
    INSERT INTO public.active_trips(trip_id,bus_id,driver_id,route_id,shift,expires_at)
    VALUES (trip,bus,'notice-driver','notice-route','morning',clock_timestamp()+interval '10 minutes');
    SELECT lease INTO STRICT first_lease FROM public.lease_trip_notifications(trip,'start');
    IF EXISTS (SELECT 1 FROM public.lease_trip_notifications(trip,'start')) THEN
        RAISE EXCEPTION 'The same pending job was leased twice';
    END IF;

    -- Simulate a process disappearing during recipient resolution.
    UPDATE public.trip_notification_jobs SET retry_at=clock_timestamp()-interval '1 second'
    WHERE trip_id=trip AND event='start';
    SELECT lease INTO STRICT second_lease FROM public.lease_trip_notifications(trip,'start');
    IF second_lease=first_lease OR public.begin_trip_notification_handoff(trip,'start',first_lease) THEN
        RAISE EXCEPTION 'The expired worker obtained provider handoff';
    END IF;
    IF NOT public.begin_trip_notification_handoff(trip,'start',second_lease) THEN
        RAISE EXCEPTION 'The new worker failed to obtain provider handoff';
    END IF;
    UPDATE public.trip_notification_jobs SET retry_at=clock_timestamp()-interval '1 second' WHERE trip_id=trip;
    IF EXISTS (SELECT 1 FROM public.lease_trip_notifications(trip,'start')) THEN
        RAISE EXCEPTION 'A provider handoff of unknown outcome was replayed';
    END IF;

    PERFORM public.end_trip_atomically(trip::text,bus,'notice-driver');
    SELECT lease INTO STRICT second_lease FROM public.lease_trip_notifications(trip,'end');
    INSERT INTO public.active_trips(trip_id,bus_id,driver_id,route_id,shift,expires_at)
    VALUES (successor,bus,'notice-driver','notice-route','evening',clock_timestamp()+interval '10 minutes');
    IF public.begin_trip_notification_handoff(trip,'end',second_lease) THEN
        RAISE EXCEPTION 'An obsolete trip alerts riders after successor acquisition';
    END IF;

    INSERT INTO public.student_profiles(uid,bus_id,status,shift) VALUES
        ('notice-morning',bus,'active','Morning'),
        ('notice-evening',bus,'active','Evening'),
        ('notice-stale',bus,'suspended','Morning'),
        ('notice-other','notice-other-bus','active','Morning');
    INSERT INTO public.fcm_tokens(token,user_id,valid) VALUES
        ('fixture-morning','notice-morning',true),('fixture-evening','notice-evening',true),
        ('fixture-invalid','notice-morning',false),('fixture-stale','notice-stale',true),
        ('fixture-other','notice-other',true);
    IF (SELECT array_agg(token) FROM public.get_trip_notification_tokens(bus,'Morning'))
        IS DISTINCT FROM ARRAY['fixture-morning'] THEN
        RAISE EXCEPTION 'Recipient resolution escaped the active bus and shift assignment';
    END IF;
    IF has_function_privilege('authenticated','public.get_trip_notification_tokens(text,text)','EXECUTE')
        OR has_table_privilege('anon','public.trip_notification_jobs','SELECT') THEN
        RAISE EXCEPTION 'The notification service exposed private metadata';
    END IF;
END;
$$;
ROLLBACK;
