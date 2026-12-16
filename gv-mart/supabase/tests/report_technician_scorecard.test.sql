-- Rolled-back test for 20270217100200_report_technician_scorecard.sql + 20270217100400 (build-docs/features/tech-scorecard-report.md).
-- Run as ONE request: rehearsal helpers + 20270217100000 + 20270217100100 + 20270217100200 + 20270217100400 + this block.
-- Ends in RAISE EXCEPTION 'RESULTS' (nothing is committed). Fixture month: January 2026 (27 Mon-Sat working days).
-- Hand-computed expectations are in the comments next to each check.
do $t$
declare
  v_org uuid; v_master uuid; v_ops uuid; v_pa uuid; v_pb uuid; v_pt uuid; v_pi uuid; v_tp_user uuid;
  tA uuid; tB uuid; tT uuid; tI uuid;
  c1 uuid; c2 uuid; c3 uuid; c_test uuid;
  t1 uuid; t2 uuid; t3 uuid; t4 uuid; t5 uuid; t6 uuid; t7 uuid; t8 uuid; t10 uuid; t11 uuid;
  v1 uuid; v2 uuid; v5 uuid; v10 uuid; vT uuid; att_a5 uuid;
  i1 uuid; i2 uuid; i3 uuid; i4 uuid; i6 uuid; i8 uuid; s1 uuid; s2 uuid;
  r jsonb; a jsonb; b jsonb; m jsonb; v_err text; v_n numeric;
  day timestamptz := (date '2026-01-01')::timestamp at time zone 'Asia/Kolkata';  -- 2026-01-01 00:00 IST
