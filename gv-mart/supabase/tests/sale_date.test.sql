-- DB tests for 20270318100000_sale_date. Maps to build-docs/features/sale-date.md AC1-AC6. Shared helpers
-- (res/chk/mkuser/as_user/as_pg/sale) first, as for serial_numbers.test.sql. Ends in RAISE (rolls back).
-- The 100-days-back cases need today to be at least 100 days after 1 April.
do $t$
declare
  v_org uuid; v_master uuid; v_sales uuid; v_c uuid; v_a uuid; v_brand uuid; v_model uuid; v_ro uuid; v_spare uuid; v_plan uuid;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_fy_start date := make_date(extract(year from (now() at time zone 'Asia/Kolkata'))::int - case when extract(month from (now() at time zone 'Asia/Kolkata')) < 4 then 1 else 0 end, 4, 1);
  v_base jsonb; v_full jsonb; r jsonb; v_ids uuid[]; v_w public.warranties; v_k public.amc_contracts; v_n int;
begin
  insert into organizations (name) values ('__TEST_sale_date') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  v_master := pg_temp.mkuser('master', v_org);
  v_sales := pg_temp.mkuser('sales_admin', v_org);
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ sd', '5551500001') returning id into v_c;
  select id into v_a from addresses where customer_id = v_c limit 1;
  if v_a is null then insert into addresses (org_id, customer_id, area, is_primary) values (v_org, v_c, '__TEST_ area', true) returning id into v_a; end if;
  insert into brands (org_id, name, category) values (v_org, '__TEST_ brand', 'ro') returning id into v_brand;
  insert into models (org_id, brand_id, name) values (v_org, v_brand, '__TEST_ model') returning id into v_model;
  insert into products (org_id, name, category, brand_id, model_id, price, warranty_months) values (v_org, '__TEST_ RO', 'ro', v_brand, v_model, 10000, 12) returning id into v_ro;
  insert into spares (org_id, name, price) values (v_org, '__TEST_ filter', 500) returning id into v_spare;
  insert into amc_plans (org_id, name, years, price, price_per_year, visits_per_year) values (v_org, '__TEST_ Gold', 4, 4000, 1000, 3) returning id into v_plan;
  insert into inventory (org_id, item_type, item_id, stock_qty, location) values (v_org, 'product', v_ro, 100, 'warehouse'), (v_org, 'spare', v_spare, 100, 'warehouse');
  v_base := jsonb_build_object('spare_items', '[]'::jsonb, 'amc', null, 'discount_percent', 0, 'payment_method', 'cash',
    'product_items', jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 1, 'warranty', true)));
  v_full := v_base || jsonb_build_object('spare_items', jsonb_build_array(jsonb_build_object('item_id', v_spare, 'qty', 1)),
    'amc', jsonb_build_object('product_id', v_ro, 'plan_id', v_plan));

  -- AC1: no date, null date and today's date are all the same as before
  r := pg_temp.sale(v_sales, v_org, v_c, v_full);
  v_ids := array[(r ->> 'product_invoice_id')::uuid, (r ->> 'spare_invoice_id')::uuid, (r ->> 'amc_invoice_id')::uuid];
  perform pg_temp.chk('AC1 no date -> 3 bills dated now', (select count(*) = 3 and bool_and(created_at = now() and entered_at = now()) from invoices where id = any (v_ids)), coalesce(r ->> 'error', ''));
  perform pg_temp.chk('AC1 no date -> warranty + AMC start today, 4 warranty visits, no AMC visit skipped',
    (select start_date = v_today from warranties where invoice_id = v_ids[1]) and (select start_date = v_today and visits_skipped = '{}' from amc_contracts where invoice_id = v_ids[3])
    and (select count(*) = 4 from service_tickets t join warranties w on w.id = t.warranty_id where w.invoice_id = v_ids[1]));
  r := pg_temp.sale(v_sales, v_org, v_c, v_base || '{"sale_date": null}');
  perform pg_temp.chk('AC1 null date = today', (select created_at = now() from invoices where id = (r ->> 'product_invoice_id')::uuid), coalesce(r ->> 'error', ''));
  r := pg_temp.sale(v_sales, v_org, v_c, v_base || jsonb_build_object('sale_date', v_today));
  perform pg_temp.chk('AC1 today sent = today', (select created_at = now() from invoices where id = (r ->> 'product_invoice_id')::uuid), coalesce(r ->> 'error', ''));

  -- AC2, AC5, AC6: yesterday, product + spare + 4-year AMC, by a sales admin
  r := pg_temp.sale(v_sales, v_org, v_c, v_full || jsonb_build_object('sale_date', v_today - 1));
  v_ids := array[(r ->> 'product_invoice_id')::uuid, (r ->> 'spare_invoice_id')::uuid, (r ->> 'amc_invoice_id')::uuid];
  perform pg_temp.chk('AC2 the 3 bills carry yesterday, one shared time (sale cancel groups on it)',
    (select count(*) = 3 and count(distinct created_at) = 1 and bool_and((created_at at time zone 'Asia/Kolkata')::date = v_today - 1) from invoices where id = any (v_ids)), coalesce(r ->> 'error', ''));
  perform pg_temp.chk('AC2 bill lines carry the same date (reports count by line)',
    (select count(*) = 2 and bool_and(ii.created_at = i.created_at) from invoice_items ii join invoices i on i.id = ii.invoice_id where i.id = any (v_ids)));
  select * into v_w from warranties where invoice_id = v_ids[1];
  perform pg_temp.chk('AC2 warranty yesterday -> +12 months', v_w.start_date = v_today - 1 and v_w.expiry_date = (v_today - 1 + interval '12 months')::date);
  select * into v_k from amc_contracts where invoice_id = v_ids[3];
  perform pg_temp.chk('AC2 AMC yesterday -> +4 years', v_k.start_date = v_today - 1 and v_k.expiry_date = (v_today - 1 + interval '4 years')::date, v_k.expiry_date::text);
  perform pg_temp.chk('AC2 no visit before today', not exists (select 1 from appointments a join service_tickets t on t.id = a.ticket_id
    where (t.contract_id = v_k.id or t.warranty_id = v_w.id) and (a.scheduled_at at time zone 'Asia/Kolkata')::date < v_today));
  select count(*) into v_n from service_tickets where contract_id = v_k.id;
  perform pg_temp.chk('AC2 every AMC visit is either made or recorded as skipped', v_n + cardinality(v_k.visits_skipped) = 12 and v_n >= 11, v_n || ' made, skipped ' || v_k.visits_skipped::text);
  perform pg_temp.chk('AC5 customer unit has the chosen purchase date', (select count(*) = 1 and bool_and(u.purchase_date = v_today - 1)
    from customer_installed_products u join invoice_items ii on ii.id = u.invoice_item_id where ii.invoice_id = v_ids[1]));
  perform pg_temp.chk('AC6 entered_at is the real time', (select bool_and(entered_at = now()) from invoices where id = any (v_ids)));

  -- AC3: 100 days back (master): warranty visit 1 is past and not made, numbers of the others are kept
  r := pg_temp.sale(v_master, v_org, v_c, v_base || jsonb_build_object('sale_date', v_today - 100));
  select * into v_w from warranties where invoice_id = (r ->> 'product_invoice_id')::uuid;
  perform pg_temp.chk('AC3 past warranty visit not made, others keep their numbers',
    (select array_agg(name_of_complaint order by name_of_complaint) from service_tickets where warranty_id = v_w.id)
      = array['Warranty scheduled service 2 of 4', 'Warranty scheduled service 3 of 4', 'Warranty scheduled service 4 of 4'], coalesce(r ->> 'error', ''));
  perform pg_temp.chk('AC3 next service date = first visit made', v_w.next_service_date >= v_today
    and v_w.next_service_date = (select min((a.scheduled_at at time zone 'Asia/Kolkata')::date) from appointments a join service_tickets t on t.id = a.ticket_id where t.warranty_id = v_w.id), v_w.next_service_date::text);

  -- AC4: limits
  r := pg_temp.sale(v_sales, v_org, v_c, v_base || jsonb_build_object('sale_date', v_today - 30));
  perform pg_temp.chk('AC4 sales admin 30 days back: allowed', not r ? 'error', coalesce(r ->> 'error', ''));
  r := pg_temp.sale(v_sales, v_org, v_c, v_base || jsonb_build_object('sale_date', v_today - 31));
  perform pg_temp.chk('AC4 sales admin 31 days back: refused', r ->> 'error' like '%more than 30 days back%', coalesce(r ->> 'error', 'no error'));
  r := pg_temp.sale(v_master, v_org, v_c, v_base || jsonb_build_object('sale_date', v_today - 31));
  perform pg_temp.chk('AC4 master 31 days back: allowed', not r ? 'error', coalesce(r ->> 'error', ''));
  r := pg_temp.sale(v_master, v_org, v_c, v_base || jsonb_build_object('sale_date', v_fy_start));
  perform pg_temp.chk('AC4 master 1 April: allowed, this year''s number', (select invoice_fy = _fy_label(now()) from invoices where id = (r ->> 'product_invoice_id')::uuid), coalesce(r ->> 'error', ''));
  r := pg_temp.sale(v_master, v_org, v_c, v_base || jsonb_build_object('sale_date', v_fy_start - 1));
  perform pg_temp.chk('AC4 master 31 March: refused', r ->> 'error' like '%earlier financial year%', coalesce(r ->> 'error', 'no error'));
  r := pg_temp.sale(v_master, v_org, v_c, v_base || jsonb_build_object('sale_date', v_today + 1));
  perform pg_temp.chk('future date: refused', r ->> 'error' like '%in the future%', coalesce(r ->> 'error', 'no error'));
  r := pg_temp.sale(v_master, v_org, v_c, v_base || '{"sale_date": "31/12/zz"}');
  perform pg_temp.chk('bad date text: refused', r ? 'error', coalesce(r ->> 'error', 'no error'));

  -- delivery still works on a back-dated sale and is planned from today
  r := pg_temp.sale(v_sales, v_org, v_c, v_base || jsonb_build_object('sale_date', v_today - 1,
    'product_items', jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 1, 'delivery', true)),
    'delivery', jsonb_build_object('date', v_today, 'time', '10:00', 'address_id', v_a, 'charge', 0)));
  perform pg_temp.chk('back-dated sale delivered today', r ->> 'delivery_ticket_id' is not null, coalesce(r ->> 'error', ''));

  perform pg_temp.chk('grants: helper not callable by app users, create_sale one overload, anon no',
    (select count(*) = 1 and bool_and(not has_function_privilege('authenticated', oid, 'execute') and not has_function_privilege('anon', oid, 'execute')) from pg_proc where pronamespace = 'public'::regnamespace and proname = '_sale_create_line_invoice')
    and (select count(*) = 1 and bool_and(not has_function_privilege('anon', oid, 'execute') and has_function_privilege('authenticated', oid, 'execute')) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'create_sale'));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
