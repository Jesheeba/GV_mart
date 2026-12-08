-- DB tests for 20270208100000_serial_numbers (32 checks). Shared helpers (res/chk/mkuser/as_user/as_pg/sale) first, from
-- old_unit_exchange.test.sqls rehearsal prelude; run in the SAME request as the migration body (rehearsal) or alone after
-- apply. Ends in RAISE (rolls back). Maps to build-docs/features/serial-at-sale.md AC1-AC7 and serial-add-later.md S5.
do $t$
declare
  v_org uuid; v_org2 uuid; v_master uuid; v_sales uuid; v_ops uuid; v_master2 uuid;
  v_tech_user uuid; v_tech2_user uuid; v_tech uuid; v_tech2 uuid;
  v_c uuid; v_a uuid; v_brand uuid; v_model uuid; v_ro uuid; v_ro2 uuid;
  r jsonb; v_inv uuid; v_err text; v_base jsonb; v_n int; v_n2 int; v_w uuid; v_w2 uuid; v_ticket uuid; v_sns text[];
begin
  insert into organizations (name) values ('__TEST_serial_numbers') returning id into v_org;
  insert into organizations (name) values ('__TEST_serial_numbers_2') returning id into v_org2;
  insert into settings (org_id) values (v_org), (v_org2) on conflict (org_id) do nothing;
  update settings set gst_rate = 18, prices_include_gst = false, discount_admin_max = 10, discount_tech_max = 10 where org_id = v_org;
  v_master := pg_temp.mkuser('master', v_org);
  v_sales := pg_temp.mkuser('sales_admin', v_org);
  v_ops := pg_temp.mkuser('operation_admin', v_org);
  v_master2 := pg_temp.mkuser('master', v_org2);
  v_tech_user := pg_temp.mkuser('technician', v_org);
  v_tech2_user := pg_temp.mkuser('technician', v_org);
  insert into technicians (org_id, profile_id, is_active) values (v_org, v_tech_user, true) returning id into v_tech;
  insert into technicians (org_id, profile_id, is_active) values (v_org, v_tech2_user, true) returning id into v_tech2;
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ sn c1', '5551400001') returning id into v_c;
  select id into v_a from addresses where customer_id = v_c limit 1;
  if v_a is null then insert into addresses (org_id, customer_id, area, is_primary) values (v_org, v_c, '__TEST_ area', true) returning id into v_a; end if;
  insert into brands (org_id, name, category) values (v_org, '__TEST_ brand', 'ro') returning id into v_brand;
  insert into models (org_id, brand_id, name) values (v_org, v_brand, '__TEST_ model') returning id into v_model;
  insert into products (org_id, name, category, brand_id, model_id, price, warranty_months) values (v_org, '__TEST_ RO', 'ro', v_brand, v_model, 10000, 12) returning id into v_ro;
  insert into products (org_id, name, category, brand_id, model_id, price, warranty_months) values (v_org, '__TEST_ RO2', 'ro', v_brand, v_model, 8000, 12) returning id into v_ro2;
  insert into inventory (org_id, item_type, item_id, stock_qty, location) values (v_org, 'product', v_ro, 100, 'warehouse'), (v_org, 'product', v_ro2, 100, 'warehouse');
  v_base := jsonb_build_object('spare_items', '[]'::jsonb, 'amc', null, 'discount_percent', 0, 'payment_method', 'cash');

  -- AC1: qty 3 with warranty -> 3 warranties, each with its own 4 visits (12 months / 3), one notification
  r := pg_temp.sale(v_sales, v_org, v_c, v_base || jsonb_build_object('product_items',
         jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 3, 'warranty', true))));
  v_inv := (r ->> 'product_invoice_id')::uuid;
  select count(*) into v_n from warranties where invoice_id = v_inv;
  perform pg_temp.chk('AC1 qty 3 -> 3 warranties (one per unit), all on the bill', v_n = 3 and jsonb_array_length(r -> 'warranty_ids') = 3, coalesce(r ->> 'error', v_n::text));
  perform pg_temp.chk('AC1 each unit has its own 4 scheduled visits + next_service_date',
    (select bool_and(c = 4) and count(*) = 3 from (select w.id, count(t.id) c from warranties w left join service_tickets t on t.warranty_id = w.id
       where w.invoice_id = v_inv group by w.id) x)
    and not exists (select 1 from warranties where invoice_id = v_inv and next_service_date is null));
  perform pg_temp.chk('AC1 one notification for the line, says 3 warranties',
    (select count(*) = 1 and bool_and(body like '3 warranties were registered%') from notifications
      where org_id = v_org and type = 'warranty_registered' and ref_id in (select id from warranties where invoice_id = v_inv)));
  perform pg_temp.chk('AC1 no serials sent -> all null', not exists (select 1 from warranties where invoice_id = v_inv and serial_no is not null));

  -- AC2: serials per unit; scanner CR/LF/tab trimmed; blank = skipped
  r := pg_temp.sale(v_sales, v_org, v_c, v_base || jsonb_build_object('product_items',
         jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 3, 'warranty', true, 'serials', jsonb_build_array(E' a1\r\n', '', E'A3\t')))));
  v_inv := (r ->> 'product_invoice_id')::uuid;
  select array_agg(coalesce(serial_no, '<null>') order by created_at, serial_no nulls last) into v_sns from warranties where invoice_id = v_inv;
  perform pg_temp.chk('AC2 serials a1 / null / A3 saved (trimmed, case kept)',
    (select count(*) = 3 and count(serial_no) = 2 and bool_or(serial_no = 'a1') and bool_or(serial_no = 'A3') from warranties where invoice_id = v_inv),
    coalesce(r ->> 'error', array_to_string(v_sns, ',')));
  -- qty 1 with warranty keeps the old notification text; a line without warranty gets none
  r := pg_temp.sale(v_sales, v_org, v_c, v_base || jsonb_build_object('product_items',
         jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 1, 'warranty', true, 'serials', jsonb_build_array('B1')),
                           jsonb_build_object('item_id', v_ro2, 'qty', 2, 'warranty', false))));
  v_inv := (r ->> 'product_invoice_id')::uuid;
  perform pg_temp.chk('qty 1 + a no-warranty line -> 1 warranty (B1), old notification text',
    (select count(*) = 1 and bool_and(serial_no = 'B1' and product_id = v_ro) from warranties where invoice_id = v_inv)
    and exists (select 1 from notifications where org_id = v_org and type = 'warranty_registered' and body like 'A warranty was registered%'
                and ref_id in (select id from warranties where invoice_id = v_inv)), coalesce(r ->> 'error', ''));

  -- AC3: duplicates refused, nothing written
  select count(*) into v_n from invoices where org_id = v_org;
  r := pg_temp.sale(v_sales, v_org, v_c, v_base || jsonb_build_object('product_items',
         jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 1, 'warranty', true, 'serials', jsonb_build_array('X1')),
                           jsonb_build_object('item_id', v_ro2, 'qty', 1, 'warranty', true, 'serials', jsonb_build_array('x1')))));
  perform pg_temp.chk('AC3 same serial twice in the cart (any case, across lines) -> refused', r ->> 'error' like '%x1 is entered twice%', coalesce(r ->> 'error', 'no error'));
  r := pg_temp.sale(v_sales, v_org, v_c, v_base || jsonb_build_object('product_items',
         jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 1, 'warranty', true, 'serials', jsonb_build_array('A1')))));
  perform pg_temp.chk('AC3 serial already on an active warranty (a1 vs A1) -> refused', r ->> 'error' like '%A1 is already on another warranty%', coalesce(r ->> 'error', 'no error'));
  select count(*) into v_n2 from invoices where org_id = v_org;
  perform pg_temp.chk('AC3 refused sales wrote no bill', v_n = v_n2, v_n || ' vs ' || v_n2);

  -- AC4: a voided (cancelled-sale) warranty frees its serial
  update warranties set voided_at = now(), void_reason = '__TEST_' where org_id = v_org and serial_no = 'A3';
  r := pg_temp.sale(v_sales, v_org, v_c, v_base || jsonb_build_object('product_items',
         jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 1, 'warranty', true, 'serials', jsonb_build_array('a3')))));
  perform pg_temp.chk('AC4 serial of a voided warranty can be sold again', not r ? 'error'
    and exists (select 1 from warranties where invoice_id = (r ->> 'product_invoice_id')::uuid and serial_no = 'a3'), coalesce(r ->> 'error', ''));

  -- AC5: bad input
  r := pg_temp.sale(v_sales, v_org, v_c, v_base || jsonb_build_object('product_items',
         jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 1, 'warranty', false, 'serials', jsonb_build_array('NW1')))));
  perform pg_temp.chk('AC5 serial on a line without warranty -> refused', r ->> 'error' like '%needs Warranty ticked%', coalesce(r ->> 'error', 'no error'));
  r := pg_temp.sale(v_sales, v_org, v_c, v_base || jsonb_build_object('product_items',
         jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 1, 'warranty', true, 'serials', jsonb_build_array('M1', 'M2')))));
  perform pg_temp.chk('AC5 more serials than qty -> refused', r ->> 'error' like '%more serial numbers (2) than quantity (1)%', coalesce(r ->> 'error', 'no error'));
  r := pg_temp.sale(v_sales, v_org, v_c, v_base || jsonb_build_object('product_items',
         jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 1, 'warranty', true, 'serials', jsonb_build_array(repeat('Z', 65))))));
  perform pg_temp.chk('AC5 65-char serial -> refused', r ->> 'error' like '%too long (max 64%', coalesce(r ->> 'error', 'no error'));
  r := pg_temp.sale(v_sales, v_org, v_c, v_base || jsonb_build_object('product_items',
         jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 1, 'warranty', true, 'serials', jsonb_build_array(E'ab\x01c')))));
  perform pg_temp.chk('AC5 control character -> refused', r ->> 'error' like '%invalid characters%', coalesce(r ->> 'error', 'no error'));
  r := pg_temp.sale(v_sales, v_org, v_c, v_base || jsonb_build_object('product_items',
         jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 1, 'warranty', true, 'serials', 'S1'))));
  perform pg_temp.chk('AC5 serials not a list -> refused', r ->> 'error' like '%must be a list%', coalesce(r ->> 'error', 'no error'));
  r := pg_temp.sale(v_sales, v_org, v_c, v_base || jsonb_build_object('product_items',
         jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 1, 'warranty', true, 'serials', jsonb_build_array(64)))));
  perform pg_temp.chk('edge: numeric serial from a scanner payload -> stored as text', not r ? 'error'
    and exists (select 1 from warranties where invoice_id = (r ->> 'product_invoice_id')::uuid and serial_no = '64'), coalesce(r ->> 'error', ''));

  -- DB guard against races: a second active row with the same serial is impossible
  begin
    insert into warranties (org_id, customer_id, product_id, start_date, expiry_date, serial_no) values (v_org, v_c, v_ro, current_date, current_date + 365, 'B1 ');
    insert into warranties (org_id, customer_id, product_id, start_date, expiry_date, serial_no) values (v_org, v_c, v_ro, current_date, current_date + 365, 'b1');
    v_err := 'no error';
  exception when unique_violation then v_err := 'unique_violation';
  end;
  perform pg_temp.chk('unique index blocks a duplicate active serial (case-insensitive)', v_err = 'unique_violation', v_err);

  -- AC7 set_warranty_serial (office)
  select id into v_w from warranties where org_id = v_org and serial_no is null and voided_at is null and invoice_id is not null limit 1;
  perform pg_temp.as_user(v_sales);
  perform public.set_warranty_serial(v_w, E' S-100\n');
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC7 sales person adds a serial (trimmed) + audit row',
    (select serial_no = 'S-100' from warranties where id = v_w)
    and exists (select 1 from audit_log where row_id = v_w and action = 'warranty_serial_set' and actor_id = v_sales
                and before ->> 'serial_no' is null and after ->> 'serial_no' = 'S-100'));
  perform pg_temp.as_user(v_master);
  perform public.set_warranty_serial(v_w, 'S-101');
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC7 master changes it', (select serial_no = 'S-101' from warranties where id = v_w));
  perform pg_temp.as_user(v_master);
  begin perform public.set_warranty_serial(v_w, 'a1'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC7 duplicate -> refused', v_err like '%a1 is already on another warranty%', v_err);
  perform pg_temp.as_user(v_ops);
  begin perform public.set_warranty_serial(v_w, 'S-102'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC7 operation admin -> refused (owner: master + sales person + technician only)', v_err like '%only a master, a sales person%', v_err);
  perform pg_temp.as_user(v_master2);
  begin perform public.set_warranty_serial(v_w, 'S-103'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC7 another org''s master -> not found', v_err like '%warranty not found%', v_err);
  select id into v_w2 from warranties where org_id = v_org and voided_at is not null limit 1;
  perform pg_temp.as_user(v_master);
  begin perform public.set_warranty_serial(v_w2, 'S-104'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC7 voided warranty -> refused', v_err like '%cancelled with its sale%', v_err);
  perform pg_temp.as_user(v_master);
  perform public.set_warranty_serial(v_w, null);
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC7 master can clear a wrong serial', (select serial_no is null from warranties where id = v_w));

  -- S5 technician on the delivery/installation job of the same bill
  r := pg_temp.sale(v_sales, v_org, v_c, v_base || jsonb_build_object('product_items',
         jsonb_build_array(jsonb_build_object('item_id', v_ro, 'qty', 2, 'warranty', true, 'installation', true))));
  v_inv := (r ->> 'product_invoice_id')::uuid;
  select id into v_ticket from service_tickets where invoice_id = v_inv and type = 'installation' limit 1;
  select id into v_w from warranties where invoice_id = v_inv limit 1;
  delete from appointments where ticket_id = v_ticket;
  insert into appointments (org_id, ticket_id, mode, scheduled_at, available_from, available_to, status, technician_id)
  values (v_org, v_ticket, 'datetime', now() + interval '1 day', public._visit_window_from(v_org), public._visit_window_to(v_org), 'scheduled', v_tech);
  perform pg_temp.as_user(v_tech2_user);
  begin perform public.set_warranty_serial(v_w, 'T-1'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('S5 a technician not on the job -> refused', v_ticket is not null and v_err like '%only a master, a sales person%', coalesce(v_err, '') || ' ticket=' || coalesce(v_ticket::text, 'none'));
  perform pg_temp.as_user(v_tech_user);
  begin perform public.set_warranty_serial(v_w, ' '); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('S5 technician blank -> refused', v_err like '%enter the serial number%', v_err);
  perform pg_temp.as_user(v_tech_user);
  perform public.set_warranty_serial(v_w, 'T-1');
  perform pg_temp.as_pg();  -- technicians can't read audit_log (RLS): count as the owner
  select count(*) into v_n from audit_log where row_id = v_w and action = 'warranty_serial_set';
  perform pg_temp.as_user(v_tech_user);
  perform public.set_warranty_serial(v_w, 't-1');
  perform pg_temp.as_pg();
  select count(*) into v_n2 from audit_log where row_id = v_w and action = 'warranty_serial_set';
  perform pg_temp.as_user(v_tech_user);
  begin perform public.set_warranty_serial(v_w, 'T-2'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('S5 assigned technician fills an empty serial', (select serial_no = 'T-1' from warranties where id = v_w));
  perform pg_temp.chk('S5 same value again (outbox replay) -> no-op, no extra audit row', v_n = 1 and v_n2 = 1, v_n || '/' || v_n2);
  perform pg_temp.chk('S5 technician can''t change an existing serial', v_err like '%already set (T-1)%', v_err);
  update appointments set status = 'completed' where ticket_id = v_ticket;
  select id into v_w2 from warranties where invoice_id = v_inv and id <> v_w limit 1;
  perform pg_temp.as_user(v_tech_user);
  begin perform public.set_warranty_serial(v_w2, 'T-3'); v_err := 'no error'; exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('S5 job finished -> technician refused', v_err like '%only a master, a sales person%', v_err);

  -- security
  perform pg_temp.chk('grants: set_warranty_serial + _normalize_serial for authenticated, not anon',
    has_function_privilege('authenticated', 'public.set_warranty_serial(uuid,text)', 'execute')
    and not has_function_privilege('anon', 'public.set_warranty_serial(uuid,text)', 'execute')
    and not has_function_privilege('anon', 'public._normalize_serial(text)', 'execute'));
  perform pg_temp.chk('create_sale: one overload, anon no, authenticated yes',
    (select count(*) = 1 and bool_and(not has_function_privilege('anon', oid, 'execute') and has_function_privilege('authenticated', oid, 'execute'))
       from pg_proc where pronamespace = 'public'::regnamespace and proname = 'create_sale'));

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
