-- DB tests for 20270215100000_report_service_by_product (build-docs/features/service-management-dashboard.md).
-- Run after the shared rehearsal helpers (pg_temp.chk / mkuser / as_user / as_pg) and the migration body, in ONE request;
-- ends in RAISE (everything rolls back). Fixtures are seeded with session_replication_role = replica (no triggers).
do $t$
declare
  v_org uuid; v_master uuid; v_ops uuid; v_tp uuid; v_t uuid; v_c uuid; v_c_test uuid;
  b1 uuid; b2 uuid; m1 uuid; m2 uuid; m3 uuid; c_dom uuid; c_alk uuid; c_old uuid; p1 uuid; p2 uuid; p3 uuid;
  t1 uuid; t2 uuid; t3 uuid; t4 uuid; t5 uuid; t6 uuid; t7 uuid; t8 uuid; t9 uuid;
  v_inv1 uuid; v_inv2 uuid; v_inv3 uuid;
  d date := date '2026-01-15';
  d0 timestamptz := (date '2026-01-15')::timestamp at time zone 'Asia/Kolkata';
  r jsonb; o jsonb; v_rows jsonb; v_err text;
  x record;
begin
  execute 'set local session_replication_role = replica';
  insert into organizations (name) values ('__TEST_service_by_product') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  v_master := pg_temp.mkuser('master', v_org);
  v_ops := pg_temp.mkuser('operation_admin', v_org);
  v_tp := pg_temp.mkuser('technician', v_org);
  insert into technicians (org_id, profile_id, is_active) values (v_org, v_tp, true) returning id into v_t;
  insert into customers (org_id, name) values (v_org, '__TEST_ sbp cust') returning id into v_c;
  insert into customers (org_id, name, is_test) values (v_org, '__TEST_ sbp test cust', true) returning id into v_c_test;
  insert into brands (org_id, name, category) values (v_org, '__TEST_ Kent', 'ro') returning id into b1;
  insert into brands (org_id, name, category) values (v_org, '__TEST_ Aqua', 'ro') returning id into b2;
  insert into models (org_id, brand_id, name) values (v_org, b1, '__TEST_ M1') returning id into m1;
  insert into models (org_id, brand_id, name) values (v_org, b1, '__TEST_ M2') returning id into m2;
  insert into models (org_id, brand_id, name) values (v_org, b2, '__TEST_ M3') returning id into m3;
  insert into product_categories (org_id, name) values (v_org, '__T Domestic RO') returning id into c_dom;
  insert into product_categories (org_id, name) values (v_org, '__T Alkaline RO') returning id into c_alk;
  insert into product_categories (org_id, name, is_active) values (v_org, '__T Old', false) returning id into c_old;
  insert into products (org_id, name, category, brand_id, model_id, price, product_category_id) values (v_org, '__T P1', 'ro', b1, m1, 10000, c_dom) returning id into p1;
  insert into products (org_id, name, category, brand_id, model_id, price, product_category_id) values (v_org, '__T P2', 'ro', b1, m2, 5000, c_dom) returning id into p2;
  insert into products (org_id, name, category, brand_id, model_id, price) values (v_org, '__T P3', 'ro', b2, m3, 8000) returning id into p3;

  -- T1 paid, P1 (Domestic / Kent / M1), completed on ONE visit 2h after the call -> FTF, within SLA; billed inv1
  insert into service_tickets (org_id, customer_id, product_id, type, status, created_at) values (v_org, v_c, p1, 'paid', 'completed', d0 + interval '9 hours') returning id into t1;
  insert into service_visits (org_id, ticket_id, technician_id, timer_start, timer_end) values (v_org, t1, v_t, d0 + interval '10 hours', d0 + interval '11 hours');
  -- T2 warranty, P2 (Domestic / Kent / M2), TWO visits, done 30h after the call -> not FTF, outside SLA; billed inv2
  insert into service_tickets (org_id, customer_id, product_id, type, status, created_at) values (v_org, v_c, p2, 'warranty', 'completed', d0 + interval '9 hours') returning id into t2;
  insert into service_visits (org_id, ticket_id, technician_id, timer_start, timer_end) values (v_org, t2, v_t, d0 + interval '9 hours 30 minutes', d0 + interval '10 hours');
  insert into service_visits (org_id, ticket_id, technician_id, timer_start, timer_end) values (v_org, t2, v_t, d0 + interval '38 hours', d0 + interval '39 hours');
  -- T3 amc, P1 but the ticket records Aqua / M3 -> Domestic / Aqua / M3; assigned (pending); a visit started; shares inv3 with T6
  insert into service_tickets (org_id, customer_id, product_id, brand_id, model_id, type, status, created_at)
    values (v_org, v_c, p1, b2, m3, 'amc', 'assigned', d0 + interval '8 hours') returning id into t3;
  insert into service_visits (org_id, ticket_id, technician_id, timer_start) values (v_org, t3, v_t, d0 + interval '12 hours');
  -- T4 paid, cancelled, typed product name only -> unlisted
  insert into service_tickets (org_id, customer_id, unlisted_product_name, type, status, created_at) values (v_org, v_c, 'Old Zero B unit', 'paid', 'cancelled', d0 + interval '10 hours') returning id into t4;
  -- T5 rework, open, no product at all -> not recorded
  insert into service_tickets (org_id, customer_id, type, status, created_at, rework_of_ticket_id) values (v_org, v_c, 'rework', 'open', d0 + interval '13 hours', t2) returning id into t5;
  -- T6 installation, P3 (no category), in progress, also linked to inv3 (later than T3)
  insert into service_tickets (org_id, customer_id, product_id, type, status, created_at) values (v_org, v_c, p3, 'installation', 'in_progress', d0 + interval '10 hours') returning id into t6;
  insert into service_visits (org_id, ticket_id, technician_id, timer_start) values (v_org, t6, v_t, d0 + interval '14 hours');
  -- left out: T7 delivery, T8 test customer, T9 other month
  insert into service_tickets (org_id, customer_id, product_id, type, status, created_at) values (v_org, v_c, p1, 'delivery', 'open', d0 + interval '10 hours') returning id into t7;
  insert into service_tickets (org_id, customer_id, product_id, type, status, created_at) values (v_org, v_c_test, p1, 'paid', 'open', d0 + interval '10 hours') returning id into t8;
  insert into service_tickets (org_id, customer_id, product_id, type, status, created_at) values (v_org, v_c, p1, 'paid', 'open', d0 - interval '40 days') returning id into t9;

  -- bills: inv1 (T1) 1180 incl 180 GST, 2 spares cost 200 each; inv2 (T2) 500, 1 spare with NO cost; inv3 (T3 + T6) 300, no lines
  insert into invoices (org_id, customer_id, type, subtotal, discount, gst, total, amount_paid, created_at)
    values (v_org, v_c, 'spare', 1000, 0, 180, 1180, 1180, d0 + interval '11 hours') returning id into v_inv1;
  insert into invoice_items (org_id, invoice_id, item_type, item_id, qty, price, discount, cost) values (v_org, v_inv1, 'spare', gen_random_uuid(), 2, 300, 0, 200);
  insert into invoices (org_id, customer_id, type, subtotal, discount, gst, total, amount_paid, created_at)
    values (v_org, v_c, 'spare', 500, 0, 0, 500, 500, d0 + interval '23 hours') returning id into v_inv2;
  insert into invoice_items (org_id, invoice_id, item_type, item_id, qty, price, discount, cost) values (v_org, v_inv2, 'spare', gen_random_uuid(), 1, 200, 0, null);
  insert into invoices (org_id, customer_id, type, subtotal, discount, gst, total, amount_paid, created_at)
    values (v_org, v_c, 'spare', 300, 0, 0, 300, 300, d0 + interval '15 hours') returning id into v_inv3;
  update service_tickets set invoice_id = v_inv1 where id = t1;
  update service_tickets set invoice_id = v_inv2 where id = t2;
  update service_tickets set invoice_id = v_inv3 where id in (t3, t6);
  execute 'set local session_replication_role = origin';

  -- ---------------------------------------------------------------- master, period = d
  perform pg_temp.as_user(v_master);
  r := public.report_service_by_product(d, d);
  o := public.report_service_overview(d, d);
  perform pg_temp.as_pg();
  v_rows := r -> 'rows';

  perform pg_temp.chk('categories: all 3 of the org (active + inactive), by name, with active flag',
    jsonb_array_length(r -> 'categories') = 3 and r -> 'categories' -> 0 ->> 'name' = '__T Alkaline RO'
    and (select count(*) from jsonb_array_elements(r -> 'categories') e where (e ->> 'active')::boolean) = 2, (r -> 'categories')::text);
  perform pg_temp.chk('6 rows (dom/Kent/M1, dom/Kent/M2, dom/Aqua/M3, uncategorised, unlisted, none)', jsonb_array_length(v_rows) = 6, v_rows::text);

  select * into x from jsonb_to_record((select e from jsonb_array_elements(v_rows) e where e ->> 'model_id' = m1::text))
    as (kind text, category_id uuid, brand text, calls int, completed int, paid int, ftf_count int, ftf_base int, resolved int,
        resolution_hours_sum numeric, within_sla int, bills int, revenue numeric, net_revenue numeric, spare_cost numeric, missing_cost_lines int);
  perform pg_temp.chk('Domestic/Kent/M1: 1 paid call, completed, FTF 1/1, 2h, within SLA; bill 1180 (net 1000), spare cost 400',
    x.kind = 'category' and x.category_id = c_dom and x.brand = '__TEST_ Kent' and x.calls = 1 and x.completed = 1 and x.paid = 1
    and x.ftf_count = 1 and x.ftf_base = 1 and x.resolved = 1 and x.resolution_hours_sum = 2 and x.within_sla = 1
    and x.bills = 1 and x.revenue = 1180 and x.net_revenue = 1000 and x.spare_cost = 400 and x.missing_cost_lines = 0, row_to_json(x)::text);

  select * into x from jsonb_to_record((select e from jsonb_array_elements(v_rows) e where e ->> 'model_id' = m2::text))
    as (calls int, warranty int, ftf_count int, ftf_base int, resolution_hours_sum numeric, within_sla int, revenue numeric, missing_cost_lines int);
  perform pg_temp.chk('Domestic/Kent/M2: warranty call, not FTF, 30h, outside SLA; 500, 1 line missing cost',
    x.calls = 1 and x.warranty = 1 and x.ftf_count = 0 and x.ftf_base = 1 and x.resolution_hours_sum = 30 and x.within_sla = 0
    and x.revenue = 500 and x.missing_cost_lines = 1, row_to_json(x)::text);

  select * into x from jsonb_to_record((select e from jsonb_array_elements(v_rows) e where e ->> 'kind' = 'category' and e ->> 'model_id' = m3::text))
    as (category_id uuid, brand text, model text, calls int, pending int, amc int, bills int, revenue numeric);
  perform pg_temp.chk('ticket brand/model wins over product: Domestic/Aqua/M3, amc pending; shared bill 300 goes to the EARLIEST ticket (T3)',
    x.category_id = c_dom and x.brand = '__TEST_ Aqua' and x.model = '__TEST_ M3' and x.calls = 1 and x.pending = 1 and x.amc = 1
    and x.bills = 1 and x.revenue = 300, row_to_json(x)::text);

  perform pg_temp.chk('uncategorised product: 1 pending call, no money (shared bill not double counted)',
    exists (select 1 from jsonb_array_elements(v_rows) e where e ->> 'kind' = 'uncategorised' and (e ->> 'calls')::int = 1
            and (e ->> 'pending')::int = 1 and (e ->> 'bills')::int = 0 and (e ->> 'revenue')::numeric = 0), v_rows::text);
  perform pg_temp.chk('unlisted: 1 cancelled paid call',
    exists (select 1 from jsonb_array_elements(v_rows) e where e ->> 'kind' = 'unlisted' and (e ->> 'calls')::int = 1
            and (e ->> 'cancelled')::int = 1 and (e ->> 'paid')::int = 1 and e -> 'category_id' = 'null'::jsonb));
  perform pg_temp.chk('not recorded: 1 pending rework call',
    exists (select 1 from jsonb_array_elements(v_rows) e where e ->> 'kind' = 'none' and (e ->> 'calls')::int = 1
            and (e ->> 'pending')::int = 1 and (e ->> 'rework')::int = 1));

  -- reconciliation with the headline report (same period, same caller)
  select sum((e ->> 'calls')::int) as calls, sum((e ->> 'completed')::int) as completed, sum((e ->> 'pending')::int) as pending,
         sum((e ->> 'cancelled')::int) as cancelled, sum((e ->> 'rework')::int) as rework, sum((e ->> 'amc')::int) as amc,
         sum((e ->> 'warranty')::int) as warranty, sum((e ->> 'paid')::int) as paid,
         sum((e ->> 'ftf_count')::int) as ftf_count, sum((e ->> 'ftf_base')::int) as ftf_base,
         sum((e ->> 'resolved')::int) as resolved, sum((e ->> 'resolution_hours_sum')::numeric) as hrs, sum((e ->> 'within_sla')::int) as within_sla,
         sum((e ->> 'bills')::int) as bills, sum((e ->> 'revenue')::numeric) as revenue, sum((e ->> 'net_revenue')::numeric) as net_revenue,
         sum((e ->> 'spare_cost')::numeric) as spare_cost, sum((e ->> 'missing_cost_lines')::int) as missing
    into x from jsonb_array_elements(v_rows) e;
  perform pg_temp.chk('AC4 calls reconcile with report_service_overview (total/completed/pending/cancelled/rework/types)',
    x.calls = (o -> 'calls' ->> 'total')::int and x.calls = 6 and x.completed = (o -> 'calls' ->> 'completed')::int
    and x.pending = (o -> 'calls' ->> 'pending')::int and x.cancelled = (o -> 'calls' ->> 'cancelled')::int
    and x.rework = (o -> 'calls' ->> 'rework')::int and x.amc = (o -> 'calls' ->> 'amc')::int
    and x.warranty = (o -> 'calls' ->> 'warranty')::int and x.paid = (o -> 'calls' ->> 'paid')::int, row_to_json(x)::text || ' vs ' || (o -> 'calls')::text);
  perform pg_temp.chk('AC4 FTF, resolution and SLA reconcile (avg 16.0h = 32/2)',
    x.ftf_count = (o -> 'calls' ->> 'ftf_count')::int and x.ftf_base = (o -> 'calls' ->> 'ftf_base')::int
    and round(x.hrs / x.resolved, 1) = (o -> 'calls' ->> 'avg_resolution_hours')::numeric and x.within_sla = (o -> 'calls' ->> 'resolved_within_sla')::int);
  perform pg_temp.chk('AC4 money reconciles: revenue 1980, net 1800, 3 bills, spare cost 400, 1 missing',
    x.revenue = (o -> 'money' ->> 'revenue')::numeric and x.revenue = 1980 and x.net_revenue = (o -> 'money' ->> 'net_revenue')::numeric
    and x.bills = (o -> 'money' ->> 'bills')::int and x.spare_cost = (o -> 'money' ->> 'spare_cost')::numeric
    and x.missing = (o -> 'money' ->> 'missing_cost_count')::int, row_to_json(x)::text || ' vs ' || (o -> 'money')::text);

  -- ---------------------------------------------------------------- non-master staff: same figures (as the Service tab today)
  perform pg_temp.as_user(v_ops);
  r := public.report_service_by_product(d, d);
  perform pg_temp.as_pg();
  perform pg_temp.chk('operation_admin: same 6 rows, spare cost visible (Service tab rule)',
    jsonb_array_length(r -> 'rows') = 6 and (select sum((e ->> 'spare_cost')::numeric) from jsonb_array_elements(r -> 'rows') e) = 400);

  perform pg_temp.as_user(v_tp);
  begin r := public.report_service_by_product(d, d); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('technician refused', v_err like 'not permitted%', v_err);

  -- ---------------------------------------------------------------- empty period
  perform pg_temp.as_user(v_master);
  r := public.report_service_by_product(date '2020-01-01', date '2020-01-31');
  perform pg_temp.as_pg();
  perform pg_temp.chk('empty period: no rows, categories still listed, sla 24',
    r -> 'rows' = '[]'::jsonb and jsonb_array_length(r -> 'categories') = 3 and (r ->> 'sla_hours')::int = 24, r::text);

  -- ---------------------------------------------------------------- bad input
  perform pg_temp.as_user(v_master);
  begin r := public.report_service_by_product(null, d); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('null date refused', v_err like '%required%', v_err);
  begin r := public.report_service_by_product(d, d - 1); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('reversed range refused', v_err like '%before%', v_err);
  perform pg_temp.as_pg();

  perform pg_temp.chk('grants: authenticated yes, anon no',
    has_function_privilege('authenticated', 'public.report_service_by_product(date,date)', 'execute')
    and not has_function_privilege('anon', 'public.report_service_by_product(date,date)', 'execute'));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
