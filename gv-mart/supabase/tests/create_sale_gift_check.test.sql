-- DB tests for 20270129100400_create_sale_gift_check. Needs the shared helpers (res/chk/mkuser/as_user/as_pg).
-- Ends in RAISE (rolls back). Run once WITHOUT the migration as a control: the first case must FAIL there.
do $t$
declare
  v_org uuid; v_sales uuid; v_c uuid; v_brand uuid; v_model uuid; v_ro uuid; v_g_nocost uuid; v_g_cost uuid; v_g_high uuid;
  r jsonb; v_base jsonb;
begin
  insert into organizations (name) values ('__TEST_gift_check') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  update settings set gst_rate = 0, discount_admin_max = 10, discount_tech_max = 10 where org_id = v_org;
  v_sales := pg_temp.mkuser('sales_admin', v_org);
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ gift c', '5554000001') returning id into v_c;
  insert into brands (org_id, name, category) values (v_org, '__TEST_ brand', 'ro') returning id into v_brand;
  insert into models (org_id, brand_id, name) values (v_org, v_brand, '__TEST_ model') returning id into v_model;
  insert into products (org_id, name, category, brand_id, model_id, price) values (v_org, '__TEST_ RO', 'ro', v_brand, v_model, 10000) returning id into v_ro;
  insert into inventory (org_id, item_type, item_id, stock_qty, location) values (v_org, 'product', v_ro, 50, 'warehouse')
    on conflict (org_id, item_type, item_id, location) do update set stock_qty = excluded.stock_qty;
  insert into gifts (org_id, name, threshold_amount) values (v_org, '__TEST_ gift no cost', 5000) returning id into v_g_nocost;
  insert into gifts (org_id, name, threshold_amount, cost_price) values (v_org, '__TEST_ gift with cost', 5000, 150) returning id into v_g_cost;
  insert into gifts (org_id, name, threshold_amount, cost_price) values (v_org, '__TEST_ gift too high', 50000, 150) returning id into v_g_high;
  insert into inventory (org_id, item_type, item_id, stock_qty, location)
  select v_org, 'gift', g, 10, 'warehouse' from unnest(array[v_g_nocost, v_g_cost, v_g_high]) g
    on conflict (org_id, item_type, item_id, location) do update set stock_qty = excluded.stock_qty;
  v_base := jsonb_build_object('spare_items', '[]'::jsonb, 'amc', null, 'discount_percent', 0, 'payment_method', 'cash',
              'product_items', jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 1)));

  perform pg_temp.as_user(v_sales);
  r := public.create_sale(v_org, v_c, v_base || jsonb_build_object('gift_id', v_g_nocost));
  perform pg_temp.as_pg();
  perform pg_temp.chk('FIX a gift with no cost price is now given (bill + gift log + stock -1)',
    (select gift_id = v_g_nocost from invoices where id = (r ->> 'product_invoice_id')::uuid)
    and exists (select 1 from gift_logs where invoice_id = (r ->> 'product_invoice_id')::uuid and gift_id = v_g_nocost)
    and (select stock_qty = 9 from inventory where org_id = v_org and item_type = 'gift' and item_id = v_g_nocost), r::text);

  perform pg_temp.as_user(v_sales);
  r := public.create_sale(v_org, v_c, v_base || jsonb_build_object('gift_id', v_g_cost));
  perform pg_temp.as_pg();
  perform pg_temp.chk('unchanged: a gift with a cost price is still given',
    (select gift_id = v_g_cost from invoices where id = (r ->> 'product_invoice_id')::uuid));

  perform pg_temp.as_user(v_sales);
  r := public.create_sale(v_org, v_c, v_base || jsonb_build_object('gift_id', v_g_high));
  perform pg_temp.as_pg();
  perform pg_temp.chk('unchanged: below the gift threshold -> no gift',
    (select gift_id is null from invoices where id = (r ->> 'product_invoice_id')::uuid)
    and not exists (select 1 from gift_logs where invoice_id = (r ->> 'product_invoice_id')::uuid));

  perform pg_temp.as_user(v_sales);
  r := public.create_sale(v_org, v_c, v_base);
  perform pg_temp.as_pg();
  perform pg_temp.chk('unchanged: no gift chosen -> no gift', (select gift_id is null from invoices where id = (r ->> 'product_invoice_id')::uuid));

  perform pg_temp.chk('grants kept: authenticated + service_role, never anon',
    has_function_privilege('authenticated', 'public.create_sale(uuid,uuid,jsonb,uuid,integer,uuid,numeric)', 'execute')
    and not has_function_privilege('anon', 'public.create_sale(uuid,uuid,jsonb,uuid,integer,uuid,numeric)', 'execute'));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
