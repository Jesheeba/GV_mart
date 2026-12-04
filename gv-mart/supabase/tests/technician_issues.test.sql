-- DB tests for 20270130150000_technician_issues (F7 "Problem?"). Run after the shared helpers and the migration body, in ONE
-- request; ends in RAISE (everything rolls back). F6/F5/F2(+free slot)/F3/F4 are live.
do $t$
declare
  v_org uuid; v_ops uuid; v_master uuid; v_p1 uuid; v_p2 uuid; v_t1 uuid; v_t2 uuid; v_c uuid; v_addr uuid; v_tk uuid;
  v_j uuid[] := array[]::uuid[]; v_ap uuid; v_v uuid; v_res jsonb; v_err text; v_n integer; i integer;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_slot timestamptz;
begin
  insert into organizations (name) values ('__TEST_f7_issues') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  v_master := pg_temp.mkuser('master', v_org);
  v_ops := pg_temp.mkuser('operation_admin', v_org);
  v_p1 := pg_temp.mkuser('technician', v_org); v_p2 := pg_temp.mkuser('technician', v_org);
  insert into technicians (org_id, profile_id, is_active, daily_capacity_minutes) values (v_org, v_p1, true, 1440) returning id into v_t1;
  insert into technicians (org_id, profile_id, is_active, daily_capacity_minutes) values (v_org, v_p2, true, 1440) returning id into v_t2;
  insert into attendance (org_id, technician_id, date, check_in_at) values (v_org, v_t1, v_today, now() - interval '4 hours'), (v_org, v_t2, v_today, now() - interval '4 hours');
  insert into customers (org_id, name) values (v_org, '__TEST_ f7 cust') returning id into v_c;
  insert into addresses (org_id, customer_id) values (v_org, v_c) returning id into v_addr;
  -- six jobs of T1 today, 90 min apart from 07:00 (no overlaps)
  for i in 1..6 loop
    v_slot := ((v_today + time '07:00')::timestamp at time zone 'Asia/Kolkata') + make_interval(mins => (i - 1) * 90);
    insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
      values (v_org, v_c, v_addr, 'paid', 'assigned', 'RO', '__TEST_ f7 J' || i) returning id into v_tk;
    insert into appointments (org_id, ticket_id, technician_id, scheduled_at, status) values (v_org, v_tk, v_t1, v_slot, 'scheduled') returning id into v_ap;
    v_j := v_j || v_ap;
  end loop;

  -- refusals
  perform pg_temp.as_user(v_ops);
  begin perform public.technician_report_issue(gen_random_uuid(), v_j[1], 'running_late', null, null, 20); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('refused: non-technician', v_err like '%not an active technician%', v_err);
  perform pg_temp.as_user(v_p2);
  begin perform public.technician_report_issue(gen_random_uuid(), v_j[1], 'running_late', null, null, 20); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('refused: someone else''s job', v_err like '%not assigned to you%', v_err);
  perform pg_temp.as_user(v_p1);
  begin perform public.technician_report_issue(gen_random_uuid(), v_j[1], 'flat_tyre'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('refused: unknown kind', v_err like '%invalid kind%', v_err);
  begin perform public.technician_report_issue(gen_random_uuid(), v_j[1], 'wrong_details', ' '); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('refused: wrong_details without a note', v_err like '%note is required%', v_err);
  begin perform public.technician_report_issue(gen_random_uuid(), v_j[1], 'running_late', null, null, 500); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('refused: running late 500 min', v_err like '%5 to 240%', v_err);
  begin perform public.technician_report_issue(gen_random_uuid(), v_j[1], 'more_time', 'big job', null, 30); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('refused: more time with no visit in progress', v_err like '%visit in progress%', v_err);
  begin perform public.technician_report_issue(gen_random_uuid(), v_j[1], 'customer_unavailable'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('refused: customer unavailable without 2 calls and without a note', v_err like '%call the customer twice%', v_err);
  begin perform public.technician_report_issue(gen_random_uuid(), null, 'running_late', null, null, 20); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('refused: no job (only emergency may omit it)', v_err like '%job is required%', v_err);
  perform pg_temp.chk('refusals wrote nothing', not exists (select 1 from technician_issue_reports where org_id = v_org));

  -- running late: office alert only
  perform pg_temp.as_user(v_p1);
  v_res := public.technician_report_issue(gen_random_uuid(), v_j[1], 'running_late', null, null, 20);
  perform pg_temp.as_pg();
  perform pg_temp.chk('running late -> office alert with minutes, job unchanged, no task',
    exists (select 1 from notifications where org_id = v_org and type = 'technician_running_late' and body like '%20 min late%')
    and (select technician_id from appointments where id = v_j[1]) = v_t1 and v_res ->> 'task_id' is null, v_res::text);

  -- customer not available: 2 logged calls 3 min apart -> task + pass
  insert into call_logs (org_id, technician_id, customer_id, ticket_id, called_at) values
    (v_org, v_t1, v_c, null, now() - interval '5 minutes'), (v_org, v_t1, v_c, null, now() - interval '2 minutes');
  perform pg_temp.as_user(v_p1);
  v_res := public.technician_report_issue(gen_random_uuid(), v_j[1], 'customer_unavailable', null, 'data:image/jpeg;base64,AAAA');
  perform pg_temp.as_pg();
  perform pg_temp.chk('customer not available -> office task (normal) + job passed to next working day, calls recorded',
    exists (select 1 from tasks where org_id = v_org and ref_type = 'technician_issue' and assignee_id = v_ops and priority = 'normal' and title like 'Customer not available%')
    and exists (select 1 from appointment_passes where appointment_id = v_j[1] and reason = 'customer_unavailable')
    and (select (scheduled_at at time zone 'Asia/Kolkata')::date > v_today from appointments where id = v_j[1])
    and exists (select 1 from technician_issue_reports where appointment_id = v_j[1] and call_attempts = 2 and photo_url is not null)
    and (v_res ->> 'leaves_job')::boolean, v_res::text);

  -- more time: on-site visit on J2
  insert into service_visits (org_id, ticket_id, technician_id, timer_start) values (v_org, (select ticket_id from appointments where id = v_j[2]), v_t1, now() - interval '30 minutes') returning id into v_v;
  perform pg_temp.as_user(v_p1);
  v_res := public.technician_report_issue(gen_random_uuid(), v_j[2], 'more_time', 'two filters stuck', null, 30);
  perform pg_temp.chk('more time +30 -> visit extra 30, no alert yet', (v_res ->> 'extra_minutes')::integer = 30
    and not exists (select 1 from notifications where org_id = v_org and type = 'technician_more_time'), v_res::text);
  v_res := public.technician_report_issue(gen_random_uuid(), v_j[2], 'more_time', 'pipe too', null, 15);
  begin perform public.technician_report_issue(gen_random_uuid(), v_j[2], 'more_time', 'x', null, 20); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('more time +15 more -> 45 total, office alerted (over 30)', (select extra_minutes from service_visits where id = v_v) = 45
    and exists (select 1 from notifications where org_id = v_org and type = 'technician_more_time'), v_res::text);
  perform pg_temp.chk('more time only 15/30/45/60', v_err like '%15, 30, 45 or 60%', v_err);

  -- tasks without job change: helper (urgent), wrong details, extra job
  perform pg_temp.as_user(v_p1);
  perform public.technician_report_issue(gen_random_uuid(), v_j[2], 'needs_helper', 'heavy unit, needs 2 people');
  perform public.technician_report_issue(gen_random_uuid(), v_j[2], 'wrong_details', 'it is an AC, not RO');
  perform public.technician_report_issue(gen_random_uuid(), v_j[2], 'extra_job', 'wants inverter checked too');
  perform pg_temp.as_pg();
  perform pg_temp.chk('helper (urgent) / wrong details / extra job -> 3 office tasks, J2 untouched',
    (select count(*) from tasks where org_id = v_org and ref_type = 'technician_issue' and title like any (array['Second technician needed%', 'Fix job details%', 'Customer wants another job%'])) = 3
    and exists (select 1 from tasks where org_id = v_org and title like 'Second technician needed%' and priority = 'urgent')
    and (select technician_id = v_t1 and status = 'in_progress' from appointments where id = v_j[2]));  -- visit open -> in progress (F5 trigger)
  update service_visits set timer_end = now() where id = v_v;

  -- customer cancelled on site (J3): job leaves his list (passed), urgent office task to cancel or rebook
  perform pg_temp.as_user(v_p1);
  v_res := public.technician_report_issue(gen_random_uuid(), v_j[3], 'customer_cancelled', 'customer bought a new one');
  perform pg_temp.as_pg();
  perform pg_temp.chk('customer cancelled -> passed (customer_cancelled) + urgent task',
    exists (select 1 from appointment_passes where appointment_id = v_j[3] and reason = 'customer_cancelled')
    and exists (select 1 from tasks where org_id = v_org and title like 'Customer cancelled on site%' and priority = 'urgent'), v_res::text);

  -- safety (J4, on site): leaves now, job passed, very urgent task, master alerted
  insert into service_visits (org_id, ticket_id, technician_id, timer_start) values (v_org, (select ticket_id from appointments where id = v_j[4]), v_t1, now() - interval '10 minutes') returning id into v_v;
  perform pg_temp.as_user(v_p1);
  v_res := public.technician_report_issue(gen_random_uuid(), v_j[4], 'safety', 'exposed live wires');
  perform pg_temp.as_pg();
  perform pg_temp.chk('safety -> visit closed + passed (safety), very urgent task, master alert',
    (select timer_end is not null and outcome = 'passed' from service_visits where id = v_v)
    and exists (select 1 from appointment_passes where appointment_id = v_j[4] and reason = 'safety')
    and exists (select 1 from tasks where org_id = v_org and title like 'SAFETY%' and priority = 'very_urgent')
    and exists (select 1 from notifications where org_id = v_org and type = 'technician_safety' and role = 'master'), v_res::text);

  -- emergency (J5 on site; J6 not started): J5 passed, he is checked out, J6 handed on, very urgent task, master alert
  insert into service_visits (org_id, ticket_id, technician_id, timer_start) values (v_org, (select ticket_id from appointments where id = v_j[5]), v_t1, now() - interval '5 minutes') returning id into v_v;
  perform pg_temp.as_user(v_p1);
  v_res := public.technician_report_issue(gen_random_uuid(), v_j[5], 'emergency', 'family emergency');
  perform pg_temp.as_pg();
  perform pg_temp.chk('emergency -> J5 passed (auto), checked out, J6 no longer his, very urgent task, master alert',
    exists (select 1 from appointment_passes where appointment_id = v_j[5] and reason = 'emergency' and auto)
    and (select check_out_at is not null from attendance where technician_id = v_t1 and date = v_today)
    and (select technician_id is distinct from v_t1 from appointments where id = v_j[6])
    and exists (select 1 from tasks where org_id = v_org and title like 'EMERGENCY%' and priority = 'very_urgent')
    and exists (select 1 from notifications where org_id = v_org and type = 'technician_emergency'), v_res::text);

  -- idempotent; RLS; grants
  select id into v_v from technician_issue_reports where org_id = v_org and kind = 'running_late';
  perform pg_temp.as_user(v_p1);
  v_res := public.technician_report_issue(v_v, v_j[1], 'running_late', null, null, 20);
  perform pg_temp.as_pg();
  perform pg_temp.chk('same report id again -> duplicate, nothing new', (v_res ->> 'duplicate')::boolean
    and (select count(*) from notifications where org_id = v_org and type = 'technician_running_late') = 1, v_res::text);
  perform pg_temp.as_user(v_p2);
  select count(*) into v_n from technician_issue_reports where technician_id = v_t1;
  perform pg_temp.as_pg();
  perform pg_temp.chk('another technician cannot read my reports', v_n = 0);
  perform pg_temp.as_user(v_ops);
  select count(*) into v_n from technician_issue_reports where org_id = v_org;
  perform pg_temp.as_pg();
  perform pg_temp.chk('office reads all 10 reports', v_n = 10);
  perform pg_temp.chk('grants: RPC authenticated only, helper private, no client writes',
    has_function_privilege('authenticated', 'public.technician_report_issue(uuid,uuid,text,text,text,integer)', 'execute')
    and not has_function_privilege('anon', 'public.technician_report_issue(uuid,uuid,text,text,text,integer)', 'execute')
    and not has_function_privilege('authenticated', 'public._issue_task(uuid,uuid,text,text,text)', 'execute')
    and not has_table_privilege('authenticated', 'public.technician_issue_reports', 'insert'));
  perform pg_temp.chk('pass function kept the free-slot logic and converted rule',
    position('_tech_conflict_appt' in pg_get_functiondef('public._pass_job_internal(uuid,uuid,uuid,text,text,boolean)'::regprocedure)) > 0
    and position('''converted''' in pg_get_functiondef('public._pass_job_internal(uuid,uuid,uuid,text,text,boolean)'::regprocedure)) > 0);

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
