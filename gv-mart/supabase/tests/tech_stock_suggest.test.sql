-- DB tests for 20270314100000_tech_stock_suggest (build-docs/features/technician-stock.md, step 1.5 / step E).
-- Run after 20270310100000 .. 20270314100000 in ONE request. Self-contained (own pg_temp helpers); ends in RAISE so
-- everything rolls back. pg_temp.chk is only ever called as the session owner (after as_pg): authenticated cannot
-- write the temp results table. Names: AC9 = feature acceptance criterion 9, SG = suggest rules, SEC = role / org checks.
do $t$
declare
  v_org uuid; v_master uuid; v_ops uuid; v_sales uuid; v_tp1 uuid; v_tp2 uuid; v_t1 uuid; v_t2 uuid;
  v_org2 uuid; v_ops2 uuid; v_tp3 uuid; v_t3 uuid; v_s7 uuid; v_s8 uuid; v_s9 uuid;
  v_s1 uuid; v_s2 uuid; v_s3 uuid; v_s4 uuid; v_s5 uuid; v_s6 uuid; v_p1 uuid; v_brand uuid; v_model uuid;
  v_rows jsonb; v_rows2 jsonb; v_err text; v_mv integer; v_h uuid;
  v_pass integer; v_fail integer;
begin
  create temp table if not exists res (n serial, line text);
  create or replace function pg_temp.chk(p_name text, p_ok boolean, p_info text default '') returns void language plpgsql as $f$
  begin insert into pg_temp.res(line) values (case when coalesce(p_ok, false) then 'PASS  ' else 'FAIL  ' end || p_name || case when p_info <> '' then '  [' || p_info || ']' else '' end); end $f$;
  create or replace function pg_temp.mkuser(p_role text, p_org uuid) returns uuid language plpgsql as $f$
  declare v uuid := gen_random_uuid();
  begin
    insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
    values (v, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', '__t_' || p_role || '_' || v || '@test.invalid', 'x', now(), now(), now(), '{}', '{}');
    insert into public.profiles (id, org_id, full_name, role, is_active) values (v, p_org, '__TEST_ ' || p_role || ' ' || left(v::text, 4), p_role::public.user_role, true)
      on conflict (id) do update set role = excluded.role, is_active = true, org_id = excluded.org_id, full_name = excluded.full_name;
    return v;
  end $f$;
  create or replace function pg_temp.as_user(p_uid uuid) returns void language plpgsql as $f$
  begin perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true); execute 'set local role authenticated'; end $f$;
  create or replace function pg_temp.as_pg() returns void language plpgsql as $f$
  begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); end $f$;
  create or replace function pg_temp.suggest(p_tech uuid) returns jsonb language sql as $f$
    select coalesce(jsonb_agg(to_jsonb(s)), '[]'::jsonb) from public.suggest_handover_qty(p_tech) s $f$;

  -- ── fixtures ──
  insert into organizations (name) values ('__TEST_tech_stock_suggest') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  v_master := pg_temp.mkuser('master', v_org);
  v_ops := pg_temp.mkuser('operation_admin', v_org);
  v_sales := pg_temp.mkuser('sales_admin', v_org);
  v_tp1 := pg_temp.mkuser('technician', v_org);
  v_tp2 := pg_temp.mkuser('technician', v_org);
  insert into technicians (org_id, profile_id, is_active) values (v_org, v_tp1, true) returning id into v_t1;
  insert into technicians (org_id, profile_id, is_active) values (v_org, v_tp2, true) returning id into v_t2;
  insert into spares (org_id, name, sku, price) values (v_org, '__TEST_ A Filter', 'T-A', 50) returning id into v_s1;
  insert into spares (org_id, name, sku, price) values (v_org, '__TEST_ B Membrane', 'T-B', 900) returning id into v_s2;
  insert into spares (org_id, name, sku, price) values (v_org, '__TEST_ C Pump', null, 1500) returning id into v_s3;
  insert into spares (org_id, name, sku, price, is_active) values (v_org, '__TEST_ D Old valve', 'T-D', 30, false) returning id into v_s4;
  insert into spares (org_id, name, sku, price) values (v_org, '__TEST_ E Tap', 'T-E', 80) returning id into v_s5;
  insert into spares (org_id, name, sku, price) values (v_org, '__TEST_ F Pipe', 'T-F', 20) returning id into v_s6;
  insert into brands (org_id, name, category) values (v_org, '__TEST_ brand', 'ro') returning id into v_brand;
  insert into models (org_id, brand_id, name) values (v_org, v_brand, '__TEST_ model') returning id into v_model;
  insert into products (org_id, name, category, brand_id, model_id, price) values (v_org, '__TEST_ RO unit', 'ro', v_brand, v_model, 10000) returning id into v_p1;
  insert into organizations (name) values ('__TEST_tech_stock_suggest_other') returning id into v_org2;
  insert into settings (org_id) values (v_org2) on conflict (org_id) do nothing;
  v_ops2 := pg_temp.mkuser('operation_admin', v_org2);

  -- Use on his jobs, written as create_service_invoice writes it (change -qty, technician set, ref = visit).
  insert into inventory_movements (org_id, item_type, item_id, change_qty, reason, ref_id, technician_id, created_at) values
    (v_org, 'spare', v_s1, -3, 'service_use_van',       gen_random_uuid(), v_t1, now() - interval '2 days'),
    (v_org, 'spare', v_s1, -2, 'service_use_shortfall', gen_random_uuid(), v_t1, now() - interval '10 days'),  -- from the warehouse: still his use
    (v_org, 'spare', v_s2, -2, 'service_use_van',       gen_random_uuid(), v_t1, now() - interval '5 days'),   -- he holds 4: nothing to suggest
    (v_org, 'spare', v_s3, -4, 'service_use_van',       gen_random_uuid(), v_t1, now() - interval '29 days'),  -- holds nothing
    (v_org, 'spare', v_s4, -3, 'service_use_van',       gen_random_uuid(), v_t1, now() - interval '1 day'),    -- inactive spare
    (v_org, 'spare', v_s5, -6, 'service_use_van',       gen_random_uuid(), v_t1, now() - interval '31 days'),  -- older than 30 days
    (v_org, 'spare', v_s5, -9, 'spare_handover',        gen_random_uuid(), v_t1, now() - interval '1 day'),    -- not use
    (v_org, 'spare', v_s5, -2, 'return_damaged',        gen_random_uuid(), v_t1, now() - interval '1 day'),    -- not use
    (v_org, 'spare', v_s6, -5, 'service_use_van',       gen_random_uuid(), v_t2, now() - interval '1 day'),    -- the other technician
    (v_org, 'product', v_p1, -1, 'service_use_van',     gen_random_uuid(), v_t1, now() - interval '1 day');    -- not a spare
  insert into technician_stock_levels (org_id, technician_id, item_type, item_id, stock_qty) values
    (v_org, v_t1, 'spare', v_s1, 2), (v_org, v_t1, 'spare', v_s2, 4), (v_org, v_t2, 'spare', v_s6, 10);
  select count(*) into v_mv from inventory_movements where org_id = v_org;

  -- ── grants ──
  perform pg_temp.chk('grants: executable by authenticated, not anon',
    has_function_privilege('authenticated', 'public.suggest_handover_qty(uuid)', 'execute')
    and not has_function_privilege('anon', 'public.suggest_handover_qty(uuid)', 'execute'));
  perform pg_temp.chk('grants: SECURITY DEFINER with search_path, one overload',
    (select bool_and(p.prosecdef and p.proconfig::text like '%search_path=public%') and count(*) = 1
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'suggest_handover_qty'));

  -- ── AC9 / SG ──
  perform pg_temp.as_user(v_ops);
  v_rows := pg_temp.suggest(v_t1);
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC9 ops: two spares suggested', jsonb_array_length(v_rows) = 2, v_rows::text);
  perform pg_temp.chk('AC9 biggest first: pump 4 (used 4, holds 0), then filter 3',
    (v_rows->0->>'spare_id')::uuid = v_s3 and (v_rows->0->>'suggested_qty')::int = 4
    and (v_rows->1->>'spare_id')::uuid = v_s1 and (v_rows->1->>'suggested_qty')::int = 3, v_rows::text);
  perform pg_temp.chk('SG filter: used 5 (van 3 + warehouse 2), holds 2, name + sku returned',
    (v_rows->1->>'used_30d')::int = 5 and (v_rows->1->>'balance')::int = 2
    and v_rows->1->>'spare_name' = '__TEST_ A Filter' and v_rows->1->>'spare_sku' = 'T-A', v_rows::text);
  perform pg_temp.chk('SG pump: no sku is null, balance 0 when he holds none',
    v_rows->0->'spare_sku' = 'null'::jsonb and (v_rows->0->>'balance')::int = 0, v_rows::text);
  perform pg_temp.chk('SG not suggested: covered by balance, inactive, older than 30 days, other technician, non-use reasons, products',
    not exists (select 1 from jsonb_array_elements(v_rows) e where (e->>'spare_id')::uuid in (v_s2, v_s4, v_s5, v_s6, v_p1)));
  perform pg_temp.chk('SG read-only: no movement or balance written',
    (select count(*) from inventory_movements where org_id = v_org) = v_mv
    and (select sum(stock_qty) from technician_stock_levels where org_id = v_org) = 16);

  perform pg_temp.as_user(v_master);
  v_rows2 := pg_temp.suggest(v_t1);
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC9 master gets the same list', v_rows2 = v_rows, coalesce(v_rows2::text, 'null'));
  perform pg_temp.as_user(v_master);
  v_rows := pg_temp.suggest(v_t2);
  perform pg_temp.as_pg();
  perform pg_temp.chk('SG empty when his balance covers his use (holds 10, used 5)', v_rows = '[]'::jsonb, v_rows::text);

  -- Balance rises above use -> drops out; never a negative suggestion.
  update technician_stock_levels set stock_qty = 9 where technician_id = v_t1 and item_id = v_s1;
  perform pg_temp.as_user(v_ops);
  v_rows := pg_temp.suggest(v_t1);
  perform pg_temp.as_pg();
  perform pg_temp.chk('SG >= 0: filter dropped once he holds more than he used; no row <= 0',
    jsonb_array_length(v_rows) = 1 and (v_rows->0->>'spare_id')::uuid = v_s3
    and not exists (select 1 from jsonb_array_elements(v_rows) e where (e->>'suggested_qty')::int <= 0), v_rows::text);

  -- ── SEC ──
  v_err := null;
  begin perform pg_temp.as_user(v_sales); perform pg_temp.suggest(v_t1);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('SEC sales_admin refused', v_err like '%only master or operation_admin%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_tp1); perform pg_temp.suggest(v_t1);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('SEC technician refused (even for himself)', v_err like '%only master or operation_admin%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_ops2); perform pg_temp.suggest(v_t1);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('SEC ops of another org: technician not found', v_err like '%technician not found%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_ops); perform pg_temp.suggest(gen_random_uuid());
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('SEC unknown technician: not found', v_err like '%technician not found%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_ops); perform pg_temp.suggest(null);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('SEC null technician: not found', v_err like '%technician not found%', coalesce(v_err, 'no error'));
  v_err := null;
  begin execute 'set local role anon'; perform public.suggest_handover_qty(v_t1);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('SEC anon has no EXECUTE', v_err like '%permission denied%', coalesce(v_err, 'no error'));

  -- ── Tester additions (QA step E): tie order, exact cover, shortfall-only use, holding without use ──
  v_tp3 := pg_temp.mkuser('technician', v_org);
  insert into technicians (org_id, profile_id, is_active) values (v_org, v_tp3, true) returning id into v_t3;
  insert into spares (org_id, name, sku, price) values (v_org, '__TEST_ H Washer', 'T-H', 5) returning id into v_s7;
  insert into spares (org_id, name, sku, price) values (v_org, '__TEST_ G Clip', 'T-G', 5) returning id into v_s8;
  insert into spares (org_id, name, sku, price) values (v_org, '__TEST_ I Seal', 'T-I', 5) returning id into v_s9;
  insert into inventory_movements (org_id, item_type, item_id, change_qty, reason, ref_id, technician_id, created_at) values
    (v_org, 'spare', v_s7, -2, 'service_use_van',       gen_random_uuid(), v_t3, now() - interval '3 days'),
    (v_org, 'spare', v_s8, -1, 'service_use_shortfall', gen_random_uuid(), v_t3, now() - interval '3 days'),  -- shortfall only
    (v_org, 'spare', v_s8, -1, 'service_use_shortfall', gen_random_uuid(), v_t3, now() - interval '4 days'),
    (v_org, 'spare', v_s9, -3, 'service_use_van',       gen_random_uuid(), v_t3, now() - interval '3 days');  -- holds exactly 3
  insert into technician_stock_levels (org_id, technician_id, item_type, item_id, stock_qty) values
    (v_org, v_t3, 'spare', v_s9, 3), (v_org, v_t3, 'spare', v_s1, 5);  -- s1: holds, never used -> nothing
  perform pg_temp.as_user(v_ops);
  v_rows := pg_temp.suggest(v_t3);
  perform pg_temp.as_pg();
  perform pg_temp.chk('QA-E tie on qty is ordered by name (G Clip before H Washer), both 2',
    jsonb_array_length(v_rows) = 2
    and (v_rows->0->>'spare_id')::uuid = v_s8 and (v_rows->0->>'suggested_qty')::int = 2
    and (v_rows->1->>'spare_id')::uuid = v_s7 and (v_rows->1->>'suggested_qty')::int = 2, v_rows::text);
  perform pg_temp.chk('QA-E shortfall-only use counts (2 x 1 from warehouse = used 2, holds 0)',
    (v_rows->0->>'used_30d')::int = 2 and (v_rows->0->>'balance')::int = 0, v_rows::text);
  perform pg_temp.chk('QA-E exact cover (used 3, holds 3) and held-but-unused spares are not suggested',
    not exists (select 1 from jsonb_array_elements(v_rows) e where (e->>'spare_id')::uuid in (v_s9, v_s1)), v_rows::text);
  perform pg_temp.as_user(v_ops);
  v_rows2 := pg_temp.suggest(v_t1);
  perform pg_temp.as_pg();
  perform pg_temp.chk('QA-E other technicians unaffected by his use (t1 still only the pump)',
    (select jsonb_agg(e->>'spare_id') from jsonb_array_elements(v_rows2) e) = jsonb_build_array(v_s3::text), v_rows2::text);
  perform pg_temp.chk('QA-E function is STABLE (read-only, safe to call repeatedly)',
    (select p.provolatile = 's' from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = 'suggest_handover_qty'));

  -- ── SG pending: stock already on its way (pending hand-overs, not accepted yet) is not suggested again ──
  -- t1 pump: used 4, holds 0. Pending 3 (unflagged) + pending 2 flagged as received 0 -> 3 on the way; cancelled and
  -- confirmed hand-overs do not count (confirmed stock is already in his balance).
  insert into spare_handovers (org_id, technician_id, date, status, given_by) values (v_org, v_t1, current_date, 'pending', v_master) returning id into v_h;
  insert into spare_handover_items (org_id, handover_id, item_type, item_id, qty_given) values (v_org, v_h, 'spare', v_s3, 3);
  insert into spare_handovers (org_id, technician_id, date, status, given_by) values (v_org, v_t1, current_date, 'pending', v_master) returning id into v_h;
  insert into spare_handover_items (org_id, handover_id, item_type, item_id, qty_given, received_qty) values (v_org, v_h, 'spare', v_s3, 2, 0);
  insert into spare_handovers (org_id, technician_id, date, status, given_by) values (v_org, v_t1, current_date, 'cancelled', v_master) returning id into v_h;
  insert into spare_handover_items (org_id, handover_id, item_type, item_id, qty_given) values (v_org, v_h, 'spare', v_s3, 5);
  insert into spare_handovers (org_id, technician_id, date, status, given_by) values (v_org, v_t1, current_date, 'confirmed', v_master) returning id into v_h;
  insert into spare_handover_items (org_id, handover_id, item_type, item_id, qty_given) values (v_org, v_h, 'spare', v_s3, 5);
  insert into spare_handovers (org_id, technician_id, date, status, given_by) values (v_org, v_t3, current_date, 'pending', v_master) returning id into v_h;
  insert into spare_handover_items (org_id, handover_id, item_type, item_id, qty_given) values (v_org, v_h, 'spare', v_s3, 9);  -- another technician's
  perform pg_temp.as_user(v_ops);
  v_rows := pg_temp.suggest(v_t1);
  perform pg_temp.as_pg();
  perform pg_temp.chk('SG pending: pump used 4, holds 0, 3 on the way (flagged line counts received 0; cancelled, confirmed, other technician ignored) -> 1',
    jsonb_array_length(v_rows) = 1 and (v_rows->0->>'spare_id')::uuid = v_s3 and (v_rows->0->>'on_the_way')::int = 3
    and (v_rows->0->>'balance')::int = 0 and (v_rows->0->>'suggested_qty')::int = 1, v_rows::text);
  perform pg_temp.as_user(v_ops);
  v_rows2 := pg_temp.suggest(v_t3);
  perform pg_temp.as_pg();
  perform pg_temp.chk('SG on_the_way is 0 when none of that spare is pending (t3: only a pump is pending, not G Clip / H Washer)',
    jsonb_array_length(v_rows2) = 2
    and not exists (select 1 from jsonb_array_elements(v_rows2) e where (e->>'on_the_way')::int <> 0), v_rows2::text);
  insert into spare_handovers (org_id, technician_id, date, status, given_by) values (v_org, v_t1, current_date, 'pending', v_master) returning id into v_h;
  insert into spare_handover_items (org_id, handover_id, item_type, item_id, qty_given) values (v_org, v_h, 'spare', v_s3, 1);
  perform pg_temp.as_user(v_ops);
  v_rows := pg_temp.suggest(v_t1);
  perform pg_temp.as_pg();
  perform pg_temp.chk('SG pending: pump dropped once pending covers his use (Suggest twice does not double up)', v_rows = '[]'::jsonb, v_rows::text);

  select count(*) filter (where line like 'PASS%'), count(*) filter (where line like 'FAIL%') into v_pass, v_fail from pg_temp.res;
  raise exception 'RESULTS: % passed, % failed%', v_pass, v_fail, E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
