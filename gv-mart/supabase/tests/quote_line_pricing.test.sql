-- DB tests for 20270318100000_quote_line_pricing (spec build-docs/features/quote-line-pricing.md).
-- Run ONLY after the migration, in one request. Ends in an unconditional RAISE, so everything rolls back.
-- Throwaway __TEST_ organisation only. On the live DB: needs the owner to name it.
create temp table res (n serial, line text);
grant all on res to public;
grant usage on sequence res_n_seq to public;
do $g$ begin execute format('alter default privileges in schema %s grant execute on functions to public', pg_my_temp_schema()::regnamespace); end $g$;
create function pg_temp.chk(p_name text, p_ok boolean, p_info text default '') returns void language plpgsql as $f$
begin insert into pg_temp.res(line) values (case when coalesce(p_ok,false) then 'PASS  ' else 'FAIL  ' end || p_name || case when p_info <> '' then '  [' || p_info || ']' else '' end); end $f$;
create function pg_temp.mkuser(p_role text, p_org uuid) returns uuid language plpgsql as $f$
declare v uuid := gen_random_uuid();
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values (v, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', '__t_' || p_role || '_' || v || '@test.invalid', 'x', now(), now(), now(), '{}', '{}');
  insert into public.profiles (id, org_id, full_name, role, is_active) values (v, p_org, '__TEST_ ' || p_role, p_role::public.user_role, true)
    on conflict (id) do update set role = excluded.role, is_active = true, org_id = excluded.org_id;
  return v;
end $f$;
create function pg_temp.as_user(p_uid uuid) returns void language plpgsql as $f$
begin perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true); execute 'set local role authenticated'; end $f$;
create function pg_temp.as_pg() returns void language plpgsql as $f$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); end $f$;


-- runs a statement as a user and returns the error text ('ok' when it worked); the statement's effects stay
create function pg_temp.try_as(p_uid uuid, p_sql text) returns text language plpgsql as $f$
declare v text := 'ok';
begin
  begin perform pg_temp.as_user(p_uid); execute p_sql; exception when others then v := sqlerrm; end;
  perform pg_temp.as_pg();
  return v;
end $f$;

do $t$
declare
  v_org uuid; v_org2 uuid; u uuid; v_other uuid; v_tech uuid; v_c uuid; v_brand uuid; v_model uuid; p1 uuid; p2 uuid; sp uuid;
  q uuid; q2 uuid; q3 uuid; v_line uuid; r jsonb; qr quotations; x text; it quotation_items; n int;
