-- DB tests for 20270207100000_report_service_overview (build-docs/features/service-overview.md).
-- Run after the shared rehearsal helpers (pg_temp.chk / mkuser / as_user / as_pg) and the migration body, in ONE request;
-- ends in RAISE (everything rolls back). Fixtures are seeded with session_replication_role = replica (no triggers, no FK
-- checks) so nothing fires automations; the report itself runs with triggers back on.
do $t$
declare
  v_org uuid; v_master uuid; v_ops uuid; v_tp uuid; v_tp_test uuid; v_office uuid; v_t uuid; v_t_test uuid;
  v_c uuid; v_c_test uuid; v_ct uuid;
  t1 uuid; t2 uuid; t3 uuid; t4 uuid; t5 uuid; t6 uuid; t7 uuid; t8 uuid; t9 uuid; t10 uuid; t11 uuid; t12 uuid; t13 uuid; t14 uuid;
  v_inv1 uuid; v_inv2 uuid;
  d date := date '2026-01-15';
  d0 timestamptz := (date '2026-01-15')::timestamp at time zone 'Asia/Kolkata';   -- 00:00 IST on d
  v_future date := (now() at time zone 'Asia/Kolkata')::date + 60;
  r jsonb; c jsonb; m jsonb; v_err text;
begin
  execute 'set local session_replication_role = replica';
  insert into organizations (name) values ('__TEST_service_overview') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  v_master := pg_temp.mkuser('master', v_org);
  v_ops := pg_temp.mkuser('operation_admin', v_org);
  v_office := pg_temp.mkuser('sales_admin', v_org);
  v_tp := pg_temp.mkuser('technician', v_org);
  v_tp_test := pg_temp.mkuser('technician', v_org);
  insert into technicians (org_id, profile_id, is_active) values (v_org, v_tp, true) returning id into v_t;
  insert into technicians (org_id, profile_id, is_active, is_test) values (v_org, v_tp_test, true, true) returning id into v_t_test;
  insert into customers (org_id, name) values (v_org, '__TEST_ so cust') returning id into v_c;
  insert into customers (org_id, name, is_test) values (v_org, '__TEST_ so test cust', true) returning id into v_c_test;
  insert into amc_contracts (org_id, customer_id, product_id, plan_id, start_date, expiry_date)
    values (v_org, v_c, gen_random_uuid(), gen_random_uuid(), d - 100, d + 265) returning id into v_ct;

  -- T1 paid, completed on ONE visit in 2h, billed (inv1) -> first-time fix, within SLA
  insert into service_tickets (org_id, customer_id, type, status, created_at) values (v_org, v_c, 'paid', 'completed', d0 + interval '9 hours') returning id into t1;
  insert into service_visits (org_id, ticket_id, technician_id, timer_start, timer_end) values (v_org, t1, v_t, d0 + interval '10 hours', d0 + interval '11 hours');
  -- T2 warranty, completed on TWO visits, 30h, billed (inv2) -> not FTF, outside SLA
  insert into service_tickets (org_id, customer_id, type, status, created_at) values (v_org, v_c, 'warranty', 'completed', d0 + interval '9 hours') returning id into t2;
  insert into service_visits (org_id, ticket_id, technician_id, timer_start, timer_end) values (v_org, t2, v_t, d0 + interval '9 hours 30 minutes', d0 + interval '10 hours');
  insert into service_visits (org_id, ticket_id, technician_id, timer_start, timer_end) values (v_org, t2, v_t, d0 + interval '38 hours', d0 + interval '39 hours');
  -- T3 amc (no contract), completed 1h but visit needs revisit -> not FTF
  insert into service_tickets (org_id, customer_id, type, status, created_at) values (v_org, v_c, 'amc', 'completed', d0 + interval '8 hours') returning id into t3;
  insert into service_visits (org_id, ticket_id, technician_id, timer_start, timer_end, needs_revisit) values (v_org, t3, v_t, d0 + interval '8 hours 30 minutes', d0 + interval '9 hours', true);
  -- T4 paid, completed 2h, one visit, but a rework (T5) was raised against it -> not FTF
  insert into service_tickets (org_id, customer_id, type, status, created_at) values (v_org, v_c, 'paid', 'completed', d0 + interval '10 hours') returning id into t4;
  insert into service_visits (org_id, ticket_id, technician_id, timer_start, timer_end) values (v_org, t4, v_t, d0 + interval '11 hours', d0 + interval '12 hours');
  -- T5 rework of T4, open, SLA passed -> pending, overdue, rework
  insert into service_tickets (org_id, customer_id, type, status, created_at, sla_due_at, rework_of_ticket_id)
    values (v_org, v_c, 'rework', 'open', d0 + interval '13 hours', d0 + interval '14 hours', t4) returning id into t5;
  -- T6 paid assigned, T7 installation in progress -> pending
  insert into service_tickets (org_id, customer_id, type, status, created_at) values (v_org, v_c, 'paid', 'assigned', d0 + interval '10 hours') returning id into t6;
  insert into service_tickets (org_id, customer_id, type, status, created_at) values (v_org, v_c, 'installation', 'in_progress', d0 + interval '10 hours') returning id into t7;
  -- T8 warranty cancelled, T9 paid converted to a sale
  insert into service_tickets (org_id, customer_id, type, status, created_at) values (v_org, v_c, 'warranty', 'cancelled', d0 + interval '10 hours') returning id into t8;
  insert into service_tickets (org_id, customer_id, type, status, created_at) values (v_org, v_c, 'paid', 'converted', d0 + interval '10 hours') returning id into t9;
  -- left out: T10 delivery, T11 outside the period, T12 test customer
  insert into service_tickets (org_id, customer_id, type, status, created_at) values (v_org, v_c, 'delivery', 'open', d0 + interval '10 hours') returning id into t10;
  insert into service_tickets (org_id, customer_id, type, status, created_at) values (v_org, v_c, 'paid', 'open', d0 - interval '40 days') returning id into t11;
  insert into service_tickets (org_id, customer_id, type, status, created_at) values (v_org, v_c_test, 'paid', 'open', d0 + interval '10 hours') returning id into t12;
  -- T13 AMC contract visit created on d but due in 60 days: a call of that future month, not of d (and not yet due)
  insert into service_tickets (org_id, customer_id, type, status, created_at, contract_id) values (v_org, v_c, 'amc', 'open', d0 + interval '10 hours', v_ct) returning id into t13;
  insert into appointments (org_id, ticket_id, scheduled_at, status) values (v_org, t13, (v_future::timestamp at time zone 'Asia/Kolkata') + interval '10 hours', 'scheduled');
  -- T14 AMC contract visit created 100 days earlier, due on d -> a call of d, pending
  insert into service_tickets (org_id, customer_id, type, status, created_at, contract_id) values (v_org, v_c, 'amc', 'open', d0 - interval '100 days', v_ct) returning id into t14;
  insert into appointments (org_id, ticket_id, scheduled_at, status) values (v_org, t14, d0 + interval '10 hours', 'scheduled');

  -- bills: inv1 (T1) labour 500 + 2 spares @500, 10% off, 18% GST; inv2 (T2) labour 200 + 1 spare @200 with NO cost
  insert into invoices (org_id, customer_id, type, subtotal, discount, gst, total, amount_paid, created_at)
    values (v_org, v_c, 'spare', 1500, 150, 243, 1593, 1593, d0 + interval '11 hours') returning id into v_inv1;
  insert into invoice_items (org_id, invoice_id, item_type, item_id, qty, price, discount, cost) values (v_org, v_inv1, 'spare', gen_random_uuid(), 2, 500, 100, 300);
  insert into invoices (org_id, customer_id, type, subtotal, discount, gst, total, amount_paid, created_at)
    values (v_org, v_c, 'spare', 400, 0, 0, 400, 400, d0 + interval '23 hours') returning id into v_inv2;
  insert into invoice_items (org_id, invoice_id, item_type, item_id, qty, price, discount, cost) values (v_org, v_inv2, 'spare', gen_random_uuid(), 1, 200, 0, null);
  update service_tickets set invoice_id = v_inv1 where id = t1;
  update service_tickets set invoice_id = v_inv2 where id = t2;

  -- expenses on d: counted = tech salary 10000 + petrol 800 + parking 200 = 11000
  insert into expenses (org_id, category, amount, date, staff_id) values (v_org, 'salary', 10000, d, v_tp);
  insert into expenses (org_id, category, amount, date, staff_id) values (v_org, 'salary', 5000, d, v_tp_test);   -- test technician
  insert into expenses (org_id, category, amount, date, staff_id) values (v_org, 'salary', 7000, d, v_office);    -- office staff
  insert into expenses (org_id, category, amount, date) values (v_org, 'petrol', 800, d);
  insert into expenses (org_id, category, amount, date) values (v_org, 'parking', 200, d);
  insert into expenses (org_id, category, amount, date) values (v_org, 'electricity', 4500, d);
  insert into expenses (org_id, category, amount, date, voided_at) values (v_org, 'petrol', 999, d, now());          -- voided
  insert into expenses (org_id, category, amount, date) values (v_org, 'petrol', 111, d - 40);                      -- other month
  execute 'set local session_replication_role = origin';

  -- ---------------------------------------------------------------- master, period = d
  perform pg_temp.as_user(v_master);
  r := public.report_service_overview(d, d);
  perform pg_temp.as_pg();
  c := r -> 'calls'; m := r -> 'money';
  perform pg_temp.chk('total calls 10 (delivery, other month, test customer, future AMC visit left out; old AMC contract visit due on d counted)', (c->>'total')::int = 10, c::text);
  perform pg_temp.chk('completed 4 / cancelled 1 / converted 1 / pending 4 / not yet due 0',
    (c->>'completed')::int = 4 and (c->>'cancelled')::int = 1 and (c->>'converted')::int = 1 and (c->>'pending')::int = 4 and (c->>'not_yet_due')::int = 0);
  perform pg_temp.chk('statuses add up to total',
    (c->>'completed')::int + (c->>'cancelled')::int + (c->>'converted')::int + (c->>'pending')::int + (c->>'not_yet_due')::int = (c->>'total')::int);
  perform pg_temp.chk('pending split: open 2 / assigned 1 / in progress 1', (c->>'open')::int = 2 and (c->>'assigned')::int = 1 and (c->>'in_progress')::int = 1);
  perform pg_temp.chk('overdue 1 (T5 past SLA; no-SLA tickets never overdue)', (c->>'overdue')::int = 1);
  perform pg_temp.chk('rework calls 1', (c->>'rework')::int = 1);
  perform pg_temp.chk('type mix: amc 2 / warranty 2 / paid 4 / other 2',
    (c->>'amc')::int = 2 and (c->>'warranty')::int = 2 and (c->>'paid')::int = 4 and (c->>'other_types')::int = 2);
  perform pg_temp.chk('first-time fix 1 of 4 completed (two visits, revisit and reworked jobs excluded)', (c->>'ftf_count')::int = 1 and (c->>'ftf_base')::int = 4);
  perform pg_temp.chk('avg resolution 8.8h ((2+30+1+2)/4), 3 within 24h SLA',
    (c->>'avg_resolution_hours')::numeric = 8.8 and (c->>'resolved_within_sla')::int = 3 and (c->>'sla_hours')::int = 24, c::text);
  perform pg_temp.chk('revenue 1993 incl GST 243, net 1750, 2 bills',
    (m->>'revenue')::numeric = 1993 and (m->>'gst')::numeric = 243 and (m->>'net_revenue')::numeric = 1750 and (m->>'bills')::int = 2, m::text);
  perform pg_temp.chk('discount 150 of subtotal 1900; labour 700 (1900 - spares 1200)',
    (m->>'discount')::numeric = 150 and (m->>'subtotal')::numeric = 1900 and (m->>'labour')::numeric = 700);
  perform pg_temp.chk('spare cost 600, 1 line missing cost', (m->>'spare_cost')::numeric = 600 and (m->>'missing_cost_count')::int = 1);
  perform pg_temp.chk('operating costs 11000 (tech salary + petrol + parking; not test tech, office salary, electricity, voided, other month)',
    (r->>'operating_costs')::numeric = 11000 and (r->>'can_see_costs')::boolean, r::text);
  -- same figure as the Sales & Service tab (run as master)
  perform pg_temp.as_user(v_master);
  r := public.report_sales_service(d, d);
  perform pg_temp.as_pg();
  perform pg_temp.chk('revenue matches Sales & Service tab service revenue', (r -> 'by_class' -> 'service' ->> 'total')::numeric = 1993, (r -> 'by_class' -> 'service')::text);

  -- ---------------------------------------------------------------- non-master staff: no cost data
  perform pg_temp.as_user(v_ops);
  r := public.report_service_overview(d, d);
  perform pg_temp.as_pg();
  perform pg_temp.chk('operation_admin: calls visible, operating costs hidden',
    (r -> 'calls' ->> 'total')::int = 10 and r -> 'operating_costs' = 'null'::jsonb and not (r->>'can_see_costs')::boolean, r::text);

  -- technician (not staff) is refused
  perform pg_temp.as_user(v_tp);
  begin
    r := public.report_service_overview(d, d);
    v_err := 'no error';
  exception when others then v_err := sqlerrm;
  end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('technician refused', v_err like 'not permitted%', v_err);

  -- ---------------------------------------------------------------- future month: the contract visit sits there, not yet due
  perform pg_temp.as_user(v_master);
  r := public.report_service_overview(v_future, v_future);
  perform pg_temp.as_pg();
  perform pg_temp.chk('future month: 1 call, not yet due, not pending',
    (r -> 'calls' ->> 'total')::int = 1 and (r -> 'calls' ->> 'not_yet_due')::int = 1 and (r -> 'calls' ->> 'pending')::int = 0, (r -> 'calls')::text);

  -- ---------------------------------------------------------------- empty period: zeros, no division errors
  perform pg_temp.as_user(v_master);
  r := public.report_service_overview(date '2020-01-01', date '2020-01-31');
  perform pg_temp.as_pg();
  perform pg_temp.chk('empty period: zeros, null averages, 0 costs',
    (r -> 'calls' ->> 'total')::int = 0 and r -> 'calls' -> 'avg_resolution_hours' = 'null'::jsonb
    and (r -> 'money' ->> 'revenue')::numeric = 0 and (r ->> 'operating_costs')::numeric = 0, r::text);

  -- ---------------------------------------------------------------- bad input
  perform pg_temp.as_user(v_master);
  begin r := public.report_service_overview(null, d); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('null date refused', v_err like '%required%', v_err);
  begin r := public.report_service_overview(d, d - 1); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('reversed range refused', v_err like '%before%', v_err);
  perform pg_temp.as_pg();

  -- ---------------------------------------------------------------- grants
  perform pg_temp.chk('grants: authenticated yes, anon no',
    has_function_privilege('authenticated', 'public.report_service_overview(date,date)', 'execute')
    and not has_function_privilege('anon', 'public.report_service_overview(date,date)', 'execute'));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
