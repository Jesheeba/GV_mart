-- DB tests for 20270313100000_tech_stock_ledger (build-docs/features/technician-stock.md, step 1.4 / step D).
-- Run after 20270310100000 + 20270311100000 + 20270312100000 + 20270313100000, in ONE request. Self-contained (own
-- pg_temp helpers); ends in RAISE so everything rolls back. Names: AC = feature acceptance criteria, D3/D4 = owner
-- decisions, DS = dispute close, LG = staff ledger, ML = my_stock_ledger, RLS, AL = operational alert.
do $t$
declare
  v_org uuid; v_master uuid; v_ops uuid; v_sales uuid; v_tp1 uuid; v_tp2 uuid; v_t1 uuid; v_t2 uuid;
  v_org2 uuid; v_ops2 uuid;
  v_brand uuid; v_model uuid; v_s1 uuid; v_p1 uuid; v_g1 uuid;
  v_h uuid; v_h2 uuid; v_hp uuid; v_line_s1 uuid; v_line_p1 uuid; v_line_pend uuid; v_ret uuid;
  v_res jsonb; v_err text; v_n integer; v_n2 integer;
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
    insert into public.profiles (id, org_id, full_name, role, is_active) values (v, p_org, '__TEST_ ' || p_role || ' ' || left(v::text, 4), p_role::public.user_role, true)
      on conflict (id) do update set role = excluded.role, is_active = true, org_id = excluded.org_id, full_name = excluded.full_name;
    return v;
  end $f$;
  create or replace function pg_temp.as_user(p_uid uuid) returns void language plpgsql as $f$
  begin perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true); execute 'set local role authenticated'; end $f$;
  create or replace function pg_temp.as_pg() returns void language plpgsql as $f$
  begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); end $f$;
  create or replace function pg_temp.wh(p_org uuid, p_type text, p_id uuid) returns integer language sql as $f$
    select coalesce((select stock_qty from public.inventory where org_id = p_org and item_type = p_type::public.item_type and item_id = p_id and location = 'warehouse'), 0) $f$;
  create or replace function pg_temp.held(p_tech uuid, p_type text, p_id uuid) returns integer language sql as $f$
    select coalesce((select stock_qty from public.technician_stock_levels where technician_id = p_tech and item_type = p_type::public.item_type and item_id = p_id), 0) $f$;

  -- ── fixtures ──
  insert into organizations (name) values ('__TEST_tech_stock_ledger') returning id into v_org;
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
  insert into gifts (org_id, name, threshold_amount) values (v_org, '__TEST_ Bottle', 0) returning id into v_g1;
  insert into inventory (org_id, item_type, item_id, stock_qty, location) values
    (v_org, 'spare', v_s1, 20, 'warehouse'), (v_org, 'product', v_p1, 5, 'warehouse'), (v_org, 'gift', v_g1, 6, 'warehouse')
  on conflict (org_id, item_type, item_id, location) do update set stock_qty = excluded.stock_qty;
  insert into organizations (name) values ('__TEST_tech_stock_ledger_other') returning id into v_org2;
  insert into settings (org_id) values (v_org2) on conflict (org_id) do nothing;
  v_ops2 := pg_temp.mkuser('operation_admin', v_org2);

  -- ── grants ──
  perform pg_temp.chk('grants: new RPCs executable by authenticated, not anon',
    has_function_privilege('authenticated', 'public.resolve_handover_dispute(uuid,text)', 'execute')
    and has_function_privilege('authenticated', 'public.my_stock_ledger(date,date)', 'execute')
    and has_function_privilege('authenticated', 'public.refresh_operational_alerts(uuid)', 'execute')
    and not has_function_privilege('anon', 'public.resolve_handover_dispute(uuid,text)', 'execute')
    and not has_function_privilege('anon', 'public.my_stock_ledger(date,date)', 'execute')
    and not has_function_privilege('anon', 'public.refresh_operational_alerts(uuid)', 'execute'));
  perform pg_temp.chk('grants: SECURITY DEFINER with search_path, one overload each',
    (select bool_and(p.prosecdef and p.proconfig::text like '%search_path=public%') and count(*) = 3
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname in ('resolve_handover_dispute', 'my_stock_ledger', 'refresh_operational_alerts')));
  perform pg_temp.chk('grants: anon cannot read the staff ledger', not has_table_privilege('anon', 'public.technician_spare_ledger', 'select'));

  -- ── D4: product + spare + gift handed over; technician accepts the spare short (3 of 5) ──
  perform pg_temp.as_user(v_master);
  v_h := public.create_spare_handover(v_org, v_t1, current_date, jsonb_build_array(
    jsonb_build_object('item_type', 'product', 'item_id', v_p1, 'qty', 2),
    jsonb_build_object('item_type', 'spare', 'item_id', v_s1, 'qty', 5),
    jsonb_build_object('item_type', 'gift', 'item_id', v_g1, 'qty', 2)), c_sig);
  perform pg_temp.as_pg();
  select id into v_line_s1 from spare_handover_items where handover_id = v_h and item_id = v_s1;
  select id into v_line_p1 from spare_handover_items where handover_id = v_h and item_id = v_p1;
  perform pg_temp.as_user(v_tp1);
  perform public.accept_spare_handover(v_h, c_tsig, jsonb_build_array(jsonb_build_object('item_id', v_line_s1, 'received_qty', 3)));
  perform pg_temp.as_pg();
  perform pg_temp.chk('setup: accepted, spare received short (3 of 5), product 2, gift 2 with the technician',
    pg_temp.held(v_t1, 'spare', v_s1) = 3 and pg_temp.held(v_t1, 'product', v_p1) = 2 and pg_temp.held(v_t1, 'gift', v_g1) = 2
    and pg_temp.wh(v_org, 'spare', v_s1) = 17);

  -- ── RLS: technician balances only through the RPCs ──
  perform pg_temp.chk('RLS: technician_stock_levels_write_ops gone; no write policy left; select policies stay',
    not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'technician_stock_levels' and cmd <> 'SELECT')
    and exists (select 1 from pg_policies where schemaname = 'public' and policyname = 'technician_stock_levels_select_staff')
    and exists (select 1 from pg_policies where schemaname = 'public' and policyname = 'technician_stock_levels_select_own'));
  perform pg_temp.as_user(v_ops);
  update technician_stock_levels set stock_qty = 999 where technician_id = v_t1 and item_id = v_s1;
  get diagnostics v_n = row_count;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RLS: ops direct UPDATE of a technician balance changes nothing', v_n = 0 and pg_temp.held(v_t1, 'spare', v_s1) = 3, v_n::text);
  v_err := null;
  begin perform pg_temp.as_user(v_master);
    insert into technician_stock_levels (org_id, technician_id, item_type, item_id, stock_qty) values (v_org, v_t2, 'spare', v_s1, 50);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RLS: master direct INSERT of a technician balance refused', (v_err like '%row-level security%' or v_err like '%permission denied%'), coalesce(v_err, 'no error'));
  perform pg_temp.as_user(v_ops);
  delete from technician_stock_levels where technician_id = v_t1;
  get diagnostics v_n = row_count;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RLS: ops direct DELETE of technician balances changes nothing', v_n = 0 and pg_temp.held(v_t1, 'gift', v_g1) = 2, v_n::text);

  -- ── DS dispute close ──
  v_err := null;
  begin perform pg_temp.as_user(v_sales); perform public.resolve_handover_dispute(v_line_s1, 'counted again');
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('DS sales_admin cannot close a difference', v_err like '%only master or operation_admin%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_tp1); perform public.resolve_handover_dispute(v_line_s1, 'ok');
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('DS technician cannot close his own difference', v_err like '%only master or operation_admin%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_ops2); perform public.resolve_handover_dispute(v_line_s1, 'other org');
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('DS ops of another org: line not found', v_err like '%not found%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_ops); perform public.resolve_handover_dispute(v_line_s1, '   ');
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('DS blank note refused', v_err like '%note is required%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_ops); perform public.resolve_handover_dispute(v_line_s1, repeat('x', 501));
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('DS note over 500 characters refused', v_err like '%too long%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_ops); perform public.resolve_handover_dispute(v_line_p1, 'nothing to close');
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('DS a line received in full has no difference to close', v_err like '%no difference%', coalesce(v_err, 'no error'));
  -- A pending hand-over line (not accepted yet) cannot be closed either.
  perform pg_temp.as_user(v_ops);
  v_hp := public.create_spare_handover(v_org, v_t2, current_date, jsonb_build_array(jsonb_build_object('item_type', 'spare', 'item_id', v_s1, 'qty', 1)), c_sig);
  perform pg_temp.as_pg();
  select id into v_line_pend from spare_handover_items where handover_id = v_hp;
  v_err := null;
  begin perform pg_temp.as_user(v_ops); perform public.resolve_handover_dispute(v_line_pend, 'early');
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('DS a pending hand-over line cannot be closed', v_err like '%no difference%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_ops); perform public.resolve_handover_dispute(gen_random_uuid(), 'x');
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('DS unknown line: not found', v_err like '%not found%', coalesce(v_err, 'no error'));

  perform pg_temp.as_user(v_ops);
  v_res := public.resolve_handover_dispute(v_line_s1, '  2 left in the warehouse, counted  ');
  perform pg_temp.as_pg();
  perform pg_temp.chk('DS ops closes the short line: resolved_at / by / trimmed note stored',
    (select resolved_at is not null and resolved_by = v_ops and resolved_note = '2 left in the warehouse, counted' from spare_handover_items where id = v_line_s1)
    and v_res->>'item_id' = v_line_s1::text, v_res::text);
  perform pg_temp.chk('DS closing moves no stock', pg_temp.held(v_t1, 'spare', v_s1) = 3 and pg_temp.wh(v_org, 'spare', v_s1) = 17);
  v_err := null;
  begin perform pg_temp.as_user(v_master); perform public.resolve_handover_dispute(v_line_s1, 'again');
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('DS closing twice refused, first note kept', v_err like '%already closed%'
    and (select resolved_note from spare_handover_items where id = v_line_s1) = '2 left in the warehouse, counted', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_ops);
    update spare_handover_items set resolved_note = 'edited' where id = v_line_s1;
    get diagnostics v_n = row_count;
    if v_n > 0 then raise exception 'updated'; end if;
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('DS ops cannot edit the closing note directly', coalesce(v_err, '') <> 'updated'
    and (select resolved_note from spare_handover_items where id = v_line_s1) = '2 left in the warehouse, counted', coalesce(v_err, 'no error'));
  v_err := null;
  begin
    update spare_handover_items set resolved_at = now() where id = v_line_p1;
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.chk('DS resolved columns all-or-none (check constraint)', v_err like '%resolved_all_or_none%', coalesce(v_err, 'no error'));

  -- ── returns: 1 spare unused, 1 gift damaged (D3), staff direct entry ──
  perform pg_temp.as_user(v_ops);
  v_ret := public.create_spare_return(v_org, v_t1, current_date, jsonb_build_array(
    jsonb_build_object('item_type', 'spare', 'item_id', v_s1, 'qty', 1, 'reason', 'unused'),
    jsonb_build_object('item_type', 'gift', 'item_id', v_g1, 'qty', 1, 'reason', 'damaged', 'note', 'cracked')));
  perform pg_temp.as_pg();
  perform pg_temp.chk('setup: return received (spare 3 -> 2, gift 2 -> 1)', pg_temp.held(v_t1, 'spare', v_s1) = 2 and pg_temp.held(v_t1, 'gift', v_g1) = 1);

  -- ── LG staff ledger: every item type, damaged column, reconciles (AC8) ──
  perform pg_temp.as_user(v_ops);
  select count(*) into v_n from technician_spare_ledger where org_id = v_org and technician_id = v_t1;
  perform pg_temp.as_pg();
  perform pg_temp.chk('LG ops sees one ledger row per item type held (product, spare, gift)', v_n = 3, v_n::text);
  perform pg_temp.chk('LG product row: name, item_type product, handed 2, balance 2',
    (select spare_name = '__TEST_ RO unit' and item_type = 'product' and qty_handed_over = 2 and balance = 2 and qty_damaged = 0
     from technician_spare_ledger where technician_id = v_t1 and spare_id = v_p1),
    (select row_to_json(l)::text from technician_spare_ledger l where technician_id = v_t1 and spare_id = v_p1));
  perform pg_temp.chk('LG gift row: returned 1 of which damaged 1, balance 1',
    (select spare_name = '__TEST_ Bottle' and item_type = 'gift' and qty_handed_over = 2 and qty_returned = 1 and qty_damaged = 1 and balance = 1
     from technician_spare_ledger where technician_id = v_t1 and spare_id = v_g1),
    (select row_to_json(l)::text from technician_spare_ledger l where technician_id = v_t1 and spare_id = v_g1));
  perform pg_temp.chk('LG spare row: handed 3 (what was received), returned 1, damaged 0, sku kept, balance 2',
    (select spare_name = '__TEST_ Filter' and spare_sku = 'T-F1' and item_type = 'spare' and qty_handed_over = 3 and qty_returned = 1 and qty_damaged = 0 and balance = 2
     from technician_spare_ledger where technician_id = v_t1 and spare_id = v_s1),
    (select row_to_json(l)::text from technician_spare_ledger l where technician_id = v_t1 and spare_id = v_s1));
  perform pg_temp.chk('AC8 every row: handed - used - returned = balance, and balance = technician_stock_levels',
    (select bool_and(l.qty_handed_over - l.qty_used - l.qty_returned = l.balance and l.balance = pg_temp.held(l.technician_id, l.item_type::text, l.spare_id)) and count(*) = 3
     from technician_spare_ledger l where l.org_id = v_org and l.technician_id = v_t1));
  perform pg_temp.as_user(v_tp1);
  select count(*) into v_n from technician_spare_ledger where org_id = v_org;
  perform pg_temp.as_pg();
  perform pg_temp.chk('LG technician sees no rows of the staff ledger', v_n = 0, v_n::text);

  -- ── ML my_stock_ledger ──
  v_err := null;
  begin perform pg_temp.as_user(v_ops); perform * from public.my_stock_ledger(null, null);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('ML office user refused (not a technician)', v_err like '%not a technician%', coalesce(v_err, 'no error'));
  perform pg_temp.as_user(v_tp1);
  select count(*),
    count(*) filter (where kind = 'handed_over' and item_id = v_s1 and qty = 3)
    + count(*) filter (where kind = 'handed_over' and item_id = v_p1 and qty = 2 and item_name = '__TEST_ RO unit')
    + count(*) filter (where kind = 'handed_over' and item_id = v_g1 and qty = 2)
    + count(*) filter (where kind = 'returned' and item_id = v_s1 and qty = -1)
    + count(*) filter (where kind = 'damaged' and item_id = v_g1 and qty = -1)
    into v_n, v_n2
  from public.my_stock_ledger(null, null);
  perform pg_temp.as_pg();
  perform pg_temp.chk('ML technician sees his 5 movements: +3 spare, +2 product, +2 gift, returned -1, damaged -1', v_n = 5 and v_n2 = 5, v_n || '/' || v_n2);
  perform pg_temp.as_user(v_tp1);
  select coalesce(sum(qty), 0) into v_n from public.my_stock_ledger(null, null) where item_id = v_s1;
  perform pg_temp.as_pg();
  perform pg_temp.chk('ML movements add up to his balance', v_n = pg_temp.held(v_t1, 'spare', v_s1), v_n::text);
  perform pg_temp.as_user(v_tp2);
  select count(*) into v_n from public.my_stock_ledger(null, null);
  perform pg_temp.as_pg();
  perform pg_temp.chk('ML another technician sees none of these', v_n = 0, v_n::text);
  perform pg_temp.as_user(v_tp1);
  select count(*) into v_n from public.my_stock_ledger(current_date + 1, current_date + 5);
  perform pg_temp.as_pg();
  perform pg_temp.chk('ML a range with no movements is empty', v_n = 0, v_n::text);
  v_err := null;
  begin perform pg_temp.as_user(v_tp1); perform * from public.my_stock_ledger(current_date, current_date - 1);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('ML from after to refused', v_err like '%after to date%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_tp1); perform * from public.my_stock_ledger(current_date - 400, current_date);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('ML more than one year refused', v_err like '%at most one year%', coalesce(v_err, 'no error'));
  -- A part billed from the warehouse (service_use_shortfall) was never his stock: not listed.
  insert into inventory_movements (org_id, item_type, item_id, change_qty, reason, ref_id, technician_id)
  values (v_org, 'spare', v_s1, -1, 'service_use_shortfall', gen_random_uuid(), v_t1);
  perform pg_temp.as_user(v_tp1);
  select count(*) into v_n from public.my_stock_ledger(null, null);
  perform pg_temp.as_pg();
  perform pg_temp.chk('ML parts taken from the warehouse are not in his ledger', v_n = 5, v_n::text);

  -- ── AL operational alert: hand-over waiting for the technician ──
  update spare_handovers set created_at = now() - interval '25 hours' where id in (v_hp, v_h);
  perform pg_temp.as_user(v_ops);
  perform public.refresh_operational_alerts(v_org);
  perform pg_temp.as_pg();
  perform pg_temp.chk('AL pending 24h+ hand-over: one alert each for operation_admin and master, new wording, technician named',
    (select count(*) from notifications where org_id = v_org and type = 'handover_pending' and ref_id = v_hp) = 2
    and exists (select 1 from notifications where org_id = v_org and type = 'handover_pending' and ref_id = v_hp and role = 'operation_admin')
    and exists (select 1 from notifications where org_id = v_org and type = 'handover_pending' and ref_id = v_hp and role = 'master')
    and (select bool_and(title = 'Hand-over waiting for technician' and body like '%' || (select full_name from profiles where id = v_tp2) || ' has not accepted%')
         from notifications where org_id = v_org and type = 'handover_pending' and ref_id = v_hp),
    (select string_agg(role || ': ' || title || ' / ' || body, ' | ') from notifications where org_id = v_org and type = 'handover_pending'));
  perform pg_temp.chk('AL an accepted hand-over is not alerted',
    not exists (select 1 from notifications where org_id = v_org and type = 'handover_pending' and ref_id = v_h));
  perform pg_temp.as_user(v_master);
  perform public.refresh_operational_alerts(v_org);
  perform pg_temp.as_pg();
  perform pg_temp.chk('AL running again adds nothing (deduped per role)',
    (select count(*) from notifications where org_id = v_org and type = 'handover_pending' and ref_id = v_hp) = 2);
  -- An old-wording row for operation_admin only: master still gets his once.
  perform pg_temp.as_user(v_ops);
  v_h2 := public.create_spare_handover(v_org, v_t2, current_date, jsonb_build_array(jsonb_build_object('item_type', 'gift', 'item_id', v_g1, 'qty', 1)), c_sig);
  perform pg_temp.as_pg();
  update spare_handovers set created_at = now() - interval '30 hours' where id = v_h2;
  insert into notifications (org_id, role, type, title, body, ref_id) values (v_org, 'operation_admin', 'handover_pending', 'Spare handover unsigned', 'old', v_h2);
  perform pg_temp.as_user(v_ops);
  perform public.refresh_operational_alerts(v_org);
  perform pg_temp.as_pg();
  perform pg_temp.chk('AL an old operation_admin row: only the master row is added',
    (select count(*) from notifications where org_id = v_org and type = 'handover_pending' and ref_id = v_h2 and role = 'operation_admin') = 1
    and (select count(*) from notifications where org_id = v_org and type = 'handover_pending' and ref_id = v_h2 and role = 'master') = 1);
  v_err := null;
  begin perform pg_temp.as_user(v_tp1); perform public.refresh_operational_alerts(v_org);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AL non-staff caller refused (live check kept)', v_err like '%only master, operation_admin, or sales_admin%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_ops2); perform public.refresh_operational_alerts(v_org);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('AL other org refused (live check kept)', v_err like '%org mismatch%', coalesce(v_err, 'no error'));

  -- ── Tester additions (step D edge cases) ──
  -- LG: old readers keep working - step C columns unchanged and in order, the two new ones at the end.
  perform pg_temp.chk('LG view keeps step C columns in order; item_type + qty_damaged appended',
    (select string_agg(column_name::text, ',' order by ordinal_position) from information_schema.columns
     where table_schema = 'public' and table_name = 'technician_spare_ledger')
    = 'org_id,technician_id,profile_id,technician_name,spare_id,spare_name,spare_sku,qty_handed_over,qty_used,qty_returned,balance,item_type,qty_damaged',
    (select string_agg(column_name::text, ',' order by ordinal_position) from information_schema.columns
     where table_schema = 'public' and table_name = 'technician_spare_ledger'));
  perform pg_temp.as_user(v_ops2);
  select count(*) into v_n from technician_spare_ledger where technician_id = v_t1;
  perform pg_temp.as_pg();
  perform pg_temp.chk('LG ops of another org sees none of this technician''s rows', v_n = 0, v_n::text);

  -- RLS: the technician cannot write his own balance either; staff can still read balances (select policy kept).
  v_err := null; v_n := null;
  begin perform pg_temp.as_user(v_tp1);
    update technician_stock_levels set stock_qty = 99 where technician_id = v_t1;
    get diagnostics v_n = row_count;
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RLS technician direct UPDATE of his own balance changes nothing',
    (v_n = 0 or v_err like '%permission denied%') and pg_temp.held(v_t1, 'spare', v_s1) = 2, coalesce(v_err, v_n::text));
  perform pg_temp.as_user(v_ops);
  select count(*) into v_n from technician_stock_levels where technician_id = v_t1;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RLS ops can still read technician balances', v_n = 3, v_n::text);

  -- DS edge: received 0 of 2 (nothing moved) can be closed, by master.
  declare v_h0 uuid; v_l0 uuid; v_hc uuid; v_lc uuid; v_hl uuid; v_ll uuid;
  begin
    perform pg_temp.as_user(v_master);
    v_h0 := public.create_spare_handover(v_org, v_t2, current_date, jsonb_build_array(jsonb_build_object('item_type', 'spare', 'item_id', v_s1, 'qty', 2)), c_sig);
    perform pg_temp.as_pg();
    select id into v_l0 from spare_handover_items where handover_id = v_h0;
    perform pg_temp.as_user(v_tp2);
    perform public.accept_spare_handover(v_h0, c_tsig, jsonb_build_array(jsonb_build_object('item_id', v_l0, 'received_qty', 0)));
    perform pg_temp.as_pg();
    v_n := pg_temp.wh(v_org, 'spare', v_s1);
    v_err := null;
    begin perform pg_temp.as_user(v_master); perform public.resolve_handover_dispute(v_l0, 'none of it reached him');
    exception when others then v_err := sqlerrm; end;
    perform pg_temp.as_pg();
    perform pg_temp.chk('DS edge received 0 of 2: master closes it, no stock moves',
      v_err is null and (select resolved_by = v_master from spare_handover_items where id = v_l0)
      and pg_temp.held(v_t2, 'spare', v_s1) = 0 and pg_temp.wh(v_org, 'spare', v_s1) = v_n, coalesce(v_err, 'ok'));

    -- DS edge: a cancelled hand-over line cannot be closed.
    perform pg_temp.as_user(v_ops);
    v_hc := public.create_spare_handover(v_org, v_t2, current_date, jsonb_build_array(jsonb_build_object('item_type', 'gift', 'item_id', v_g1, 'qty', 1)), c_sig);
    perform public.cancel_spare_handover(v_hc);
    perform pg_temp.as_pg();
    select id into v_lc from spare_handover_items where handover_id = v_hc;
    update spare_handover_items set received_qty = 0 where id = v_lc;
    v_err := null;
    begin perform pg_temp.as_user(v_ops); perform public.resolve_handover_dispute(v_lc, 'cancelled');
    exception when others then v_err := sqlerrm; end;
    perform pg_temp.as_pg();
    perform pg_temp.chk('DS edge a cancelled hand-over line cannot be closed', v_err like '%no difference%', coalesce(v_err, 'no error'));

    -- DS edge: an old confirmed hand-over with no received figure (pre step A) has nothing to close.
    perform pg_temp.as_user(v_ops);
    v_hl := public.create_spare_handover(v_org, v_t2, current_date, jsonb_build_array(jsonb_build_object('item_type', 'product', 'item_id', v_p1, 'qty', 1)), c_sig);
    perform pg_temp.as_pg();
    update spare_handovers set status = 'confirmed' where id = v_hl;
    select id into v_ll from spare_handover_items where handover_id = v_hl;
    v_err := null;
    begin perform pg_temp.as_user(v_ops); perform public.resolve_handover_dispute(v_ll, 'legacy');
    exception when others then v_err := sqlerrm; end;
    perform pg_temp.as_pg();
    perform pg_temp.chk('DS edge legacy confirmed line without received_qty: no difference', v_err like '%no difference%', coalesce(v_err, 'no error'));
    -- DS edge: a pre-step-A hand-over moved the full qty_given at create (movement -2, balance +2); the technician
    -- later flagged 1 of 2. His balance still holds the missing unit, so closing it would hide that: refused.
    declare v_hx uuid; v_lx uuid;
    begin
      perform pg_temp.as_user(v_ops);
      v_hx := public.create_spare_handover(v_org, v_t2, current_date, jsonb_build_array(jsonb_build_object('item_type', 'spare', 'item_id', v_s1, 'qty', 2)), c_sig);
      perform pg_temp.as_pg();
      select id into v_lx from spare_handover_items where handover_id = v_hx;
      update spare_handovers set status = 'confirmed' where id = v_hx; -- accepted_at stays null, as on old rows
      update spare_handover_items set received_qty = 1, dispute_note = 'only 1' where id = v_lx;
      insert into inventory_movements (org_id, item_type, item_id, change_qty, reason, ref_id, technician_id)
      values (v_org, 'spare', v_s1, -2, 'spare_handover', v_hx, v_t2);
      v_err := null;
      begin perform pg_temp.as_user(v_ops); perform public.resolve_handover_dispute(v_lx, 'legacy short');
      exception when others then v_err := sqlerrm; end;
      perform pg_temp.as_pg();
      perform pg_temp.chk('DS edge legacy line that moved the full quantity: refused, line stays open',
        v_err like '%older hand-over moved the full quantity%'
        and (select resolved_at is null from spare_handover_items where id = v_lx), coalesce(v_err, 'no error'));
      delete from inventory_movements where ref_id = v_hx;
      delete from spare_handover_items where handover_id = v_hx;
      delete from spare_handovers where id = v_hx;
    end;
    -- AL: a cancelled hand-over 24h+ old is never alerted.
    update spare_handovers set created_at = now() - interval '48 hours' where id = v_hc;
    perform pg_temp.as_user(v_ops); perform public.refresh_operational_alerts(v_org); perform pg_temp.as_pg();
    perform pg_temp.chk('AL a cancelled or confirmed hand-over is not alerted',
      not exists (select 1 from notifications where org_id = v_org and type = 'handover_pending' and ref_id in (v_hc, v_hl, v_h0)));
  end;

  -- AL: pending for less than 24h is not alerted yet; the body shows the creation time in IST.
  declare v_hn uuid;
  begin
    perform pg_temp.as_user(v_ops);
    v_hn := public.create_spare_handover(v_org, v_t2, current_date, jsonb_build_array(jsonb_build_object('item_type', 'spare', 'item_id', v_s1, 'qty', 1)), c_sig);
    perform public.refresh_operational_alerts(v_org);
    perform pg_temp.as_pg();
    perform pg_temp.chk('AL a hand-over pending under 24h is not alerted',
      not exists (select 1 from notifications where org_id = v_org and type = 'handover_pending' and ref_id = v_hn));
  end;
  perform pg_temp.chk('AL body shows the waiting-since time in IST',
    (select bool_and(n.body like '%' || to_char(h.created_at at time zone 'Asia/Kolkata', 'DD Mon HH24:MI') || '%')
     from notifications n join spare_handovers h on h.id = n.ref_id
     where n.org_id = v_org and n.type = 'handover_pending' and n.ref_id = v_hp),
    (select string_agg(body, ' | ') from notifications where org_id = v_org and type = 'handover_pending' and ref_id = v_hp));
  -- AL: an old pending hand-over the office never signed: the alert asks for the office signature, not the technician.
  declare v_hu uuid;
  begin
    perform pg_temp.as_user(v_ops);
    v_hu := public.create_spare_handover(v_org, v_t2, current_date, jsonb_build_array(jsonb_build_object('item_type', 'spare', 'item_id', v_s1, 'qty', 1)), c_sig);
    perform pg_temp.as_pg();
    update spare_handovers set admin_sign_url = null, created_at = now() - interval '30 hours' where id = v_hu;
    perform pg_temp.as_user(v_ops); perform public.refresh_operational_alerts(v_org); perform pg_temp.as_pg();
    perform pg_temp.chk('AL unsigned old pending hand-over: office-signature wording, to operation_admin and master',
      (select count(*) = 2 and count(distinct role) = 2
              and bool_and(title = 'Hand-over waiting for office signature' and body like '%waiting for the office signature%'
                           and body not like '%has not accepted%')
       from notifications where org_id = v_org and type = 'handover_pending' and ref_id = v_hu),
      (select string_agg(role || ': ' || title || ' / ' || body, ' | ') from notifications where org_id = v_org and type = 'handover_pending' and ref_id = v_hu));
  end;
  perform pg_temp.chk('AL other org gets no alert for this org''s hand-overs',
    not exists (select 1 from notifications where org_id = v_org2 and type = 'handover_pending'));

  -- ML: used on a job (service_use_van) shows as 'used' (-). Simulated as create_service_invoice writes it.
  insert into inventory_movements (org_id, item_type, item_id, change_qty, reason, ref_id, technician_id)
  values (v_org, 'spare', v_s1, -1, 'service_use_van', gen_random_uuid(), v_t1);
  update technician_stock_levels set stock_qty = stock_qty - 1 where technician_id = v_t1 and item_type = 'spare' and item_id = v_s1;
  perform pg_temp.as_user(v_tp1);
  select count(*) filter (where kind = 'used' and qty = -1), coalesce(sum(qty), 0) into v_n, v_n2
  from public.my_stock_ledger(null, null) where item_id = v_s1;
  perform pg_temp.as_pg();
  perform pg_temp.chk('ML a part used from his stock: kind used, -1; movements still add up to his balance',
    v_n = 1 and v_n2 = pg_temp.held(v_t1, 'spare', v_s1), v_n || '/' || v_n2 || ' vs ' || pg_temp.held(v_t1, 'spare', v_s1));

  -- ML: legacy 'return' rows (before step C) show as returned (-).
  insert into inventory_movements (org_id, item_type, item_id, change_qty, reason, ref_id, technician_id)
  values (v_org, 'product', v_p1, 1, 'return', gen_random_uuid(), v_t2);
  perform pg_temp.as_user(v_tp2);
  select count(*) into v_n from public.my_stock_ledger(null, null) where kind = 'returned' and qty = -1 and item_id = v_p1;
  perform pg_temp.as_pg();
  perform pg_temp.chk('ML legacy return row: kind returned, -1', v_n = 1, v_n::text);

  -- ML: IST day boundary - 00:15 IST on 10 Jan is 18:45 UTC on 9 Jan; it belongs to 10 Jan.
  insert into inventory_movements (org_id, item_type, item_id, change_qty, reason, ref_id, technician_id, created_at)
  values (v_org, 'gift', v_g1, -1, 'spare_handover', gen_random_uuid(), v_t2, timestamp '2026-01-10 00:15' at time zone 'Asia/Kolkata');
  perform pg_temp.as_user(v_tp2);
  select count(*) into v_n from public.my_stock_ledger(date '2026-01-10', date '2026-01-10');
  select count(*) into v_n2 from public.my_stock_ledger(date '2026-01-09', date '2026-01-09');
  perform pg_temp.as_pg();
  perform pg_temp.chk('ML dates are IST days (00:15 IST on 10 Jan is on 10 Jan, not 9 Jan)', v_n = 1 and v_n2 = 0, v_n || '/' || v_n2);

  -- ML: default window is the last 30 IST days; p_to alone gives the 30 days ending then.
  insert into inventory_movements (org_id, item_type, item_id, change_qty, reason, ref_id, technician_id, created_at)
  values (v_org, 'gift', v_g1, -1, 'spare_handover', gen_random_uuid(), v_t2, now() - interval '40 days');
  perform pg_temp.as_user(v_tp2);
  select count(*) into v_n from public.my_stock_ledger(null, null) where moved_at < now() - interval '35 days';
  select count(*) into v_n2 from public.my_stock_ledger(null, ((now() - interval '40 days') at time zone 'Asia/Kolkata')::date)
    where moved_at < now() - interval '35 days';
  perform pg_temp.as_pg();
  perform pg_temp.chk('ML default last 30 days leaves out a 40-day-old move; p_to alone reaches it', v_n = 0 and v_n2 = 1, v_n || '/' || v_n2);

  -- ML: at most one year = 366 calendar days with both ends included (from = to - 365).
  v_err := null;
  begin perform pg_temp.as_user(v_tp2); perform * from public.my_stock_ledger(current_date - 365, current_date);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('ML boundary: 366 calendar days (both ends included) allowed', v_err is null, coalesce(v_err, 'ok'));
  v_err := null;
  begin perform pg_temp.as_user(v_tp2); perform * from public.my_stock_ledger(current_date - 366, current_date);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('ML boundary: 367 calendar days refused', v_err like '%at most one year%', coalesce(v_err, 'no error'));

  -- ── AC10 ──
  perform pg_temp.chk('AC10 no negative balances',
    not exists (select 1 from inventory where org_id = v_org and stock_qty < 0)
    and not exists (select 1 from technician_stock_levels where org_id = v_org and stock_qty < 0));

  select count(*) filter (where line like 'PASS%'), count(*) filter (where line like 'FAIL%') into v_pass, v_fail from pg_temp.res;
  raise exception 'RESULTS: % passed, % failed%', v_pass, v_fail, E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
