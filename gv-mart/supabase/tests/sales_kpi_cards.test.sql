-- DB tests for 20270224100000_sales_kpi_cards (build-docs/features/sales-kpi-cards.md; AC numbers match it).
-- Order in ONE request: rehearsal helpers (res/chk/mkuser/as_user/as_pg) -> migration (without begin/commit) -> this.
-- Ends in RAISE, so everything rolls back. Rehearsal 2026-12-21: 35/35 PASS.
do $t$
declare
  v_org uuid; v_org2 uuid; v_master uuid; v_ops uuid; v_tp uuid; v_t uuid; v_m2 uuid;
  v_c uuid; v_ct uuid; p1 uuid; b1 uuid; m1 uuid; v_tk uuid; v_sc uuid; v_sc2 uuid;
  i1 uuid; i2 uuid; i3 uuid; i4 uuid; i5 uuid; i6 uuid; i7 uuid; i8 uuid; i9 uuid; i10 uuid; i11 uuid;
  d0 timestamptz := (date '2026-01-15')::timestamp at time zone 'Asia/Kolkata';
  r jsonb; x jsonb; v_err text; v_n int;
begin
  execute 'set local session_replication_role = replica';
  insert into organizations (name) values ('__TEST_sales_kpi') returning id into v_org;
  insert into organizations (name) values ('__TEST_sales_kpi_other') returning id into v_org2;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  v_master := pg_temp.mkuser('master', v_org);
  v_ops := pg_temp.mkuser('operation_admin', v_org);
  v_m2 := pg_temp.mkuser('master', v_org2);
  v_tp := pg_temp.mkuser('technician', v_org);
  insert into technicians (org_id, profile_id, is_active) values (v_org, v_tp, true) returning id into v_t;
  insert into customers (org_id, name) values (v_org, '__TEST_ kpi cust') returning id into v_c;
  insert into customers (org_id, name, is_test) values (v_org, '__TEST_ kpi test cust', true) returning id into v_ct;
  insert into brands (org_id, name, category) values (v_org, '__TEST_ KB', 'ro') returning id into b1;
  insert into models (org_id, brand_id, name) values (v_org, b1, '__TEST_ KM') returning id into m1;
  insert into products (org_id, name, category, brand_id, model_id, price) values (v_org, '__T KP1', 'ro', b1, m1, 5000) returning id into p1;

  -- i1 product: 2 units, 10000 + 1800 GST, paid
  insert into invoices (org_id, customer_id, type, subtotal, discount, gst, total, amount_paid, payment_status, created_at)
    values (v_org, v_c, 'product', 10000, 0, 1800, 11800, 11800, 'paid', d0 + interval '10 hours') returning id into i1;
  insert into invoice_items (org_id, invoice_id, item_type, item_id, qty, price, discount, cost, created_at) values (v_org, i1, 'product', p1, 2, 5000, 0, 3000, d0 + interval '10 hours');
  -- i2 product: 1 unit 5000 no GST, part paid 1000
  insert into invoices (org_id, customer_id, type, subtotal, discount, gst, total, amount_paid, payment_status, created_at)
    values (v_org, v_c, 'product', 5000, 0, 0, 5000, 1000, 'partial', d0 + interval '11 hours') returning id into i2;
  insert into invoice_items (org_id, invoice_id, item_type, item_id, qty, price, discount, cost, created_at) values (v_org, i2, 'product', p1, 1, 5000, 0, null, d0 + interval '11 hours');
  -- i3 spare counter 1000 + 180, paid
  insert into invoices (org_id, customer_id, type, subtotal, discount, gst, total, amount_paid, payment_status, created_at)
    values (v_org, v_c, 'spare', 1000, 0, 180, 1180, 1180, 'paid', d0 + interval '12 hours') returning id into i3;
  -- i4 service bill 500 unpaid (ticket with a visit)
  insert into invoices (org_id, customer_id, type, subtotal, discount, gst, total, amount_paid, payment_status, created_at)
    values (v_org, v_c, 'spare', 500, 0, 0, 500, 0, 'due', d0 + interval '13 hours') returning id into i4;
  insert into service_tickets (org_id, customer_id, type, status, created_at, invoice_id, ticket_no) values (v_org, v_c, 'paid', 'completed', d0 + interval '9 hours', i4, 1) returning id into v_tk;
  insert into service_visits (org_id, ticket_id, technician_id, timer_start, timer_end) values (v_org, v_tk, v_t, d0 + interval '10 hours', d0 + interval '11 hours');
  -- i5 amc 2000 + 360, paid; i6 rent 500 paid
  insert into invoices (org_id, customer_id, type, subtotal, discount, gst, total, amount_paid, payment_status, created_at)
    values (v_org, v_c, 'amc', 2000, 0, 360, 2360, 2360, 'paid', d0 + interval '14 hours') returning id into i5;
  insert into invoices (org_id, customer_id, type, subtotal, discount, gst, total, amount_paid, payment_status, created_at)
    values (v_org, v_c, 'rent', 500, 0, 0, 500, 500, 'paid', d0 + interval '15 hours') returning id into i6;
  -- i7 test customer, left out
  insert into invoices (org_id, customer_id, type, subtotal, discount, gst, total, amount_paid, payment_status, created_at)
    values (v_org, v_ct, 'product', 10000, 0, 0, 10000, 0, 'due', d0 + interval '10 hours') returning id into i7;
  -- i8 Feb product 3000 paid (for the year target)
  insert into invoices (org_id, customer_id, type, subtotal, discount, gst, total, amount_paid, payment_status, created_at)
    values (v_org, v_c, 'product', 3000, 0, 0, 3000, 3000, 'paid', d0 + interval '20 days') returning id into i8;
  -- i9 overpaid spare: total 100, paid 150 -> collected capped at 100
  insert into invoices (org_id, customer_id, type, subtotal, discount, gst, total, amount_paid, payment_status, created_at)
    values (v_org, v_c, 'spare', 100, 0, 0, 100, 150, 'paid', d0 + interval '16 hours') returning id into i9;
  -- i10 Dec 2025 bill 2000 paid, cancelled on Jan 15 with 500 deduction -> Jan return row -1500 billed, -1500 refunded
  insert into invoices (org_id, customer_id, type, subtotal, discount, gst, total, amount_paid, payment_status, created_at)
    values (v_org, v_c, 'product', 2000, 0, 0, 2000, 2000, 'paid', d0 - interval '35 days') returning id into i10;
  insert into sale_cancellations (org_id, customer_id, sale_created_at, invoice_ids, status, reason, decided_at, bill_total, bill_gst, amount_paid,
                                  deduction_total, refund_amount, written_off, credit_total, credit_gst, credit_note_seq, refund_method)
    values (v_org, v_c, d0 - interval '35 days', array[i10], 'approved', '__T return', d0 + interval '18 hours', 2000, 0, 2000, 500, 1500, 0, 1500, 0, 998001, 'cash')
    returning id into v_sc;
  update invoices set cancellation_id = v_sc, cancelled_at = d0 + interval '18 hours' where id = i10;
  -- i11 Jan product 4000 unpaid, cancelled Jan 15, no deduction -> nets to 0 in Jan, not an outstanding bill
  insert into invoices (org_id, customer_id, type, subtotal, discount, gst, total, amount_paid, payment_status, created_at)
    values (v_org, v_c, 'product', 4000, 0, 0, 4000, 0, 'due', d0 + interval '8 hours') returning id into i11;
  insert into sale_cancellations (org_id, customer_id, sale_created_at, invoice_ids, status, reason, decided_at, bill_total, bill_gst, amount_paid,
                                  deduction_total, refund_amount, written_off, credit_total, credit_gst, credit_note_seq, refund_method)
    values (v_org, v_c, d0 + interval '8 hours', array[i11], 'approved', '__T cancel', d0 + interval '19 hours', 4000, 0, 0, 0, 0, 4000, 4000, 0, 998002, 'cash')
    returning id into v_sc2;
  update invoices set cancellation_id = v_sc2, cancelled_at = d0 + interval '19 hours' where id = i11;
  execute 'set local session_replication_role = origin';

  -- ── report as master, Jan 2026 ──
  perform pg_temp.as_user(v_master);
  r := public.report_sales_kpi(date '2026-01-01', date '2026-01-31');
  perform pg_temp.as_pg();
  x := r -> 'incl';
  -- incl: 11800+5000+1180+500+2360+500+100-1500 (+4000-4000) = 19940
  perform pg_temp.chk('AC1 total incl GST 19940 (test cust out, Feb out, returns netted)', (x->>'total')::numeric = 19940, x::text);
  perform pg_temp.chk('AC3 total excl GST 17600 = total - gst', (r->'excl'->>'total')::numeric = 17600, (r->'excl')::text);
  perform pg_temp.chk('product incl 15300 / excl 13500 (incl. -1500 return, cancelled i11 nets 0)',
    (x->>'product')::numeric = 15300 and (r->'excl'->>'product')::numeric = 13500);
  perform pg_temp.chk('spare (counter only, service bill out) incl 1280 / excl 1100',
    (x->>'spare')::numeric = 1280 and (r->'excl'->>'spare')::numeric = 1100);
  perform pg_temp.chk('amc incl 2360 / excl 2000', (x->>'amc')::numeric = 2360 and (r->'excl'->>'amc')::numeric = 2000);
  perform pg_temp.chk('units = 3 product units (i11 return nets its unit)', (r->>'units')::numeric = 3, r->>'units');
  perform pg_temp.chk('spare_bills 2, amc_bills 1, bills 8 (returns + test cust not counted)',
    (r->>'spare_bills')::int = 2 and (r->>'amc_bills')::int = 1 and (r->>'bills')::int = 8, format('%s/%s/%s', r->>'spare_bills', r->>'amc_bills', r->>'bills'));
  -- collected incl: 11800+1000+1180+0+2360+500+100(capped)-1500 +0-0 = 15440; outstanding = 4000+500 = 4500
  perform pg_temp.chk('collected incl 15440 (overpaid capped, refund netted)', (x->>'collected')::numeric = 15440, x->>'collected');
  perform pg_temp.chk('outstanding incl 4500', (x->>'outstanding')::numeric = 4500, x->>'outstanding');
  perform pg_temp.chk('AC2 collected + outstanding = total (incl)', (x->>'collected')::numeric + (x->>'outstanding')::numeric = (x->>'total')::numeric);
  perform pg_temp.chk('collected + outstanding = total (excl)',
    abs((r->'excl'->>'collected')::numeric + (r->'excl'->>'outstanding')::numeric - (r->'excl'->>'total')::numeric) <= 0.02, (r->'excl')::text);
  perform pg_temp.chk('outstanding excl 4500 (both unpaid bills no GST)', (r->'excl'->>'outstanding')::numeric = 4500);
  perform pg_temp.chk('outstanding_bills 2 (i2, i4; cancelled i11 not counted)', (r->>'outstanding_bills')::int = 2, r->>'outstanding_bills');
  perform pg_temp.chk('can_see_money true for master', (r->>'can_see_money')::boolean);
  perform pg_temp.chk('no targets yet -> []', r->'targets' = '[]'::jsonb);

  -- ── targets ──
  perform pg_temp.as_user(v_master);
  perform public.set_sales_target(date '2026-01-01', 25000, 'incl');
  perform public.set_sales_target(date '2026-02-01', 10000, 'excl');
  perform public.set_sales_target(date '2026-02-01', 12000, 'excl');   -- change: last save wins
  r := public.report_sales_kpi(date '2026-01-01', date '2026-01-31');
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC5 month target: Jan 25000 incl, achieved 19940, set_by name',
    jsonb_array_length(r->'targets') = 1 and (r->'targets'->0->>'amount')::numeric = 25000 and (r->'targets'->0->>'achieved')::numeric = 19940
    and r->'targets'->0->>'basis' = 'incl' and r->'targets'->0->>'set_by_name' like '__TEST_%', (r->'targets')::text);
  perform pg_temp.as_user(v_master);
  r := public.report_sales_kpi(date '2026-01-01', date '2026-12-31');
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC5 year: 2 targets, Feb updated to 12000 excl, achieved 3000 on its own basis',
    jsonb_array_length(r->'targets') = 2 and (r->'targets'->1->>'amount')::numeric = 12000 and (r->'targets'->1->>'achieved')::numeric = 3000
    and r->'targets'->1->>'basis' = 'excl', (r->'targets')::text);
  perform pg_temp.as_user(v_master);
  r := public.report_sales_kpi(date '2026-01-10', date '2026-01-14');
  perform pg_temp.as_pg();
  perform pg_temp.chk('target achieved counts only inside the range (Jan 10-14 = 0)',
    (r->'targets'->0->>'achieved')::numeric = 0, (r->'targets')::text);
  select count(*) into v_n from sales_targets where org_id = v_org;
  perform pg_temp.chk('one row per month (upsert)', v_n = 2, v_n::text);
  perform pg_temp.as_user(v_master);
  perform public.set_sales_target(date '2026-02-01', null, null);
  perform pg_temp.as_pg();
  select count(*) into v_n from sales_targets where org_id = v_org and month = date '2026-02-01';
  perform pg_temp.chk('AC6 null amount removes the target', v_n = 0);

  -- other org master cannot see or touch this org's target
  perform pg_temp.as_user(v_m2);
  r := public.report_sales_kpi(date '2026-01-01', date '2026-01-31');
  perform public.set_sales_target(date '2026-01-01', 1, 'incl');
  perform pg_temp.as_pg();
  perform pg_temp.chk('other org: own figures 0, no foreign target', (r->'incl'->>'total')::numeric = 0 and r->'targets' = '[]'::jsonb);
  perform pg_temp.chk('other org write landed in its own org only',
    (select amount from sales_targets where org_id = v_org and month = date '2026-01-01') = 25000
    and (select amount from sales_targets where org_id = v_org2 and month = date '2026-01-01') = 1);

  -- ── non-master ──
  perform pg_temp.as_user(v_ops);
  r := public.report_sales_kpi(date '2026-01-01', date '2026-01-31');
  perform pg_temp.as_pg();
  perform pg_temp.chk('non-master: sales visible, collected/outstanding null, target visible',
    (r->'incl'->>'total')::numeric = 19940 and r->'incl'->'collected' = 'null'::jsonb and r->'excl'->'outstanding' = 'null'::jsonb
    and r->'outstanding_bills' = 'null'::jsonb and not (r->>'can_see_money')::boolean and jsonb_array_length(r->'targets') = 1);
  begin
    perform pg_temp.as_user(v_ops);
    perform public.set_sales_target(date '2026-03-01', 1000, 'incl');
    v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC6 non-master cannot set a target', v_err like '%only master%', coalesce(v_err, 'no error'));
  begin
    perform pg_temp.as_user(v_tp);
    perform public.report_sales_kpi(date '2026-01-01', date '2026-01-31');
    v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('technician cannot read the report', v_err like '%only staff%', coalesce(v_err, 'no error'));
  begin
    perform pg_temp.as_user(v_ops);
    perform count(*) from public.sales_targets;
    v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('sales_targets table not readable directly', v_err like '%permission denied%', coalesce(v_err, 'no error'));

  -- ── bad input ──
  begin perform pg_temp.as_user(v_master); perform public.set_sales_target(date '2026-03-05', 1000, 'incl'); v_err := null;
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('month not on the 1st rejected', v_err like '%first day%', coalesce(v_err, 'no error'));
  begin perform pg_temp.as_user(v_master); perform public.set_sales_target(date '2026-03-01', 0, 'incl'); v_err := null;
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('amount 0 rejected', v_err like '%more than 0%', coalesce(v_err, 'no error'));
  begin perform pg_temp.as_user(v_master); perform public.set_sales_target(date '2026-03-01', 1000000001, 'incl'); v_err := null;
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('amount over 100 crore rejected', v_err like '%100 crore%', coalesce(v_err, 'no error'));
  begin perform pg_temp.as_user(v_master); perform public.set_sales_target(date '2026-03-01', 1000, 'gross'); v_err := null;
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('bad basis rejected', v_err like '%basis%', coalesce(v_err, 'no error'));
  begin perform pg_temp.as_user(v_master); perform public.report_sales_kpi(date '2026-02-01', date '2026-01-01'); v_err := null;
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('p_to before p_from raises', v_err like '%p_to is before p_from%', coalesce(v_err, 'no error'));

  -- empty period
  perform pg_temp.as_user(v_master);
  r := public.report_sales_kpi(date '2025-06-01', date '2025-06-30');
  perform pg_temp.as_pg();
  perform pg_temp.chk('empty period: zeros, no error', (r->'incl'->>'total')::numeric = 0 and (r->'incl'->>'collected')::numeric = 0 and (r->>'units')::numeric = 0, r::text);

  -- ── grants ──
  perform pg_temp.chk('anon cannot execute either RPC',
    not has_function_privilege('anon', 'public.report_sales_kpi(date,date)', 'execute')
    and not has_function_privilege('anon', 'public.set_sales_target(date,numeric,text)', 'execute'));
  perform pg_temp.chk('authenticated can execute both',
    has_function_privilege('authenticated', 'public.report_sales_kpi(date,date)', 'execute')
    and has_function_privilege('authenticated', 'public.set_sales_target(date,numeric,text)', 'execute'));
  perform pg_temp.chk('anon/authenticated have no table privilege on sales_targets',
    not has_table_privilege('anon', 'public.sales_targets', 'select') and not has_table_privilege('authenticated', 'public.sales_targets', 'select,insert,update,delete'));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
