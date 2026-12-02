-- DB tests for 20270124100000_payment_followup_tasks. Run in the SAME request as the migration body (no begin/commit),
-- after the shared helpers (res/chk/mkuser/as_user/as_pg/sale from sale_delivery.test.sql); ends in RAISE (rolls back).
do $t$
declare
  v_org uuid; v_master uuid; v_sales uuid; v_c1 uuid; v_c2 uuid; v_c3 uuid; v_brand uuid; v_model uuid; v_ro uuid; v_spare uuid;
  v_tomorrow date := (now() at time zone 'Asia/Kolkata')::date + 1;
  r jsonb; v_inv uuid; v_n integer; v_base jsonb;
begin
  insert into organizations (name) values ('__TEST_payment_followup') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  update settings set gst_rate = 0, prices_include_gst = false, discount_admin_max = 10, discount_tech_max = 10,
         min_outstanding_balance = 50, min_outstanding_days = 3, default_accounts_owner_id = null where org_id = v_org;
  v_master := pg_temp.mkuser('master', v_org);
  v_sales := pg_temp.mkuser('sales_admin', v_org);
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ pf c1', '5550800001') returning id into v_c1;
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ pf c2', '5550800002') returning id into v_c2;
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ pf c3', '5550800003') returning id into v_c3;
  insert into brands (org_id, name, category) values (v_org, '__TEST_ brand', 'ro') returning id into v_brand;
  insert into models (org_id, brand_id, name) values (v_org, v_brand, '__TEST_ model') returning id into v_model;
  insert into products (org_id, name, category, brand_id, model_id, price) values (v_org, '__TEST_ RO', 'ro', v_brand, v_model, 10000) returning id into v_ro;
  insert into spares (org_id, name, price) values (v_org, '__TEST_ spare', 1000) returning id into v_spare;
  insert into inventory (org_id, item_type, item_id, stock_qty, location) values (v_org, 'product', v_ro, 50, 'warehouse'), (v_org, 'spare', v_spare, 50, 'warehouse');
  v_base := jsonb_build_object('spare_items', '[]'::jsonb, 'amc', null, 'discount_percent', 0, 'payment_method', 'cash',
              'product_items', jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 1)));

  perform pg_temp.chk('create_sale: one overload, authenticated yes, anon no',
    (select count(*) = 1 and bool_and(has_function_privilege('authenticated', oid, 'execute') and not has_function_privilege('anon', oid, 'execute'))
       from pg_proc where pronamespace = 'public'::regnamespace and proname = 'create_sale'));
  perform pg_temp.chk('trigger fn not callable by anon/authenticated',
    not has_function_privilege('anon', 'public._close_payment_followups_when_paid()', 'execute')
    and not has_function_privilege('authenticated', 'public._close_payment_followups_when_paid()', 'execute'));

  -- AC1 fully paid: no date asked, a date sent is ignored, no task
  perform pg_temp.as_user(v_sales);
  r := public.create_sale(v_org, v_c1, v_base || jsonb_build_object('payment_followup_date', v_tomorrow));
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC1 fully paid sale: no follow-up task',
    not exists (select 1 from tasks where ref_type = 'invoice_payment_followup' and ref_id = (r ->> 'product_invoice_id')::uuid));

  -- AC5 part-paid without a date / with a past date -> refused
  r := pg_temp.sale(v_sales, v_org, v_c1, v_base);
  perform pg_temp.chk('AC1/AC5 fully paid still fine without a date', not r ? 'error', coalesce(r ->> 'error', ''));
  perform pg_temp.as_user(v_sales);
  begin
    r := public.create_sale(v_org, v_c1, v_base, null, 0, null, 4000);
    r := jsonb_build_object('error', 'no error');
  exception when others then r := jsonb_build_object('error', sqlerrm);
  end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC5 part-paid without a date -> refused', r ->> 'error' like '%follow-up date is required%', r ->> 'error');
  perform pg_temp.as_user(v_sales);
  begin
    r := public.create_sale(v_org, v_c1, v_base || jsonb_build_object('payment_followup_date', v_tomorrow - 2), null, 0, null, 4000);
    r := jsonb_build_object('error', 'no error');
  exception when others then r := jsonb_build_object('error', sqlerrm);
  end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC5 past follow-up date -> refused', r ->> 'error' like '%is in the past%', r ->> 'error');

  -- AC2 sales person, part-paid 4000 of 10000 -> task for them + master, due tomorrow, linked to the bill
  perform pg_temp.as_user(v_sales);
  r := public.create_sale(v_org, v_c1, v_base || jsonb_build_object('payment_followup_date', v_tomorrow), null, 0, null, 4000);
  perform pg_temp.as_pg();
  v_inv := (r ->> 'product_invoice_id')::uuid;
  perform pg_temp.chk('AC2 sales person bill: 2 tasks (sales person + master), due tomorrow, open',
    (select count(*) = 2 and bool_and(due_date = v_tomorrow and status = 'open' and assigned_by = v_sales)
            and count(*) filter (where assignee_id = v_sales) = 1 and count(*) filter (where assignee_id = v_master) = 1
       from tasks where ref_type = 'invoice_payment_followup' and ref_id = v_inv));
  perform pg_temp.chk('AC2 title shows the balance due (6000.00) and the customer',
    (select bool_and(title like 'Collect 6000.00 from __TEST_ pf c1 — bill %') from tasks where ref_type = 'invoice_payment_followup' and ref_id = v_inv),
    (select min(title) from tasks where ref_type = 'invoice_payment_followup' and ref_id = v_inv));

  -- AC3 a part payment later keeps them open; paying in full closes them
  update invoices set amount_paid = amount_paid + 1000, payment_status = public._derive_payment_status(amount_paid + 1000, total) where id = v_inv;
  perform pg_temp.chk('AC3 another part payment: tasks stay open',
    (select bool_and(status = 'open') from tasks where ref_type = 'invoice_payment_followup' and ref_id = v_inv));
  update invoices set amount_paid = total, payment_status = 'paid' where id = v_inv;
  perform pg_temp.chk('AC3 paid in full: both tasks done, completed_at set',
    (select bool_and(status = 'done' and completed_at is not null) from tasks where ref_type = 'invoice_payment_followup' and ref_id = v_inv),
    (select string_agg(status::text || '/' || coalesce(status_reason, 'null') || '/' || coalesce(completed_at::text, 'null'), '; ') from tasks where ref_type = 'invoice_payment_followup' and ref_id = v_inv)
      || ' inv=' || (select payment_status::text || ' ' || amount_paid::text || '/' || total::text from invoices where id = v_inv));

  -- edge: ₹1 or less left (rounding) -> no date needed, no task
  r := pg_temp.sale(v_sales, v_org, v_c1, v_base);
  perform pg_temp.as_user(v_sales);
  begin
    r := public.create_sale(v_org, v_c1, v_base, null, 0, null, 9999);
  exception when others then r := jsonb_build_object('error', sqlerrm);
  end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('edge: ₹1 short (rounding) -> no date needed, no task',
    not r ? 'error' and not exists (select 1 from tasks where ref_type = 'invoice_payment_followup' and ref_id = (r ->> 'product_invoice_id')::uuid),
    coalesce(r ->> 'error', ''));

  -- AC2 master makes the bill -> one task only
  perform pg_temp.as_user(v_master);
  r := public.create_sale(v_org, v_c2, v_base || jsonb_build_object('payment_followup_date', v_tomorrow), null, 0, null, 0);
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC2 master bill, ₹0 collected: one task, for the master',
    (select count(*) = 1 and bool_and(assignee_id = v_master) from tasks where ref_type = 'invoice_payment_followup' and ref_id = (r ->> 'product_invoice_id')::uuid));

  -- two bills in one sale (spare 1000 + product 10000), 500 collected -> both still owe money -> 2 bills x 2 people
  perform pg_temp.as_user(v_sales);
  r := public.create_sale(v_org, v_c1, v_base || jsonb_build_object('payment_followup_date', v_tomorrow,
         'spare_items', jsonb_build_array(jsonb_build_object('item_id', v_spare, 'qty', 1))), null, 0, null, 500);
  perform pg_temp.as_pg();
  select count(*) into v_n from tasks where ref_type = 'invoice_payment_followup'
     and ref_id in ((r ->> 'spare_invoice_id')::uuid, (r ->> 'product_invoice_id')::uuid);
  perform pg_temp.chk('two part-paid bills in one sale: one task per bill per person (4)', v_n = 4, v_n::text);

  -- AC4 daily sync: no NEW customer task while a per-bill follow-up is open; a customer without one still gets it
  update invoices set created_at = now() - interval '10 days' where org_id = v_org;
  insert into invoices (org_id, customer_id, type, subtotal, discount, gst, total, payment_method, payment_status, amount_paid)
  values (v_org, v_c3, 'spare', 900, 0, 0, 900, 'cash', 'due', 0);
  update invoices set created_at = now() - interval '10 days' where customer_id = v_c3;
  perform pg_temp.as_user(v_master);
  perform public.refresh_outstanding_tasks();  -- master Refresh path (the cron path is blocked by a pre-existing guard bug)
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC4 sync skips customers with an open per-bill follow-up (c1, c2)',
    not exists (select 1 from tasks where org_id = v_org and ref_type = 'customer_outstanding' and ref_id in (v_c1, v_c2)));
  perform pg_temp.chk('AC4 sync still opens a task for a customer without one (c3)',
    exists (select 1 from tasks where org_id = v_org and ref_type = 'customer_outstanding' and ref_id = v_c3 and status = 'open'));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
