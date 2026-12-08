-- DB tests for 20270211100000_warranty_serial_via_rpc_only. Needs the shared helpers (res/chk/mkuser/as_user/as_pg/sale)
-- from the rehearsal prelude. Ends in RAISE (rolls back).
do $t$
declare
  v_org uuid; v_master uuid; v_sales uuid; v_ops uuid; v_c uuid; v_brand uuid; v_model uuid; v_ro uuid;
  r jsonb; v_inv uuid; v_w uuid; v_w2 uuid; v_err text; v_n int;
begin
  insert into organizations (name) values ('__TEST_serial_rpc_only') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  update settings set gst_rate = 18, prices_include_gst = false where org_id = v_org;
  v_master := pg_temp.mkuser('master', v_org);
  v_sales := pg_temp.mkuser('sales_admin', v_org);
  v_ops := pg_temp.mkuser('operation_admin', v_org);
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ rpc c1', '5551400091') returning id into v_c;
  if not exists (select 1 from addresses where customer_id = v_c) then
    insert into addresses (org_id, customer_id, area, is_primary) values (v_org, v_c, '__TEST_ area', true);
  end if;
  insert into brands (org_id, name, category) values (v_org, '__TEST_ brand', 'ro') returning id into v_brand;
  insert into models (org_id, brand_id, name) values (v_org, v_brand, '__TEST_ model') returning id into v_model;
  insert into products (org_id, name, category, brand_id, model_id, price, warranty_months) values (v_org, '__TEST_ RO', 'ro', v_brand, v_model, 10000, 12) returning id into v_ro;
  insert into inventory (org_id, item_type, item_id, stock_qty, location) values (v_org, 'product', v_ro, 100, 'warehouse');

  -- create_sale (definer) still saves serials
  r := pg_temp.sale(v_sales, v_org, v_c, jsonb_build_object('spare_items', '[]'::jsonb, 'amc', null, 'discount_percent', 0, 'payment_method', 'cash',
         'product_items', jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 2, 'warranty', true, 'serials', jsonb_build_array('RPC1', '')))));
  perform pg_temp.as_pg();
  v_inv := (r ->> 'product_invoice_id')::uuid;
  select id into v_w from warranties where invoice_id = v_inv and serial_no = 'RPC1';
  select id into v_w2 from warranties where invoice_id = v_inv and serial_no is null;
  perform pg_temp.chk('create_sale still saves serials', v_w is not null and v_w2 is not null, coalesce(r ->> 'error', ''));

  -- operation_admin direct UPDATE of serial -> refused
  perform pg_temp.as_user(v_ops);
  begin
    update warranties set serial_no = 'HACK1' where id = v_w2; v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('ops_admin direct serial update refused', v_err like '%set_warranty_serial%' and (select serial_no from warranties where id = v_w2) is null, coalesce(v_err, 'no error'));

  -- operation_admin direct clear of an existing serial -> refused
  perform pg_temp.as_user(v_ops);
  begin
    update warranties set serial_no = null where id = v_w; v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('ops_admin direct serial clear refused', v_err is not null and (select serial_no from warranties where id = v_w) = 'RPC1', coalesce(v_err, 'no error'));

  -- sales_admin direct UPDATE also refused (must go through the RPC so the audit row is written)
  perform pg_temp.as_user(v_sales);
  begin
    update warranties set serial_no = 'HACK2' where id = v_w2; v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('sales_admin direct serial update refused', v_err is not null, coalesce(v_err, 'no error'));

  -- other columns: ops_admin can still edit them directly (unchanged behaviour)
  perform pg_temp.as_user(v_ops);
  begin
    update warranties set next_service_date = current_date + 30 where id = v_w2; v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('ops_admin other-column update still works', v_err is null and (select next_service_date from warranties where id = v_w2) = current_date + 30, coalesce(v_err, ''));

  -- same serial written back unchanged in a full-row update is allowed
  perform pg_temp.as_user(v_ops);
  begin
    update warranties set serial_no = 'RPC1', next_service_date = current_date + 31 where id = v_w; v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('unchanged serial in a row update is allowed', v_err is null, coalesce(v_err, ''));

  -- direct INSERT with a serial -> refused
  perform pg_temp.as_user(v_ops);
  begin
    insert into warranties (org_id, customer_id, product_id, serial_no, start_date, expiry_date)
      values (v_org, v_c, v_ro, 'HACK3', current_date, current_date + 365);
    v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('ops_admin direct insert with serial refused', v_err like '%set_warranty_serial%', coalesce(v_err, 'no error'));

  -- the RPC path still works: master sets, then changes; audit rows written
  perform pg_temp.as_user(v_master);
  begin
    perform public.set_warranty_serial(v_w2, 'OK2');
    perform public.set_warranty_serial(v_w2, 'OK3');
    v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  perform pg_temp.as_pg();
  select count(*) into v_n from audit_log where action = 'warranty_serial_set' and row_id = v_w2;
  perform pg_temp.chk('master via set_warranty_serial still works + audited', v_err is null and (select serial_no from warranties where id = v_w2) = 'OK3' and v_n = 2, coalesce(v_err, v_n::text));

  perform pg_temp.chk('trigger function not callable by app roles',
    not has_function_privilege('authenticated', 'public._warranty_serial_via_rpc_only()', 'execute')
    and not has_function_privilege('anon', 'public._warranty_serial_via_rpc_only()', 'execute'));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
