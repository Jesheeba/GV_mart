-- DB tests for 20270228100000_service_override_bill_check (build-docs/features/service-override-bill-check.md; AC numbers match it).
-- Run after the shared helpers and the migration body, in ONE request; ends in RAISE (everything rolls back).
do $t$
declare
  v_org uuid; v_master uuid; v_tp uuid; v_t uuid; v_c uuid; v_addr uuid; v_tk uuid; v_v uuid;
  v_res jsonb; v_err text;
begin
  insert into organizations (name) values ('__TEST_override_bill_check') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  v_master := pg_temp.mkuser('master', v_org);
  v_tp := pg_temp.mkuser('technician', v_org);
  insert into technicians (org_id, profile_id, is_active, daily_capacity_minutes) values (v_org, v_tp, true, 480) returning id into v_t;
  insert into customers (org_id, name) values (v_org, '__TEST_ obc cust') returning id into v_c;
  insert into addresses (org_id, customer_id) values (v_org, v_c) returning id into v_addr;
  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
    values (v_org, v_c, v_addr, 'paid', 'assigned', 'RO', '__TEST_ obc job') returning id into v_tk;
  insert into appointments (org_id, ticket_id, technician_id, scheduled_at, status) values (v_org, v_tk, v_t, now() - interval '1 hour', 'in_progress');
  insert into service_visits (org_id, ticket_id, technician_id, timer_start) values (v_org, v_tk, v_t, now() - interval '40 minutes') returning id into v_v;

  -- AC1: no bill on the ticket yet -> the office override is refused with bill_missing and writes nothing.
  v_err := null;
  begin
    perform pg_temp.as_user(v_master);
    perform public.admin_override_visit_completion(v_org, v_v, 'customer phone off');
  exception when others then v_err := sqlerrm;
  end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC1 override refused while the bill has not reached the server (message has bill_missing)',
    v_err like '%bill_missing%', coalesce(v_err, 'no error'));
  perform pg_temp.chk('AC1 refusal writes nothing (visit still open, no bypass row)',
    (select timer_end is null from service_visits where id = v_v)
    and not exists (select 1 from service_visit_otps where visit_id = v_v));

  -- AC2: once the technician's bill lands, the override closes the visit as before.
  perform pg_temp.as_user(v_tp);
  v_res := public.create_service_invoice(v_org, v_v, 300, 0, '[]'::jsonb, 'cash', null, null, true, null, '[]'::jsonb, null, true, null, '[]'::jsonb);
  perform pg_temp.as_pg();
  perform pg_temp.chk('setup bill landed, visit still open',
    (select invoice_id is not null from service_tickets where id = v_tk) and (select timer_end is null from service_visits where id = v_v), v_res::text);
  v_err := null;
  begin
    perform pg_temp.as_user(v_master);
    v_res := public.admin_override_visit_completion(v_org, v_v, 'customer phone off');
  exception when others then v_err := sqlerrm;
  end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC2 override succeeds once the bill is on the ticket',
    v_err is null and (v_res ->> 'bypassed')::boolean, coalesce(v_err, v_res::text));
  perform pg_temp.chk('AC2 visit closed, bypass logged with reason, otp_verified not set',
    (select timer_end is not null and actual_duration_minutes is not null and otp_verified is not true from service_visits where id = v_v)
    and exists (select 1 from service_visit_otps where visit_id = v_v and bypassed_by = v_master and bypassed_reason = 'customer phone off'));

  -- AC3: the existing refusals are unchanged (closed visit, technician caller).
  v_err := null;
  begin
    perform pg_temp.as_user(v_master);
    perform public.admin_override_visit_completion(v_org, v_v, 'again');
  exception when others then v_err := sqlerrm;
  end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC3 second override on a closed visit: already closed', v_err like '%already closed%', coalesce(v_err, 'no error'));
  v_err := null;
  begin
    perform pg_temp.as_user(v_tp);
    perform public.admin_override_visit_completion(v_org, v_v, 'tech tries');
  exception when others then v_err := sqlerrm;
  end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC3 technician still cannot use the override', v_err like '%only master or operation_admin%', coalesce(v_err, 'no error'));

  -- AC4: grants unchanged.
  perform pg_temp.chk('AC4 grants: authenticated + service_role execute, anon does not',
    has_function_privilege('authenticated', 'public.admin_override_visit_completion(uuid,uuid,text)', 'execute')
    and has_function_privilege('service_role', 'public.admin_override_visit_completion(uuid,uuid,text)', 'execute')
    and not has_function_privilege('anon', 'public.admin_override_visit_completion(uuid,uuid,text)', 'execute'));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
