-- DB tests for 20270310100000_tech_stock_handover_accept (build-docs/features/technician-stock.md, step 1.1).
-- Run after the migration body, in ONE request. Self-contained (creates its own pg_temp helpers); ends in RAISE so
-- everything rolls back. Names: B1-B4 = the four bugs, AC = feature acceptance criteria, D2 = owner decision.
do $t$
declare
  v_org uuid; v_master uuid; v_ops uuid; v_sales uuid; v_tp1 uuid; v_tp2 uuid; v_t1 uuid; v_t2 uuid;
  v_brand uuid; v_model uuid; v_s1 uuid; v_s2 uuid; v_s_off uuid; v_p1 uuid; v_g1 uuid; v_s4 uuid; v_s5 uuid;
  v_h0 uuid; v_h1 uuid; v_h2 uuid; v_h3 uuid; v_h4 uuid; v_ret uuid;
  v_l_s1 uuid; v_l_s4 uuid; v_l_s5 uuid; v_l_h4 uuid;
  v_res jsonb; v_res2 jsonb; v_err text; v_n integer;
  -- tester additions (edge cases + AC gaps)
  v_org2 uuid; v_ops2 uuid; v_tpo2 uuid; v_to2 uuid; v_tp3 uuid; v_t3 uuid; v_s3 uuid;
  v_h5 uuid; v_h6 uuid; v_h7 uuid; v_h8 uuid; v_l5_s1 uuid; v_l5_s5 uuid; v_l_h7 uuid;
  v_wh0 integer; v_held0 integer; v_whg0 integer; v_heldg0 integer;
  v_pass integer; v_fail integer;
  c_sig constant text := 'data:image/png;base64,ADMIN';
  c_tsig constant text := 'data:image/png;base64,TECH';
