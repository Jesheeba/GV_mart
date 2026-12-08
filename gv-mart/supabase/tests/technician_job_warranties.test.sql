-- DB tests for 20270210100000_technician_job_warranties (serial-add-later.md S5). Needs the shared helpers
-- (chk/mkuser/as_user/as_pg/sale) from the rehearsal prelude. Ends in RAISE (rolls back).
do $t$
declare
  v_org uuid; v_org2 uuid; v_sales uuid; v_master2 uuid; v_tech_user uuid; v_tech2_user uuid; v_tech uuid; v_tech2 uuid;
  v_c uuid; v_a uuid; v_brand uuid; v_model uuid; v_ro uuid; r jsonb; v_inv uuid; v_ticket uuid; v_w uuid;
  v_n int; v_names text; v_base jsonb;
begin
  insert into organizations (name) values ('__TEST_tech_job_warranties') returning id into v_org;
  insert into organizations (name) values ('__TEST_tech_job_warranties_2') returning id into v_org2;
  insert into settings (org_id) values (v_org), (v_org2) on conflict (org_id) do nothing;
  update settings set gst_rate = 18, prices_include_gst = false where org_id = v_org;
  v_sales := pg_temp.mkuser('sales_admin', v_org);
  v_master2 := pg_temp.mkuser('master', v_org2);
  v_tech_user := pg_temp.mkuser('technician', v_org);
  v_tech2_user := pg_temp.mkuser('technician', v_org);
  insert into technicians (org_id, profile_id, is_active) values (v_org, v_tech_user, true) returning id into v_tech;
  insert into technicians (org_id, profile_id, is_active) values (v_org, v_tech2_user, true) returning id into v_tech2;
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ tjw c1', '5551500001') returning id into v_c;
  insert into brands (org_id, name, category) values (v_org, '__TEST_ brand', 'ro') returning id into v_brand;
  insert into models (org_id, brand_id, name) values (v_org, v_brand, '__TEST_ model') returning id into v_model;
  insert into products (org_id, name, category, brand_id, model_id, price, warranty_months) values (v_org, '__TEST_ RO', 'ro', v_brand, v_model, 10000, 12) returning id into v_ro;
  insert into inventory (org_id, item_type, item_id, stock_qty, location) values (v_org, 'product', v_ro, 100, 'warehouse');
  v_base := jsonb_build_object('spare_items', '[]'::jsonb, 'amc', null, 'discount_percent', 0, 'payment_method', 'cash');

  -- a sale: 2 units with warranty + installation, unit 1 serial A1
  r := pg_temp.sale(v_sales, v_org, v_c, v_base || jsonb_build_object('product_items',
         jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 2, 'warranty', true, 'installation', true, 'serials', jsonb_build_array('A1')))));
  v_inv := (r ->> 'product_invoice_id')::uuid;
  select id into v_ticket from service_tickets where invoice_id = v_inv and type = 'installation' limit 1;
  delete from appointments where ticket_id = v_ticket;
  insert into appointments (org_id, ticket_id, mode, scheduled_at, available_from, available_to, status, technician_id)
  values (v_org, v_ticket, 'datetime', now() + interval '1 day', public._visit_window_from(v_org), public._visit_window_to(v_org), 'scheduled', v_tech);

  perform pg_temp.as_user(v_tech_user);
  select count(*), string_agg(coalesce(serial_no, '<null>') || '/' || product_name, ',' order by serial_no nulls last) into v_n, v_names
    from public.technician_job_warranties(v_ticket);
  perform pg_temp.as_pg();
  perform pg_temp.chk('S5 AC4 assigned technician sees both units, product name, A1 + empty', v_ticket is not null and v_n = 2 and v_names = 'A1/__TEST_ RO,<null>/__TEST_ RO', coalesce(v_names, 'none') || ' ticket=' || coalesce(v_ticket::text, 'none'));

  -- the technician fills the empty one, the list shows it
  select id into v_w from warranties where invoice_id = v_inv and serial_no is null limit 1;
  perform pg_temp.as_user(v_tech_user);
  perform public.set_warranty_serial(v_w, 'B2');
  select count(*) filter (where serial_no is null) into v_n from public.technician_job_warranties(v_ticket);
  perform pg_temp.as_pg();
  perform pg_temp.chk('S5 AC4 after filling, no empty serial left on the job', v_n = 0, v_n::text);

  perform pg_temp.as_user(v_tech2_user);
  select count(*) into v_n from public.technician_job_warranties(v_ticket);
  perform pg_temp.as_pg();
  perform pg_temp.chk('S5 AC5 technician not on the job sees nothing', v_n = 0, v_n::text);

  perform pg_temp.as_user(v_master2);
  select count(*) into v_n from public.technician_job_warranties(v_ticket);
  perform pg_temp.as_pg();
  perform pg_temp.chk('other org sees nothing', v_n = 0, v_n::text);

  update warranties set voided_at = now(), void_reason = '__TEST_' where id = v_w;
  perform pg_temp.as_user(v_tech_user);
  select count(*) into v_n from public.technician_job_warranties(v_ticket);
  perform pg_temp.as_pg();
  perform pg_temp.chk('S5 AC5 voided warranty left out', v_n = 1, v_n::text);

  update appointments set status = 'completed' where ticket_id = v_ticket;
  perform pg_temp.as_user(v_tech_user);
  select count(*) into v_n from public.technician_job_warranties(v_ticket);
  perform pg_temp.as_pg();
  perform pg_temp.chk('finished job -> nothing', v_n = 0, v_n::text);

  perform pg_temp.chk('grants: authenticated yes, anon no',
    has_function_privilege('authenticated', 'public.technician_job_warranties(uuid)', 'execute')
    and not has_function_privilege('anon', 'public.technician_job_warranties(uuid)', 'execute'));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
