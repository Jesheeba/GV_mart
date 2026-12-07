-- DB tests for 20270130120000_pass_job (F2). Run after the shared helpers, 20270130100000 (F6), 20270130110000 (F5) and the
-- F2 migration body, in ONE request; ends in RAISE (everything rolls back).
do $t$
declare
  v_org uuid; v_ops uuid; v_p1 uuid; v_p2 uuid; v_t1 uuid; v_t2 uuid; v_c uuid; v_addr uuid;
  v_tk uuid; v_ap uuid; v_tk_wait uuid; v_ap_wait uuid; v_visit uuid; v_pass uuid := gen_random_uuid();
  v_res jsonb; v_err text; v_n integer; v_to date; v_sched timestamptz;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  insert into organizations (name) values ('__TEST_f2_pass_job') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  v_ops := pg_temp.mkuser('operation_admin', v_org);
  v_p1 := pg_temp.mkuser('technician', v_org);
  v_p2 := pg_temp.mkuser('technician', v_org);
  insert into technicians (org_id, profile_id, is_active, daily_capacity_minutes) values (v_org, v_p1, true, 480) returning id into v_t1;
  insert into technicians (org_id, profile_id, is_active, daily_capacity_minutes) values (v_org, v_p2, true, 480) returning id into v_t2;
  insert into customers (org_id, name) values (v_org, '__TEST_ f2 cust') returning id into v_c;
  insert into addresses (org_id, customer_id, lat, lng) values (v_org, v_c, 13.0, 80.2) returning id into v_addr;

  -- T1's job today, visit started (parts short)
  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
    values (v_org, v_c, v_addr, 'paid', 'assigned', 'RO', '__TEST_ f2 job') returning id into v_tk;
  insert into appointments (org_id, ticket_id, technician_id, scheduled_at, status) values (v_org, v_tk, v_t1, now() - interval '1 hour', 'scheduled') returning id into v_ap;
  insert into service_visits (org_id, ticket_id, technician_id, timer_start) values (v_org, v_tk, v_t1, now() - interval '40 minutes') returning id into v_visit;
  -- an unassigned job waiting today; T1 checked in (attendance trigger runs before the waiting job exists)
  insert into attendance (org_id, technician_id, date, check_in_at) values (v_org, v_t1, v_today, now() - interval '3 hours');
  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
    values (v_org, v_c, v_addr, 'paid', 'open', 'RO', '__TEST_ f2 waiting') returning id into v_tk_wait;
  insert into appointments (org_id, ticket_id, scheduled_at, status) values (v_org, v_tk_wait, now() + interval '2 hours', 'scheduled') returning id into v_ap_wait;

  -- AC3 refusals first (nothing must change)
  perform pg_temp.as_user(v_p2);
  begin perform public.technician_pass_job(gen_random_uuid(), v_ap, 'more_work', null); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC3 another technician cannot pass my job', v_err like '%not assigned to you%', v_err);
  perform pg_temp.as_user(v_p1);
  begin perform public.technician_pass_job(gen_random_uuid(), v_ap, 'parts_short', '  '); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC3 parts_short without a note refused', v_err like '%note is required%', v_err);
  begin perform public.technician_pass_job(gen_random_uuid(), v_ap, 'other', null); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC3 other without a note refused', v_err like '%note is required%', v_err);
  begin perform public.technician_pass_job(gen_random_uuid(), v_ap, 'end_of_day', null); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC3 technician cannot use the system-only end_of_day reason', v_err like '%invalid reason%', v_err);
  begin perform public.technician_pass_job(gen_random_uuid(), v_ap, 'bored', null); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC3 unknown reason refused', v_err like '%invalid reason%', v_err);
  perform pg_temp.as_pg();
  perform pg_temp.as_user(v_ops);
  begin perform public.technician_pass_job(gen_random_uuid(), v_ap, 'more_work', null); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC3 a non-technician cannot call it', v_err like '%not an active technician%', v_err);
  perform pg_temp.chk('AC3 refusals changed nothing',
    (select timer_end is null from service_visits where id = v_visit) and (select (scheduled_at at time zone 'Asia/Kolkata')::date = v_today from appointments where id = v_ap)
    and not exists (select 1 from appointment_passes where ticket_id = v_tk));

  -- AC1 the pass
  select scheduled_at into v_sched from appointments where id = v_ap;
  perform pg_temp.as_user(v_p1);
  v_res := public.technician_pass_job(v_pass, v_ap, 'parts_short', 'Need membrane 75 GPD');
  perform pg_temp.as_pg();
  v_to := (v_res ->> 'to_date')::date;
  perform pg_temp.chk('AC1 returns ok with a next working day after today', (v_res ->> 'ok')::boolean and v_to > v_today, v_res::text);
  perform pg_temp.chk('AC1 visit timer stopped, outcome passed, duration ~40 min',
    (select timer_end is not null and outcome = 'passed' and actual_duration_minutes between 39 and 41 from service_visits where id = v_visit));
  perform pg_temp.chk('AC1 appointment: same tech, next working day at work start, scheduled, priority, from-date kept',
    (select technician_id = v_t1 and status = 'scheduled' and next_day_priority and rescheduled_from_date = v_today
            and (scheduled_at at time zone 'Asia/Kolkata')::date = v_to and scheduled_at = public._visit_start_ts(v_org, v_to)
       from appointments where id = v_ap));
  perform pg_temp.chk('AC1 to_date is a working day', public._lead_is_working_day(v_org, v_to));
  perform pg_temp.chk('AC1 ticket status untouched (no repeat "technician assigned" WhatsApp)', (select status from service_tickets where id = v_tk) = 'assigned');
  perform pg_temp.chk('AC1 pass logged with reason + note + visit',
    exists (select 1 from appointment_passes where id = v_pass and reason = 'parts_short' and note = 'Need membrane 75 GPD' and visit_id = v_visit and not auto));
  perform pg_temp.chk('AC1 office notified (operation_admin + master), body has the reason and note',
    (select count(*) from notifications where org_id = v_org and type = 'job_passed' and ref_id = v_tk) = 2
    and exists (select 1 from notifications where org_id = v_org and type = 'job_passed' and body like '%parts short%Need membrane%'));
  perform pg_temp.chk('AC1 next job assigned to him right away', (select technician_id from appointments where id = v_ap_wait) = v_t1, v_res -> 'next' ->> 'reason_key');

  -- AC2 idempotent retry (offline outbox replay)
  perform pg_temp.as_user(v_p1);
  v_res := public.technician_pass_job(v_pass, v_ap, 'parts_short', 'Need membrane 75 GPD');
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC2 same pass id again -> duplicate, nothing moved twice',
    (v_res ->> 'duplicate')::boolean and (select count(*) from appointment_passes where ticket_id = v_tk) = 1
    and (select (scheduled_at at time zone 'Asia/Kolkata')::date from appointments where id = v_ap) = v_to, v_res::text);
  perform pg_temp.as_user(v_p1);
  begin perform public.technician_pass_job(v_pass, v_ap_wait, 'more_work', null); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC2 a pass id cannot be reused for another job', v_err like '%already used for another job%', v_err);

  -- pass without a visit (customer called before he left), then a 3rd pass flags review
  perform pg_temp.as_user(v_p1);
  v_res := public.technician_pass_job(gen_random_uuid(), v_ap, 'customer_asked_later', null);
  perform pg_temp.chk('pass with no open visit works (visit_id null)', (v_res ->> 'ok')::boolean and v_res ->> 'visit_id' is null, v_res::text);
  v_res := public.technician_pass_job(gen_random_uuid(), v_ap, 'customer_unavailable', null);
  perform pg_temp.as_pg();
  perform pg_temp.chk('3rd pass of the same job -> "passed 3 times, please review"',
    exists (select 1 from notifications where org_id = v_org and type = 'job_passed' and title like 'Job passed 3 times%'));

  -- AC3 closed job
  update service_tickets set status = 'completed' where id = v_tk;
  perform pg_temp.as_user(v_p1);
  begin perform public.technician_pass_job(gen_random_uuid(), v_ap, 'more_work', null); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC3 completed job cannot be passed', v_err like '%already closed%', v_err);
  update service_tickets set status = 'converted' where id = v_tk;
  perform pg_temp.as_user(v_p1);
  begin perform public.technician_pass_job(gen_random_uuid(), v_ap, 'more_work', null); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC3 job converted to a sale cannot be passed', v_err like '%already closed%', v_err);

  -- AC4 a passed visit is not a completed job
  perform pg_temp.as_user(v_p1);
  v_res := public.get_technician_public_stats(v_t1);
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC4 public "jobs completed" excludes the passed visit', (v_res ->> 'completed_count')::integer = 0, v_res::text);
  perform pg_temp.chk('AC4 report_performance jobs/on_time and efficiency exclude passed visits',
    position('filter (where sv.outcome is distinct from ''passed'') as jobs' in pg_get_functiondef('public.report_performance(date,date)'::regprocedure)) > 0
    and position('sv.outcome is distinct from ''passed''' in pg_get_functiondef('public.report_performance_efficiency'::regproc)) > 0);

  -- safety
  perform pg_temp.chk('internal fn not client-callable; technician RPC callable by authenticated only',
    not has_function_privilege('authenticated', 'public._pass_job_internal(uuid,uuid,uuid,text,text,boolean)', 'execute')
    and not has_function_privilege('anon', 'public._pass_job_internal(uuid,uuid,uuid,text,text,boolean)', 'execute')
    and has_function_privilege('authenticated', 'public.technician_pass_job(uuid,uuid,text,text)', 'execute')
    and not has_function_privilege('anon', 'public.technician_pass_job(uuid,uuid,text,text)', 'execute'));
  perform pg_temp.chk('clients cannot write appointment_passes directly',
    not has_table_privilege('authenticated', 'public.appointment_passes', 'insert')
    and not has_table_privilege('authenticated', 'public.appointment_passes', 'update')
    and not has_table_privilege('authenticated', 'public.appointment_passes', 'delete'));
  perform pg_temp.as_user(v_p2);
  select count(*) into v_n from appointment_passes where ticket_id = v_tk;
  perform pg_temp.as_pg();
  perform pg_temp.chk('another technician cannot read my passes (RLS)', v_n = 0);
  perform pg_temp.as_user(v_ops);
  select count(*) into v_n from appointment_passes where ticket_id = v_tk;
  perform pg_temp.as_pg();
  perform pg_temp.chk('office staff can read the pass history', v_n = 3);

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
