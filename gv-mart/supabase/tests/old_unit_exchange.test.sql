-- DB tests for 20270131100000_old_unit_exchange. Shared helpers (res/chk/mkuser/as_user/as_pg/sale) first; run in the SAME
-- request as the migration body (rehearsal) or alone after apply. Ends in RAISE (rolls back).
do $t$
declare
  v_org uuid; v_master uuid; v_sales uuid; v_tech_user uuid; v_tech2_user uuid; v_tech uuid; v_tech2 uuid;
  v_c uuid; v_a uuid; v_brand uuid; v_model uuid; v_ro uuid; v_spare uuid; v_lead uuid; v_src_ticket uuid;
  v_tomorrow date := (now() at time zone 'Asia/Kolkata')::date + 1;
  r jsonb; v_inv invoices; v_ti trade_ins; v_err text; v_base jsonb; v_ex jsonb; v_n int;
begin
  insert into organizations (name) values ('__TEST_old_unit_exchange') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  update settings set gst_rate = 18, prices_include_gst = false, discount_admin_max = 10, discount_tech_max = 10 where org_id = v_org;
  v_master := pg_temp.mkuser('master', v_org);
  v_sales := pg_temp.mkuser('sales_admin', v_org);
  v_tech_user := pg_temp.mkuser('technician', v_org);
  v_tech2_user := pg_temp.mkuser('technician', v_org);
  insert into technicians (org_id, profile_id, is_active) values (v_org, v_tech_user, true) returning id into v_tech;
  insert into technicians (org_id, profile_id, is_active) values (v_org, v_tech2_user, true) returning id into v_tech2;
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ ex c1', '5551300001') returning id into v_c;
  select id into v_a from addresses where customer_id = v_c limit 1;
  if v_a is null then insert into addresses (org_id, customer_id, area, is_primary) values (v_org, v_c, '__TEST_ area', true) returning id into v_a; end if;
  insert into brands (org_id, name, category) values (v_org, '__TEST_ brand', 'ro') returning id into v_brand;
  insert into models (org_id, brand_id, name) values (v_org, v_brand, '__TEST_ model') returning id into v_model;
  insert into products (org_id, name, category, brand_id, model_id, price) values (v_org, '__TEST_ RO', 'ro', v_brand, v_model, 10000) returning id into v_ro;
  insert into spares (org_id, name, price) values (v_org, '__TEST_ spare', 500) returning id into v_spare;
  insert into inventory (org_id, item_type, item_id, stock_qty, location) values (v_org, 'product', v_ro, 50, 'warehouse'), (v_org, 'spare', v_spare, 50, 'warehouse');
  v_base := jsonb_build_object('spare_items', '[]'::jsonb, 'amc', null, 'discount_percent', 0, 'payment_method', 'cash',
              'product_items', jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 1)));
  v_ex := jsonb_build_object('description', ' Kent Grand (old) ', 'serial', 'SN-1', 'condition', 'not_working', 'value', 2000);

  -- refusals
  r := pg_temp.sale(v_sales, v_org, v_c, v_base || jsonb_build_object('product_items', '[]'::jsonb,
         'spare_items', jsonb_build_array(jsonb_build_object('item_id', v_spare, 'qty', 1)), 'exchange', v_ex));
  perform pg_temp.chk('no product on the bill -> exchange refused', r ->> 'error' like '%needs a product on the bill%', coalesce(r ->> 'error', 'no error'));
  r := pg_temp.sale(v_sales, v_org, v_c, v_base || jsonb_build_object('exchange', v_ex || jsonb_build_object('description', ' ')));
  perform pg_temp.chk('no description -> refused', r ->> 'error' like '%describe the old unit%', coalesce(r ->> 'error', 'no error'));
  r := pg_temp.sale(v_sales, v_org, v_c, v_base || jsonb_build_object('exchange', v_ex || jsonb_build_object('condition', 'shiny')));
  perform pg_temp.chk('bad condition -> refused', r ->> 'error' like '%condition%', coalesce(r ->> 'error', 'no error'));
  r := pg_temp.sale(v_sales, v_org, v_c, v_base || jsonb_build_object('exchange', v_ex || jsonb_build_object('value', 0)));
  perform pg_temp.chk('value 0 -> refused', r ->> 'error' like '%more than 0%', coalesce(r ->> 'error', 'no error'));

  -- AC1 cap: bill 10000 + 18% = 11800; 30% = 3540
  r := pg_temp.sale(v_sales, v_org, v_c, v_base || jsonb_build_object('exchange', v_ex || jsonb_build_object('value', 4000)));
  perform pg_temp.chk('AC1 sales staff above the 30% cap (4000 > 3540) -> refused, cap shown', r ->> 'error' like '%above the 30.00 percent limit (max 3540.00)%', coalesce(r ->> 'error', 'no error'));
  r := pg_temp.sale(v_master, v_org, v_c, v_base || jsonb_build_object('exchange', v_ex || jsonb_build_object('value', 4000)));
  perform pg_temp.chk('AC1 a master can go above the cap', not r ? 'error' and (select exchange_value = 4000 from invoices where id = (r ->> 'product_invoice_id')::uuid), coalesce(r ->> 'error', ''));
  r := pg_temp.sale(v_master, v_org, v_c, v_base || jsonb_build_object('exchange', v_ex || jsonb_build_object('value', 11800)));
  perform pg_temp.chk('edge: exchange >= the bill -> refused (no zero/negative bills)', r ->> 'error' like '%must be less than the product bill%', coalesce(r ->> 'error', 'no error'));

  -- AC1 bill maths: GST on the full price, exchange off after tax; counter sale (no delivery)
  r := pg_temp.sale(v_sales, v_org, v_c, v_base || jsonb_build_object('exchange', v_ex));
  select * into v_inv from invoices where id = (r ->> 'product_invoice_id')::uuid;
  perform pg_temp.chk('AC1 GST on the full 10000 (1800), exchange 2000 off after tax: total 9800, fully paid 9800',
    v_inv.subtotal = 10000 and v_inv.gst = 1800 and v_inv.exchange_value = 2000 and v_inv.total = 9800 and v_inv.amount_paid = 9800,
    v_inv.subtotal::text || '/' || v_inv.gst::text || '/' || v_inv.exchange_value::text || '/' || v_inv.total::text || '/' || v_inv.amount_paid::text);
  select * into v_ti from trade_ins where id = (r ->> 'trade_in_id')::uuid;
  perform pg_temp.chk('AC1 trade-in recorded: awaiting collection, trimmed description, serial, condition, value, creator, no delivery',
    v_ti.status = 'awaiting_collection' and v_ti.description = 'Kent Grand (old)' and v_ti.serial = 'SN-1' and v_ti.condition = 'not_working'
    and v_ti.value = 2000 and v_ti.created_by = v_sales and v_ti.invoice_id = v_inv.id and v_ti.delivery_ticket_id is null);

  -- counter sale: office records it; a technician can't
  perform pg_temp.as_user(v_tech_user);
  begin perform public.record_old_unit_collection(v_ti.id, true); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('counter sale: a technician can''t record it', v_err like '%only the delivery technician or office staff%', v_err);
  perform pg_temp.as_user(v_sales);
  begin perform public.record_old_unit_collection(v_ti.id, false, null, ' '); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC3 kept without a reason -> refused', v_err like '%reason the customer kept it%', v_err);
  perform pg_temp.as_user(v_sales);
  perform public.record_old_unit_collection(v_ti.id, false, null, 'Wants to keep it as backup');
  begin perform public.record_old_unit_collection(v_ti.id, true); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC3 kept: status + reason, master notified', (select status = 'kept_by_customer' and kept_reason = 'Wants to keep it as backup' from trade_ins where id = v_ti.id)
    and exists (select 1 from notifications where org_id = v_org and type = 'old_unit_kept' and role::text = 'master' and ref_id = v_inv.id));
  perform pg_temp.chk('recording twice -> refused', v_err like '%already recorded%', v_err);

  -- AC2 delivery: linked to the delivery ticket; that job can't finish until the old unit is decided
  insert into service_tickets (org_id, customer_id, type, status, priority, channel, name_of_complaint) values (v_org, v_c, 'paid', 'completed', 'normal', 'call', '__TEST_ src') returning id into v_src_ticket;
  insert into leads (org_id, customer_id, name, source, status, source_ticket_id) values (v_org, v_c, '__TEST_ ex lead', 'field', 'new', v_src_ticket) returning id into v_lead;
  r := pg_temp.sale(v_sales, v_org, v_c, v_base || jsonb_build_object('exchange', v_ex, 'lead_id', v_lead,
         'product_items', jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 1, 'delivery', true)),
         'delivery', jsonb_build_object('date', v_tomorrow, 'time', '09:00', 'address_id', v_a, 'charge', 0)));
  select * into v_ti from trade_ins where id = (r ->> 'trade_in_id')::uuid;
  perform pg_temp.chk('AC2 trade-in linked to the delivery ticket and to the service ticket the replacement came from',
    v_ti.delivery_ticket_id = (r ->> 'delivery_ticket_id')::uuid and v_ti.source_ticket_id = v_src_ticket, coalesce(r ->> 'error', ''));
  begin update service_tickets set status = 'completed' where id = v_ti.delivery_ticket_id; v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC2 delivery can''t be finished while the old unit is undecided', v_err like '%record the old unit%', v_err);
  update appointments set technician_id = v_tech where ticket_id = v_ti.delivery_ticket_id;
  perform pg_temp.as_user(v_tech2_user);
  begin perform public.record_old_unit_collection(v_ti.id, true); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC2 another technician can''t record it', v_err like '%only the delivery technician%', v_err);
  perform pg_temp.as_user(v_tech_user);
  select count(*) into v_n from trade_ins where id = v_ti.id;
  perform public.record_old_unit_collection(v_ti.id, true, 'old-units/u.jpg');
  perform pg_temp.as_pg();
  perform pg_temp.chk('the delivery technician can read the trade-in (RLS)', v_n = 1, v_n::text);
  perform pg_temp.chk('AC2 delivery technician records Collected (photo kept)',
    (select status = 'collected' and collected_by = v_tech_user and photo_path = 'old-units/u.jpg' and collected_at is not null from trade_ins where id = v_ti.id));
  begin update service_tickets set status = 'completed' where id = v_ti.delivery_ticket_id; v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('AC2 once decided, the delivery can be finished', v_err = 'no error', v_err);

  -- security
  perform pg_temp.chk('grants: RPC for authenticated, not anon; trade_ins read-only for clients',
    has_function_privilege('authenticated', 'public.record_old_unit_collection(uuid,boolean,text,text)', 'execute')
    and not has_function_privilege('anon', 'public.record_old_unit_collection(uuid,boolean,text,text)', 'execute')
    and has_table_privilege('authenticated', 'public.trade_ins', 'select') and not has_table_privilege('authenticated', 'public.trade_ins', 'insert')
    and not has_table_privilege('anon', 'public.trade_ins', 'select'));
  perform pg_temp.chk('no new FK from trade_ins to service_tickets (no ambiguous embeds)',
    not exists (select 1 from pg_constraint where contype = 'f' and conrelid = 'public.trade_ins'::regclass and confrelid = 'public.service_tickets'::regclass));
  perform pg_temp.chk('create_sale: one overload, anon no',
    (select count(*) = 1 and bool_and(not has_function_privilege('anon', oid, 'execute')) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'create_sale'));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
