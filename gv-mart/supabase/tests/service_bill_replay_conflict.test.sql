-- DB tests for 20270225100000_service_bill_replay_conflict (build-docs/features/service-bill-replay-conflict.md; AC numbers match it).
-- Run after the shared helpers and the migration body, in ONE request; ends in RAISE (everything rolls back).
do $t$
declare
  v_org uuid; v_p uuid; v_p2 uuid; v_t uuid; v_t2 uuid; v_c uuid; v_addr uuid;
  v_tk uuid; v_v uuid; v_tk2 uuid; v_v2 uuid; v_sp_a uuid; v_sp_b uuid;
  v_res jsonb; v_err text; v_inv uuid; v_n int; v_lines int;
  v_real_spares jsonb; v_real_custom jsonb;
  SIG constant text := 'uuid,uuid,numeric,numeric,jsonb,payment_method,text,text,boolean,numeric,jsonb,boolean,boolean,date,jsonb';
begin
  insert into organizations (name) values ('__TEST_bill_replay_conflict') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  v_p := pg_temp.mkuser('technician', v_org);
  v_p2 := pg_temp.mkuser('technician', v_org);
  insert into technicians (org_id, profile_id, is_active, daily_capacity_minutes) values (v_org, v_p, true, 480) returning id into v_t;
  insert into technicians (org_id, profile_id, is_active, daily_capacity_minutes) values (v_org, v_p2, true, 480) returning id into v_t2;
  insert into customers (org_id, name) values (v_org, '__TEST_ brc cust') returning id into v_c;
  insert into addresses (org_id, customer_id) values (v_org, v_c) returning id into v_addr;
  insert into spares (org_id, name, price, cost_price) values (v_org, '__TEST_ brc spun', 150, 90) returning id into v_sp_a;
  insert into spares (org_id, name, price, cost_price) values (v_org, '__TEST_ brc elbow', 20, 10) returning id into v_sp_b;
  v_real_spares := jsonb_build_array(jsonb_build_object('spare_id', v_sp_a, 'qty', 1), jsonb_build_object('spare_id', v_sp_b, 'qty', 2));
  v_real_custom := jsonb_build_array(jsonb_build_object('name', '__TEST_ brc tap', 'qty', 1, 'price', 75));

  -- Job 1: the technician's real bill lands; a replay of the SAME bill is a plain replay.
  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
    values (v_org, v_c, v_addr, 'paid', 'assigned', 'RO', '__TEST_ brc job1') returning id into v_tk;
  insert into appointments (org_id, ticket_id, technician_id, scheduled_at, status) values (v_org, v_tk, v_t, now() - interval '1 hour', 'in_progress');
  insert into service_visits (org_id, ticket_id, technician_id, timer_start) values (v_org, v_tk, v_t, now() - interval '40 minutes') returning id into v_v;
  perform pg_temp.as_user(v_p);
  v_res := public.create_service_invoice(v_org, v_v, 450, 0, v_real_spares, 'cash', null, null, true, null, '[]'::jsonb, null, true, null, v_real_custom);
  perform pg_temp.as_pg();
  v_inv := (v_res ->> 'invoice_id')::uuid;
  select count(*) into v_lines from invoice_items where invoice_id = v_inv;
  perform pg_temp.chk('setup real bill 450 + 150 + 2x20 + 75 = 715', (select total = 715 from invoices where id = v_inv), v_res::text);

  perform pg_temp.as_user(v_p);
  v_res := public.create_service_invoice(v_org, v_v, 450, 0,
    jsonb_build_array(jsonb_build_object('spare_id', v_sp_b, 'qty', 2), jsonb_build_object('spare_id', v_sp_a, 'qty', 1)),
    'cash', null, null, true, null, '[]'::jsonb, null, true, null, v_real_custom);
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC1 same bill replayed (lines in another order): already_completed, no conflict, same invoice',
    (v_res ->> 'already_completed')::boolean and not (v_res ->> 'conflict')::boolean and (v_res ->> 'invoice_id')::uuid = v_inv, v_res::text);
  perform pg_temp.chk('AC1 nothing new written and no conflict alert',
    (select count(*) from invoice_items where invoice_id = v_inv) = v_lines
    and not exists (select 1 from notifications where org_id = v_org and type = 'service_bill_replay_conflict'));

  -- Job 2: a Rs 0 bill is on record (like the hand-made one on 19 Dec); the phone then replays the real bill.
  insert into service_tickets (org_id, customer_id, address_id, type, status, unlisted_product_name, name_of_complaint)
    values (v_org, v_c, v_addr, 'paid', 'assigned', 'RO', '__TEST_ brc job2') returning id into v_tk2;
  insert into appointments (org_id, ticket_id, technician_id, scheduled_at, status) values (v_org, v_tk2, v_t, now() - interval '1 hour', 'in_progress');
  insert into service_visits (org_id, ticket_id, technician_id, timer_start) values (v_org, v_tk2, v_t, now() - interval '40 minutes') returning id into v_v2;
  perform pg_temp.as_user(v_p);
  v_res := public.create_service_invoice(v_org, v_v2, 0, 0, '[]'::jsonb, 'cash', null, null, false, null, '[]'::jsonb, null, true, null, '[]'::jsonb);
  perform pg_temp.as_pg();
  v_inv := (v_res ->> 'invoice_id')::uuid;
  perform pg_temp.chk('setup Rs 0 bill on record', (select total = 0 from invoices where id = v_inv), v_res::text);

  perform pg_temp.as_user(v_p);
  v_res := public.create_service_invoice(v_org, v_v2, 450, 0, v_real_spares, 'cash', null, null, true, 715, '[]'::jsonb, null, true, null, v_real_custom);
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC2 different bill replayed: no error, already_completed + conflict, same invoice back',
    (v_res ->> 'already_completed')::boolean and (v_res ->> 'conflict')::boolean and (v_res ->> 'invoice_id')::uuid = v_inv, v_res::text);
  perform pg_temp.chk('AC2 bill on record untouched (still Rs 0, no lines, no spares-used)',
    (select total = 0 from invoices where id = v_inv) and not exists (select 1 from invoice_items where invoice_id = v_inv)
    and not exists (select 1 from service_spares_used where visit_id = v_v2));
  select count(*) into v_n from notifications where org_id = v_org and type = 'service_bill_replay_conflict' and ref_id = v_tk2;
  perform pg_temp.chk('AC3 one alert each for operation_admin and master',
    v_n = 2 and exists (select 1 from notifications where org_id = v_org and type = 'service_bill_replay_conflict' and role = 'operation_admin')
    and exists (select 1 from notifications where org_id = v_org and type = 'service_bill_replay_conflict' and role = 'master'),
    v_n::text);
  perform pg_temp.chk('AC3 alert carries the technician''s figures',
    exists (select 1 from notifications where org_id = v_org and type = 'service_bill_replay_conflict' and role = 'master'
      and body like '%for __TEST_ brc cust%' and body like '%already closed with a different bill%Rs 0.00%'
      and body like '%service Rs 450.00%' and body like '%__TEST_ brc spun x 1%' and body like '%__TEST_ brc elbow x 2%'
      and body like '%not in inventory: __TEST_ brc tap x 1 at Rs 75.00%' and body like '%payment cash, paid Rs 715.00%'),
    (select body from notifications where org_id = v_org and type = 'service_bill_replay_conflict' and role = 'master' limit 1));

  -- AC4: the same different bill replayed again adds no second pair of alerts.
  perform pg_temp.as_user(v_p);
  v_res := public.create_service_invoice(v_org, v_v2, 450, 0, v_real_spares, 'cash', null, null, true, 715, '[]'::jsonb, null, true, null, v_real_custom);
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC4 repeat replay: no duplicate alerts',
    (select count(*) from notifications where org_id = v_org and type = 'service_bill_replay_conflict' and ref_id = v_tk2) = 2);

  -- AC5: only a spare quantity differs (job 1: elbow 3 instead of 2) -> conflict.
  perform pg_temp.as_user(v_p);
  v_res := public.create_service_invoice(v_org, v_v, 450, 0,
    jsonb_build_array(jsonb_build_object('spare_id', v_sp_a, 'qty', 1), jsonb_build_object('spare_id', v_sp_b, 'qty', 3)),
    'cash', null, null, true, null, '[]'::jsonb, null, true, null, v_real_custom);
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC5 spare qty differs -> conflict + alert', (v_res ->> 'conflict')::boolean
    and exists (select 1 from notifications where org_id = v_org and type = 'service_bill_replay_conflict' and ref_id = v_tk), v_res::text);

  -- AC6: another technician replaying onto a completed ticket is still refused.
  perform pg_temp.as_user(v_p2);
  begin
    perform public.create_service_invoice(v_org, v_v2, 450, 0, v_real_spares, 'cash', null, null, true, null, '[]'::jsonb, null, true, null, '[]'::jsonb);
    v_err := 'no error';
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC6 other technician still refused', v_err like '%does not belong to the calling technician%' or v_err like '%already completed%', v_err);

  -- AC7: one function, grants unchanged.
  perform pg_temp.chk('AC7 exactly one create_service_invoice', (select count(*) from pg_proc where proname = 'create_service_invoice') = 1);
  perform pg_temp.chk('AC7 grants: authenticated + service_role yes, anon no',
    has_function_privilege('authenticated', 'public.create_service_invoice(' || SIG || ')', 'execute')
    and has_function_privilege('service_role', 'public.create_service_invoice(' || SIG || ')', 'execute')
    and not has_function_privilege('anon', 'public.create_service_invoice(' || SIG || ')', 'execute'));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
