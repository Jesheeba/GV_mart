-- DB tests for 20270216100000_report_service_dashboard (build-docs/features/service-management-dashboard.md, phase 1).
-- Run after the shared rehearsal helpers (pg_temp.chk / mkuser / as_user / as_pg), the 20270215100000 body (not needed,
-- but harmless) and this migration body, in ONE request; ends in RAISE (everything rolls back).
-- Fixtures are seeded with session_replication_role = replica (no triggers / FK checks).
do $t$
declare
  v_org uuid; v_master uuid; v_ops uuid; v_tp uuid; v_t uuid; v_c uuid; v_c_test uuid; v_staff uuid;
  t1 uuid; t2 uuid; t3 uuid; t4 uuid; t5 uuid; t6 uuid; t7 uuid; t8 uuid;
  v1 uuid; v2b uuid; v_inv1 uuid; v_inv2 uuid;
  d date := date '2026-01-15';
  d0 timestamptz := (date '2026-01-15')::timestamp at time zone 'Asia/Kolkata';
  r jsonb; o jsonb; m jsonb; g jsonb; v_err text;
  x record;
begin
  execute 'set local session_replication_role = replica';
  insert into organizations (name) values ('__TEST_service_dashboard') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  v_master := pg_temp.mkuser('master', v_org);
  v_ops := pg_temp.mkuser('operation_admin', v_org);
  v_tp := pg_temp.mkuser('technician', v_org);
  v_staff := pg_temp.mkuser('operation_admin', v_org);
  insert into technicians (org_id, profile_id, is_active) values (v_org, v_tp, true) returning id into v_t;
  insert into customers (org_id, name) values (v_org, '__TEST_ sd cust') returning id into v_c;
  insert into customers (org_id, name, is_test) values (v_org, '__TEST_ sd test cust', true) returning id into v_c_test;

  -- T1 paid: call 09:00, appointment 10:00 (window end 11:00), arrived 10:00, done 11:00 same day, one visit -> FTF; 5 stars
  insert into service_tickets (org_id, customer_id, type, status, created_at) values (v_org, v_c, 'paid', 'completed', d0 + interval '9 hours') returning id into t1;
  insert into appointments (org_id, ticket_id, scheduled_at, status) values (v_org, t1, d0 + interval '10 hours', 'completed');
  insert into service_visits (org_id, ticket_id, technician_id, timer_start, timer_end) values (v_org, t1, v_t, d0 + interval '10 hours', d0 + interval '11 hours') returning id into v1;
  insert into ratings (org_id, visit_id, stars) values (v_org, v1, 5);
  -- T2 warranty: call 09:00, appointment window ends 09:15, arrived 09:30 (late); second visit next day -> 2nd day, not FTF; 3 stars
  insert into service_tickets (org_id, customer_id, type, status, created_at) values (v_org, v_c, 'warranty', 'completed', d0 + interval '9 hours') returning id into t2;
  insert into appointments (org_id, ticket_id, scheduled_at, available_from, available_to, status) values (v_org, t2, d0 + interval '9 hours', '09:00', '09:15', 'completed');
  insert into service_visits (org_id, ticket_id, technician_id, timer_start, timer_end) values (v_org, t2, v_t, d0 + interval '9 hours 30 minutes', d0 + interval '10 hours');
  insert into service_visits (org_id, ticket_id, technician_id, timer_start, timer_end) values (v_org, t2, v_t, d0 + interval '38 hours', d0 + interval '39 hours') returning id into v2b;
  insert into ratings (org_id, visit_id, stars) values (v_org, v2b, 3);
  -- T3 amc (no contract), assigned, no visit -> pending, > 7 days old today
  insert into service_tickets (org_id, customer_id, type, status, created_at) values (v_org, v_c, 'amc', 'assigned', d0 + interval '8 hours') returning id into t3;
  -- T4 rework of T2, open -> 'rework' group, pending
  insert into service_tickets (org_id, customer_id, type, status, created_at, rework_of_ticket_id) values (v_org, v_c, 'rework', 'open', d0 + interval '13 hours', t2) returning id into t4;
  -- T5 paid cancelled
  insert into service_tickets (org_id, customer_id, type, status, created_at) values (v_org, v_c, 'paid', 'cancelled', d0 + interval '10 hours') returning id into t5;
  -- T6 paid: call 09:00, single visit 3 days later (no appointment), timer span 2h but actual_duration 45 min -> 4-5 day bucket
  insert into service_tickets (org_id, customer_id, type, status, created_at) values (v_org, v_c, 'paid', 'completed', d0 + interval '9 hours') returning id into t6;
  insert into service_visits (org_id, ticket_id, technician_id, timer_start, timer_end, actual_duration_minutes)
    values (v_org, t6, v_t, d0 + interval '3 days 10 hours', d0 + interval '3 days 12 hours', 45);
  -- left out: delivery, test customer
  insert into service_tickets (org_id, customer_id, type, status, created_at) values (v_org, v_c, 'delivery', 'open', d0 + interval '10 hours') returning id into t7;
  insert into service_tickets (org_id, customer_id, type, status, created_at) values (v_org, v_c_test, 'paid', 'open', d0 + interval '10 hours') returning id into t8;

  -- bills: inv1 (T1) 1180 incl 180 GST, discount 100, 2 spares cost 200 each, gift cost 50, paid 1000 -> outstanding 180
  insert into invoices (org_id, customer_id, type, subtotal, discount, gst, total, amount_paid, created_at)
    values (v_org, v_c, 'spare', 1100, 100, 180, 1180, 1000, d0 + interval '11 hours') returning id into v_inv1;
  insert into invoice_items (org_id, invoice_id, item_type, item_id, qty, price, discount, cost) values (v_org, v_inv1, 'spare', gen_random_uuid(), 2, 300, 0, 200);
  insert into gift_logs (org_id, invoice_id, gift_id, cost) values (v_org, v_inv1, gen_random_uuid(), 50);
  -- inv2 (T2 warranty) ₹0 bill, 1 spare cost 150
  insert into invoices (org_id, customer_id, type, subtotal, discount, gst, total, amount_paid, created_at)
    values (v_org, v_c, 'spare', 0, 0, 0, 0, 0, d0 + interval '39 hours') returning id into v_inv2;
  insert into invoice_items (org_id, invoice_id, item_type, item_id, qty, price, discount, cost) values (v_org, v_inv2, 'spare', gen_random_uuid(), 1, 0, 0, 150);
  update service_tickets set invoice_id = v_inv1 where id = t1;
  update service_tickets set invoice_id = v_inv2 where id = t2;
  -- a sales bill (not service) -> only in company revenue
  insert into invoices (org_id, customer_id, type, subtotal, discount, gst, total, amount_paid, created_at)
    values (v_org, v_c, 'product', 2000, 0, 0, 2000, 2000, d0 + interval '12 hours');
  -- expenses: technician salary 3000, petrol 200, parking 50 count; voided petrol and a non-technician salary do not
  insert into expenses (org_id, category, amount, date, staff_id) values (v_org, 'salary', 3000, d, v_tp);
  insert into expenses (org_id, category, amount, date) values (v_org, 'petrol', 200, d), (v_org, 'parking', 50, d);
  insert into expenses (org_id, category, amount, date, voided_at) values (v_org, 'petrol', 999, d, now());
  insert into expenses (org_id, category, amount, date, staff_id) values (v_org, 'salary', 777, d, v_staff);
  execute 'set local session_replication_role = origin';

  -- ---------------------------------------------------------------- master, period = d .. d+5
  perform pg_temp.as_user(v_master);
  r := public.report_service_dashboard(d, d + 5);
  o := public.report_service_overview(d, d + 5);
  m := public.report_service_monthly_revenue(d, 2);
  perform pg_temp.as_pg();

  perform pg_temp.chk('5 groups in order paid, warranty, amc, rework, other',
    jsonb_array_length(r -> 'groups') = 5 and r -> 'groups' -> 0 ->> 'grp' = 'paid' and r -> 'groups' -> 1 ->> 'grp' = 'warranty'
    and r -> 'groups' -> 2 ->> 'grp' = 'amc' and r -> 'groups' -> 3 ->> 'grp' = 'rework' and r -> 'groups' -> 4 ->> 'grp' = 'other', (r -> 'groups')::text);

  select * into x from jsonb_to_record(r -> 'groups' -> 0) as (calls int, completed int, cancelled int, pending int, ftf_count int, ftf_base int,
    resolved int, age_d0 int, age_d3_4 int, responded int, response_hours_sum numeric, work_minutes numeric, work_calls int,
    on_time int, on_time_base int, rated_calls int, rating_n int, rating_stars numeric);
  perform pg_temp.chk('paid calls: 3 calls, 2 completed, 1 cancelled, FTF 2/2, same day 1, 4-5 days 1',
    x.calls = 3 and x.completed = 2 and x.cancelled = 1 and x.pending = 0 and x.ftf_count = 2 and x.ftf_base = 2
    and x.resolved = 2 and x.age_d0 = 1 and x.age_d3_4 = 1, row_to_json(x)::text);
  perform pg_temp.chk('paid speed: response 1h + 73h, work 60 + 45 (actual_duration wins) min, on time 1/1, rating 5 on 1 call',
    x.responded = 2 and x.response_hours_sum = 74 and x.work_minutes = 105 and x.work_calls = 2
    and x.on_time = 1 and x.on_time_base = 1 and x.rated_calls = 1 and x.rating_n = 1 and x.rating_stars = 5, row_to_json(x)::text);

  select * into x from jsonb_to_record(r -> 'groups' -> 0) as (bills int, revenue numeric, net_revenue numeric, spare_cost numeric,
    discount numeric, gift_cost numeric, outstanding numeric, missing_cost_lines int);
  perform pg_temp.chk('paid money: 1 bill 1180 (net 1000), spares 400, discount 100, gift 50, outstanding 180',
    x.bills = 1 and x.revenue = 1180 and x.net_revenue = 1000 and x.spare_cost = 400 and x.discount = 100
    and x.gift_cost = 50 and x.outstanding = 180 and x.missing_cost_lines = 0, row_to_json(x)::text);

  select * into x from jsonb_to_record(r -> 'groups' -> 1) as (calls int, completed int, ftf_count int, ftf_base int, age_d1 int,
    on_time int, on_time_base int, response_hours_sum numeric, work_minutes numeric, rated_calls int, rating_stars numeric,
    bills int, revenue numeric, spare_cost numeric);
  perform pg_temp.chk('warranty: 1 completed on the 2nd day, not FTF, late (window 09:15, arrived 09:30), 0.5h response, 90 min, 3 stars; ₹0 bill carries spare cost 150',
    x.calls = 1 and x.completed = 1 and x.ftf_count = 0 and x.ftf_base = 1 and x.age_d1 = 1 and x.on_time = 0 and x.on_time_base = 1
    and x.response_hours_sum = 0.5 and x.work_minutes = 90 and x.rated_calls = 1 and x.rating_stars = 3
    and x.bills = 1 and x.revenue = 0 and x.spare_cost = 150, row_to_json(x)::text);

  g := r -> 'groups' -> 2;
  perform pg_temp.chk('amc: 1 pending call, more than 7 days old today, nothing billed',
    (g ->> 'calls')::int = 1 and (g ->> 'pending')::int = 1 and (g ->> 'pend_d7p')::int = 1 and (g ->> 'bills')::int = 0
    and (g ->> 'responded')::int = 0, g::text);
  g := r -> 'groups' -> 3;
  perform pg_temp.chk('rework: the rework call, pending, > 7 days; other: empty',
    (r -> 'groups' -> 4 ->> 'calls')::int = 0 and (g ->> 'calls')::int = 1 and (g ->> 'rework')::int = 1 and (g ->> 'pending')::int = 1 and (g ->> 'pend_d7p')::int = 1, g::text);

  perform pg_temp.chk('company revenue = every bill (1180 + 0 + sales 2000); costs: salary 3000 (non-technician + voided left out), travel 250',
    (r ->> 'company_revenue')::numeric = 3180 and (r ->> 'technician_salary')::numeric = 3000 and (r ->> 'travel_cost')::numeric = 250
    and (r ->> 'can_see_costs')::boolean, r::text);

  -- reconciliation with the headline report
  select sum((e ->> 'calls')::int) as calls, sum((e ->> 'completed')::int) as completed, sum((e ->> 'pending')::int) as pending,
         sum((e ->> 'cancelled')::int) as cancelled, sum((e ->> 'rework')::int) as rework,
         sum((e ->> 'ftf_count')::int) as ftf_count, sum((e ->> 'ftf_base')::int) as ftf_base,
         sum((e ->> 'resolved')::int) as resolved, sum((e ->> 'resolution_hours_sum')::numeric) as hrs,
         sum((e ->> 'bills')::int) as bills, sum((e ->> 'revenue')::numeric) as revenue, sum((e ->> 'net_revenue')::numeric) as net_revenue,
         sum((e ->> 'spare_cost')::numeric) as spare_cost, sum((e ->> 'discount')::numeric) as discount
    into x from jsonb_array_elements(r -> 'groups') e;
  perform pg_temp.chk('AC calls reconcile with report_service_overview',
    x.calls = (o -> 'calls' ->> 'total')::int and x.calls = 6 and x.completed = (o -> 'calls' ->> 'completed')::int
    and x.pending = (o -> 'calls' ->> 'pending')::int and x.cancelled = (o -> 'calls' ->> 'cancelled')::int
    and x.rework = (o -> 'calls' ->> 'rework')::int and x.ftf_count = (o -> 'calls' ->> 'ftf_count')::int
    and x.ftf_base = (o -> 'calls' ->> 'ftf_base')::int and round(x.hrs / x.resolved, 1) = (o -> 'calls' ->> 'avg_resolution_hours')::numeric,
    row_to_json(x)::text || ' vs ' || (o -> 'calls')::text);
  perform pg_temp.chk('AC money + costs reconcile with report_service_overview',
    x.revenue = (o -> 'money' ->> 'revenue')::numeric and x.net_revenue = (o -> 'money' ->> 'net_revenue')::numeric
    and x.bills = (o -> 'money' ->> 'bills')::int and x.spare_cost = (o -> 'money' ->> 'spare_cost')::numeric and x.spare_cost = 550
    and x.discount = (o -> 'money' ->> 'discount')::numeric
    and (r ->> 'technician_salary')::numeric + (r ->> 'travel_cost')::numeric = (o ->> 'operating_costs')::numeric,
    row_to_json(x)::text || ' vs ' || (o -> 'money')::text || ' opex ' || (o ->> 'operating_costs'));

  perform pg_temp.chk('monthly: 2 months, Jan 2026 to the 15th = 1180 over 1 bill (the warranty bill is dated the 16th), Dec 2025 = 0',
    jsonb_array_length(m) = 2 and m -> 1 ->> 'month' = '2026-01' and (m -> 1 ->> 'this_year')::numeric = 1180
    and (m -> 1 ->> 'this_year_bills')::int = 1 and (m -> 1 ->> 'to_date')::boolean and m -> 0 ->> 'month' = '2025-12'
    and (m -> 0 ->> 'this_year')::numeric = 0, m::text);

  -- ---------------------------------------------------------------- non-master staff: no expense-based costs
  perform pg_temp.as_user(v_ops);
  r := public.report_service_dashboard(d, d + 5);
  perform pg_temp.as_pg();
  perform pg_temp.chk('operation_admin: same groups, spare cost visible, salary/travel null, can_see_costs false',
    jsonb_array_length(r -> 'groups') = 5 and (r -> 'groups' -> 0 ->> 'spare_cost')::numeric = 400
    and r -> 'technician_salary' = 'null'::jsonb and r -> 'travel_cost' = 'null'::jsonb and not (r ->> 'can_see_costs')::boolean, r::text);

  perform pg_temp.as_user(v_tp);
  begin r := public.report_service_dashboard(d, d); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('technician refused (dashboard)', v_err like 'not permitted%', v_err);
  perform pg_temp.as_user(v_tp);
  begin m := public.report_service_monthly_revenue(d, 2); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('technician refused (monthly)', v_err like 'not permitted%', v_err);

  -- ---------------------------------------------------------------- empty period
  perform pg_temp.as_user(v_master);
  r := public.report_service_dashboard(date '2020-01-01', date '2020-01-31');
  perform pg_temp.as_pg();
  perform pg_temp.chk('empty period: 5 zero groups, company revenue 0, costs 0',
    jsonb_array_length(r -> 'groups') = 5
    and (select bool_and(coalesce((e ->> 'calls')::int, 0) = 0 and (e ->> 'revenue')::numeric = 0) from jsonb_array_elements(r -> 'groups') e)
    and (r ->> 'company_revenue')::numeric = 0 and (r ->> 'technician_salary')::numeric = 0, r::text);

  -- ---------------------------------------------------------------- bad input
  perform pg_temp.as_user(v_master);
  begin r := public.report_service_dashboard(null, d); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('null date refused', v_err like '%required%', v_err);
  begin r := public.report_service_dashboard(d, d - 1); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('reversed range refused', v_err like '%before%', v_err);
  begin m := public.report_service_monthly_revenue(d, 25); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('monthly: 25 months refused', v_err like '%1–24%', v_err);
  perform pg_temp.as_pg();

  perform pg_temp.chk('grants: authenticated yes, anon no (both functions)',
    has_function_privilege('authenticated', 'public.report_service_dashboard(date,date)', 'execute')
    and not has_function_privilege('anon', 'public.report_service_dashboard(date,date)', 'execute')
    and has_function_privilege('authenticated', 'public.report_service_monthly_revenue(date,integer)', 'execute')
    and not has_function_privilege('anon', 'public.report_service_monthly_revenue(date,integer)', 'execute'));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
