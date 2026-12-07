-- DB tests for 20270130135000_pass_job_free_slot. Run after the shared helpers and the migration body, in ONE request;
-- ends in RAISE (everything rolls back).
do $t$
declare
  v_org uuid; v_p uuid; v_t uuid; v_c uuid; v_addr uuid; v_tk uuid;
  v_x uuid; v_y uuid; v_z uuid; v_q uuid; v_res jsonb; v_err text;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_d date; v_d2 date; v_start timestamptz; v_end time;
begin
  insert into organizations (name) values ('__TEST_f2fix_free_slot') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  select work_end into v_end from settings where org_id = v_org;
  v_p := pg_temp.mkuser('technician', v_org);
  insert into technicians (org_id, profile_id, is_active, daily_capacity_minutes) values (v_org, v_p, true, 1440) returning id into v_t;
  insert into customers (org_id, name) values (v_org, '__TEST_ free slot cust') returning id into v_c;
  insert into addresses (org_id, customer_id) values (v_org, v_c) returning id into v_addr;
  v_d := public._visit_working_day(v_org, v_today + 1);
  v_d2 := public._visit_working_day(v_org, v_d + 1);
  v_start := public._visit_start_ts(v_org, v_d);

  -- today's jobs X and Z; tomorrow he already has Y at work start
  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
    values (v_org, v_c, v_addr, 'paid', 'assigned', 'RO', '__TEST_ X') returning id into v_tk;
  insert into appointments (org_id, ticket_id, technician_id, scheduled_at, status)
    values (v_org, v_tk, v_t, (v_today + time '07:00')::timestamp at time zone 'Asia/Kolkata', 'scheduled') returning id into v_x;
  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
    values (v_org, v_c, v_addr, 'paid', 'assigned', 'RO', '__TEST_ Z') returning id into v_tk;
  insert into appointments (org_id, ticket_id, technician_id, scheduled_at, status)
    values (v_org, v_tk, v_t, (v_today + time '08:30')::timestamp at time zone 'Asia/Kolkata', 'scheduled') returning id into v_z;
  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
    values (v_org, v_c, v_addr, 'paid', 'assigned', 'RO', '__TEST_ Y') returning id into v_tk;
  insert into appointments (org_id, ticket_id, technician_id, scheduled_at, status) values (v_org, v_tk, v_t, v_start, 'scheduled') returning id into v_y;

  -- 1. clash at work start -> lands right after Y, same day
  perform pg_temp.as_user(v_p);
  v_res := public.technician_pass_job(gen_random_uuid(), v_x, 'more_work', null);
  perform pg_temp.as_pg();
  perform pg_temp.chk('pass lands right after the job he already has at work start (no overlap error)',
    (select scheduled_at from appointments where id = v_x) = (select ends_at from appointments where id = v_y)
    and (v_res ->> 'to_date')::date = v_d, v_res::text);
  -- 2. a second pass stacks after the first
  perform pg_temp.as_user(v_p);
  v_res := public.technician_pass_job(gen_random_uuid(), v_z, 'parts_short', 'filter');
  perform pg_temp.as_pg();
  perform pg_temp.chk('second passed job stacks after the first',
    (select scheduled_at from appointments where id = v_z) = (select ends_at from appointments where id = v_x)
    and (v_res ->> 'to_date')::date = v_d, v_res::text);
  perform pg_temp.chk('no two of his open jobs overlap',
    not exists (select 1 from appointments a1 join appointments a2 on a1.technician_id = a2.technician_id and a1.id < a2.id
                where a1.technician_id = v_t and a1.status in ('scheduled','in_progress') and a2.status in ('scheduled','in_progress')
                  and tstzrange(a1.scheduled_at, a1.ends_at, '[)') && tstzrange(a2.scheduled_at, a2.ends_at, '[)')));

  -- 3. that day full up to work end -> next working day
  update appointments set scheduled_at = v_start, ends_at = null where id = v_y;  -- ends_at recomputed by trigger
  update appointments set status = 'cancelled' where id in (v_x, v_z);
  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint, estimated_duration_minutes)
    values (v_org, v_c, v_addr, 'paid', 'assigned', 'RO', '__TEST_ all-day', 900) returning id into v_tk;
  update appointments set status = 'cancelled' where id = v_y;
  insert into appointments (org_id, ticket_id, technician_id, scheduled_at, status) values (v_org, v_tk, v_t, v_start, 'scheduled');
  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
    values (v_org, v_c, v_addr, 'paid', 'assigned', 'RO', '__TEST_ Q') returning id into v_tk;
  insert into appointments (org_id, ticket_id, technician_id, scheduled_at, status)
    values (v_org, v_tk, v_t, (v_today + time '07:00')::timestamp at time zone 'Asia/Kolkata', 'scheduled') returning id into v_q;
  perform pg_temp.as_user(v_p);
  v_res := public.technician_pass_job(gen_random_uuid(), v_q, 'customer_asked_later', null);
  perform pg_temp.as_pg();
  perform pg_temp.chk('day fully booked -> moves to the following working day at work start',
    (v_res ->> 'to_date')::date = v_d2 and (select scheduled_at from appointments where id = v_q) = public._visit_start_ts(v_org, v_d2), v_res::text);

  -- unchanged rules
  perform pg_temp.chk('grants unchanged',
    not has_function_privilege('authenticated', 'public._pass_job_internal(uuid,uuid,uuid,text,text,boolean)', 'execute')
    and has_function_privilege('authenticated', 'public.technician_pass_job(uuid,uuid,text,text)', 'execute'));
  perform pg_temp.chk('converted still closed', position('''converted''' in pg_get_functiondef('public._pass_job_internal(uuid,uuid,uuid,text,text,boolean)'::regprocedure)) > 0);

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