begin
  create temp table if not exists res (n serial, line text);
  create or replace function pg_temp.chk(p_name text, p_ok boolean, p_info text default '') returns void language plpgsql as $f$
  begin insert into pg_temp.res(line) values (case when coalesce(p_ok, false) then 'PASS  ' else 'FAIL  ' end || p_name || case when p_info <> '' then '  [' || p_info || ']' else '' end); end $f$;
  create or replace function pg_temp.mkuser(p_role text, p_org uuid) returns uuid language plpgsql as $f$
  declare v uuid := gen_random_uuid();
  begin
    insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
    values (v, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', '__t_' || p_role || '_' || v || '@test.invalid', 'x', now(), now(), now(), '{}', '{}');
    insert into public.profiles (id, org_id, full_name, role, is_active) values (v, p_org, '__TEST_ ' || p_role, p_role::public.user_role, true)
      on conflict (id) do update set role = excluded.role, is_active = true, org_id = excluded.org_id;
    return v;
  end $f$;
  create or replace function pg_temp.as_user(p_uid uuid) returns void language plpgsql as $f$
  begin perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true); execute 'set local role authenticated'; end $f$;
  create or replace function pg_temp.as_pg() returns void language plpgsql as $f$
  begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); end $f$;
  create or replace function pg_temp.wh(p_org uuid, p_id uuid) returns integer language sql as $f$
    select stock_qty from public.inventory where org_id = p_org and item_id = p_id and location = 'warehouse' $f$;
  create or replace function pg_temp.held(p_tech uuid, p_id uuid) returns integer language sql as $f$
    select coalesce((select stock_qty from public.technician_stock_levels where technician_id = p_tech and item_id = p_id), 0) $f$;

  -- ── fixtures ──
  insert into organizations (name) values ('__TEST_tech_stock_accept') returning id into v_org;
  insert into settings (org_id) values (v_org) on conflict (org_id) do nothing;
  v_master := pg_temp.mkuser('master', v_org);
  v_ops := pg_temp.mkuser('operation_admin', v_org);
  v_sales := pg_temp.mkuser('sales_admin', v_org);
  v_tp1 := pg_temp.mkuser('technician', v_org);
  v_tp2 := pg_temp.mkuser('technician', v_org);
  insert into technicians (org_id, profile_id, is_active) values (v_org, v_tp1, true) returning id into v_t1;
  insert into technicians (org_id, profile_id, is_active) values (v_org, v_tp2, true) returning id into v_t2;
  insert into brands (org_id, name, category) values (v_org, '__TEST_ brand', 'ro') returning id into v_brand;
  insert into models (org_id, brand_id, name) values (v_org, v_brand, '__TEST_ model') returning id into v_model;
  insert into products (org_id, name, category, brand_id, model_id, price) values (v_org, '__TEST_ RO unit', 'ro', v_brand, v_model, 10000) returning id into v_p1;
  insert into spares (org_id, name, sku, price) values (v_org, '__TEST_ Filter', 'T-F1', 50) returning id into v_s1;
  insert into spares (org_id, name, sku, price) values (v_org, '__TEST_ Membrane', 'T-M1', 900) returning id into v_s2;
  insert into spares (org_id, name, sku, price, is_active) values (v_org, '__TEST_ Old part', 'T-OLD', 10, false) returning id into v_s_off;
  insert into gifts (org_id, name, threshold_amount) values (v_org, '__TEST_ Bottle', 0) returning id into v_g1;
  insert into spares (org_id, name, sku, price) values (v_org, '__TEST_ Tap', 'T-T1', 80) returning id into v_s4;
  insert into spares (org_id, name, sku, price) values (v_org, '__TEST_ Clip', 'T-C1', 3) returning id into v_s5;
  insert into inventory (org_id, item_type, item_id, stock_qty, location) values
    (v_org, 'spare', v_s1, 10, 'warehouse'), (v_org, 'spare', v_s2, 2, 'warehouse'),
    (v_org, 'product', v_p1, 5, 'warehouse'), (v_org, 'gift', v_g1, 3, 'warehouse'),
    (v_org, 'spare', v_s4, 5, 'warehouse'), (v_org, 'spare', v_s5, 3, 'warehouse')
  -- gifts_create_inventory_row (20260729120000) already made the gift's warehouse row at 0; a plain insert hit
  -- inventory_item_location_idx and aborted the whole test before any check ran.
  on conflict (org_id, item_type, item_id, location) do update set stock_qty = excluded.stock_qty;
  -- tester additions: a second org, an inactive technician, a spare with NO warehouse record (D2 extreme)
  insert into organizations (name) values ('__TEST_tech_stock_accept_other') returning id into v_org2;
  insert into settings (org_id) values (v_org2) on conflict (org_id) do nothing;
  v_ops2 := pg_temp.mkuser('operation_admin', v_org2);
  v_tpo2 := pg_temp.mkuser('technician', v_org2);
  insert into technicians (org_id, profile_id, is_active) values (v_org2, v_tpo2, true) returning id into v_to2;
  v_tp3 := pg_temp.mkuser('technician', v_org);
  insert into technicians (org_id, profile_id, is_active) values (v_org, v_tp3, false) returning id into v_t3;
  insert into spares (org_id, name, sku, price) values (v_org, '__TEST_ Washer', 'T-W1', 5) returning id into v_s3;

  -- ── grants ──
  perform pg_temp.chk('grants: new + kept RPCs executable by authenticated, not anon',
    has_function_privilege('authenticated', 'public.create_spare_handover(uuid,uuid,date,jsonb,text)', 'execute')
    and has_function_privilege('authenticated', 'public.accept_spare_handover(uuid,text,jsonb)', 'execute')
    and has_function_privilege('authenticated', 'public.cancel_spare_handover(uuid)', 'execute')
    and has_function_privilege('authenticated', 'public.confirm_spare_handover(uuid,text,text)', 'execute')
    and has_function_privilege('authenticated', 'public.report_spare_handover_discrepancy(uuid,uuid,integer,text)', 'execute')
    and has_function_privilege('authenticated', 'public.admin_sign_spare_handover(uuid,text)', 'execute')
    and not has_function_privilege('anon', 'public.admin_sign_spare_handover(uuid,text)', 'execute')
    and not has_function_privilege('anon', 'public.create_spare_handover(uuid,uuid,date,jsonb,text)', 'execute')
    and not has_function_privilege('anon', 'public.accept_spare_handover(uuid,text,jsonb)', 'execute')
    and not has_function_privilege('anon', 'public.cancel_spare_handover(uuid)', 'execute')
    and not has_function_privilege('anon', 'public.confirm_spare_handover(uuid,text,text)', 'execute'));
  perform pg_temp.chk('grants: old 4-arg create_spare_handover is gone (no stale overload)',
    (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'create_spare_handover') = 1);
  perform pg_temp.chk('grants: internal helpers not callable by authenticated',
    not has_function_privilege('authenticated', 'public._stock_item_name(uuid,public.item_type,uuid,boolean)', 'execute')
    and not has_function_privilege('authenticated', 'public._spare_handover_result(uuid,boolean)', 'execute'));
  perform pg_temp.chk('grants: all new RPCs are SECURITY DEFINER with search_path',
    (select bool_and(p.prosecdef and p.proconfig::text like '%search_path=public%') from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname in ('create_spare_handover', 'accept_spare_handover', 'cancel_spare_handover', 'confirm_spare_handover', 'report_spare_handover_discrepancy', 'admin_sign_spare_handover')));
  perform pg_temp.chk('RLS: ops FOR ALL write policies on hand-over tables are gone, staff select policies stay',
    not exists (select 1 from pg_policies where schemaname = 'public' and policyname in ('spare_handovers_write_ops', 'spare_handover_items_write_ops'))
    and exists (select 1 from pg_policies where schemaname = 'public' and policyname = 'spare_handovers_select_staff')
    and exists (select 1 from pg_policies where schemaname = 'public' and policyname = 'spare_handover_items_select_staff'));

  -- ── AC1 create: roles + validation ──
  v_err := null;
  begin perform pg_temp.as_user(v_sales);
    perform public.create_spare_handover(v_org, v_t1, current_date, jsonb_build_array(jsonb_build_object('item_type', 'spare', 'item_id', v_s1, 'qty', 1)), c_sig);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC1 sales_admin cannot create a hand-over', v_err like '%not ops staff%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_tp1);
    perform public.create_spare_handover(v_org, v_t1, current_date, jsonb_build_array(jsonb_build_object('item_type', 'spare', 'item_id', v_s1, 'qty', 1)), c_sig);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC1 technician cannot create his own hand-over', v_err like '%not ops staff%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_master);
    perform public.create_spare_handover(v_org, v_t1, current_date, jsonb_build_array(jsonb_build_object('item_type', 'spare', 'item_id', v_s1, 'qty', 1)), '  ');
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('B2 create refused without the office signature', v_err like '%signature is required%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_master);
    perform public.create_spare_handover(v_org, v_t1, current_date, jsonb_build_array(jsonb_build_object('item_type', 'spare', 'item_id', v_s_off, 'qty', 1)), c_sig);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC1 inactive item refused', v_err like '%not an active%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_master);
    perform public.create_spare_handover(v_org, v_t1, current_date, jsonb_build_array(jsonb_build_object('item_type', 'spare', 'item_id', v_s1, 'qty', 0)), c_sig);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC1 quantity 0 refused', v_err like '%not above 0%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_master);
    perform public.create_spare_handover(v_org, v_t1, current_date, jsonb_build_array(jsonb_build_object('item_type', 'van', 'item_id', v_s1, 'qty', 1)), c_sig);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC1 unknown item type refused', v_err like '%not an active%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_master);
    perform public.create_spare_handover(v_org, v_t1, current_date, jsonb_build_array(jsonb_build_object('item_type', 'spare', 'item_id', v_p1, 'qty', 1)), c_sig);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC1 item id of the wrong type refused (product id sent as spare)', v_err like '%not an active%', coalesce(v_err, 'no error'));

  -- Spares-only gate (MEMORY.md 2026-12-21) until step C (20270312100000) lifts it (D4). This file runs both before and
  -- after step C: the check follows whichever is applied. A hand-over that is created is undone at once (the
  -- 'created' raise rolls the sub-block back) so the counts below are not affected.
  select count(*) into v_n from spare_handovers where org_id = v_org;
  v_err := null;
  begin perform pg_temp.as_user(v_master);
    perform public.create_spare_handover(v_org, v_t1, current_date, jsonb_build_array(jsonb_build_object('item_type', 'product', 'item_id', v_p1, 'qty', 1)), c_sig);
    raise exception 'created';
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  if to_regprocedure('public.request_spare_return(uuid,jsonb,text)') is null then
    perform pg_temp.chk('gate: a product hand-over is refused for now', v_err like '%only spares%', coalesce(v_err, 'no error'));
  else
    perform pg_temp.chk('D4 (step C applied): a product hand-over is created', v_err = 'created', coalesce(v_err, 'no error'));
  end if;
  v_err := null;
  begin perform pg_temp.as_user(v_master);
    perform public.create_spare_handover(v_org, v_t1, current_date, jsonb_build_array(
      jsonb_build_object('item_type', 'spare', 'item_id', v_s1, 'qty', 1), jsonb_build_object('item_type', 'gift', 'item_id', v_g1, 'qty', 1)), c_sig);
    raise exception 'created';
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  if to_regprocedure('public.request_spare_return(uuid,jsonb,text)') is null then
    perform pg_temp.chk('gate: a gift line refuses the whole hand-over, nothing written', v_err like '%only spares%'
      and (select count(*) from spare_handovers where org_id = v_org) = v_n, coalesce(v_err, 'no error'));
  else
    perform pg_temp.chk('D4 (step C applied): a spare + gift hand-over is created', v_err = 'created'
      and (select count(*) from spare_handovers where org_id = v_org) = v_n, coalesce(v_err, 'no error'));
  end if;

  -- ── B4 + AC2: create moves nothing ──
  perform pg_temp.as_user(v_master);
  v_h1 := public.create_spare_handover(v_org, v_t1, current_date, jsonb_build_array(
    jsonb_build_object('item_type', 'spare', 'item_id', v_s1, 'qty', 3),
    jsonb_build_object('item_type', 'spare', 'item_id', v_s1, 'qty', 1),
    jsonb_build_object('item_type', 'spare', 'item_id', v_s4, 'qty', 2),
    jsonb_build_object('item_type', 'spare', 'item_id', v_s5, 'qty', 1)), c_sig);
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC1 master creates: pending, given_by = master, office signature stored',
    (select status = 'pending' and given_by = v_master and admin_sign_url = c_sig and tech_sign_url is null from spare_handovers where id = v_h1));
  perform pg_temp.chk('AC1 3 lines (duplicate spare merged to 4), item_type spare and spare_id = item_id on each',
    (select count(*) from spare_handover_items where handover_id = v_h1) = 3
    and (select qty_given = 4 from spare_handover_items where handover_id = v_h1 and item_id = v_s1)
    and not exists (select 1 from spare_handover_items where handover_id = v_h1 and (item_type <> 'spare' or spare_id is distinct from item_id)));
  perform pg_temp.chk('B4 create moves no stock (warehouse unchanged, technician holds nothing, no movement)',
    pg_temp.wh(v_org, v_s1) = 10 and pg_temp.wh(v_org, v_s4) = 5 and pg_temp.wh(v_org, v_s5) = 3
    and not exists (select 1 from technician_stock_levels where technician_id = v_t1)
    and not exists (select 1 from inventory_movements where ref_id = v_h1));
  select id into v_l_s1 from spare_handover_items where handover_id = v_h1 and item_id = v_s1;
  select id into v_l_s4 from spare_handover_items where handover_id = v_h1 and item_id = v_s4;
  select id into v_l_s5 from spare_handover_items where handover_id = v_h1 and item_id = v_s5;

  -- ── B1 + B2: an unsigned (old-style) hand-over cannot be accepted, and the phone can't supply the office signature ──
  insert into spare_handovers (org_id, technician_id, date, status, given_by) values (v_org, v_t1, current_date - 3, 'pending', v_master) returning id into v_h0;
  insert into spare_handover_items (org_id, handover_id, spare_id, qty_given) values (v_org, v_h0, v_s1, 1);
  v_err := null;
  begin perform pg_temp.as_user(v_tp1); perform public.accept_spare_handover(v_h0, c_tsig, null);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('B1 accept refused until the office has signed', v_err like '%has not signed%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_tp1); perform public.confirm_spare_handover(v_h0, c_tsig, 'data:image/png;base64,FORGED');
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('B2 old confirm with a phone-supplied admin signature is refused and stores nothing',
    v_err like '%has not signed%'
    and (select admin_sign_url is null and status = 'pending' from spare_handovers where id = v_h0), coalesce(v_err, 'no error'));
  perform pg_temp.chk('trigger: old spare_id-only insert gets item_type spare + item_id',
    (select item_type = 'spare' and item_id = v_s1 from spare_handover_items where handover_id = v_h0));

  -- ── B3: two hand-overs on one day, plus an older one, all visible to the technician ──
  perform pg_temp.as_user(v_ops);
  v_h2 := public.create_spare_handover(v_org, v_t1, current_date, jsonb_build_array(jsonb_build_object('item_type', 'spare', 'item_id', v_s1, 'qty', 1)), c_sig);
  perform pg_temp.as_pg();
  perform pg_temp.as_user(v_tp1);
  select count(*) into v_n from spare_handovers where technician_id = v_t1 and status = 'pending';
  perform pg_temp.as_pg();
  perform pg_temp.chk('B3 technician reads all 3 pending hand-overs (two today + one older)', v_n = 3, v_n::text);
  perform pg_temp.as_user(v_tp2);
  select count(*) into v_n from spare_handovers where technician_id = v_t1;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RLS other technician sees none of them', v_n = 0, v_n::text);

  -- ── roles on accept ──
  v_err := null;
  begin perform pg_temp.as_user(v_tp2); perform public.accept_spare_handover(v_h1, c_tsig, null);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('roles other technician cannot accept', v_err like '%not found for this technician%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_sales); perform public.accept_spare_handover(v_h1, c_tsig, null);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('roles sales_admin cannot accept', v_err like '%not a technician%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_master); perform public.accept_spare_handover(v_h1, c_tsig, null);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('roles master cannot accept for the technician', v_err like '%not a technician%', coalesce(v_err, 'no error'));

  -- ── accept validation ──
  v_err := null;
  begin perform pg_temp.as_user(v_tp1);
    perform public.accept_spare_handover(v_h1, c_tsig, jsonb_build_array(jsonb_build_object('item_id', v_l_s1, 'received_qty', 5)));
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC2 received more than given refused', v_err like '%cannot be more%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_tp1);
    perform public.accept_spare_handover(v_h1, c_tsig, jsonb_build_array(jsonb_build_object('item_id', (select id from spare_handover_items where handover_id = v_h2), 'received_qty', 1)));
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC2 line from another hand-over refused', v_err like '%does not belong%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_tp1); perform public.accept_spare_handover(v_h1, '', null);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC2 accept without the technician signature refused', v_err like '%signature is required%', coalesce(v_err, 'no error'));
  perform pg_temp.chk('AC2 refused accepts moved nothing', pg_temp.wh(v_org, v_s1) = 10 and pg_temp.held(v_t1, v_s1) = 0
    and (select status from spare_handovers where id = v_h1) = 'pending');

  -- ── AC2 accept: received qty moves, difference alerted ──
  perform pg_temp.as_user(v_tp1);
  v_res := public.accept_spare_handover(v_h1, c_tsig, jsonb_build_array(
    jsonb_build_object('item_id', v_l_s1, 'received_qty', 3),
    jsonb_build_object('item_id', v_l_s4, 'received_qty', 2)));
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC2 accepted: confirmed, accepted_at + technician signature stored, office signature untouched',
    (select status = 'confirmed' and accepted_at is not null and tech_sign_url = c_tsig and admin_sign_url = c_sig from spare_handovers where id = v_h1)
    and (v_res ->> 'already_accepted')::boolean = false, v_res::text);
  perform pg_temp.chk('AC2 warehouse down by received (Filter 10->7, Tap 5->3, Clip 3->2 via missing line = given)',
    pg_temp.wh(v_org, v_s1) = 7 and pg_temp.wh(v_org, v_s4) = 3 and pg_temp.wh(v_org, v_s5) = 2,
    format('%s/%s/%s', pg_temp.wh(v_org, v_s1), pg_temp.wh(v_org, v_s4), pg_temp.wh(v_org, v_s5)));
  perform pg_temp.chk('AC2 technician holds received (Filter 3, Tap 2, Clip 1)',
    pg_temp.held(v_t1, v_s1) = 3 and pg_temp.held(v_t1, v_s4) = 2 and pg_temp.held(v_t1, v_s5) = 1);
  perform pg_temp.chk('AC2 movements logged per item with the technician',
    (select count(*) from inventory_movements where ref_id = v_h1 and reason = 'spare_handover' and technician_id = v_t1) = 3
    and (select change_qty from inventory_movements where ref_id = v_h1 and item_id = v_s1) = -3);
  perform pg_temp.chk('AC2 received_qty stored per line (3 of 4)',
    (select received_qty from spare_handover_items where id = v_l_s1) = 3 and (select received_qty from spare_handover_items where id = v_l_s5) = 1);
  perform pg_temp.chk('AC2 difference notified to operation_admin AND master',
    (select count(distinct role) from notifications where org_id = v_org and type = 'handover_qty_difference' and ref_id = v_h1
       and role in ('operation_admin', 'master') and body like '%received 3 of 4%') = 2);

  -- ── idempotent accept ──
  perform pg_temp.as_user(v_tp1);
  v_res2 := public.accept_spare_handover(v_h1, 'data:image/png;base64,OTHER', jsonb_build_array(jsonb_build_object('item_id', v_l_s1, 'received_qty', 1)));
  perform pg_temp.as_pg();
  perform pg_temp.chk('replay: second accept returns the same lines, already_accepted = true',
    (v_res2 ->> 'already_accepted')::boolean and v_res2 -> 'lines' = v_res -> 'lines', v_res2::text);
  perform pg_temp.chk('replay: nothing moved again, signature not replaced',
    pg_temp.wh(v_org, v_s1) = 7 and pg_temp.held(v_t1, v_s1) = 3
    and (select tech_sign_url from spare_handovers where id = v_h1) = c_tsig
    and (select count(*) from notifications where org_id = v_org and type = 'handover_qty_difference' and ref_id = v_h1) = 2);

  -- ── D2: warehouse shows less than received ──
  perform pg_temp.as_user(v_master);
  v_h3 := public.create_spare_handover(v_org, v_t1, current_date, jsonb_build_array(jsonb_build_object('item_type', 'spare', 'item_id', v_s2, 'qty', 5)), c_sig);
  perform pg_temp.as_pg();
  perform pg_temp.as_user(v_tp1);
  perform public.accept_spare_handover(v_h3, c_tsig, null);
  perform pg_temp.as_pg();
  perform pg_temp.chk('D2 warehouse stops at 0 (2 -> 0), technician credited all 5',
    pg_temp.wh(v_org, v_s2) = 0 and pg_temp.held(v_t1, v_s2) = 5);
  perform pg_temp.chk('D2 movements: -5 hand-over, +3 warehouse-short correction (net -2 = what the warehouse lost)',
    (select change_qty from inventory_movements where ref_id = v_h3 and reason = 'spare_handover') = -5
    and (select change_qty from inventory_movements where ref_id = v_h3 and reason = 'handover_warehouse_short') = 3);
  perform pg_temp.chk('D2 recount alert to operation_admin AND master, "short by 3"',
    (select count(distinct role) from notifications where org_id = v_org and type = 'warehouse_short_at_handover' and ref_id = v_h3
       and body like 'Warehouse count short by 3 for __TEST_ Membrane%') = 2);

  -- ── cancel ──
  v_err := null;
  begin perform pg_temp.as_user(v_sales); perform public.cancel_spare_handover(v_h2);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('cancel: sales_admin refused', v_err like '%not ops staff%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_tp1); perform public.cancel_spare_handover(v_h2);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('cancel: technician refused', v_err like '%not ops staff%', coalesce(v_err, 'no error'));
  perform pg_temp.as_user(v_ops);
  perform public.cancel_spare_handover(v_h2);
  perform public.cancel_spare_handover(v_h2);
  perform pg_temp.as_pg();
  perform pg_temp.chk('cancel: ops cancels a pending one (twice is a no-op), who + when stored, nothing moved',
    (select status = 'cancelled' and cancelled_by = v_ops and cancelled_at is not null from spare_handovers where id = v_h2)
    and not exists (select 1 from inventory_movements where ref_id = v_h2));
  v_err := null;
  begin perform pg_temp.as_user(v_tp1); perform public.accept_spare_handover(v_h2, c_tsig, null);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('cancel: technician cannot accept a cancelled hand-over', v_err like '%cancelled by the office%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_master); perform public.cancel_spare_handover(v_h1);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('cancel: an accepted hand-over cannot be cancelled', v_err like '%already accepted%', coalesce(v_err, 'no error'));

  -- ── old outbox path: queued discrepancy report then queued confirm ──
  perform pg_temp.as_user(v_master);
  v_h4 := public.create_spare_handover(v_org, v_t1, current_date - 1, jsonb_build_array(jsonb_build_object('item_type', 'spare', 'item_id', v_s1, 'qty', 2)), c_sig);
  perform pg_temp.as_pg();
  select id into v_l_h4 from spare_handover_items where handover_id = v_h4;
  perform pg_temp.as_user(v_tp1);
  perform public.report_spare_handover_discrepancy(v_org, v_l_h4, 1, 'one missing');
  perform public.confirm_spare_handover(v_h4, c_tsig, 'data:image/png;base64,FORGED');
  perform pg_temp.as_pg();
  perform pg_temp.chk('old path: discrepancy on a pending hand-over notifies operation_admin AND master',
    (select count(distinct role) from notifications where org_id = v_org and type = 'spare_handover_disputed' and ref_id = v_h4) = 2);
  perform pg_temp.chk('old path: confirm = accept with the reported qty (1 of 2); office signature kept, forged one ignored',
    (select status = 'confirmed' and admin_sign_url = c_sig from spare_handovers where id = v_h4)
    and (select received_qty from spare_handover_items where id = v_l_h4) = 1
    and pg_temp.wh(v_org, v_s1) = 6 and pg_temp.held(v_t1, v_s1) = 4,
    format('wh %s held %s', pg_temp.wh(v_org, v_s1), pg_temp.held(v_t1, v_s1)));
  v_err := null;
  begin perform pg_temp.as_user(v_tp1); perform public.report_spare_handover_discrepancy(v_org, v_l_h4, 0, 'late');
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('old path: discrepancy after accept refused with a clear message', v_err like '%already confirmed%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_tp1); perform public.confirm_spare_handover(v_h4, c_tsig, null);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('old path: replayed confirm is a no-op', v_err is null and pg_temp.held(v_t1, v_s1) = 4, coalesce(v_err, ''));

  -- ── unchanged writer: create_spare_return (spare_id only) still lands with item_type/item_id ──
  perform pg_temp.as_user(v_ops);
  v_ret := public.create_spare_return(v_org, v_t1, current_date, jsonb_build_array(jsonb_build_object('spare_id', v_s1, 'qty_returned', 1)));
  perform pg_temp.as_pg();
  perform pg_temp.chk('returns: old create_spare_return (invoker, run as ops) line gets item_type spare + item_id; trigger fires without EXECUTE',
    (select item_type = 'spare' and item_id = v_s1 and spare_id = v_s1 from spare_return_items where return_id = v_ret)
    and pg_temp.held(v_t1, v_s1) = 3);

  -- ════ Tester additions (step 1.1): AC / edge cases the developer's block did not reach ════

  -- ── roles: anon really refused (a call, not only the grant flag) ──
  v_err := null;
  begin perform set_config('request.jwt.claims', '', true); execute 'set local role anon';
    perform public.create_spare_handover(v_org, v_t1, current_date, jsonb_build_array(jsonb_build_object('item_type', 'spare', 'item_id', v_s1, 'qty', 1)), c_sig);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('roles anon calling create_spare_handover: permission denied', v_err like '%permission denied%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform set_config('request.jwt.claims', '', true); execute 'set local role anon';
    perform public.accept_spare_handover(v_h0, c_tsig, null);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('roles anon calling accept_spare_handover: permission denied', v_err like '%permission denied%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform set_config('request.jwt.claims', '', true); execute 'set local role anon';
    perform public.cancel_spare_handover(v_h0);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('roles anon calling cancel_spare_handover: permission denied', v_err like '%permission denied%', coalesce(v_err, 'no error'));

  -- ── AC1 create: org / technician / payload refusals, none of which write anything ──
  select count(*) into v_n from spare_handovers where org_id in (v_org, v_org2);
  v_err := null;
  begin perform pg_temp.as_user(v_ops);
    perform public.create_spare_handover(v_org2, v_to2, current_date, jsonb_build_array(jsonb_build_object('item_type', 'spare', 'item_id', v_s1, 'qty', 1)), c_sig);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC1 ops cannot create a hand-over in another org', v_err like '%org mismatch%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_ops);
    perform public.create_spare_handover(v_org, v_to2, current_date, jsonb_build_array(jsonb_build_object('item_type', 'spare', 'item_id', v_s1, 'qty', 1)), c_sig);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC1 technician of another org refused', v_err like '%not found or inactive%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_ops);
    perform public.create_spare_handover(v_org, v_t3, current_date, jsonb_build_array(jsonb_build_object('item_type', 'spare', 'item_id', v_s1, 'qty', 1)), c_sig);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC1 inactive technician refused', v_err like '%not found or inactive%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_ops);
    perform public.create_spare_handover(v_org, v_t1, current_date, '[]'::jsonb, c_sig);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC1 empty item list refused', v_err like '%at least one item%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_ops);
    perform public.create_spare_handover(v_org, v_t1, current_date, jsonb_build_object('item_type', 'spare', 'item_id', v_s1, 'qty', 1), c_sig);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC1 items that are not a list refused', v_err like '%at least one item%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_ops);
    perform public.create_spare_handover(v_org, v_t1, null, jsonb_build_array(jsonb_build_object('item_type', 'spare', 'item_id', v_s1, 'qty', 1)), c_sig);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC1 missing date refused', v_err like '%date is required%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_ops);
    perform public.create_spare_handover(v_org, v_t1, current_date, jsonb_build_array(jsonb_build_object('item_type', 'spare', 'item_id', v_s1, 'qty', -2)), c_sig);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC1 negative quantity refused', v_err like '%not above 0%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_ops);
    perform public.create_spare_handover(v_org, v_t1, current_date, jsonb_build_array(jsonb_build_object('item_type', 'spare', 'item_id', v_s1, 'qty', 1.5)), c_sig);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC1 fractional quantity refused', v_err is not null, coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_ops);
    perform public.create_spare_handover(v_org, v_t1, current_date, jsonb_build_array(jsonb_build_object('item_type', 'spare', 'qty', 1)), c_sig);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC1 line without an item id refused', v_err like '%not an active%', coalesce(v_err, 'no error'));
  perform pg_temp.chk('AC1 refused creates wrote no hand-over',
    (select count(*) from spare_handovers where org_id in (v_org, v_org2)) = v_n);

  -- ── AC4/B3 an older-date hand-over; accept validation; received 0 on one line ──
  perform pg_temp.as_user(v_master);
  v_h5 := public.create_spare_handover(v_org, v_t1, current_date - 10, jsonb_build_array(
    jsonb_build_object('item_type', 'spare', 'item_id', v_s1, 'qty', 2),
    jsonb_build_object('item_type', 'spare', 'item_id', v_s5, 'qty', 1)), c_sig);
  perform pg_temp.as_pg();
  select id into v_l5_s1 from spare_handover_items where handover_id = v_h5 and item_id = v_s1;
  select id into v_l5_s5 from spare_handover_items where handover_id = v_h5 and item_id = v_s5;
  v_err := null;
  begin perform pg_temp.as_user(v_tp1);
    perform public.accept_spare_handover(v_h5, c_tsig, jsonb_build_array(jsonb_build_object('item_id', v_l5_s1, 'received_qty', -1)));
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC2 negative received quantity refused', v_err like '%0 or more%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_tp1);
    perform public.accept_spare_handover(v_h5, c_tsig, jsonb_build_array(jsonb_build_object('item_id', v_l5_s1)));
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC2 line with no received quantity refused', v_err like '%0 or more%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_tp1);
    perform public.accept_spare_handover(v_h5, c_tsig, jsonb_build_array(
      jsonb_build_object('item_id', v_l5_s1, 'received_qty', 1), jsonb_build_object('item_id', v_l5_s1, 'received_qty', 1)));
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC2 the same line twice refused', v_err like '%listed twice%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_tp1);
    perform public.accept_spare_handover(v_h5, c_tsig, jsonb_build_object('item_id', v_l5_s1, 'received_qty', 1));
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC2 lines that are not a list refused', v_err like '%must be a list%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_tpo2); perform public.accept_spare_handover(v_h5, c_tsig, null);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('roles technician of another org cannot accept', v_err like '%not found for this technician%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_tp3); perform public.accept_spare_handover(v_h5, c_tsig, null);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('roles inactive technician cannot accept', v_err like '%not a technician%', coalesce(v_err, 'no error'));
  perform pg_temp.chk('AC2 refused accepts left the older hand-over pending',
    (select status from spare_handovers where id = v_h5) = 'pending' and not exists (select 1 from inventory_movements where ref_id = v_h5));

  v_wh0 := pg_temp.wh(v_org, v_s1); v_held0 := pg_temp.held(v_t1, v_s1);
  v_whg0 := pg_temp.wh(v_org, v_s5); v_heldg0 := pg_temp.held(v_t1, v_s5);
  perform pg_temp.as_user(v_tp1);
  perform public.accept_spare_handover(v_h5, c_tsig, jsonb_build_array(jsonb_build_object('item_id', v_l5_s1, 'received_qty', 0)));
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC4 a hand-over dated 10 days back is accepted', (select status = 'confirmed' and accepted_at is not null from spare_handovers where id = v_h5));
  perform pg_temp.chk('edge received 0: that line does not move (warehouse + technician unchanged, no movement), received_qty 0 stored',
    pg_temp.wh(v_org, v_s1) = v_wh0 and pg_temp.held(v_t1, v_s1) = v_held0
    and not exists (select 1 from inventory_movements where ref_id = v_h5 and item_id = v_s1)
    and (select received_qty from spare_handover_items where id = v_l5_s1) = 0,
    format('wh %s->%s held %s->%s', v_wh0, pg_temp.wh(v_org, v_s1), v_held0, pg_temp.held(v_t1, v_s1)));
  perform pg_temp.chk('edge received 0: the other line still moves, and a second hand-over of one item adds up (Clip)',
    pg_temp.held(v_t1, v_s5) = v_heldg0 + 1 and pg_temp.wh(v_org, v_s5) = v_whg0 - 1);
  perform pg_temp.chk('edge received 0: alert "received 0 of 2" to operation_admin AND master',
    (select count(distinct role) from notifications where org_id = v_org and type = 'handover_qty_difference' and ref_id = v_h5
       and role in ('operation_admin', 'master') and body like '%received 0 of 2%') = 2);
  perform pg_temp.as_user(v_master);
  select count(*) into v_n from notifications where type = 'handover_qty_difference' and ref_id = v_h5;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC2 the master can read his copy of the difference alert (Notifications page lists role=master)', v_n >= 1, v_n::text);

  -- ── D2 extreme: no warehouse record at all; item made inactive after the hand-over ──
  perform pg_temp.as_user(v_ops);
  v_h6 := public.create_spare_handover(v_org, v_t1, current_date, jsonb_build_array(jsonb_build_object('item_type', 'spare', 'item_id', v_s3, 'qty', 2)), c_sig);
  perform pg_temp.as_pg();
  update spares set is_active = false where id = v_s3;
  perform pg_temp.as_user(v_tp1);
  perform public.accept_spare_handover(v_h6, c_tsig, '[]'::jsonb);
  perform pg_temp.as_pg();
  perform pg_temp.chk('edge item made inactive after the hand-over is still accepted; an empty lines list = received as given',
    (select status from spare_handovers where id = v_h6) = 'confirmed' and pg_temp.held(v_t1, v_s3) = 2);
  perform pg_temp.chk('D2 no warehouse record: none invented, movements net 0 (-2 hand-over, +2 short)',
    not exists (select 1 from inventory where item_id = v_s3)
    and (select sum(change_qty) from inventory_movements where ref_id = v_h6) = 0);
  perform pg_temp.chk('D2 no warehouse record: "short by 2" recount alert names the item, to both roles',
    (select count(distinct role) from notifications where org_id = v_org and type = 'warehouse_short_at_handover' and ref_id = v_h6
       and role in ('operation_admin', 'master') and body like 'Warehouse count short by 2 for __TEST_ Washer%') = 2);

  -- ── AC8 staff ledger agrees with technician_stock_levels (D2 correction rows not counted as hand-over) ──
  perform pg_temp.chk('AC8 ledger: handed over = credited and balance = technician_stock_levels (Membrane 5, Washer 2)',
    (select qty_handed_over = 5 and balance = 5 from technician_spare_ledger where technician_id = v_t1 and spare_id = v_s2)
    and (select qty_handed_over = 2 and balance = 2 from technician_spare_ledger where technician_id = v_t1 and spare_id = v_s3));

  -- ── old outbox order: a queued report of MORE than given, then the queued confirm ──
  perform pg_temp.as_user(v_master);
  v_h7 := public.create_spare_handover(v_org, v_t1, current_date, jsonb_build_array(jsonb_build_object('item_type', 'spare', 'item_id', v_s1, 'qty', 2)), c_sig);
  perform pg_temp.as_pg();
  select id into v_l_h7 from spare_handover_items where handover_id = v_h7;
  v_wh0 := pg_temp.wh(v_org, v_s1); v_held0 := pg_temp.held(v_t1, v_s1);
  perform pg_temp.as_user(v_tp1);
  perform public.report_spare_handover_discrepancy(v_org, v_l_h7, 5, 'got extra');
  perform public.confirm_spare_handover(v_h7, c_tsig, '');
  perform pg_temp.as_pg();
  perform pg_temp.chk('old path: a queued report of more than given is capped at given on confirm (2 of 2), no shortfall alert',
    (select received_qty from spare_handover_items where id = v_l_h7) = 2
    and pg_temp.held(v_t1, v_s1) = v_held0 + 2 and pg_temp.wh(v_org, v_s1) = v_wh0 - 2
    and not exists (select 1 from notifications where type = 'handover_qty_difference' and ref_id = v_h7));

  -- ── old unsigned pending hand-over: "Sign now" then accept ──
  perform pg_temp.as_user(v_ops);
  perform public.admin_sign_spare_handover(v_h0, c_sig);
  perform pg_temp.as_pg();
  perform pg_temp.chk('B1 old unsigned hand-over: Sign now stores the office signature, stays pending, nothing moved',
    (select status = 'pending' and admin_sign_url = c_sig from spare_handovers where id = v_h0)
    and not exists (select 1 from inventory_movements where ref_id = v_h0));
  v_wh0 := pg_temp.wh(v_org, v_s1); v_held0 := pg_temp.held(v_t1, v_s1);
  perform pg_temp.as_user(v_tp1);
  perform public.accept_spare_handover(v_h0, c_tsig, null);
  perform pg_temp.as_pg();
  perform pg_temp.chk('B1 once signed, the technician accepts the old hand-over and 1 moves',
    (select status from spare_handovers where id = v_h0) = 'confirmed'
    and pg_temp.held(v_t1, v_s1) = v_held0 + 1 and pg_temp.wh(v_org, v_s1) = v_wh0 - 1);

  -- ── admin_sign_spare_handover: pending + unsigned only, never changes status ──
  v_err := null;
  begin perform pg_temp.as_user(v_ops); perform public.admin_sign_spare_handover(v_h1, 'data:image/png;base64,RESIGN');
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('admin_sign: re-signing a confirmed hand-over refused, office signature kept',
    v_err like '%already confirmed%' and (select admin_sign_url from spare_handovers where id = v_h1) = c_sig, coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_ops); perform public.admin_sign_spare_handover(v_h2, 'data:image/png;base64,RESIGN');
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('admin_sign: signing a cancelled hand-over refused', v_err like '%already cancelled%'
    and (select status = 'cancelled' and admin_sign_url = c_sig from spare_handovers where id = v_h2), coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_sales); perform public.admin_sign_spare_handover(v_h0, c_sig);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('admin_sign: sales_admin refused', v_err like '%not ops staff%', coalesce(v_err, 'no error'));

  -- ── RLS: the technician cannot bypass accept by writing tables; trigger runs for app users ──
  perform pg_temp.as_user(v_master);
  v_h8 := public.create_spare_handover(v_org, v_t1, current_date, jsonb_build_array(jsonb_build_object('item_type', 'spare', 'item_id', v_s1, 'qty', 1)), c_sig);
  perform pg_temp.as_pg();
  -- Refused = an error OR 0 rows touched (RLS filters silently).
  v_err := null; v_n := 0;
  begin perform pg_temp.as_user(v_tp1);
    update spare_handovers set status = 'confirmed', tech_sign_url = c_tsig where id = v_h8;
    get diagnostics v_n = row_count;
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RLS technician cannot confirm by updating spare_handovers',
    (v_err is not null or v_n = 0) and (select status from spare_handovers where id = v_h8) = 'pending', coalesce(v_err, v_n::text));
  v_err := null; v_n := 0;
  begin perform pg_temp.as_user(v_tp1);
    update spare_handover_items set qty_given = 99, received_qty = 99 where handover_id = v_h8;
    get diagnostics v_n = row_count;
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RLS technician cannot change hand-over lines',
    (v_err is not null or v_n = 0) and (select qty_given from spare_handover_items where handover_id = v_h8 and item_id = v_s1) = 1, coalesce(v_err, v_n::text));
  v_held0 := pg_temp.held(v_t1, v_s1);
  v_err := null;
  begin perform pg_temp.as_user(v_tp1);
    insert into technician_stock_levels (org_id, technician_id, item_type, item_id, stock_qty) values (v_org, v_t1, 'spare', v_s2, 50);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RLS technician cannot add stock to himself directly', v_err is not null and pg_temp.held(v_t1, v_s2) = 5, coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_ops);
    insert into spare_handover_items (org_id, handover_id, spare_id, qty_given) values (v_org, v_h8, v_s2, 1);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RLS ops cannot insert hand-over lines directly (skipping create''s checks)',
    v_err is not null and not exists (select 1 from spare_handover_items where handover_id = v_h8 and item_id = v_s2), coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_ops);
    insert into spare_handovers (org_id, technician_id, date, status, admin_sign_url) values (v_org, v_t1, current_date, 'pending', c_sig);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RLS ops cannot insert a hand-over directly', v_err is not null, coalesce(v_err, 'no error'));
  v_err := null; v_n := 0;
  begin perform pg_temp.as_user(v_master);
    update spare_handovers set status = 'pending' where id = v_h1;
    get diagnostics v_n = row_count;
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RLS master cannot re-open a confirmed hand-over by updating status (no double move)',
    (v_err is not null or v_n = 0) and (select status from spare_handovers where id = v_h1) = 'confirmed', coalesce(v_err, v_n::text));
  v_err := null; v_n := 0;
  begin perform pg_temp.as_user(v_ops);
    update spare_handover_items set qty_given = 99 where handover_id = v_h8;
    get diagnostics v_n = row_count;
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RLS ops cannot change hand-over lines directly',
    (v_err is not null or v_n = 0) and (select qty_given from spare_handover_items where handover_id = v_h8 and item_id = v_s1) = 1, coalesce(v_err, v_n::text));
  v_n := 0;
  perform pg_temp.as_user(v_ops);
  select count(*) into v_n from spare_handover_items where handover_id = v_h8;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RLS ops still read hand-over lines', v_n = 1, v_n::text);

  -- ── cancel: other org refused, master allowed, unknown id, status constraint ──
  v_err := null;
  begin perform pg_temp.as_user(v_ops2); perform public.cancel_spare_handover(v_h8);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('cancel: ops of another org cannot cancel', v_err like '%not found%' and (select status from spare_handovers where id = v_h8) = 'pending', coalesce(v_err, 'no error'));
  perform pg_temp.as_user(v_master);
  perform public.cancel_spare_handover(v_h8);
  perform pg_temp.as_pg();
  perform pg_temp.chk('cancel: master can cancel a pending one; nothing moved',
    (select status = 'cancelled' and cancelled_by = v_master from spare_handovers where id = v_h8)
    and not exists (select 1 from inventory_movements where ref_id = v_h8) and pg_temp.held(v_t1, v_s1) = v_held0);
  v_err := null;
  begin perform pg_temp.as_user(v_master); perform public.cancel_spare_handover(gen_random_uuid());
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('cancel: unknown hand-over refused', v_err like '%not found%', coalesce(v_err, 'no error'));
  v_err := null;
  begin update spare_handovers set status = 'bogus' where id = v_h8;
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('status: only pending / confirmed / cancelled allowed', v_err like '%spare_handovers_status_check%', coalesce(v_err, 'no error'));
  perform pg_temp.as_user(v_tp1);
  select count(*) into v_n from spare_handovers where technician_id = v_t1 and status = 'pending';
  perform pg_temp.as_pg();
  perform pg_temp.chk('AC4 nothing accepted or cancelled is left on the technician''s pending list', v_n = 0, v_n::text);

  -- ── AC10 no balance negative ──
  perform pg_temp.chk('AC10 no negative balances',
    not exists (select 1 from inventory where org_id = v_org and stock_qty < 0)
    and not exists (select 1 from technician_stock_levels where org_id = v_org and stock_qty < 0));

  select count(*) filter (where line like 'PASS%'), count(*) filter (where line like 'FAIL%') into v_pass, v_fail from pg_temp.res;
  raise exception 'RESULTS: % passed, % failed%', v_pass, v_fail, E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
