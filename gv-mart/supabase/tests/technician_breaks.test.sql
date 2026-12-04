-- DB tests for 20270130130000_technician_breaks (F3). Run after the shared helpers and the migration body, in ONE request;
-- ends in RAISE (everything rolls back). F6/F5/F2 (20270130100000..120000) are live.
do $t$
declare
  v_org uuid; v_ops uuid; v_p1 uuid; v_p2 uuid; v_p3 uuid; v_t1 uuid; v_t2 uuid; v_t3 uuid; v_c uuid; v_addr uuid;
  v_tk uuid; v_ap uuid; v_ap_a uuid; v_ap_b uuid; v_ap_rw uuid; v_b1 uuid := gen_random_uuid(); v_b uuid;
  v_res jsonb; v_err text; v_n integer;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  -- fixed, non-overlapping slots TODAY (IST): the test must not depend on the clock or on slot overlaps
  v_slot timestamptz := (v_today + time '07:00')::timestamp at time zone 'Asia/Kolkata';
begin
  insert into organizations (name) values ('__TEST_f3_breaks') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  update settings set lunch_minutes_red_threshold = 45 where org_id = v_org;
  v_ops := pg_temp.mkuser('operation_admin', v_org);
  v_p1 := pg_temp.mkuser('technician', v_org); v_p2 := pg_temp.mkuser('technician', v_org); v_p3 := pg_temp.mkuser('technician', v_org);
  insert into technicians (org_id, profile_id, is_active, daily_capacity_minutes) values (v_org, v_p1, true, 480) returning id into v_t1;
  insert into technicians (org_id, profile_id, is_active, daily_capacity_minutes) values (v_org, v_p2, true, 480) returning id into v_t2;
  insert into technicians (org_id, profile_id, is_active, daily_capacity_minutes) values (v_org, v_p3, true, 480) returning id into v_t3;
  insert into attendance (org_id, technician_id, date, check_in_at) values (v_org, v_t1, v_today, now() - interval '2 hours'), (v_org, v_t2, v_today, now() - interval '2 hours');
  insert into customers (org_id, name) values (v_org, '__TEST_ f3 cust') returning id into v_c;
  insert into addresses (org_id, customer_id, lat, lng) values (v_org, v_c, 13.0, 80.2) returning id into v_addr;
  -- T1 at the door, T2 far: distance alone always picks T1
  insert into technician_locations (org_id, technician_id, lat, lng, recorded_at) values (v_org, v_t1, 13.0, 80.2, now()), (v_org, v_t2, 13.6, 80.9, now());
  -- T1 already holds job A today (not started) and a rework job (not started)
  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
    values (v_org, v_c, v_addr, 'paid', 'assigned', 'RO', '__TEST_ f3 job A') returning id into v_tk;
  insert into appointments (org_id, ticket_id, technician_id, scheduled_at, status) values (v_org, v_tk, v_t1, v_slot, 'scheduled') returning id into v_ap_a;

  -- AC5 refusals
  perform pg_temp.as_user(v_p3);
  begin perform public.technician_start_break(gen_random_uuid(), 'tea'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC5 not checked in -> refused', v_err like '%not checked in%', v_err);
  perform pg_temp.as_user(v_p1);
  begin perform public.technician_start_break(gen_random_uuid(), 'nap'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC5 unknown kind refused', v_err like '%invalid kind%', v_err);
  begin perform public.technician_start_break(gen_random_uuid(), 'other', ' '); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC5 other without a note refused', v_err like '%note is required%', v_err);
  begin perform public.technician_start_break(gen_random_uuid(), 'tea', null, now() + interval '1 hour'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC5 start time 1 h in the future refused', v_err like '%out of range%', v_err);
  perform pg_temp.as_pg();
  perform pg_temp.as_user(v_ops);
  begin perform public.technician_start_break(gen_random_uuid(), 'tea'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC5 non-technician cannot call it', v_err like '%not an active technician%', v_err);

  -- AC1 on a tea break: no new work starting today, his held job waits
  perform pg_temp.as_user(v_p1);
  v_res := public.technician_start_break(v_b1, 'tea');
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC1 break started', (v_res ->> 'ok')::boolean and public._tech_on_break(v_t1), v_res::text);
  perform pg_temp.chk('AC2 held job A stays with him during the break', (select technician_id from appointments where id = v_ap_a) = v_t1);
  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
    values (v_org, v_c, v_addr, 'paid', 'open', 'RO', '__TEST_ f3 new today') returning id into v_tk;
  insert into appointments (org_id, ticket_id, scheduled_at, status) values (v_org, v_tk, v_slot + interval '2 hours', 'scheduled') returning id into v_ap;
  v_res := public._auto_assign_ticket_internal(v_tk, v_org, true);
  perform pg_temp.chk('AC1 new job today goes to T2 although T1 is nearer (T1 on break)', (v_res ->> 'technician_id')::uuid = v_t2, v_res::text);
  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
    values (v_org, v_c, v_addr, 'paid', 'open', 'RO', '__TEST_ f3 tomorrow') returning id into v_tk;
  insert into appointments (org_id, ticket_id, scheduled_at, status) values (v_org, v_tk, now() + interval '2 days', 'scheduled') returning id into v_ap;
  v_res := public._auto_assign_ticket_internal(v_tk, v_org, true);
  perform pg_temp.chk('AC1 a job 2 days out can still go to T1 (a break now does not matter then)', (v_res ->> 'technician_id')::uuid = v_t1, v_res::text);
  v_res := public._auto_assign_next_ticket_to_technician(v_org, v_t1);
  perform pg_temp.chk('AC1 pull for T1 -> onBreak', v_res ->> 'reason_key' = 'service.assign.onBreak', v_res::text);
  perform pg_temp.chk('AC1 _next_ticket_available false while on break', not public._next_ticket_available_for_technician(v_org, v_t1));

  -- AC6 idempotent start; can't stack breaks
  perform pg_temp.as_user(v_p1);
  v_res := public.technician_start_break(v_b1, 'tea');
  perform pg_temp.chk('AC6 same break id again -> duplicate', (v_res ->> 'duplicate')::boolean, v_res::text);
  begin perform public.technician_start_break(gen_random_uuid(), 'fuel'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC5 a second open break refused', v_err like '%already on a break%', v_err);

  -- AC2 long break: within the limit nothing moves; past it job A goes to T2, once
  perform public.release_long_breaks();
  perform pg_temp.chk('AC2 fresh break -> release does nothing', (select technician_id from appointments where id = v_ap_a) = v_t1);
  update technician_breaks set started_at = now() - interval '50 minutes' where id = v_b1;
  perform public.release_long_breaks();
  perform pg_temp.chk('AC2 past 45 min -> held job A goes to T2', (select technician_id from appointments where id = v_ap_a) = v_t2);
  perform pg_temp.chk('AC2 released_at stamped', (select released_at is not null from technician_breaks where id = v_b1));
  perform pg_temp.chk('AC2 office (2 roles) + the technician told',
    (select count(*) from notifications where org_id = v_org and type = 'jobs_released') = 3);
  perform public.release_long_breaks();
  perform pg_temp.chk('AC2 runs again -> no second release/alerts', (select count(*) from notifications where org_id = v_org and type = 'jobs_released') = 3);

  -- end break -> pulls his next job
  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
    values (v_org, v_c, v_addr, 'paid', 'open', 'RO', '__TEST_ f3 waiting') returning id into v_tk;
  insert into appointments (org_id, ticket_id, scheduled_at, status) values (v_org, v_tk, v_slot + interval '4 hours', 'scheduled') returning id into v_ap_b;
  update appointments set technician_id = null where id = v_ap_b;  -- may have gone to T2 via a trigger; make it wait
  update service_tickets set status = 'open' where id = v_tk;
  perform pg_temp.as_user(v_p1);
  v_res := public.technician_end_break(v_b1);
  perform pg_temp.as_pg();
  perform pg_temp.chk('end break -> his next job is pulled', (select technician_id from appointments where id = v_ap_b) = v_t1, v_res::text);
  perform pg_temp.as_user(v_p1);
  v_res := public.technician_end_break(v_b1);
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC6 ending twice -> duplicate', (v_res ->> 'duplicate')::boolean, v_res::text);

  -- AC3 vehicle_issue releases un-started work at once; rework stays with him
  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
    values (v_org, v_c, v_addr, 'rework', 'assigned', 'RO', '__TEST_ f3 rework') returning id into v_tk;
  insert into appointments (org_id, ticket_id, technician_id, scheduled_at, status) values (v_org, v_tk, v_t1, v_slot + interval '6 hours', 'scheduled') returning id into v_ap_rw;
  perform pg_temp.as_user(v_p1);
  v_res := public.technician_start_break(gen_random_uuid(), 'vehicle_issue', 'puncture');
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC3 vehicle_issue -> job B released at once (to T2)', (select technician_id from appointments where id = v_ap_b) = v_t2 and (v_res ->> 'released')::integer >= 1, v_res::text);
  perform pg_temp.chk('AC3 rework job stays with its technician', (select technician_id from appointments where id = v_ap_rw) = v_t1);
  perform pg_temp.chk('AC3 future-day job stays with him', (select count(*) from appointments where technician_id = v_t1 and (scheduled_at at time zone 'Asia/Kolkata')::date > v_today) = 1);

  -- AC5 open visit blocks a break
  insert into service_visits (org_id, ticket_id, technician_id, timer_start) values (v_org, (select ticket_id from appointments where id = v_ap_b), v_t2, now());
  perform pg_temp.as_user(v_p2);
  begin perform public.technician_start_break(gen_random_uuid(), 'tea'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC5 open visit -> "finish or pass the current job first"', v_err like '%finish or pass%', v_err);
  update service_visits set timer_end = now() where technician_id = v_t2 and timer_end is null;

  -- AC4 lunch keeps the attendance columns; one lunch a day
  v_b := gen_random_uuid();
  perform pg_temp.as_user(v_p2);
  v_res := public.technician_start_break(v_b, 'lunch');
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC4 lunch break writes attendance.lunch_start', (select lunch_start is not null and lunch_end is null from attendance where technician_id = v_t2 and date = v_today), v_res::text);
  perform pg_temp.as_user(v_p2);
  v_res := public.technician_end_break(v_b);
  begin perform public.technician_start_break(gen_random_uuid(), 'lunch'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC4 ending lunch writes lunch_end', (select lunch_end is not null from attendance where technician_id = v_t2 and date = v_today));
  perform pg_temp.chk('AC4 second lunch the same day refused', v_err like '%lunch already taken%', v_err);

  -- check-out closes an open break
  v_b := gen_random_uuid();
  perform pg_temp.as_user(v_p2);
  perform public.technician_start_break(v_b, 'tea');
  perform pg_temp.as_pg();
  update attendance set check_out_at = now() where technician_id = v_t2 and date = v_today;
  perform pg_temp.chk('check-out ends the open break', (select ended_at is not null from technician_breaks where id = v_b));

  -- a break left open from yesterday never blocks today
  insert into technician_breaks (id, org_id, technician_id, kind, started_at) values (gen_random_uuid(), v_org, v_t3, 'tea', now() - interval '1 day');
  perform pg_temp.chk('break left open from yesterday -> not on break today', not public._tech_on_break(v_t3));

  -- safety
  perform pg_temp.chk('helpers not client-callable',
    not has_function_privilege('authenticated', 'public._tech_on_break(uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public._release_unstarted_jobs(uuid,text)', 'execute')
    and not has_function_privilege('authenticated', 'public.release_long_breaks()', 'execute')
    and not has_function_privilege('anon', 'public._break_time(timestamptz)', 'execute'));
  perform pg_temp.chk('break RPCs: authenticated yes, anon no',
    has_function_privilege('authenticated', 'public.technician_start_break(uuid,text,text,timestamptz)', 'execute')
    and has_function_privilege('authenticated', 'public.technician_end_break(uuid,timestamptz)', 'execute')
    and not has_function_privilege('anon', 'public.technician_start_break(uuid,text,text,timestamptz)', 'execute'));
  perform pg_temp.chk('clients cannot write technician_breaks', not has_table_privilege('authenticated', 'public.technician_breaks', 'insert'));
  perform pg_temp.as_user(v_p2);
  select count(*) into v_n from technician_breaks where technician_id = v_t1;
  perform pg_temp.as_pg();
  perform pg_temp.chk('another technician cannot read my breaks', v_n = 0);
  -- since F4 the 5-min dispatch tick runs release_long_breaks() (its own cron was folded in)
  perform pg_temp.chk('long-break release runs every 5 min (own job or the F4 dispatch tick)',
    exists (select 1 from cron.job where jobname in ('technician-long-break-release', 'technician-dispatch-tick') and schedule = '*/5 * * * *'));
  perform pg_temp.chk('F6 + G1 kept in the engine',
    position('v_is_test' in pg_get_functiondef('public._auto_assign_ticket_internal(uuid,uuid,boolean)'::regprocedure)) > 0
    and position('required_skill' in pg_get_functiondef('public._auto_assign_ticket_internal(uuid,uuid,boolean)'::regprocedure)) = 0
    and position('notYetDue' in pg_get_functiondef('public._auto_assign_ticket_internal(uuid,uuid,boolean)'::regprocedure)) > 0);

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
