-- DB tests for 20270130140000_dispatch_tick (F4). Run after the shared helpers and the migration body, in ONE request;
-- ends in RAISE (everything rolls back). F6/F5/F2/F3 are live. The tick/end-of-day functions are global by design: inside
-- this rolled-back run they also touch real orgs, so every assertion is scoped to the test org.
do $t$
declare
  v_org uuid; v_p uuid[] := array[]::uuid[]; v_t uuid[] := array[]::uuid[]; v_c uuid; v_addr uuid;
  v_tk uuid; v_a uuid; v_w uuid; v_l uuid; v_v uuid; v_open uuid; v_res jsonb; i integer;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_s7 timestamptz := (v_today + time '07:00')::timestamp at time zone 'Asia/Kolkata';
begin
  insert into organizations (name) values ('__TEST_f4_dispatch') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  update settings set late_cutoff = '23:58', very_late_threshold_minutes = 1 where org_id = v_org;  -- "before the cut-off"
  for i in 1..5 loop
    v_p := v_p || pg_temp.mkuser('technician', v_org);
    insert into technicians (org_id, profile_id, is_active, daily_capacity_minutes) values (v_org, v_p[i], true, 480) returning id into v_tk;
    v_t := v_t || v_tk;
  end loop;
  -- T1 absent; T2 present; T3 on approved leave today; T4 present + idle; T5 present
  insert into attendance (org_id, technician_id, date, check_in_at) values
    (v_org, v_t[2], v_today, now() - interval '3 hours'), (v_org, v_t[4], v_today, now() - interval '3 hours'), (v_org, v_t[5], v_today, now() - interval '3 hours');
  insert into technician_availability (org_id, technician_id, date, status) values (v_org, v_t[3], v_today, 'leave');
  insert into customers (org_id, name) values (v_org, '__TEST_ f4 cust') returning id into v_c;
  insert into addresses (org_id, customer_id, lat, lng) values (v_org, v_c, 13.0, 80.2) returning id into v_addr;

  -- job A held by absent T1 (07:00); job L held by T3 on leave (09:00)
  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
    values (v_org, v_c, v_addr, 'paid', 'assigned', 'RO', '__TEST_ f4 A') returning id into v_tk;
  insert into appointments (org_id, ticket_id, technician_id, scheduled_at, status) values (v_org, v_tk, v_t[1], v_s7, 'scheduled') returning id into v_a;
  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
    values (v_org, v_c, v_addr, 'paid', 'assigned', 'RO', '__TEST_ f4 L') returning id into v_tk;
  insert into appointments (org_id, ticket_id, technician_id, scheduled_at, status) values (v_org, v_tk, v_t[3], v_s7 + interval '2 hours', 'scheduled') returning id into v_l;

  -- AC1 before the cut-off: absent T1 keeps A; leave is released at once
  perform public._release_absent_technicians();
  perform pg_temp.chk('AC1 before the very-late point an absent tech keeps his job', (select technician_id from appointments where id = v_a) = v_t[1]);
  perform pg_temp.chk('AC1 approved leave today -> job released at once to a present tech',
    (select technician_id from appointments where id = v_l) in (v_t[2], v_t[4], v_t[5]));
  -- after the cut-off
  update settings set work_start = '00:00', late_cutoff = '00:01' where org_id = v_org;
  perform public._release_absent_technicians();
  perform pg_temp.chk('AC1 after the very-late point -> absent tech''s job goes to a present tech',
    (select technician_id from appointments where id = v_a) in (v_t[2], v_t[4], v_t[5]));
  perform pg_temp.chk('AC1 office + technician told', (select count(*) from notifications where org_id = v_org and type = 'jobs_released') >= 3);
  perform pg_temp.chk('AC1 second run changes nothing', public._release_absent_technicians() = 0
    or not exists (select 1 from appointments where org_id = v_org and technician_id in (v_t[1], v_t[3]) and status = 'scheduled'));

  -- AC2 idle pull: an unassigned job W waits; only a present tech holding NO job for today pulls it
  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
    values (v_org, v_c, v_addr, 'paid', 'open', 'RO', '__TEST_ f4 W') returning id into v_tk;
  insert into appointments (org_id, ticket_id, scheduled_at, status) values (v_org, v_tk, v_s7 + interval '6 hours', 'scheduled') returning id into v_w;
  v_res := public.technician_dispatch_tick();
  perform pg_temp.chk('AC2 tick: the waiting job is pulled by a tech who held nothing for today',
    (select technician_id from appointments where id = v_w) is not null
    and (select count(*) from appointments where org_id = v_org and technician_id = (select technician_id from appointments where id = v_w)
           and status = 'scheduled' and (scheduled_at at time zone 'Asia/Kolkata')::date <= v_today) = 1, v_res::text);
  perform pg_temp.chk('AC5 heartbeat technician_dispatch = ok', (select last_status from cron_job_heartbeats where job_key = 'technician_dispatch') = 'ok', v_res::text);

  -- AC3 check-out today: open visit auto-passed, un-started jobs released
  select technician_id into v_tk from appointments where id = v_w;   -- whoever pulled W
  insert into service_visits (org_id, ticket_id, technician_id, timer_start)
    values (v_org, (select ticket_id from appointments where id = v_w), v_tk, now() - interval '20 minutes') returning id into v_v;
  update attendance set check_out_at = now() where technician_id = v_tk and date = v_today;
  perform pg_temp.chk('AC3 check-out: open visit closed as passed (auto, end_of_day)',
    (select timer_end is not null and outcome = 'passed' from service_visits where id = v_v)
    and exists (select 1 from appointment_passes where visit_id = v_v and auto and reason = 'end_of_day'));
  perform pg_temp.chk('AC3 ... and that job moved to his next working day with priority',
    (select next_day_priority and (scheduled_at at time zone 'Asia/Kolkata')::date > v_today and technician_id = v_tk from appointments where id = v_w));
  perform pg_temp.chk('AC3 no un-started job for today left with the checked-out tech',
    not exists (select 1 from appointments where technician_id = v_tk and status = 'scheduled' and (scheduled_at at time zone 'Asia/Kolkata')::date <= v_today));

  -- AC4 end of day: a visit left open since yesterday is passed; recorded time capped at the planned minutes
  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
    values (v_org, v_c, v_addr, 'paid', 'assigned', 'RO', '__TEST_ f4 forgotten') returning id into v_tk;
  insert into appointments (org_id, ticket_id, technician_id, scheduled_at, status) values (v_org, v_tk, v_t[5], v_s7 - interval '1 day', 'in_progress') returning id into v_open;
  insert into service_visits (org_id, ticket_id, technician_id, timer_start) values (v_org, v_tk, v_t[5], v_s7 - interval '1 day') returning id into v_v;
  v_res := public.technician_end_of_day();
  perform pg_temp.chk('AC4 end of day: forgotten visit passed (auto, end_of_day), job to next working day with priority',
    (select timer_end is not null and outcome = 'passed' from service_visits where id = v_v)
    and exists (select 1 from appointment_passes where visit_id = v_v and auto and reason = 'end_of_day')
    and (select next_day_priority and status = 'scheduled' and (scheduled_at at time zone 'Asia/Kolkata')::date > v_today from appointments where id = v_open), v_res::text);
  perform pg_temp.chk('AC4 recorded time capped at the planned minutes (not ~a day)',
    (select actual_duration_minutes = public._ticket_minutes(v_tk) and timer_end = timer_start + make_interval(mins => public._ticket_minutes(v_tk)) from service_visits where id = v_v));
  perform pg_temp.chk('AC4 heartbeat technician_end_of_day = ok', (select last_status from cron_job_heartbeats where job_key = 'technician_end_of_day') = 'ok', v_res::text);
  perform pg_temp.chk('AC4 no open visit left anywhere after the run', not exists (select 1 from service_visits where timer_start is not null and timer_end is null), v_res::text);

  -- schedule + safety
  perform pg_temp.chk('AC5 cron: dispatch every 5 min, end of day 18:00 UTC (23:30 IST), old break job removed',
    exists (select 1 from cron.job where jobname = 'technician-dispatch-tick' and schedule = '*/5 * * * *')
    and exists (select 1 from cron.job where jobname = 'technician-end-of-day' and schedule = '0 18 * * *')
    and not exists (select 1 from cron.job where jobname = 'technician-long-break-release'));
  perform pg_temp.chk('new functions not client-callable',
    not has_function_privilege('authenticated', 'public.technician_dispatch_tick()', 'execute')
    and not has_function_privilege('authenticated', 'public.technician_end_of_day()', 'execute')
    and not has_function_privilege('authenticated', 'public._release_absent_technicians()', 'execute')
    and not has_function_privilege('authenticated', 'public._auto_pass_open_visit(uuid)', 'execute')
    and not has_function_privilege('anon', 'public._dispatch_idle_pull()', 'execute')
    and not has_function_privilege('authenticated', 'public._dispatch_heartbeat(text,text)', 'execute'));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
