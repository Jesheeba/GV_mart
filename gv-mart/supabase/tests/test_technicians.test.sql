-- DB tests for 20270130100000_test_technicians (F6). Run after the shared helpers (pg_temp.chk/mkuser/as_user/as_pg)
-- and the migration body, in ONE request; ends in RAISE (everything rolls back).
do $t$
declare
  v_org uuid; v_master uuid; v_ops uuid; v_pr uuid; v_pt uuid; v_real uuid; v_test uuid;
  v_c_real uuid; v_c_test uuid; v_a_real uuid; v_a_test uuid;
  v_t uuid; v_ap uuid; v_res jsonb; v_err text; v_visit uuid;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  insert into organizations (name) values ('__TEST_f6_test_technicians') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  v_master := pg_temp.mkuser('master', v_org);
  v_ops := pg_temp.mkuser('operation_admin', v_org);
  v_pr := pg_temp.mkuser('technician', v_org);
  v_pt := pg_temp.mkuser('technician', v_org);
  insert into technicians (org_id, profile_id, is_active, daily_capacity_minutes) values (v_org, v_pr, true, 480) returning id into v_real;
  insert into technicians (org_id, profile_id, is_active, daily_capacity_minutes, is_test) values (v_org, v_pt, true, 480, true) returning id into v_test;
  -- both present today (no tickets exist yet, so the check-in pull assigns nothing)
  insert into attendance (org_id, technician_id, date, check_in_at) values (v_org, v_real, v_today, now()), (v_org, v_test, v_today, now());

  insert into customers (org_id, name) values (v_org, '__TEST_ real cust') returning id into v_c_real;
  insert into customers (org_id, name, is_test) values (v_org, '__TEST_ test cust', true) returning id into v_c_test;
  insert into addresses (org_id, customer_id, lat, lng) values (v_org, v_c_real, 13.0000, 80.2000) returning id into v_a_real;
  insert into addresses (org_id, customer_id, lat, lng) values (v_org, v_c_test, 13.5000, 80.6000) returning id into v_a_test;
  -- the TEST tech stands at the real customer's door; the REAL tech stands at the test customer's door
  insert into technician_locations (org_id, technician_id, lat, lng, recorded_at) values
    (v_org, v_test, 13.0000, 80.2000, now()), (v_org, v_real, 13.5000, 80.6000, now());

  -- AC1 real ticket -> real tech, even though the test tech is nearer
  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
    values (v_org, v_c_real, v_a_real, 'paid', 'open', 'RO unit', '__TEST_ real job 1') returning id into v_t;
  insert into appointments (org_id, ticket_id, scheduled_at, status) values (v_org, v_t, now() + interval '20 minutes', 'scheduled') returning id into v_ap;
  v_res := public._auto_assign_ticket_internal(v_t, v_org, true);
  perform pg_temp.chk('AC1 real ticket goes to the real technician (test tech nearer)',
    (v_res ->> 'technician_id')::uuid = v_real, v_res::text);

  -- AC1 test ticket -> test tech, even though the real tech is nearer
  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
    values (v_org, v_c_test, v_a_test, 'paid', 'open', 'RO unit', '__TEST_ test job 1') returning id into v_t;
  insert into appointments (org_id, ticket_id, scheduled_at, status) values (v_org, v_t, now() + interval '3 hours', 'scheduled') returning id into v_ap;
  v_res := public._auto_assign_ticket_internal(v_t, v_org, true);
  perform pg_temp.chk('AC1 test ticket goes to the test technician (real tech nearer)',
    (v_res ->> 'technician_id')::uuid = v_test, v_res::text);

  -- AC1 test ticket with no test tech present -> stays unassigned (never falls back to a real tech)
  update attendance set check_out_at = now() where technician_id = v_test;
  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
    values (v_org, v_c_test, v_a_test, 'paid', 'open', 'RO unit', '__TEST_ test job 2') returning id into v_t;
  -- slot pinned to TODAY (IST): a slot after midnight is a future-day booking, which needs no check-in (test was time-of-day dependent)
  insert into appointments (org_id, ticket_id, scheduled_at, status)
    values (v_org, v_t, least(now() + interval '5 hours', ((v_today + 1)::timestamp at time zone 'Asia/Kolkata') - interval '20 minutes'), 'scheduled')
    returning id into v_ap;
  v_res := public._auto_assign_ticket_internal(v_t, v_org, true);
  perform pg_temp.chk('AC1 test ticket today, no test tech present -> never the real tech, stays unassigned',
    (select technician_id from appointments where id = v_ap) is null, v_res::text);
  -- AC1 check-in pull (attendance trigger): the test tech coming back takes the waiting TEST job
  -- (since F4, checking out handed his un-started test job 1 back, so two test jobs may be waiting now)
  update attendance set check_out_at = null where technician_id = v_test;
  perform pg_temp.chk('AC1 check-in pull: returning test tech is given a waiting TEST job',
    exists (select 1 from appointments a join service_tickets st on st.id = a.ticket_id
            where a.technician_id = v_test and a.status = 'scheduled' and st.customer_id = v_c_test and st.org_id = v_org));
  perform public._auto_assign_next_ticket_to_technician(v_org, v_test);  -- takes the other waiting test job, if any
  perform pg_temp.chk('AC1 the test tech never holds a real customer''s job',
    not exists (select 1 from appointments a join service_tickets st on st.id = a.ticket_id where a.technician_id = v_test and st.customer_id <> v_c_test));

  -- AC1 pull engine: an unassigned REAL job waiting; the test tech's pull must not take it
  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
    values (v_org, v_c_real, v_a_real, 'paid', 'open', 'RO unit', '__TEST_ real job waiting') returning id into v_t;
  insert into appointments (org_id, ticket_id, scheduled_at, status) values (v_org, v_t, now() + interval '7 hours', 'scheduled') returning id into v_ap;
  v_res := public._auto_assign_next_ticket_to_technician(v_org, v_test);
  perform pg_temp.chk('AC1 pull for the test tech with only a real job left -> noneWaiting',
    v_res ->> 'reason_key' = 'service.assign.noneWaiting' and (select technician_id from appointments where id = v_ap) is null, v_res::text);
  perform pg_temp.chk('AC1 _next_ticket_available false for the test tech when only real work waits',
    not public._next_ticket_available_for_technician(v_org, v_test));

  -- AC2 manual assign mismatch: warned, force allowed
  perform pg_temp.as_user(v_ops);
  v_res := public.assign_ticket_technician(v_ap, v_test, false);
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC2 manual: test tech on a real job -> testMismatch, not assigned',
    v_res ->> 'reason_key' = 'service.assign.testMismatch' and (select technician_id from appointments where id = v_ap) is null, v_res::text);
  perform pg_temp.as_user(v_ops);
  v_res := public.assign_ticket_technician(v_ap, v_test, true);
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC2 manual with force -> assigned', (select technician_id from appointments where id = v_ap) = v_test, v_res::text);
  perform pg_temp.as_user(v_ops);
  v_res := public.assign_ticket_technician(v_ap, v_real, false);
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC2 manual: real tech on a real job -> no mismatch warning',
    coalesce(v_res ->> 'reason_key', '') <> 'service.assign.testMismatch', v_res::text);

  -- AC3 visits by a test technician are test data
  insert into service_visits (org_id, ticket_id, technician_id, timer_start) values (v_org, v_t, v_test, now()) returning id into v_visit;
  perform pg_temp.chk('AC3 visit by test tech on a real customer -> _visit_is_test true', public._visit_is_test(v_visit));
  insert into service_visits (org_id, ticket_id, technician_id, timer_start) values (v_org, v_t, v_real, now()) returning id into v_visit;
  perform pg_temp.chk('AC3 visit by real tech on a real customer -> _visit_is_test false', not public._visit_is_test(v_visit));

  -- AC4 only the master can flip the flag
  perform pg_temp.as_user(v_ops);
  begin
    update technicians set is_test = true where id = v_real;
    v_err := 'no error';
  exception when others then v_err := sqlerrm;
  end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC4 operation_admin cannot flag a test technician', (select not is_test from technicians where id = v_real), v_err);
  perform pg_temp.as_user(v_master);
  begin
    update technicians set is_test = true where id = v_real;
    v_err := 'no error';
  exception when others then v_err := sqlerrm;
  end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC4 master can flag a test technician', (select is_test from technicians where id = v_real), v_err);

  -- safety: guard not client-callable; skill filter (G1) not reintroduced; real techs unaffected by default
  perform pg_temp.chk('guard fn not executable by anon/authenticated',
    not has_function_privilege('anon', 'public._trg_technician_is_test_guard()', 'execute')
    and not has_function_privilege('authenticated', 'public._trg_technician_is_test_guard()', 'execute'));
  perform pg_temp.chk('G1 kept: no required_skill filter in either engine function',
    position('required_skill' in pg_get_functiondef('public._auto_assign_ticket_internal(uuid,uuid,boolean)'::regprocedure)) = 0
    and position('required_skill' in pg_get_functiondef('public._auto_assign_next_ticket_to_technician(uuid,uuid)'::regprocedure)) = 0);
  -- a technician created without the flag is real (post-apply, the owner's 3 test technicians are flagged on purpose)
  insert into technicians (org_id, profile_id, is_active, daily_capacity_minutes) values (v_org, pg_temp.mkuser('technician', v_org), true, 480) returning id into v_t;
  perform pg_temp.chk('a new technician defaults to real (is_test false)', (select not is_test from technicians where id = v_t));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
