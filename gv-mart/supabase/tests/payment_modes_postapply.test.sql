-- DB tests for 20270127100100_payment_modes, part 2: AFTER both files are applied (card/cheque enum values committed).
-- Shared helpers first; ends in RAISE (rolls back).
do $t$
declare
  v_org uuid; v_master uuid; v_sales uuid; v_c uuid; v_brand uuid; v_model uuid; v_ro uuid;
  v_tomorrow date := (now() at time zone 'Asia/Kolkata')::date + 1;
  r jsonb; v_inv uuid; v_base jsonb; v_chq cheque_clearances;
begin
  insert into organizations (name) values ('__TEST_payment_modes2') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  update settings set gst_rate = 0, discount_admin_max = 10, discount_tech_max = 10, default_accounts_owner_id = null where org_id = v_org;
  v_master := pg_temp.mkuser('master', v_org);
  v_sales := pg_temp.mkuser('sales_admin', v_org);
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ pm2 c1', '5551100001') returning id into v_c;
  insert into brands (org_id, name, category) values (v_org, '__TEST_ brand', 'ro') returning id into v_brand;
  insert into models (org_id, brand_id, name) values (v_org, v_brand, '__TEST_ model') returning id into v_model;
  insert into products (org_id, name, category, brand_id, model_id, price) values (v_org, '__TEST_ RO', 'ro', v_brand, v_model, 10000) returning id into v_ro;
  insert into inventory (org_id, item_type, item_id, stock_qty, location) values (v_org, 'product', v_ro, 50, 'warehouse');
  v_base := jsonb_build_object('spare_items', '[]'::jsonb, 'amc', null, 'discount_percent', 0, 'payment_followup_date', v_tomorrow,
              'product_items', jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 1)));

  -- AC2 enforced on the real save path
  r := pg_temp.sale(v_sales, v_org, v_c, v_base || jsonb_build_object('payment_method', 'card', 'txn_id', 'APPR9', 'payment_description', '12'));
  perform pg_temp.chk('AC2 New Sale by card with a bad last 4 -> refused', r ->> 'error' like '%last 4 digits%', coalesce(r ->> 'error', 'no error'));
  r := pg_temp.sale(v_sales, v_org, v_c, v_base || jsonb_build_object('payment_method', 'card', 'txn_id', 'APPR9', 'payment_description', '4321'));
  perform pg_temp.chk('AC2 New Sale by card with ref + last 4 -> saved with both',
    (select payment_method::text = 'card' and txn_id = 'APPR9' and payment_description = '4321' from invoices where id = (r ->> 'product_invoice_id')::uuid),
    coalesce(r ->> 'error', ''));
  r := pg_temp.sale(v_sales, v_org, v_c, v_base || jsonb_build_object('payment_method', 'cheque', 'txn_id', '', 'payment_description', 'SBI'));
  perform pg_temp.chk('AC2 New Sale by cheque without number -> refused', r ->> 'error' like '%cheque number%', coalesce(r ->> 'error', 'no error'));

  -- AC3 cheque at billing: 7000 of 10000 by cheque -> clearance row for 7000 (the final amount_paid) at commit
  perform pg_temp.as_user(v_sales);
  r := public.create_sale(v_org, v_c, v_base || jsonb_build_object('payment_method', 'cheque', 'txn_id', '000777', 'payment_description', 'Canara'), null, 0, null, 7000);
  perform pg_temp.as_pg();
  v_inv := (r ->> 'product_invoice_id')::uuid;
  set constraints zz_invoice_cheque_taken immediate;
  set constraints zz_invoice_cheque_taken deferred;
  select * into v_chq from cheque_clearances where invoice_id = v_inv and payment_id is null;
  perform pg_temp.chk('AC3 cheque at billing -> one pending row for the amount actually paid (7000), taker = sales person',
    v_chq.id is not null and v_chq.amount = 7000 and v_chq.cheque_no = '000777' and v_chq.bank = 'Canara' and v_chq.taken_by = v_sales and v_chq.status = 'pending',
    coalesce(v_chq.amount::text, 'none'));
  perform pg_temp.chk('AC3 its tasks: sales person + master',
    (select count(*) = 2 from tasks where ref_type = 'cheque_clearance' and ref_id = v_chq.id));

  perform pg_temp.as_user(v_sales);
  begin
    perform public.record_additional_payment(v_org, v_inv, 1, 'card', 'X', 'abcd');
    r := jsonb_build_object('error', 'no error');
  exception when others then r := jsonb_build_object('error', sqlerrm);
  end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC2 later card payment with bad last 4 -> refused (balance 3000 left)', r ->> 'error' like '%last 4 digits%', r ->> 'error');


  -- AC3/AC5 cheque as a later payment -> its own row, linked to the payment
  perform pg_temp.as_user(v_sales);
  perform public.record_additional_payment(v_org, v_inv, 3000, 'cheque', '000778', 'Canara');
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC3 later cheque payment -> second clearance row linked to the payment row',
    exists (select 1 from cheque_clearances cc join payments p on p.id = cc.payment_id
             where cc.invoice_id = v_inv and cc.amount = 3000 and cc.cheque_no = '000778' and p.gateway_reference = '000778'));
  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
