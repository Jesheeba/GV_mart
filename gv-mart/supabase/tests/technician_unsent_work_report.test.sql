-- DB tests for 20270302100000_technician_unsent_work_report (build-docs/features/technician-unsent-work-report.md; AC numbers match it).
-- Run after the shared helpers and the migration body, in ONE request; ends in RAISE (everything rolls back).
do $t$
declare
  v_org uuid; v_org2 uuid; v_master uuid; v_p uuid; v_p2 uuid; v_t uuid; v_t2 uuid; v_c uuid; v_c2 uuid; v_addr uuid; v_addr2 uuid;
  v_tk uuid; v_tk_other uuid; v_v uuid; v_sp uuid; v_res jsonb; v_err text; v_n int; v_body text; v_items jsonb;
begin
  insert into organizations (name) values ('__TEST_unsent_report') returning id into v_org;
  insert into organizations (name) values ('__TEST_unsent_report_other') returning id into v_org2;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  v_master := pg_temp.mkuser('master', v_org);
  v_p := pg_temp.mkuser('technician', v_org);
  v_p2 := pg_temp.mkuser('technician', v_org);
  update profiles set full_name = '__TEST_ Aakash' where id = v_p;
  update profiles set full_name = '__TEST_ Second' where id = v_p2;
  insert into technicians (org_id, profile_id, is_active, daily_capacity_minutes) values (v_org, v_p, true, 480) returning id into v_t;
  insert into technicians (org_id, profile_id, is_active, daily_capacity_minutes) values (v_org, v_p2, true, 480) returning id into v_t2;
  insert into customers (org_id, name) values (v_org, '__TEST_ G PRIYA') returning id into v_c;
  insert into customers (org_id, name) values (v_org2, '__TEST_ OTHER ORG SECRET') returning id into v_c2;
  insert into addresses (org_id, customer_id) values (v_org, v_c) returning id into v_addr;
  insert into addresses (org_id, customer_id) values (v_org2, v_c2) returning id into v_addr2;
  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
    values (v_org, v_c, v_addr, 'paid', 'assigned', 'RO', '__TEST_ unsent') returning id into v_tk;
  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
    values (v_org2, v_c2, v_addr2, 'paid', 'open', 'RO', '__TEST_ other') returning id into v_tk_other;
  insert into service_visits (org_id, ticket_id, technician_id, timer_start) values (v_org, v_tk, v_t, now() - interval '1 hour') returning id into v_v;
  insert into spares (org_id, name, price, cost_price) values (v_org, '__TEST_ spun filter', 150, 90) returning id into v_sp;

  -- AC1: visit start (ticket known only from the phone) + bill (visit on the server) -> one alert each for operation_admin + master.
  v_items := jsonb_build_array(
    jsonb_build_object('kind', 'service_visit.start', 'ticket_id', v_tk, 'visit_id', v_v, 'attempts', 9, 'last_error', 'new row violates row-level security policy'),
    jsonb_build_object('kind', 'service_invoice.create', 'visit_id', v_v, 'attempts', 8, 'last_error', 'TypeError: Load failed',
      'service_charge', 450, 'spares', jsonb_build_array(jsonb_build_object('spare_id', v_sp, 'qty', 2)),
      'custom_spares', jsonb_build_array(jsonb_build_object('name', '__TEST_ tap', 'qty', 1, 'price', 75)),
      'payment_method', 'cash', 'amount_paid', 825));
  perform pg_temp.as_user(v_p);
  v_res := public.report_technician_unsent_work(v_items);
  perform pg_temp.as_pg();
  select count(*) into v_n from notifications where org_id = v_org and type = 'technician_unsent_work';
  perform pg_temp.chk('AC1 report creates one alert each for operation_admin and master, linked to the ticket',
    v_n = 2 and (v_res ->> 'notified')::boolean
    and exists (select 1 from notifications where org_id = v_org and type = 'technician_unsent_work' and role = 'master' and ref_id = v_tk)
    and exists (select 1 from notifications where org_id = v_org and type = 'technician_unsent_work' and role = 'operation_admin'),
    v_n::text || ' ' || v_res::text);
  select body into v_body from notifications where org_id = v_org and type = 'technician_unsent_work' and role = 'master';
  perform pg_temp.chk('AC1 alert names the technician, ticket, customer and carries the bill figures',
    v_body like '__TEST_ Aakash''s phone holds 2 item(s)%' and v_body like '%ticket #%__TEST_ G PRIYA: visit start not sent (9 tries), error: new row violates%'
    and v_body like '%BILL not sent (8 tries)%service Rs 450; spares: __TEST_ spun filter x 2; spares not in inventory: __TEST_ tap x 1 at Rs 75; payment cash, paid Rs 825%',
    v_body);

  -- AC2: the same technician reporting again within 15 minutes adds nothing.
  perform pg_temp.as_user(v_p);
  v_res := public.report_technician_unsent_work(v_items);
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC2 second report within 15 min: no new alert',
    not (v_res ->> 'notified')::boolean and (select count(*) from notifications where org_id = v_org and type = 'technician_unsent_work') = 2, v_res::text);

  -- AC4 + AC7: another technician; a ticket from another org is not resolved; junk values do not error.
  perform pg_temp.as_user(v_p2);
  v_res := public.report_technician_unsent_work(jsonb_build_array(
    jsonb_build_object('kind', 'service_visit.start', 'ticket_id', v_tk_other, 'attempts', 1),
    jsonb_build_object('kind', 'service_invoice.create', 'visit_id', 'not-a-uuid', 'attempts', 'x', 'service_charge', '1e9; drop',
      'spares', jsonb_build_array(jsonb_build_object('spare_id', 'zzz', 'qty', -1)), 'custom_spares', '"bad"', 'amount_paid', 'abc')));
  perform pg_temp.as_pg();
  select body into v_body from notifications where org_id = v_org and type = 'technician_unsent_work' and role = 'master' and title like '%__TEST_ Second';
  perform pg_temp.chk('AC4 another org''s ticket is not looked up (no name leak, no link)',
    v_body is not null and v_body not like '%OTHER ORG SECRET%' and v_body like '%unknown job: visit start not sent (1 tries)%'
    and (select ref_id from notifications where org_id = v_org and type = 'technician_unsent_work' and role = 'master' and title like '%__TEST_ Second') is null,
    coalesce(v_body, 'no alert'));
  perform pg_temp.chk('AC7 junk values are shown as ? and never raise',
    v_body like '%BILL not sent (? tries) — service Rs ?; spares: unknown spare x ?; payment ?%', v_body);
  perform pg_temp.chk('AC4 nothing written to the other org', not exists (select 1 from notifications where org_id = v_org2));

  -- AC3: only technicians may report.
  v_err := null;
  begin
    perform pg_temp.as_user(v_master);
    perform public.report_technician_unsent_work(v_items);
  exception when others then v_err := sqlerrm;
  end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC3 a non-technician caller is refused', v_err like '%only a technician%', coalesce(v_err, 'no error'));

  -- AC5: limits.
  v_err := null;
  begin
    perform pg_temp.as_user(v_p);
    perform public.report_technician_unsent_work((select jsonb_agg(jsonb_build_object('kind', 'x')) from generate_series(1, 51)));
  exception when others then v_err := sqlerrm;
  end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC5 more than 50 items refused', v_err like '%at most 50%', coalesce(v_err, 'no error'));
  perform pg_temp.as_user(v_p);
  v_res := public.report_technician_unsent_work('[]'::jsonb);
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC5 empty list: nothing written', not (v_res ->> 'notified')::boolean, v_res::text);

  -- AC6: grants.
  perform pg_temp.chk('AC6 grants: authenticated + service_role execute, anon does not',
    has_function_privilege('authenticated', 'public.report_technician_unsent_work(jsonb)', 'execute')
    and has_function_privilege('service_role', 'public.report_technician_unsent_work(jsonb)', 'execute')
    and not has_function_privilege('anon', 'public.report_technician_unsent_work(jsonb)', 'execute'));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
