-- DB tests for 20270128100100_sale_cancellation_reports (C3: AC8 refund-month accounting, AC9 incentive reversal,
-- referral qualification). Needs 20270128100000 and the shared helpers (res/chk/mkuser/as_user/as_pg). Ends in RAISE.
do $t$
declare
  v_org uuid; v_master uuid; v_sales uuid; v_tech uuid; v_tech_id uuid;
  v_c1 uuid; v_c2 uuid; v_c3 uuid; v_c5 uuid; v_c6 uuid;
  v_brand uuid; v_model uuid; v_ro uuid; v_spare uuid;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_tomorrow date := (now() at time zone 'Asia/Kolkata')::date + 1;
  v_past timestamptz := ((now() at time zone 'Asia/Kolkata')::date - 40 + time '12:00') at time zone 'Asia/Kolkata';
  v_pd date;
  r jsonb; k jsonb; v_id uuid; v_err text;
  v_s1 uuid[]; v_s2 uuid; v_s3 uuid; v_s6 uuid;
  v_base jsonb;
begin
  v_pd := (v_past at time zone 'Asia/Kolkata')::date;
  insert into organizations (name) values ('__TEST_sale_cancel_reports') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  update settings set gst_rate = 18, discount_admin_max = 10, discount_tech_max = 10, default_accounts_owner_id = null,
                      prices_include_gst = false, customer_referral_points_enabled = false where org_id = v_org;
  v_master := pg_temp.mkuser('master', v_org);
  v_sales := pg_temp.mkuser('sales_admin', v_org);
  v_tech := pg_temp.mkuser('technician', v_org);
  insert into technicians (org_id, profile_id) values (v_org, v_tech) returning id into v_tech_id;
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ r1', '5553000001') returning id into v_c1;
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ r2', '5553000002') returning id into v_c2;
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ r3', '5553000003') returning id into v_c3;
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ r5 referrer', '5553000005') returning id into v_c5;
  insert into customers (org_id, name, mobile, referred_by_customer_id) values (v_org, '__TEST_ r6', '5553000006', v_c5) returning id into v_c6;
  insert into brands (org_id, name, category) values (v_org, '__TEST_ brand', 'ro') returning id into v_brand;
  insert into models (org_id, brand_id, name) values (v_org, v_brand, '__TEST_ model') returning id into v_model;
  insert into products (org_id, name, category, brand_id, model_id, price, cost_price) values (v_org, '__TEST_ RO', 'ro', v_brand, v_model, 10000, 6000) returning id into v_ro;
  insert into spares (org_id, name, price, cost_price) values (v_org, '__TEST_ filter', 500, 200) returning id into v_spare;
  insert into inventory (org_id, item_type, item_id, stock_qty, location) values (v_org, 'product', v_ro, 50, 'warehouse'), (v_org, 'spare', v_spare, 50, 'warehouse')
    on conflict (org_id, item_type, item_id, location) do update set stock_qty = excluded.stock_qty;
  v_base := jsonb_build_object('spare_items', '[]'::jsonb, 'amc', null, 'discount_percent', 0, 'payment_method', 'cash',
              'product_items', jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 1)), 'payment_followup_date', v_tomorrow);

  -- S1 (r1): RO + 2 spares = 12980 paid, sold by the technician, 40 days ago; cancelled TODAY with 1000 kept
  perform pg_temp.as_user(v_sales);
  r := public.create_sale(v_org, v_c1, v_base || jsonb_build_object('spare_items', jsonb_build_array(jsonb_build_object('item_id', v_spare, 'qty', 2))));
  perform pg_temp.as_pg();
  v_s1 := array[(r ->> 'product_invoice_id')::uuid, (r ->> 'spare_invoice_id')::uuid];
  update invoices set created_at = v_past, sold_by = v_tech where id = any (v_s1);
  update invoice_items set created_at = v_past where invoice_id = any (v_s1);
  -- S2 (r2): 3000 of 11800 paid today, cancelled today with 500 kept
  perform pg_temp.as_user(v_sales);
  r := public.create_sale(v_org, v_c2, v_base, null, 0, null, 3000);
  v_s2 := (r ->> 'product_invoice_id')::uuid;
  -- S3 (r3): 2 ROs today (23600 paid), sold by the technician, NOT cancelled
  r := public.create_sale(v_org, v_c3, v_base || jsonb_build_object('product_items', jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 2))));
  perform pg_temp.as_pg();
  v_s3 := (r ->> 'product_invoice_id')::uuid;
  update invoices set sold_by = v_tech where id = v_s3;

  perform pg_temp.as_user(v_master);
  k := public.report_kpi_tiles(v_pd, v_pd);
  perform pg_temp.chk('baseline: last month shows S1 (2 bills, 12980)', (k #>> '{sales,invoiced,count}')::int = 2 and (k #>> '{sales,invoiced,total}')::numeric = 12980, k #>> '{sales,invoiced}');
  v_id := public.request_sale_cancellation(v_s1[1], 'Not working', '[{"type":"usage","amount":1000,"note":"40 days use"}]');
  perform public.approve_sale_cancellation(v_id, null, 'cash');
  v_id := public.request_sale_cancellation(v_s2, 'Wrong size', '[{"type":"delivery_travel","amount":500,"note":"Trip"}]');
  perform public.approve_sale_cancellation(v_id, null, 'cash');
  perform pg_temp.as_pg();

  -- report base: exact per-bill split adds up to the credit note and the refund
  perform pg_temp.chk('base: S1 return rows today add up to -(12980-1000) billed and -(12980-1000) collected, deductions split by paid',
    (select sum(total) = -11980 and sum(amount_paid) = -11980 and count(*) = 2 and bool_and(is_return)
       from public._report_invoice_base(v_org, public._report_ist_start(v_today), public._report_ist_start(v_today + 1)) where customer_id = v_c1));
  perform pg_temp.chk('base: S2 part-paid return row: billed -11300, collected -2500, GST share',
    (select total = -11300 and amount_paid = -2500 and gst = -round(1800 * 11300 / 11800.0, 2)
       from public._report_invoice_base(v_org, public._report_ist_start(v_today), public._report_ist_start(v_today + 1)) where customer_id = v_c2 and is_return));

  perform pg_temp.as_user(v_master);
  -- AC8 the sale's own month is unchanged
  k := public.report_kpi_tiles(v_pd, v_pd);
  perform pg_temp.chk('AC8 last month unchanged after the cancellation (2 bills, 12980)', (k #>> '{sales,invoiced,count}')::int = 2 and (k #>> '{sales,invoiced,total}')::numeric = 12980
    and (k #>> '{sales,sales_returns,count}')::int = 0, k #>> '{sales,invoiced}');
  r := public.report_pnl(v_pd, v_pd);
  perform pg_temp.chk('AC8 last month P&L unchanged (invoiced 12980, item revenue 11000, cost 6400)',
    (r #>> '{invoiced,total}')::numeric = 12980 and (r #>> '{item_profit,revenue}')::numeric = 11000 and (r #>> '{item_profit,cost}')::numeric = 6400, r::text);
  -- AC8 this month: S2 + S3 billed, S1 + S2 credit notes deducted
  k := public.report_kpi_tiles(v_today, v_today);
  perform pg_temp.chk('AC8 this month: count 2 (S2, S3 — returns never counted), billed 11800+23600-11980-11300 = 12120',
    (k #>> '{sales,invoiced,count}')::int = 2 and (k #>> '{sales,invoiced,total}')::numeric = 12120, k #>> '{sales,invoiced}');
  perform pg_temp.chk('AC8 this month collected: 3000+23600-11980-2500 = 12120',
    (k #>> '{sales,collected,total}')::numeric = 12120, k #>> '{sales,collected}');
  perform pg_temp.chk('AC8 sales_returns block: 2 credit notes, credit 23280, refunded 14480, kept 1500, written off 8800',
    (k #>> '{sales,sales_returns,count}')::int = 2 and (k #>> '{sales,sales_returns,credit_total}')::numeric = 23280
    and (k #>> '{sales,sales_returns,refunded}')::numeric = 14480 and (k #>> '{sales,sales_returns,deductions_kept}')::numeric = 1500
    and (k #>> '{sales,sales_returns,written_off}')::numeric = 8800, k #>> '{sales,sales_returns}');
  perform pg_temp.chk('AC8 units sold this month: 1 + 2 - 1 (S1) - 1 (S2) = 1', (k #>> '{sales,units_sold}')::numeric = 1, k #>> '{sales,units_sold}');
  perform pg_temp.chk('AC7 KPI Outstanding skips the written-off S2 balance', (k #>> '{sales,outstanding,amount}')::numeric = 0, k #>> '{sales,outstanding}');
  r := public.report_pnl(v_today, v_today);
  perform pg_temp.chk('AC8 this month P&L: invoiced 12120, sales_returns refunded 14480, item revenue 10000+20000-11000-10000 = 9000',
    (r #>> '{invoiced,total}')::numeric = 12120 and (r #>> '{sales_returns,refunded}')::numeric = 14480 and (r #>> '{item_profit,revenue}')::numeric = 9000
    and (r #>> '{item_profit,cost}')::numeric = 6000 + 12000 - 6400 - 6000 and (r #>> '{item_profit,missing_cost_count}')::int = 0, r::text);
  r := public.report_sales_service(v_today, v_today);
  perform pg_temp.chk('AC8 sales & service: count 2, total 12120, sales qty 1+2-3-1 = -1',
    (r #>> '{totals,count}')::int = 2 and (r #>> '{totals,total}')::numeric = 12120 and (r #>> '{by_class,sales,qty}')::numeric = -1
    and (r #>> '{by_class,sales,count}')::int = 2, r #>> '{by_class,sales}');
  r := public.report_product_sales(v_today, v_today);
  perform pg_temp.chk('AC8 product sales this month: RO qty 1+2-1-1 = 1, revenue 10000, 2 bills; filter qty -2',
    (select (e ->> 'qty')::int = 1 and (e ->> 'revenue')::numeric = 10000 and (e ->> 'invoice_count')::int = 2 from jsonb_array_elements(r) e where e ->> 'item_type' = 'product')
    and (select (e ->> 'qty')::int = -2 and (e ->> 'revenue')::numeric = -1000 and (e ->> 'invoice_count')::int = 0 from jsonb_array_elements(r) e where e ->> 'item_type' = 'spare'), r::text);
  r := public.report_top_customers(v_today, v_today, 10);
  perform pg_temp.chk('AC8 top customers this month: r3 and r2 (500 kept), not r1 (only a return)',
    r::text like '%' || v_c3 || '%' and r::text like '%' || v_c2 || '%' and r::text not like '%' || v_c1 || '%', r::text);
  r := public.report_top_customers(v_pd, v_pd, 10);
  perform pg_temp.chk('AC8 top customers last month: r1 still there with 12980', r::text like '%' || v_c1 || '%' and r::text like '%12980%', r::text);
  r := public.report_customer_totals(v_today, v_today);
  perform pg_temp.chk('AC8 buying customers this month: 2 (r3, r2 net 500), not r1', (r ->> 'buying_customers')::int = 2, r::text);

  -- AC9 technician attributed sales
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC9 last month keeps S1 (11000)', public.technician_attributed_sales(v_org, v_tech_id, v_pd) = 11000,
    public.technician_attributed_sales(v_org, v_tech_id, v_pd)::text);
  perform pg_temp.chk('AC9 this month: S3 20000 - cancelled S1 11000 = 9000', public.technician_attributed_sales(v_org, v_tech_id, v_today) = 9000,
    public.technician_attributed_sales(v_org, v_tech_id, v_today)::text);

  insert into organizations (name) values ('__TEST_sale_cancel_reports other') returning id into v_id;
  perform pg_temp.chk('AC9 clients cannot call technician_attributed_sales at all',
    not has_function_privilege('authenticated', 'public.technician_attributed_sales(uuid,uuid,date)', 'execute')
    and not has_function_privilege('anon', 'public.technician_attributed_sales(uuid,uuid,date)', 'execute'));
  perform set_config('request.jwt.claims', json_build_object('sub', v_master, 'role', 'authenticated')::text, true);
  perform pg_temp.chk('AC9 with a user identity, another organisation gets 0, own organisation 9000',
    public.technician_attributed_sales(v_id, v_tech_id, v_today) = 0 and public.technician_attributed_sales(v_org, v_tech_id, v_today) = 9000);
  perform pg_temp.as_pg();

  -- referral qualification
  perform pg_temp.chk('referral: a customer whose only sale is cancelled has no qualifying event / history',
    (select count(*) = 0 from public.first_qualifying_event_for_customer(v_c1)) and not public.customer_has_qualifying_history(v_c1));
  perform pg_temp.as_user(v_sales);
  r := public.create_sale(v_org, v_c6, v_base);
  v_s6 := (r ->> 'product_invoice_id')::uuid;
  perform pg_temp.as_user(v_master);
  v_id := public.request_sale_cancellation(v_s6, 'Returned');
  perform public.approve_sale_cancellation(v_id, null, 'cash');
  perform pg_temp.as_pg();
  update settings set customer_referral_points_enabled = true, customer_referral_points = 10 where org_id = v_org;
  perform public._maybe_award_customer_referral(v_c6);
  perform pg_temp.chk('referral: a cancelled paid bill does not earn the referrer points',
    not exists (select 1 from referral_points where customer_id = v_c5 and source = 'customer_referral'));

  -- grants
  perform pg_temp.chk('grants: new/rebuilt internal report helpers not callable by any client role',
    (select bool_and(not has_function_privilege('authenticated', p.oid, 'execute') and not has_function_privilege('anon', p.oid, 'execute'))
       from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('_report_invoice_base', '_sales_return_lines', '_sales_returns_summary')));
  perform pg_temp.chk('grants: report RPCs still callable by authenticated, not anon',
    (select bool_and(has_function_privilege('authenticated', p.oid, 'execute') and not has_function_privilege('anon', p.oid, 'execute'))
       from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('report_kpi_tiles', 'report_pnl', 'report_sales_service', 'report_top_customers', 'report_customer_totals', 'report_product_sales')));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