begin
  execute 'set local session_replication_role = replica';
  insert into organizations (name) values ('__TEST_tech_scorecard') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  update settings set work_start = '09:00', work_end = '19:30', late_cutoff = '09:15', per_km_minutes = 2,
                      lead_work_days = '{1,2,3,4,5,6}' where org_id = v_org;
  perform public._seed_scorecard_metrics(v_org);
  v_master := pg_temp.mkuser('master', v_org);
  v_ops := pg_temp.mkuser('operation_admin', v_org);
  v_pa := pg_temp.mkuser('technician', v_org);
  v_pb := pg_temp.mkuser('technician', v_org);
  v_pt := pg_temp.mkuser('technician', v_org);
  v_pi := pg_temp.mkuser('technician', v_org);
  insert into technicians (org_id, profile_id, is_active, created_at) values (v_org, v_pa, true, '2025-12-01') returning id into tA;
  insert into technicians (org_id, profile_id, is_active, created_at) values (v_org, v_pb, true, day + interval '19 days 10 hours') returning id into tB; -- 20 Jan
  insert into technicians (org_id, profile_id, is_active, is_test, created_at) values (v_org, v_pt, true, true, '2025-12-01') returning id into tT;
  insert into technicians (org_id, profile_id, is_active, created_at) values (v_org, v_pi, false, '2025-12-01') returning id into tI;
  insert into customers (org_id, name) values (v_org, '__TEST_ c1') returning id into c1;
  insert into customers (org_id, name) values (v_org, '__TEST_ c2') returning id into c2;
  insert into customers (org_id, name, referred_by_user_id) values (v_org, '__TEST_ c3 referred by A', v_pa) returning id into c3;
  insert into customers (org_id, name, is_test) values (v_org, '__TEST_ test cust', true) returning id into c_test;
  insert into spares (org_id, name, price, cost_price) values (v_org, '__TEST_ s1', 300, 200) returning id into s1;
  insert into spares (org_id, name, price, cost_price) values (v_org, '__TEST_ s2', 300, 0) returning id into s2;

  -- ---------------- P1 attendance (A): Jan 5 09:00-20:30, 30 min tea break -> 11.0 h (0.5 OT); Jan 6 09:45 late -> 18:45,
  -- lunch window 30 min, no lunch break row -> 8.5 h, 0.5 late h; Sun Jan 11 10:00-12:00 -> 2 h (present, not a working day)
  insert into attendance (org_id, technician_id, date, check_in_at, check_out_at, is_late)
    values (v_org, tA, '2026-01-05', day + interval '4 days 9 hours', day + interval '4 days 20 hours 30 minutes', false) returning id into att_a5;
  insert into technician_breaks (id, org_id, technician_id, attendance_id, kind, started_at, ended_at)
    values (gen_random_uuid(), v_org, tA, att_a5, 'tea', day + interval '4 days 15 hours', day + interval '4 days 15 hours 30 minutes');
  insert into attendance (org_id, technician_id, date, check_in_at, check_out_at, is_late, lunch_start, lunch_end)
    values (v_org, tA, '2026-01-06', day + interval '5 days 9 hours 45 minutes', day + interval '5 days 18 hours 45 minutes', true,
            day + interval '5 days 13 hours', day + interval '5 days 13 hours 30 minutes');
  insert into attendance (org_id, technician_id, date, check_in_at, check_out_at, is_late)
    values (v_org, tA, '2026-01-11', day + interval '10 days 10 hours', day + interval '10 days 12 hours', false);
  insert into attendance (org_id, technician_id, date, check_in_at, check_out_at) values (v_org, tT, '2026-01-05', day + interval '4 days 9 hours', day + interval '4 days 18 hours');
  insert into technician_leave_requests (org_id, technician_id, start_date, end_date, status, requested_by) values (v_org, tA, '2026-01-07', '2026-01-08', 'approved', v_pa);
  insert into technician_leave_requests (org_id, technician_id, start_date, end_date, status, requested_by) values (v_org, tA, '2026-01-09', '2026-01-09', 'rejected', v_pa);
  insert into technician_km_log (org_id, technician_id, entry_date, km) values (v_org, tA, '2026-01-05', 30), (v_org, tA, '2026-01-06', 15);

  -- ---------------- P2 calls
  -- T1 paid completed (A), one clean visit -> first-time fix; bill I1 net 1000, spare line cost 2x150 + one line without cost
  insert into service_tickets (org_id, customer_id, type, status, created_at) values (v_org, c1, 'paid', 'completed', day + interval '4 days 8 hours') returning id into t1;
  insert into appointments (org_id, ticket_id, technician_id, scheduled_at, status) values (v_org, t1, tA, day + interval '4 days 10 hours', 'completed');
  insert into service_visits (org_id, ticket_id, technician_id, timer_start, timer_end) values (v_org, t1, tA, day + interval '4 days 10 hours', day + interval '4 days 11 hours') returning id into v1;
  insert into invoices (org_id, customer_id, type, total, gst, created_at) values (v_org, c1, 'spare', 1180, 180, day + interval '4 days 12 hours') returning id into i1;
  update service_tickets set invoice_id = i1 where id = t1;
  insert into invoice_items (org_id, invoice_id, item_type, item_id, qty, price, cost) values (v_org, i1, 'spare', s1, 2, 300, 150), (v_org, i1, 'spare', s1, 1, 300, null);
  -- T2 warranty completed (A), visit 90 min, no bill; free spares s1 (cost 200) + s2 (no cost); reworked later by T5 -> not FTF
  insert into service_tickets (org_id, customer_id, type, status, created_at) values (v_org, c1, 'warranty', 'completed', day + interval '5 days 8 hours') returning id into t2;
  insert into appointments (org_id, ticket_id, technician_id, scheduled_at, status) values (v_org, t2, tA, day + interval '5 days 10 hours', 'completed');
  insert into service_visits (org_id, ticket_id, technician_id, timer_start, actual_duration_minutes) values (v_org, t2, tA, day + interval '5 days 10 hours', 90) returning id into v2;
  insert into service_spares_used (org_id, visit_id, spare_id, qty) values (v_org, v2, s1, 1), (v_org, v2, s2, 1);
  -- T3 amc (no contract) assigned to A, not done -> pending; T4 paid cancelled (A)
  insert into service_tickets (org_id, customer_id, type, status, created_at) values (v_org, c1, 'amc', 'assigned', day + interval '6 days') returning id into t3;
  insert into appointments (org_id, ticket_id, technician_id, scheduled_at, status) values (v_org, t3, tA, day + interval '40 days', 'scheduled');
  insert into service_tickets (org_id, customer_id, type, status, created_at) values (v_org, c1, 'paid', 'cancelled', day + interval '7 days') returning id into t4;
  insert into appointments (org_id, ticket_id, technician_id, scheduled_at, status) values (v_org, t4, tA, day + interval '7 days 10 hours', 'cancelled');
  -- T5 rework of T2, A responsible, done by B (B's call)
  insert into service_tickets (org_id, customer_id, type, status, created_at, rework_of_ticket_id, rework_responsible_technician_id)
    values (v_org, c1, 'rework', 'completed', day + interval '20 days', t2, tA) returning id into t5;
  insert into appointments (org_id, ticket_id, technician_id, scheduled_at, status) values (v_org, t5, tB, day + interval '20 days 10 hours', 'completed');
  insert into service_visits (org_id, ticket_id, technician_id, timer_start, timer_end) values (v_org, t5, tB, day + interval '20 days 10 hours', day + interval '20 days 11 hours') returning id into v5;
  -- T6 open, nobody assigned -> unassigned; T7 delivery -> left out; T8 test customer (A) -> left out
  insert into service_tickets (org_id, customer_id, type, status, created_at) values (v_org, c1, 'paid', 'open', day + interval '8 days') returning id into t6;
  insert into service_tickets (org_id, customer_id, type, status, created_at) values (v_org, c1, 'delivery', 'completed', day + interval '8 days') returning id into t7;
  insert into appointments (org_id, ticket_id, technician_id, scheduled_at, status) values (v_org, t7, tA, day + interval '8 days 10 hours', 'completed');
  insert into service_tickets (org_id, customer_id, type, status, created_at) values (v_org, c_test, 'paid', 'completed', day + interval '8 days') returning id into t8;
  insert into appointments (org_id, ticket_id, technician_id, scheduled_at, status) values (v_org, t8, tA, day + interval '8 days 10 hours', 'completed');
  insert into service_visits (org_id, ticket_id, technician_id, timer_start, timer_end) values (v_org, t8, tA, day + interval '8 days 10 hours', day + interval '8 days 15 hours');
  insert into invoices (org_id, customer_id, type, total, gst, created_at) values (v_org, c_test, 'spare', 99999, 0, day + interval '8 days 16 hours') returning id into i8;
  update service_tickets set invoice_id = i8 where id = t8;
  -- T10 paid completed (B) for c3 (referred by A): bill I4 net 2000 -> B's revenue, A's referral "service value"
  insert into service_tickets (org_id, customer_id, type, status, created_at) values (v_org, c3, 'paid', 'completed', day + interval '21 days') returning id into t10;
  insert into appointments (org_id, ticket_id, technician_id, scheduled_at, status) values (v_org, t10, tB, day + interval '21 days 10 hours', 'completed');
  insert into service_visits (org_id, ticket_id, technician_id, timer_start, timer_end) values (v_org, t10, tB, day + interval '21 days 10 hours', day + interval '21 days 11 hours') returning id into v10;
  insert into invoices (org_id, customer_id, type, total, gst, created_at) values (v_org, c3, 'spare', 2360, 360, day + interval '21 days 12 hours') returning id into i4;
  update service_tickets set invoice_id = i4 where id = t10;
  -- test technician's visit on the delivery ticket (left out everywhere; keeps T6 unassigned)
  insert into service_visits (org_id, ticket_id, technician_id, timer_start, timer_end) values (v_org, t7, tT, day + interval '9 days 10 hours', day + interval '9 days 12 hours') returning id into vT;
  -- T11 open paid call assigned to the TEST technician -> counted as unassigned (20270217100400)
  insert into service_tickets (org_id, customer_id, type, status, created_at) values (v_org, c1, 'paid', 'open', day + interval '10 days') returning id into t11;
  insert into appointments (org_id, ticket_id, technician_id, scheduled_at, status) values (v_org, t11, tT, day + interval '10 days 10 hours', 'scheduled');

  -- ---------------- P4 / P5 other bills
  -- I2 product sold by A to c2 (net 10000, cost 6000) -> A's own revenue, NOT referral even though c2 is A's won lead
  insert into invoices (org_id, customer_id, type, total, gst, sold_by, created_at) values (v_org, c2, 'product', 11800, 1800, v_pa, day + interval '9 days') returning id into i2;
  insert into invoice_items (org_id, invoice_id, item_type, item_id, qty, price, cost) values (v_org, i2, 'product', gen_random_uuid(), 1, 10000, 6000);
  -- I3 AMC for c3 sold by ops (net 5000) and I6 product for c3 sold by ops (net 3000) -> A's referral AMC / product value
  insert into invoices (org_id, customer_id, type, total, gst, sold_by, created_at) values (v_org, c3, 'amc', 5900, 900, v_ops, day + interval '12 days') returning id into i3;
  insert into invoices (org_id, customer_id, type, total, gst, sold_by, created_at) values (v_org, c3, 'product', 3540, 540, v_ops, day + interval '13 days') returning id into i6;
  -- company revenue ex-GST (non-test) = 1000 + 10000 + 5000 + 2000 + 3000 = 21000

  -- expenses: overhead pool = rent 4200 + office salary 2100 = 6300 (petrol, purchase, technician salary, voided left out)
  insert into expenses (org_id, category, amount, date) values (v_org, 'rent', 4200, '2026-01-10'), (v_org, 'petrol', 500, '2026-01-10'), (v_org, 'purchase', 9000, '2026-01-10');
  insert into expenses (org_id, category, amount, date, staff_id) values (v_org, 'salary', 7000, '2026-01-31', v_pa), (v_org, 'salary', 2100, '2026-01-31', v_ops);
  insert into expenses (org_id, category, amount, date, voided_at) values (v_org, 'electricity', 1000, '2026-01-10', now());
  insert into expenses (org_id, category, amount, date) values (v_org, 'rent', 9999, '2026-02-01');

  -- employee cost A: payroll 2000 + incentive 500; food 1000 fixed; overtime 500 -> 4000
  insert into salaries (org_id, technician_id, period, base, incentives, net) values (v_org, tA, '2026-01-01', 2000, 500, 2500);
  insert into technician_cost_profile (org_id, technician_id, effective_month, food) values (v_org, tA, '2026-01-01', 1000);
  insert into technician_month_costs (org_id, technician_id, period, overtime) values (v_org, tA, '2026-01-01', 500);

  -- leads in Jan: A owner won (c2), A owner lost, referred_by A new, A test lead, B owner won
  insert into leads (org_id, name, owner_id, status, customer_id, created_at) values (v_org, '__TEST_ l1', tA, 'won', c2, day + interval '2 days');
  insert into leads (org_id, name, owner_id, status, created_at) values (v_org, '__TEST_ l2', tA, 'lost', day + interval '3 days');
  insert into leads (org_id, name, referred_by_user_id, status, created_at) values (v_org, '__TEST_ l3', v_pa, 'new', day + interval '3 days');
  insert into leads (org_id, name, owner_id, status, is_test, created_at) values (v_org, '__TEST_ l4', tA, 'won', true, day + interval '3 days');
  insert into leads (org_id, name, owner_id, status, created_at) values (v_org, '__TEST_ l5', tB, 'won', day + interval '22 days');
  -- ratings: A 5 + 4, B 3, test tech 1 (left out)
  insert into ratings (org_id, visit_id, stars) values (v_org, v1, 5), (v_org, v2, 4), (v_org, v10, 3), (v_org, vT, 1);
  -- Google reviews: A one with photo in Jan (counts), one without photo, one in Feb
  insert into customer_members (org_id, customer_id, name, mobile, google_review_technician_id, google_review_photo_url, google_review_logged_at)
    values (v_org, c1, '__TEST_ m1', '9000000001', tA, 'x.jpg', day + interval '11 days'),
           (v_org, c1, '__TEST_ m2', '9000000002', tA, null, day + interval '11 days'),
           (v_org, c1, '__TEST_ m3', '9000000003', tA, 'y.jpg', day + interval '40 days');
  execute 'set local session_replication_role = origin';

  -- =============================================================== master
  perform pg_temp.as_user(v_master);
  r := public.report_technician_scorecard(date '2026-01-15');
  perform pg_temp.as_pg();
  perform pg_temp.chk('month normalised, as_of = month end, can_see_costs', r ->> 'month' = '2026-01-01' and r ->> 'as_of' = '2026-01-31' and (r ->> 'can_see_costs')::boolean, r ->> 'month');
  perform pg_temp.chk('only active non-test technicians (A, B)', jsonb_array_length(r -> 'technicians') = 2
    and not exists (select 1 from jsonb_array_elements(r -> 'technicians') e where e ->> 'technician_id' in (tT::text, tI::text)));
  select e into a from jsonb_array_elements(r -> 'technicians') e where e ->> 'technician_id' = tA::text;
  select e into b from jsonb_array_elements(r -> 'technicians') e where e ->> 'technician_id' = tB::text;

  -- P1 (A): 27 working days, leave 2 (rejected ignored), present 3 (2 on working days), absent 23, late 1 / 0.5 h,
  -- paid 11 + 8.5 + 2 = 21.5 h, overtime 0.5 h, productive 60 + 90 min = 2.5 h, travel 45 km x 2 min = 1.5 h, idle 17.5 h
  perform pg_temp.chk('P1 A days', a #>> '{attendance,working_days}' = '27' and a #>> '{attendance,leave_days}' = '2'
    and a #>> '{attendance,present_days}' = '3' and a #>> '{attendance,absent_days}' = '23', (a -> 'attendance')::text);
  perform pg_temp.chk('P1 A late', a #>> '{attendance,late_days}' = '1' and (a #>> '{attendance,late_hours}')::numeric = 0.5, (a -> 'attendance')::text);
  perform pg_temp.chk('P1 A hours paid/OT/productive/travel/idle', (a #>> '{attendance,paid_hours}')::numeric = 21.5
    and (a #>> '{attendance,overtime_hours}')::numeric = 0.5 and (a #>> '{attendance,productive_hours}')::numeric = 2.5
    and (a #>> '{attendance,travel_hours}')::numeric = 1.5 and (a #>> '{attendance,idle_hours}')::numeric = 17.5, (a -> 'attendance')::text);
  perform pg_temp.chk('P1 B from created date (20 Jan): 11 working days, absent 11', b #>> '{attendance,working_days}' = '11' and b #>> '{attendance,absent_days}' = '11', (b -> 'attendance')::text);

  -- P2 (A): T1 T2 T3 T4 -> assigned 4, completed 2, pending 1, cancelled 1, paid 2, warranty 1, amc 1; FTF 1/2; rework 1; paid avg 1000
  perform pg_temp.chk('P2 A counts', a #>> '{calls,assigned}' = '4' and a #>> '{calls,completed}' = '2' and a #>> '{calls,pending}' = '1'
    and a #>> '{calls,cancelled}' = '1' and a #>> '{calls,paid}' = '2' and a #>> '{calls,warranty}' = '1' and a #>> '{calls,amc}' = '1', (a -> 'calls')::text);
  perform pg_temp.chk('P2 A FTF 1/2, rework responsible 1, paid call avg 1000', a #>> '{calls,first_time_fix}' = '1' and a #>> '{calls,first_time_fix_base}' = '2'
    and a #>> '{calls,rework_responsible}' = '1' and (a #>> '{calls,paid_call_avg}')::numeric = 1000, (a -> 'calls')::text);
  perform pg_temp.chk('P2 B: T5 rework + T10 paid, FTF 1/1, paid avg 2000', b #>> '{calls,assigned}' = '2' and b #>> '{calls,rework}' = '1'
    and b #>> '{calls,first_time_fix}' = '1' and (b #>> '{calls,paid_call_avg}')::numeric = 2000, (b -> 'calls')::text);
  perform pg_temp.chk('unassigned calls = 2 (T6 no technician + T11 test technician); delivery + test customer left out', r ->> 'unassigned_calls' = '2', r ->> 'unassigned_calls');
  perform pg_temp.as_user(v_master);
  m := public.report_service_dashboard(date '2026-01-01', date '2026-01-31');
  perform pg_temp.as_pg();
  perform pg_temp.chk('consistency: technicians'' calls + unassigned = Service tab calls (8)',
    (select sum((g ->> 'calls')::int) from jsonb_array_elements(m -> 'groups') g) = 8
    and (select sum((e #>> '{calls,assigned}')::int) from jsonb_array_elements(r -> 'technicians') e) + (r ->> 'unassigned_calls')::int = 8, m::text);

  -- P3 (A): salary 2000, incentive 500, food 1000, overtime 500 -> 4000
  perform pg_temp.chk('P3 A employee cost 4000', (a #>> '{employee_cost,total}')::numeric = 4000, (a -> 'employee_cost')::text);

  -- P4 (A): revenue 1000 + 10000 = 11000; spare cost 300 + 6000 + free 200 = 6500; missing 2; overhead 6300 x 11000/21000 = 3300;
  -- total 13800; gross 11000 - 6500 - 4000 = 500; net -2800; avg cost per call 13800 / 2 = 6900
  perform pg_temp.chk('P4 A revenue/spare/missing', (a #>> '{profit,revenue}')::numeric = 11000 and (a #>> '{profit,spare_cost}')::numeric = 6500
    and a #>> '{profit,missing_cost_lines}' = '2', (a -> 'profit')::text);
  perform pg_temp.chk('P4 A overhead by revenue share 3300', (a #>> '{profit,overhead}')::numeric = 3300, (a -> 'profit')::text);
  perform pg_temp.chk('P4 A gross 500, net -2800, total 13800, avg cost/call 6900', (a #>> '{profit,gross_profit}')::numeric = 500
    and (a #>> '{profit,net_profit}')::numeric = -2800 and (a #>> '{profit,total_cost}')::numeric = 13800
    and (a #>> '{profit,avg_cost_per_call}')::numeric = 6900, (a -> 'profit')::text);
  perform pg_temp.chk('P4 B revenue 2000, overhead 600, net 1400', (b #>> '{profit,revenue}')::numeric = 2000
    and (b #>> '{profit,overhead}')::numeric = 600 and (b #>> '{profit,net_profit}')::numeric = 1400, (b -> 'profit')::text);
  perform pg_temp.chk('AC5 overhead shares <= pool (3300 + 600 = 3900 <= 6300) and pool/company figures', (r ->> 'overhead_pool')::numeric = 6300
    and (r ->> 'company_revenue')::numeric = 21000 and (a #>> '{profit,overhead}')::numeric + (b #>> '{profit,overhead}')::numeric <= 6300, r ->> 'overhead_pool');

  -- P5 (A): leads 3 (l1 l2 l3; test lead out), converted 1; referral AMC 5000 + service 2000 + product 3000 = 10000
  -- (I2 to c2 is A's own sale -> not referral); rating 4.5 from 2; Google reviews 1; incentive 500
  perform pg_temp.chk('P5 A leads 3 / converted 1', a #>> '{contribution,leads}' = '3' and a #>> '{contribution,converted}' = '1', (a -> 'contribution')::text);
  perform pg_temp.chk('P5 A referral split AMC 5000 / Service 2000 / Product 3000 (AC6 no double count)', (a #>> '{contribution,amc_value}')::numeric = 5000
    and (a #>> '{contribution,service_value}')::numeric = 2000 and (a #>> '{contribution,product_value}')::numeric = 3000
    and (a #>> '{contribution,referral_revenue}')::numeric = 10000, (a -> 'contribution')::text);
  perform pg_temp.chk('P5 A rating 4.5 (2), Google 1, incentive 500', (a #>> '{contribution,avg_rating}')::numeric = 4.5 and a #>> '{contribution,rating_count}' = '2'
    and a #>> '{contribution,google_reviews}' = '1' and (a #>> '{contribution,incentive}')::numeric = 500, (a -> 'contribution')::text);

  -- Score A: late 1 -> 3.33, rating 4.5 -> 5.38, reviews 2 -> 0.3, referral 10000 -> 0.5, conversion 33.3 -> 5; rest 0 -> 14.5 (D)
  perform pg_temp.chk('score A 14.5 D on 100 points', (a ->> 'score')::numeric = 14.5 and a ->> 'grade' = 'D' and (a ->> 'points_available')::numeric = 100, a ->> 'score');
  -- Score B: no late/calls-per-day/productive data (84 available); earned 0+8+15+10+12+8+5+0+0.15+0+5 = 63.15 -> 75.2 (B)
  perform pg_temp.chk('AC4 score B rescaled 63.15/84 -> 75.2 B', (b ->> 'score')::numeric = 75.2 and b ->> 'grade' = 'B' and (b ->> 'points_available')::numeric = 84, b ->> 'score' || ' / ' || (b ->> 'points_available'));
  perform pg_temp.chk('pillars: 6 per technician, attendance max 10', jsonb_array_length(a -> 'pillars') = 6
    and (select (p ->> 'max')::numeric from jsonb_array_elements(a -> 'pillars') p where p ->> 'pillar' = 'attendance') = 10);
  perform pg_temp.chk('sorted by score (B first)', r #>> '{technicians,0,technician_id}' = tB::text);

  -- =============================================================== non-master (ops) sees no money
  perform pg_temp.as_user(v_ops);
  r := public.report_technician_scorecard(date '2026-01-01');
  perform pg_temp.as_pg();
  select e into a from jsonb_array_elements(r -> 'technicians') e where e ->> 'technician_id' = tA::text;
  perform pg_temp.chk('AC3 non-master: no cost/profit/pool, can_see_costs false', not (a ? 'employee_cost') and not (a ? 'profit')
    and not (r ? 'overhead_pool') and not (r ? 'company_revenue') and not (r ->> 'can_see_costs')::boolean);
  perform pg_temp.chk('AC3 non-master: no paid avg / referral money / incentive / margin values; points kept',
    not ((a -> 'calls') ? 'paid_call_avg') and not ((a -> 'contribution') ? 'referral_revenue') and not ((a -> 'contribution') ? 'incentive')
    and (select not (x ? 'value') and x ? 'earned' from jsonb_array_elements(a -> 'metrics') x where x ->> 'key' = 'net_margin_pct')
    and (a ->> 'score')::numeric = 14.5, a::text);

  -- technician refused (reports are staff-only)
  v_tp_user := v_pa;
  perform pg_temp.as_user(v_tp_user);
  begin r := public.report_technician_scorecard(date '2026-01-01'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('technician refused', v_err like 'not permitted%', v_err);

  -- AC7 bad input
  perform pg_temp.as_user(v_master);
  begin r := public.report_technician_scorecard((now() + interval '40 days')::date); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC7 future month refused', v_err like '%future%', v_err);
  begin r := public.report_technician_scorecard(null); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('null month refused', v_err like '%required%', v_err);
  r := public.report_technician_scorecard(date '2020-01-01');
  perform pg_temp.chk('empty month: no technicians existed yet -> empty list', jsonb_array_length(r -> 'technicians') = 0, r::text);
  perform pg_temp.as_pg();

  -- AC7 config missing: data still returned, scores null
  delete from scorecard_metrics where org_id = v_org;
  perform pg_temp.as_user(v_master);
  r := public.report_technician_scorecard(date '2026-01-01');
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC7 config missing -> flag, data kept, scores null', (r ->> 'config_missing')::boolean
    and (r #>> '{technicians,0,score}') is null and (r #>> '{technicians,0,calls,assigned}') is not null, r::text);

  -- AC8 grants
  perform pg_temp.chk('AC8 grants: authenticated yes, anon no; internals private',
    has_function_privilege('authenticated', 'public.report_technician_scorecard(date)', 'execute')
    and not has_function_privilege('anon', 'public.report_technician_scorecard(date)', 'execute')
    and not has_function_privilege('authenticated', 'public._technician_scorecard_rows(uuid,date,uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public._ticket_technician(uuid)', 'execute'));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