begin
  insert into organizations (name) values ('__TEST_quote_pricing') returning id into v_org;
  insert into organizations (name) values ('__TEST_quote_pricing2') returning id into v_org2;
  insert into settings (org_id) values (v_org), (v_org2) on conflict (org_id) do nothing;
  update settings set gst_rate = 18, prices_include_gst = false, discount_admin_max = 10, discount_tech_max = 10 where org_id in (v_org, v_org2);
  u := pg_temp.mkuser('sales_admin', v_org); v_other := pg_temp.mkuser('sales_admin', v_org2); v_tech := pg_temp.mkuser('technician', v_org);
  insert into customers (org_id, name, mobile) values (v_org, '__TEST_ qlp', '5550400011') returning id into v_c;
  insert into brands (org_id, name, category) values (v_org, '__TEST_ brand', 'ro') returning id into v_brand;
  insert into models (org_id, brand_id, name) values (v_org, v_brand, '__TEST_ model') returning id into v_model;
  insert into products (org_id, name, category, brand_id, model_id, price) values (v_org, '__TEST_ Softener', 'ro', v_brand, v_model, 48000) returning id into p1;
  insert into products (org_id, name, category, brand_id, model_id, price) values (v_org, '__TEST_ Stand', 'ro', v_brand, v_model, 1500) returning id into p2;
  update products set item_code = 'T-QLP-1' where id = p1;
  insert into spares (org_id, name, price) values (v_org, '__TEST_ filter', 500) returning id into sp;
  insert into inventory (org_id, item_type, item_id, stock_qty, location)
    values (v_org, 'product', p1, 10, 'warehouse'), (v_org, 'product', p2, 10, 'warehouse'), (v_org, 'spare', sp, 10, 'warehouse');

  -- ---------- signatures / ACLs ----------
  perform pg_temp.chk('one overload each, authenticated yes, anon no',
    (select count(*) = 2 and bool_and(has_function_privilege('authenticated', oid, 'execute') and not has_function_privilege('anon', oid, 'execute'))
       from pg_proc where pronamespace = 'public'::regnamespace and proname in ('create_quotation', 'update_quotation')));
  perform pg_temp.chk('helpers not callable by authenticated or anon',
    (select count(*) = 5 and bool_and(not has_function_privilege('authenticated', oid, 'execute') and not has_function_privilege('anon', oid, 'execute'))
       from pg_proc where pronamespace = 'public'::regnamespace
        and proname in ('_clean_quote_content', '_resolve_quotation_lines', '_check_quotation_pricing', '_insert_quotation_lines', '_check_quote_advance')));

  -- ---------- AC5 old browser tab: create + edit without the new keys ----------
  perform pg_temp.as_user(u);
  q := public.create_quotation(v_org, v_c, null, jsonb_build_array(jsonb_build_object('item_type', 'product', 'item_id', p1, 'qty', 1)), null, null, null, 0, null);
  perform pg_temp.as_pg();
  select * into it from quotation_items where quotation_id = q;
  perform pg_temp.chk('AC5 old-format create: catalogue price, name and catalog_price stamped',
    it.price = 48000 and it.catalog_price = 48000 and it.name = '__TEST_ Softener' and it.details = '{}');

  -- ---------- AC1 price override ----------
  perform pg_temp.as_user(u);
  perform public.update_quotation(q, jsonb_build_array(
      jsonb_build_object('item_type', 'product', 'item_id', p1, 'qty', 1, 'price', 46000, 'catalog_price', 1, 'details', jsonb_build_object(
        'description', 'Auto', 'specs', '[{"text":" Vessel ","qty":1},{"text":"Capacity"},{"text":"  "}]'::jsonb,
        'extras', '[{"text":"Salt bag","qty":2}]'::jsonb, 'show', '{"specs":false}'::jsonb))),
    0, null, null, 'price agreed',
    '{"inclusions":["Installation"," "],"terms":[{"kind":"payment","title":"Payment","body":"{advance} now"}],"advance":{"type":"percent","value":40},"show":{"exclusions":false}}');
  perform pg_temp.as_pg();
  select * into it from quotation_items where quotation_id = q; select * into qr from quotations where id = q;
  perform pg_temp.chk('AC1 price 46000 on the quote, catalog_price stays 48000 (browser value ignored)', it.price = 46000 and it.catalog_price = 48000 and qr.total = 46000);
  perform pg_temp.chk('AC1 catalogue untouched', (select price from products where id = p1) = 48000);
  perform pg_temp.chk('content cleaned: trimmed, blank rows dropped, switches kept',
    it.details = '{"description":"Auto","specs":[{"text":"Vessel","qty":1},{"text":"Capacity"}],"extras":[{"text":"Salt bag","qty":2}],"show":{"specs":false}}'
    and qr.content = '{"inclusions":["Installation"],"terms":[{"kind":"payment","title":"Payment","body":"{advance} now"}],"advance":{"type":"percent","value":40},"show":{"exclusions":false}}', qr.content::text);
  perform pg_temp.chk('history row holds price, details and content before/after',
    (select (items_before -> 0 ->> 'price')::numeric = 48000 and (items_after -> 0 ->> 'price')::numeric = 46000
        and items_after -> 0 -> 'details' ->> 'description' = 'Auto' and content_before = '{}' and content_after = qr.content
       from quotation_revisions where quotation_id = q));

  -- ---------- AC5 old browser tab edits a rich quote ----------
  perform pg_temp.as_user(u);
  perform public.update_quotation(p_quotation_id => q, p_items => jsonb_build_array(
      jsonb_build_object('item_type', 'spare', 'item_id', sp, 'qty', 2), jsonb_build_object('item_type', 'product', 'item_id', p1, 'qty', 2)),
    p_discount_amount => 0, p_discount_reason => null, p_valid_until => null, p_reason => 'old tab');
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC5 old-format edit keeps quoted price, details and content',
    (select price = 46000 and details ->> 'description' = 'Auto' from quotation_items where quotation_id = q and item_id = p1)
    and (select content from quotations where id = q) = qr.content and (select total from quotations where id = q) = 93000);
  perform pg_temp.chk('print order = the order sent', (select array_agg(item_id order by sort_order) from quotation_items where quotation_id = q) = array[sp, p1]);

  -- ---------- AC6 rename + reprice in the catalogue ----------
  update products set name = '__TEST_ Renamed', price = 60000 where id = p1;
  perform pg_temp.chk('AC6 rename/reprice leaves the quote alone',
    (select name = '__TEST_ Softener' and price = 46000 and catalog_price = 48000 from quotation_items where quotation_id = q and item_id = p1));
  update products set name = '__TEST_ Softener', price = 48000 where id = p1;

  -- ---------- AC2 limit: price cut + discount ----------
  x := pg_temp.try_as(u, format('select public.create_quotation(%L, %L, null, %L, null, null, null, 0, null)', v_org, v_c,
         jsonb_build_array(jsonb_build_object('item_type', 'product', 'item_id', p1, 'qty', 1, 'price', 43199.99))));
  perform pg_temp.chk('AC2 price cut alone over 10% refused', x like '%percent of the subtotal%', x);
  x := pg_temp.try_as(u, format('select public.create_quotation(%L, %L, null, %L, null, null, null, 2801, %L)', v_org, v_c,
         jsonb_build_array(jsonb_build_object('item_type', 'product', 'item_id', p1, 'qty', 1, 'price', 46000)), 'x'));
  perform pg_temp.chk('AC2 2000 cut + 2801 discount refused (max 4800)', x like '%percent of the subtotal%', x);
  x := pg_temp.try_as(u, format('select public.create_quotation(%L, %L, null, %L, null, null, null, 2800, %L)', v_org, v_c,
         jsonb_build_array(jsonb_build_object('item_type', 'product', 'item_id', p1, 'qty', 1, 'price', 46000)), 'x'));
  perform pg_temp.chk('AC2 exactly at the limit accepted', x = 'ok', x);
  x := pg_temp.try_as(u, format('select public.create_quotation(%L, %L, null, %L, null, null, null, 0, null)', v_org, v_c, jsonb_build_array(
         jsonb_build_object('item_type', 'product', 'item_id', p1, 'qty', 1, 'price', 60000), jsonb_build_object('item_type', 'product', 'item_id', p2, 'qty', 10, 'price', 500))));
  perform pg_temp.chk('AC2 a raised line does not offset a lowered one', x like '%percent of the subtotal%', x);
  x := pg_temp.try_as(u, format('select public.create_quotation(%L, %L, null, %L, null, null, null, 0, null)', v_org, v_c,
         jsonb_build_array(jsonb_build_object('item_type', 'product', 'item_id', p1, 'qty', 1, 'price', 99000))));
  perform pg_temp.chk('raising a price is allowed', x = 'ok', x);
  foreach x in array array['0', '-5', '"NaN"'] loop
    x := pg_temp.try_as(u, format('select public.create_quotation(%L, %L, null, %L, null, null, null, 0, null)', v_org, v_c,
           jsonb_build_array(jsonb_build_object('item_type', 'product', 'item_id', p1, 'qty', 1, 'price', x::jsonb))));
    perform pg_temp.chk('bad price refused', x like '%needs a price above 0%', x);
  end loop;
  x := pg_temp.try_as(u, format('select public.create_quotation(%L, %L, null, %L)', v_org, v_c, jsonb_build_array(
         jsonb_build_object('item_type', 'product', 'item_id', p1, 'qty', 1), jsonb_build_object('item_type', 'product', 'item_id', p1, 'qty', 1))));
  perform pg_temp.chk('same catalogue item twice refused', x like '%on two lines%', x);

  -- ---------- AC4 quantity-only extras, unknown keys, advance ----------
  foreach r in array array['{"extras":[{"text":"Salt","qty":1,"price":5}]}', '{"extras":[{"text":"Salt"}]}', '{"specs":[{"text":"A","qty":0}]}', '{"price":5}', '{"show":{"specs":"yes"}}']::jsonb[] loop
    x := pg_temp.try_as(u, format('select public.create_quotation(%L, %L, null, %L)', v_org, v_c,
           jsonb_build_array(jsonb_build_object('item_type', 'product', 'item_id', p1, 'qty', 1, 'details', r))));
    perform pg_temp.chk('AC4 refused: ' || r::text, x like 'quotation%', x);
  end loop;
  foreach r in array array['{"advance":{"type":"percent","value":101}}', '{"advance":{"type":"amount","value":0}}', '{"advance":{"type":"amount","value":56640.01}}', '{"advance":{"type":"amount","value":"5"}}']::jsonb[] loop
    x := pg_temp.try_as(u, format('select public.create_quotation(%L, %L, null, %L, null, null, null, 0, null, %L)', v_org, v_c,
           jsonb_build_array(jsonb_build_object('item_type', 'product', 'item_id', p1, 'qty', 1)), r));
    perform pg_temp.chk('advance refused: ' || r::text, x like 'quotation advance%', x);
  end loop;
  x := pg_temp.try_as(u, format('select public.create_quotation(%L, %L, null, %L, null, null, null, 0, null, %L)', v_org, v_c,
         jsonb_build_array(jsonb_build_object('item_type', 'product', 'item_id', p1, 'qty', 1)), '{"advance":{"type":"amount","value":56640}}'));
  perform pg_temp.chk('advance up to total + 18% GST accepted', x = 'ok', x);

  -- ---------- AC3 quote-only item ----------
  perform pg_temp.as_user(u);
  q2 := public.create_quotation(v_org, v_c, null, jsonb_build_array(
    jsonb_build_object('item_type', 'spare', 'item_id', sp, 'qty', 1),
    jsonb_build_object('item_type', 'product', 'item_id', null, 'name', 'Custom stand', 'qty', 1, 'price', 1400)));
  perform pg_temp.as_pg();
  select * into it from quotation_items where quotation_id = q2 and item_id is null; v_line := it.id;
  perform pg_temp.chk('quote-only line stored without a catalogue price', it.name = 'Custom stand' and it.price = 1400 and it.catalog_price is null);
  perform pg_temp.chk('nothing added to the catalogue', not exists (select 1 from products where org_id = v_org and name = 'Custom stand'));
  x := pg_temp.try_as(u, format('select public.create_sale(%L, %L, %L, %L)', v_org, v_c, jsonb_build_object('product_items', '[]'::jsonb,
         'spare_items', jsonb_build_array(jsonb_build_object('item_id', sp, 'qty', 1)), 'amc', null, 'discount_percent', 0, 'payment_method', 'cash'), q2));
  perform pg_temp.chk('AC3 convert refused, sale rolled back', x like '%not in the catalogue%' and (select status::text from quotations where id = q2) = 'open'
    and not exists (select 1 from invoices where org_id = v_org), x);
  x := pg_temp.try_as(u, format('update public.quotations set status = %L where id = %L', 'converted', q2));
  perform pg_temp.chk('AC3 direct status change refused too', x like '%not in the catalogue%', x);
  x := pg_temp.try_as(u, format('select public.update_quotation(%L, %L, 0, null, null, %L)', q2, jsonb_build_array(
         jsonb_build_object('item_type', 'product', 'item_id', null, 'qty', 1)), 'old tab'));
  perform pg_temp.chk('old tab cannot blank a quote-only line', x like '%needs a name%', x);
  -- unchanged by id, then matched to the catalogue
  perform pg_temp.as_user(u);
  perform public.update_quotation(q2, jsonb_build_array(jsonb_build_object('item_type', 'product', 'id', v_line, 'qty', 1),
    jsonb_build_object('item_type', 'spare', 'item_id', sp, 'qty', 1)), 0, null, null, 'reorder');
  perform pg_temp.as_pg();
  select * into it from quotation_items where quotation_id = q2 and item_id is null;
  perform pg_temp.chk('quote-only line kept by its id', it.name = 'Custom stand' and it.price = 1400);
  perform pg_temp.as_user(u);
  perform public.update_quotation(q2, jsonb_build_array(jsonb_build_object('item_type', 'product', 'id', it.id, 'item_id', p2, 'qty', 1),
    jsonb_build_object('item_type', 'spare', 'item_id', sp, 'qty', 1)), 0, null, null, 'matched');
  perform pg_temp.as_pg();
  perform pg_temp.chk('matching keeps the quoted price and name, stamps the catalogue price',
    (select price = 1400 and name = 'Custom stand' and catalog_price = 1500 from quotation_items where quotation_id = q2 and item_id = p2));
  perform pg_temp.as_user(u);
  r := public.create_sale(v_org, v_c, jsonb_build_object('product_items', jsonb_build_array(jsonb_build_object('item_id', p2, 'qty', 1)),
         'spare_items', jsonb_build_array(jsonb_build_object('item_id', sp, 'qty', 1)), 'amc', null, 'discount_percent', 0, 'payment_method', 'cash'), q2);
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC1/AC3 after matching it converts at the quoted 1400', (select status::text from quotations where id = q2) = 'converted'
    and (select ii.price from invoice_items ii where ii.org_id = v_org and ii.item_id = p2) = 1400);
  x := pg_temp.try_as(u, format('update public.quotations set content = %L where id = %L', '{"inclusions":["late"]}', q2));
  perform pg_temp.chk('content locked after conversion', x like '%can no longer change%', x);

  perform pg_temp.chk('item code still stamped by its trigger, null for a quote-only line',
    (select item_code = 'T-QLP-1' from quotation_items where quotation_id = q and item_id = p1)
    and (select item_code is null from quotation_items where quotation_id = q2 and item_id = p2));

  -- a cheap quote-only line can't be used to get round the limit
  perform pg_temp.as_user(u);
  q3 := public.create_quotation(v_org, v_c, null, jsonb_build_array(jsonb_build_object('item_type', 'product', 'name', 'Softener cheap', 'qty', 1, 'price', 20000)));
  perform pg_temp.as_pg();
  select id into v_line from quotation_items where quotation_id = q3;
  x := pg_temp.try_as(u, format('select public.update_quotation(%L, %L, 0, null, null, %L)', q3,
         jsonb_build_array(jsonb_build_object('item_type', 'product', 'id', v_line, 'item_id', p1, 'qty', 1)), 'match'));
  perform pg_temp.chk('matching a 20000 line to a 48000 item is refused by the limit', x like '%percent of the subtotal%', x);

  -- ---------- AC7 who can write ----------
  x := pg_temp.try_as(u, format('insert into public.quotation_items (org_id, quotation_id, item_type, item_id, name, qty, price, catalog_price) values (%L, %L, %L, %L, %L, 1, 1, 1)', v_org, q, 'product', p2, 'x'));
  perform pg_temp.chk('AC7 direct line insert refused', x like '%row-level security%', x);
  perform pg_temp.as_user(u);
  update quotation_items set price = 1 where quotation_id = q; get diagnostics n = row_count;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC7 direct line update changes nothing', n = 0);
  x := pg_temp.try_as(v_other, format('select public.create_quotation(%L, %L, null, %L)', v_org, v_c, jsonb_build_array(jsonb_build_object('item_type', 'product', 'item_id', p1, 'qty', 1))));
  perform pg_temp.chk('staff of another organisation refused', x like '%only sales staff%', x);
  x := pg_temp.try_as(v_tech, format('select public.create_quotation(%L, %L, null, %L)', v_org, v_c, jsonb_build_array(jsonb_build_object('item_type', 'product', 'item_id', p1, 'qty', 1))));
  perform pg_temp.chk('technician refused', x like '%only sales staff%', x);

  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
