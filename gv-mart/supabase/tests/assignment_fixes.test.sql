-- DB tests for 20270128110000_assignment_fixes (F5). Run after the shared helpers, 20270128100000_test_technicians and
-- the F5 migration body, in ONE request; ends in RAISE (everything rolls back).
do $t$
declare
  v_org uuid; v_p1 uuid; v_p2 uuid; v_t1 uuid; v_t2 uuid; v_c uuid; v_addr uuid;
  v_tk uuid; v_ap uuid; v_ap_old uuid; v_res jsonb; v_err text; v_visit uuid;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_win integer;
begin
  insert into organizations (name) values ('__TEST_f5_assignment_fixes') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  select coalesce(amc_assign_window_days, 7) into v_win from settings where org_id = v_org;
  v_p1 := pg_temp.mkuser('technician', v_org);
  v_p2 := pg_temp.mkuser('technician', v_org);
  insert into technicians (org_id, profile_id, is_active, daily_capacity_minutes) values (v_org, v_p1, true, 480) returning id into v_t1;
  insert into technicians (org_id, profile_id, is_active, daily_capacity_minutes) values (v_org, v_p2, true, 480) returning id into v_t2;
  insert into attendance (org_id, technician_id, date, check_in_at) values (v_org, v_t1, v_today, now()), (v_org, v_t2, v_today, now());
  insert into customers (org_id, name) values (v_org, '__TEST_ f5 cust') returning id into v_c;
  insert into addresses (org_id, customer_id, lat, lng) values (v_org, v_c, 13.0, 80.2) returning id into v_addr;
  -- T1 is at the customer's door, T2 is far away: distance alone would always pick T1
  insert into technician_locations (org_id, technician_id, lat, lng, recorded_at) values (v_org, v_t1, 13.0, 80.2, now()), (v_org, v_t2, 13.6, 80.9, now());

  -- AC1 capacity range 60..1440
  begin update technicians set daily_capacity_minutes = 5 where id = v_t1; v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC1 capacity 5 refused', v_err like '%technicians_daily_capacity_range%', v_err);
  begin update technicians set daily_capacity_minutes = 1500 where id = v_t1; v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC1 capacity 1500 refused', v_err like '%technicians_daily_capacity_range%', v_err);
  begin update technicians set daily_capacity_minutes = 60 where id = v_t1; update technicians set daily_capacity_minutes = 480 where id = v_t1; v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC1 capacity 60 and 480 accepted', v_err = 'no error', v_err);
  perform pg_temp.chk('AC1 constraint is NOT VALID (existing rows not rechecked by the migration)',
    (select not convalidated from pg_constraint where conname = 'technicians_daily_capacity_range'));

  -- AC2 busy while on site: T1 has a job booked 09:00-ish that ended an hour ago but his visit is still open
  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
    values (v_org, v_c, v_addr, 'paid', 'assigned', 'RO', '__TEST_ f5 overrunning job') returning id into v_tk;
  insert into appointments (org_id, ticket_id, technician_id, scheduled_at, status) values (v_org, v_tk, v_t1, now() - interval '90 minutes', 'in_progress') returning id into v_ap_old;
  insert into service_visits (org_id, ticket_id, technician_id, timer_start) values (v_org, v_tk, v_t1, now() - interval '85 minutes') returning id into v_visit;
  perform pg_temp.chk('AC2 open visit past its slot -> T1 busy now', public._tech_busy_at(v_t1, now(), 30, null));
  perform pg_temp.chk('AC2 ... but free for a job 3 hours from now', not public._tech_busy_at(v_t1, now() + interval '3 hours', 30, null));
  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
    values (v_org, v_c, v_addr, 'paid', 'open', 'RO', '__TEST_ f5 urgent now') returning id into v_tk;
  insert into appointments (org_id, ticket_id, scheduled_at, status) values (v_org, v_tk, now() + interval '5 minutes', 'scheduled') returning id into v_ap;
  v_res := public._auto_assign_ticket_internal(v_tk, v_org, true);
  perform pg_temp.chk('AC2 job starting now goes to T2 (T1 is nearer but still on site)', (v_res ->> 'technician_id')::uuid = v_t2, v_res::text);
  update service_visits set timer_end = now() where id = v_visit;
  perform pg_temp.chk('AC2 visit closed -> T1 no longer busy now (slot ended an hour ago)', not public._tech_busy_at(v_t1, now(), 30, null));

  -- AC3 late binding
  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
    values (v_org, v_c, v_addr, 'warranty', 'open', 'RO', '__TEST_ f5 far warranty') returning id into v_tk;
  insert into appointments (org_id, ticket_id, scheduled_at, status) values (v_org, v_tk, now() + make_interval(days => v_win + 20), 'scheduled') returning id into v_ap;
  v_res := public._auto_assign_ticket_internal(v_tk, v_org, true);
  perform pg_temp.chk('AC3 visit beyond the window -> notYetDue, stays unassigned',
    v_res ->> 'reason_key' = 'service.assign.notYetDue' and (select technician_id from appointments where id = v_ap) is null, v_res::text);
  perform pg_temp.chk('AC3 ... and raises no "needs manual assignment" alert', not exists (select 1 from notifications where ref_id = v_tk and type = 'ticket_unassigned'));
  -- the same visit once it is inside the window: bound by the daily run
  update appointments set scheduled_at = now() + interval '3 days' where id = v_ap;
  v_res := public.assign_due_amc_visits(now());
  perform pg_temp.chk('AC3 daily run binds a non-AMC visit 3 days out', (select technician_id from appointments where id = v_ap) is not null, v_res::text);
  -- delivery tickets keep their own day-of run
  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint, includes_delivery)
    values (v_org, v_c, v_addr, 'installation', 'open', 'RO', '__TEST_ f5 delivery', true) returning id into v_tk;
  insert into appointments (org_id, ticket_id, scheduled_at, status) values (v_org, v_tk, now() + interval '2 days', 'scheduled') returning id into v_ap;
  perform public.assign_due_amc_visits(now());
  perform pg_temp.chk('AC3 daily run leaves a future delivery to assign_due_deliveries', (select technician_id from appointments where id = v_ap) is null);
  -- inside the window from the start: assigned at creation as before
  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
    values (v_org, v_c, v_addr, 'paid', 'open', 'RO', '__TEST_ f5 near booking') returning id into v_tk;
  insert into appointments (org_id, ticket_id, scheduled_at, status) values (v_org, v_tk, now() + interval '2 days', 'scheduled') returning id into v_ap;
  v_res := public._auto_assign_ticket_internal(v_tk, v_org, true);
  perform pg_temp.chk('AC3 booking 2 days out is still assigned at once', coalesce((v_res ->> 'assigned')::boolean, false), v_res::text);

  -- AC5 a visit start marks its appointment in progress (covers the offline-queued start)
  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
    values (v_org, v_c, v_addr, 'paid', 'assigned', 'RO', '__TEST_ f5 start') returning id into v_tk;
  insert into appointments (org_id, ticket_id, technician_id, scheduled_at, status) values (v_org, v_tk, v_t2, now() + interval '6 hours', 'scheduled') returning id into v_ap;
  insert into service_visits (org_id, ticket_id, technician_id, timer_start) values (v_org, v_tk, v_t1, now());
  perform pg_temp.chk('AC5 visit by a different technician does not touch the appointment', (select status from appointments where id = v_ap) = 'scheduled');
  insert into service_visits (org_id, ticket_id, technician_id, timer_start) values (v_org, v_tk, v_t2, now());
  perform pg_temp.chk('AC5 visit start by the assigned technician -> appointment in_progress', (select status from appointments where id = v_ap) = 'in_progress');

  -- carried forward
  perform pg_temp.chk('F6 test/real split kept in the engine', position('v_is_test' in pg_get_functiondef('public._auto_assign_ticket_internal(uuid,uuid,boolean)'::regprocedure)) > 0);
  perform pg_temp.chk('G1 kept: no required_skill filter', position('required_skill' in pg_get_functiondef('public._auto_assign_ticket_internal(uuid,uuid,boolean)'::regprocedure)) = 0);
  perform pg_temp.chk('trigger fn not executable by anon/authenticated',
    not has_function_privilege('anon', 'public._trg_visit_start_marks_appointment()', 'execute')
    and not has_function_privilege('authenticated', 'public._trg_visit_start_marks_appointment()', 'execute'));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
