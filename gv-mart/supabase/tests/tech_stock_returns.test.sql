-- DB tests for 20270312100000_tech_stock_returns (build-docs/features/technician-stock.md, step 1.3 / step C).
-- Run after 20270310100000 + 20270311100000 + 20270312100000, in ONE request. Self-contained (own pg_temp helpers);
-- ends in RAISE so everything rolls back. Names: AC = feature acceptance criteria, D3/D4 = owner decisions,
-- RQ = request, RC = receive, RJ = reject, DE = staff direct entry.
do $t$
declare
  v_org uuid; v_master uuid; v_ops uuid; v_sales uuid; v_tp1 uuid; v_tp2 uuid; v_t1 uuid; v_t2 uuid;
  v_org2 uuid; v_ops2 uuid; v_s_other uuid; v_p2 uuid; v_hp uuid;
  v_brand uuid; v_model uuid; v_s1 uuid; v_s2 uuid; v_p1 uuid; v_g1 uuid;
  v_h uuid; v_k1 uuid; v_k2 uuid; v_k3 uuid;
  v_r1 uuid; v_r2 uuid; v_r3 uuid; v_de uuid; v_de2 uuid;
  v_l_unused uuid; v_l_damaged uuid; v_l_other uuid;
  v_res jsonb; v_res2 jsonb; v_err text; v_n integer; v_n2 integer;
  v_pass integer; v_fail integer;
  c_sig constant text := 'data:image/png;base64,ADMIN';
  c_tsig constant text := 'data:image/png;base64,TECH';
  c_photo constant text := 'data:image/jpeg;base64,PHOTO';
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
  create or replace function pg_temp.wh(p_org uuid, p_type text, p_id uuid) returns integer language sql as $f$
    select coalesce((select stock_qty from public.inventory where org_id = p_org and item_type = p_type::public.item_type and item_id = p_id and location = 'warehouse'), 0) $f$;
  create or replace function pg_temp.held(p_tech uuid, p_type text, p_id uuid) returns integer language sql as $f$
    select coalesce((select stock_qty from public.technician_stock_levels where technician_id = p_tech and item_type = p_type::public.item_type and item_id = p_id), 0) $f$;
  create or replace function pg_temp.line(p_type text, p_id uuid, p_qty integer, p_reason text, p_note text default null, p_photo text default null) returns jsonb language sql as $f$
    select jsonb_strip_nulls(jsonb_build_object('item_type', p_type, 'item_id', p_id, 'qty', p_qty, 'reason', p_reason, 'note', p_note, 'photo_url', p_photo)) $f$;

  -- ── fixtures ──
  insert into organizations (name) values ('__TEST_tech_stock_returns') returning id into v_org;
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
  insert into gifts (org_id, name, threshold_amount) values (v_org, '__TEST_ Bottle', 0) returning id into v_g1;
  insert into inventory (org_id, item_type, item_id, stock_qty, location) values
    (v_org, 'spare', v_s1, 20, 'warehouse'), (v_org, 'spare', v_s2, 5, 'warehouse'),
    (v_org, 'product', v_p1, 5, 'warehouse'), (v_org, 'gift', v_g1, 6, 'warehouse')
  on conflict (org_id, item_type, item_id, location) do update set stock_qty = excluded.stock_qty;
  insert into organizations (name) values ('__TEST_tech_stock_returns_other') returning id into v_org2;
  insert into settings (org_id) values (v_org2) on conflict (org_id) do nothing;
  v_ops2 := pg_temp.mkuser('operation_admin', v_org2);
  insert into spares (org_id, name, sku, price) values (v_org2, '__TEST_ Other org filter', 'T-OX', 50) returning id into v_s_other;

  -- ── grants / RLS ──
  perform pg_temp.chk('grants: return RPCs executable by authenticated, not anon',
    has_function_privilege('authenticated', 'public.request_spare_return(uuid,jsonb,text)', 'execute')
    and has_function_privilege('authenticated', 'public.receive_spare_return(uuid,text,jsonb)', 'execute')
    and has_function_privilege('authenticated', 'public.reject_spare_return(uuid,text)', 'execute')
    and has_function_privilege('authenticated', 'public.create_spare_return(uuid,uuid,date,jsonb)', 'execute')
    and not has_function_privilege('anon', 'public.request_spare_return(uuid,jsonb,text)', 'execute')
    and not has_function_privilege('anon', 'public.receive_spare_return(uuid,text,jsonb)', 'execute')
    and not has_function_privilege('anon', 'public.reject_spare_return(uuid,text)', 'execute')
    and not has_function_privilege('anon', 'public.create_spare_return(uuid,uuid,date,jsonb)', 'execute')
    and not has_function_privilege('anon', 'public.create_spare_handover(uuid,uuid,date,jsonb,text)', 'execute'));
  perform pg_temp.chk('grants: internal helpers not callable by authenticated',
    not has_function_privilege('authenticated', 'public._spare_return_lines(text,uuid,uuid,jsonb,boolean)', 'execute')
    and not has_function_privilege('authenticated', 'public._spare_return_apply(uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public._spare_return_result(uuid,boolean)', 'execute'));
  perform pg_temp.chk('grants: RPCs are SECURITY DEFINER with search_path, one overload each',
    (select bool_and(p.prosecdef and p.proconfig::text like '%search_path=public%') and count(*) = 5
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname in ('request_spare_return', 'receive_spare_return', 'reject_spare_return', 'create_spare_return', 'create_spare_handover')));
  perform pg_temp.chk('RLS: ops FOR ALL write policies on return tables gone, select policies stay',
    not exists (select 1 from pg_policies where schemaname = 'public' and policyname in ('spare_returns_write_ops', 'spare_return_items_write_ops'))
    and exists (select 1 from pg_policies where schemaname = 'public' and policyname = 'spare_returns_select_own')
    and exists (select 1 from pg_policies where schemaname = 'public' and policyname = 'spare_return_items_select_staff'));
  v_err := null;
  begin perform pg_temp.as_user(v_ops);
    insert into spare_returns (org_id, technician_id, status) values (v_org, v_t1, 'received');
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RLS: ops cannot write spare_returns directly', (v_err like '%row-level security%' or v_err like '%permission denied%'), coalesce(v_err, 'no error'));

  -- ── D4: hand-over of a product, a spare and a gift; technician accepts ──
  perform pg_temp.as_user(v_master);
  v_h := public.create_spare_handover(v_org, v_t1, current_date, jsonb_build_array(
    jsonb_build_object('item_type', 'product', 'item_id', v_p1, 'qty', 2),
    jsonb_build_object('item_type', 'spare', 'item_id', v_s1, 'qty', 8),
    jsonb_build_object('item_type', 'gift', 'item_id', v_g1, 'qty', 3)), c_sig);
  perform pg_temp.as_pg();
  perform pg_temp.chk('D4 product + spare + gift hand-over created (gate lifted)',
    (select count(*) from spare_handover_items where handover_id = v_h) = 3);
  perform pg_temp.as_user(v_tp1);
  perform public.accept_spare_handover(v_h, c_tsig, null);
  perform pg_temp.as_pg();
  perform pg_temp.chk('D4 accept moves product, spare and gift to the technician',
    pg_temp.held(v_t1, 'product', v_p1) = 2 and pg_temp.held(v_t1, 'spare', v_s1) = 8 and pg_temp.held(v_t1, 'gift', v_g1) = 3
    and pg_temp.wh(v_org, 'product', v_p1) = 3 and pg_temp.wh(v_org, 'spare', v_s1) = 12 and pg_temp.wh(v_org, 'gift', v_g1) = 3);

  -- ── D4 delete guards: an item a technician holds, or one on a pending hand-over, cannot be hard-deleted ──
  v_err := null;
  begin perform pg_temp.as_user(v_master); perform public.delete_gift(v_g1);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('D4 delete_gift refused while a technician holds the gift (ITEM_IN_USE), gift kept',
    v_err like 'ITEM_IN_USE%' and exists (select 1 from gifts where id = v_g1), coalesce(v_err, 'no error'));
  -- A product with no warehouse row, only on a pending hand-over (nothing moved yet).
  insert into products (org_id, name, category, brand_id, model_id, price) values (v_org, '__TEST_ RO unit 2', 'ro', v_brand, v_model, 9000) returning id into v_p2;
  perform pg_temp.as_user(v_master);
  v_hp := public.create_spare_handover(v_org, v_t2, current_date, jsonb_build_array(jsonb_build_object('item_type', 'product', 'item_id', v_p2, 'qty', 1)), c_sig);
  perform pg_temp.as_pg();
  perform pg_temp.chk('D4 product_has_references true for a product only on a pending hand-over',
    public.product_has_references(v_p2) and not exists (select 1 from inventory where item_id = v_p2));

  -- ── RQ roles ──
  v_k1 := gen_random_uuid();
  v_err := null;
  begin perform pg_temp.as_user(v_ops);
    perform public.request_spare_return(v_k1, jsonb_build_array(pg_temp.line('spare', v_s1, 1, 'unused')), c_tsig);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RQ office user cannot request a return (not a technician)', v_err like '%not a technician%', coalesce(v_err, 'no error'));

  -- ── RQ validation ──
  v_err := null;
  begin perform pg_temp.as_user(v_tp1);
    perform public.request_spare_return(v_k1, jsonb_build_array(pg_temp.line('spare', v_s1, 1, 'unused')), '  ');
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RQ signature required', v_err like '%signature is required%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_tp1);
    perform public.request_spare_return(v_k1, '[]'::jsonb, c_tsig);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RQ empty list refused', v_err like '%add at least one item%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_tp1);
    perform public.request_spare_return(v_k1, jsonb_build_array(pg_temp.line('spare', v_s1, 0, 'unused')), c_tsig);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RQ quantity 0 refused', v_err like '%not above 0%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_tp1);
    perform public.request_spare_return(v_k1, jsonb_build_array(pg_temp.line('spare', v_p1, 1, 'unused')), c_tsig);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RQ wrong item type for the id refused', v_err like '%is not a product, spare or gift%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_tp1);
    perform public.request_spare_return(v_k1, jsonb_build_array(jsonb_build_object('item_type', 'spare', 'item_id', v_s1, 'qty', 1)), c_tsig);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RQ reason required from the technician', v_err like '%reason must be unused or damaged%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_tp1);
    perform public.request_spare_return(v_k1, jsonb_build_array(pg_temp.line('spare', v_s1, 1, 'lost')), c_tsig);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RQ unknown reason refused', v_err like '%reason must be unused or damaged%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_tp1);
    perform public.request_spare_return(v_k1, jsonb_build_array(pg_temp.line('spare', v_s1, 1, 'damaged', '   ')), c_tsig);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RQ damaged with no photo and a blank note refused', v_err like '%needs a photo or a note%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_tp1);
    perform public.request_spare_return(v_k1, jsonb_build_array(pg_temp.line('spare', v_s1, 1, 'damaged', null, repeat('x', 3000001))), c_tsig);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RQ photo over 3 MB refused', v_err like '%photo is too large%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_tp1);
    perform public.request_spare_return(v_k1, jsonb_build_array(pg_temp.line('spare', v_s1, 1, 'damaged', null, 'https://tracker.example/p.png')), c_tsig);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RQ photo that is an outside URL refused (only in-app data:image)', v_err like '%photo must be taken in the app%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_tp1);
    perform public.request_spare_return(v_k1, jsonb_build_array(pg_temp.line('spare', v_s1, 1, 'unused')), 'https://tracker.example/s.png');
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RQ signature that is an outside URL refused', v_err like '%signature must be drawn in the app%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_tp1);
    perform public.request_spare_return(v_k1, jsonb_build_array(pg_temp.line('spare', v_s1, 1, 'unused'), pg_temp.line('spare', v_s1, 1, 'unused')), c_tsig);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RQ same item + reason twice refused', v_err like '%listed twice%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_tp1);
    perform public.request_spare_return(v_k1, jsonb_build_array(pg_temp.line('spare', v_s1, 9, 'unused')), c_tsig);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RQ over-return (9 of 8 held) refused', v_err like '%cannot return 9%held 8%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_tp1);
    perform public.request_spare_return(v_k1, jsonb_build_array(pg_temp.line('spare', v_s1, 5, 'unused'), pg_temp.line('spare', v_s1, 4, 'damaged', 'cracked')), c_tsig);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RQ unused + damaged of one item summed against his balance (5 + 4 > 8) refused', v_err like '%cannot return 9%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_tp1);
    perform public.request_spare_return(v_k1, jsonb_build_array(pg_temp.line('spare', v_s2, 1, 'unused')), c_tsig);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RQ item he does not hold refused', v_err like '%held 0%', coalesce(v_err, 'no error'));
  -- [tester] edge cases added
  v_err := null;
  begin perform pg_temp.as_user(v_tp1);
    perform public.request_spare_return(null, jsonb_build_array(pg_temp.line('spare', v_s1, 1, 'unused')), c_tsig);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RQ replay key missing (null request id) refused', v_err like '%request id is required%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_tp1);
    perform public.request_spare_return(v_k1, jsonb_build_array(pg_temp.line('spare', v_s_other, 1, 'unused')), c_tsig);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RQ item of another business refused', v_err like '%is not a product, spare or gift%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_tp1);
    perform public.request_spare_return(v_k1, jsonb_build_array(pg_temp.line('product', v_p1, 3, 'unused')), c_tsig);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('D4 RQ over-return of a product (3 of 2 held) refused', v_err like '%cannot return 3%held 2%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_tp1);
    perform public.request_spare_return(v_k1, jsonb_build_array(pg_temp.line('gift', v_g1, 4, 'damaged', 'wet')), c_tsig);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('D4 RQ over-return of a gift (4 of 3 held) refused', v_err like '%cannot return 4%held 3%', coalesce(v_err, 'no error'));
  perform pg_temp.chk('RQ refused requests wrote nothing', not exists (select 1 from spare_returns where org_id = v_org));

  -- ── RQ happy path: nothing moves until received ──
  select count(*) into v_n from notifications where org_id = v_org and type = 'return_requested';
  perform pg_temp.as_user(v_tp1);
  v_res := public.request_spare_return(v_k1, jsonb_build_array(
    pg_temp.line('spare', v_s1, 3, 'unused'),
    pg_temp.line('spare', v_s1, 1, 'damaged', null, c_photo),
    pg_temp.line('gift', v_g1, 1, 'damaged', 'torn box'),
    pg_temp.line('product', v_p1, 1, 'unused')), c_tsig);
  perform pg_temp.as_pg();
  v_r1 := (v_res->>'return_id')::uuid;
  perform pg_temp.chk('RQ request saved: status requested, by the technician, his signature, 4 lines, already=false',
    (select status = 'requested' and requested_by_technician and tech_sign_url = c_tsig and technician_id = v_t1 and request_key = v_k1
       and received_at is null from spare_returns where id = v_r1)
    and (select count(*) from spare_return_items where return_id = v_r1) = 4
    and (v_res->>'already')::boolean = false, v_res::text);
  perform pg_temp.chk('RQ damaged line keeps its photo / note, reasons stored',
    (select photo_url = c_photo and reason = 'damaged' from spare_return_items where return_id = v_r1 and item_id = v_s1 and reason = 'damaged')
    and (select note = 'torn box' from spare_return_items where return_id = v_r1 and item_id = v_g1));
  perform pg_temp.chk('AC7 request moves nothing (technician + warehouse unchanged, no movement)',
    pg_temp.held(v_t1, 'spare', v_s1) = 8 and pg_temp.held(v_t1, 'gift', v_g1) = 3 and pg_temp.held(v_t1, 'product', v_p1) = 2
    and pg_temp.wh(v_org, 'spare', v_s1) = 12 and pg_temp.wh(v_org, 'gift', v_g1) = 3 and pg_temp.wh(v_org, 'product', v_p1) = 3
    and not exists (select 1 from inventory_movements where ref_id = v_r1));
  perform pg_temp.chk('RQ office told: one return_requested alert each for operation_admin and master',
    (select count(*) from notifications where org_id = v_org and type = 'return_requested' and ref_id = v_r1) = 2
    and exists (select 1 from notifications where ref_id = v_r1 and role = 'master')
    and exists (select 1 from notifications where ref_id = v_r1 and role = 'operation_admin'));

  -- ── RQ replay: same key = same answer, nothing twice ──
  perform pg_temp.as_user(v_tp1);
  v_res2 := public.request_spare_return(v_k1, jsonb_build_array(pg_temp.line('spare', v_s1, 3, 'unused')), c_tsig);
  perform pg_temp.as_pg();
  perform pg_temp.chk('RQ replay returns the same return, already=true, no new row or alert',
    (v_res2->>'return_id')::uuid = v_r1 and (v_res2->>'already')::boolean
    and (select count(*) from spare_returns where org_id = v_org) = 1
    and (select count(*) from notifications where ref_id = v_r1 and type = 'return_requested') = 2, v_res2::text);
  -- [tester] the replay key is per technician: another technician reusing it must not get (or see) the first return.
  v_err := null; v_res2 := null;
  begin perform pg_temp.as_user(v_tp2);
    v_res2 := public.request_spare_return(v_k1, jsonb_build_array(pg_temp.line('spare', v_s1, 1, 'unused')), c_tsig);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RQ replay key is per technician: another technician with the same key is checked as a new request (holds 0 -> refused)',
    v_err like '%held 0%' and v_res2 is null and (select count(*) from spare_returns where org_id = v_org) = 1, coalesce(v_err, coalesce(v_res2::text, 'no error')));

  -- ── RQ double request: limited to what is not already asked ──
  -- Spare s1: holds 8, open request asks 3 + 1 = 4 -> 4 left.
  v_k2 := gen_random_uuid();
  v_err := null;
  begin perform pg_temp.as_user(v_tp1);
    perform public.request_spare_return(v_k2, jsonb_build_array(pg_temp.line('spare', v_s1, 5, 'unused')), c_tsig);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RQ second request over the remaining (5 > 8 - 4) refused', v_err like '%cannot return 5%open return requests 4%', coalesce(v_err, 'no error'));
  perform pg_temp.as_user(v_tp1);
  v_res := public.request_spare_return(v_k2, jsonb_build_array(pg_temp.line('spare', v_s1, 4, 'unused')), c_tsig);
  perform pg_temp.as_pg();
  v_r2 := (v_res->>'return_id')::uuid;
  perform pg_temp.chk('RQ second request for exactly the remaining 4 accepted', (select status = 'requested' from spare_returns where id = v_r2));

  -- ── technician RLS: sees his own returns only ──
  perform pg_temp.as_user(v_tp2);
  select count(*) into v_n2 from spare_returns where org_id = v_org;
  perform pg_temp.as_pg();
  perform pg_temp.as_user(v_tp1);
  select count(*) into v_n from spare_returns where org_id = v_org;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RLS technician sees his own requests, another technician sees none', v_n = 2 and v_n2 = 0, v_n || '/' || v_n2);

  -- ── RC roles ──
  v_err := null;
  begin perform pg_temp.as_user(v_tp1); perform public.receive_spare_return(v_r1, c_sig, null);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RC technician cannot receive his own return', v_err like '%not ops staff%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_sales); perform public.receive_spare_return(v_r1, c_sig, null);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RC sales_admin cannot receive', v_err like '%not ops staff%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_ops2); perform public.receive_spare_return(v_r1, c_sig, null);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RC other org''s ops cannot see it', v_err like '%not found%', coalesce(v_err, 'no error'));

  -- ── RC validation ──
  select id into v_l_unused from spare_return_items where return_id = v_r1 and item_id = v_s1 and reason = 'unused';
  select id into v_l_damaged from spare_return_items where return_id = v_r1 and item_id = v_s1 and reason = 'damaged';
  select id into v_l_other from spare_return_items where return_id = v_r2;
  v_err := null;
  begin perform pg_temp.as_user(v_ops); perform public.receive_spare_return(v_r1, '', null);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RC staff signature required', v_err like '%signature is required%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_ops); perform public.receive_spare_return(v_r1, 'https://tracker.example/s.png', null);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RC staff signature that is an outside URL refused', v_err like '%signature must be drawn in the app%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_ops);
    perform public.receive_spare_return(v_r1, c_sig, jsonb_build_array(jsonb_build_object('item_id', v_l_unused, 'qty_received', 4)));
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RC more than asked refused', v_err like '%between 0 and what was asked%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_ops);
    perform public.receive_spare_return(v_r1, c_sig, jsonb_build_array(jsonb_build_object('item_id', v_l_other, 'qty_received', 1)));
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RC line of another return refused', v_err like '%does not belong%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_ops);
    perform public.receive_spare_return(v_r2, c_sig, jsonb_build_array(jsonb_build_object('item_id', v_l_other, 'qty_received', 0)));
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RC nothing received refused (reject instead)', v_err like '%reject the request instead%', coalesce(v_err, 'no error'));
  -- [tester] more receive validation
  v_err := null;
  begin perform pg_temp.as_user(v_ops);
    perform public.receive_spare_return(v_r1, c_sig, jsonb_build_array(jsonb_build_object('item_id', v_l_unused, 'qty_received', 1), jsonb_build_object('item_id', v_l_unused, 'qty_received', 1)));
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RC the same line listed twice refused', v_err like '%listed twice%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_ops);
    perform public.receive_spare_return(v_r1, c_sig, jsonb_build_array(jsonb_build_object('item_id', v_l_unused, 'qty_received', -1)));
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RC negative received quantity refused', v_err like '%between 0 and what was asked%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_ops);
    perform public.receive_spare_return(v_r1, c_sig, '{}'::jsonb);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RC lines that are not a list refused', v_err like '%must be a list%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_ops);
    perform public.receive_spare_return(gen_random_uuid(), c_sig, null);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RC unknown return id refused', v_err like '%not found%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_ops2); perform public.reject_spare_return(v_r1, 'not ours');
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RJ other org''s ops cannot reject it', v_err like '%not found%' and (select status from spare_returns where id = v_r1) = 'requested', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_sales); perform public.reject_spare_return(v_r1, 'no');
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RJ sales_admin cannot reject', v_err like '%not ops staff%', coalesce(v_err, 'no error'));
  perform pg_temp.chk('RC refused receipts moved nothing',
    not exists (select 1 from inventory_movements where ref_id in (v_r1, v_r2))
    and pg_temp.held(v_t1, 'spare', v_s1) = 8 and (select status from spare_returns where id = v_r1) = 'requested');

  -- ── RC happy path: unused 2 of 3 to the warehouse, damaged written off (D3) ──
  -- Requested two days ago, received today: the stock log must show it today.
  update spare_returns set date = (now() at time zone 'Asia/Kolkata')::date - 2 where id = v_r1;
  select count(*) into v_n from notifications where org_id = v_org and type = 'return_damaged';
  perform pg_temp.as_user(v_ops);
  v_res := public.receive_spare_return(v_r1, c_sig, jsonb_build_array(jsonb_build_object('item_id', v_l_unused, 'qty_received', 2)));
  perform pg_temp.as_pg();
  perform pg_temp.chk('RC received: status, received_by, staff signature, qty_received per line',
    (select status = 'received' and received_by = v_ops and received_at is not null and staff_sign_url = c_sig from spare_returns where id = v_r1)
    and (select qty_received from spare_return_items where id = v_l_unused) = 2
    and (select qty_received from spare_return_items where id = v_l_damaged) = 1
    and (v_res->>'already')::boolean = false, v_res::text);
  perform pg_temp.chk('RC date becomes the IST day stock moved (request day kept in created_at)',
    (select date = (now() at time zone 'Asia/Kolkata')::date from spare_returns where id = v_r1));
  perform pg_temp.chk('AC7 technician stock down by what was received (spare 8-3, gift 3-1, product 2-1)',
    pg_temp.held(v_t1, 'spare', v_s1) = 5 and pg_temp.held(v_t1, 'gift', v_g1) = 2 and pg_temp.held(v_t1, 'product', v_p1) = 1);
  perform pg_temp.chk('AC7 unused back in the warehouse (spare +2, product +1); damaged gift/spare not added (D3)',
    pg_temp.wh(v_org, 'spare', v_s1) = 14 and pg_temp.wh(v_org, 'product', v_p1) = 4 and pg_temp.wh(v_org, 'gift', v_g1) = 3);
  perform pg_temp.chk('D3 movements: return_unused +2 spare, +1 product; return_damaged -1 spare, -1 gift; technician set',
    (select coalesce(sum(change_qty), 0) from inventory_movements where ref_id = v_r1 and reason = 'return_unused' and item_id = v_s1) = 2
    and (select coalesce(sum(change_qty), 0) from inventory_movements where ref_id = v_r1 and reason = 'return_unused' and item_id = v_p1) = 1
    and (select coalesce(sum(change_qty), 0) from inventory_movements where ref_id = v_r1 and reason = 'return_damaged' and item_id = v_s1) = -1
    and (select coalesce(sum(change_qty), 0) from inventory_movements where ref_id = v_r1 and reason = 'return_damaged' and item_id = v_g1) = -1
    and not exists (select 1 from inventory_movements where ref_id = v_r1 and technician_id is distinct from v_t1));
  perform pg_temp.chk('D3 one return_damaged alert each for operation_admin and master',
    (select count(*) from notifications where ref_id = v_r1 and type = 'return_damaged') = 2
    and exists (select 1 from notifications where ref_id = v_r1 and type = 'return_damaged' and role = 'master'));
  -- [tester] partial receipt: the 1 unused not received stays with him and is no longer held back by a request.
  -- He holds 5 of s1; only r2 (4) is open -> 1 free. Asking 2 is refused, asking 1 would be fine (not written here).
  v_err := null;
  begin perform pg_temp.as_user(v_tp1);
    perform public.request_spare_return(gen_random_uuid(), jsonb_build_array(pg_temp.line('spare', v_s1, 2, 'unused')), c_tsig);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RC partial receipt: not-received qty stays with him, received request no longer counts as open (2 > 5 - 4 refused)',
    v_err like '%cannot return 2%held 5%open return requests 4%', coalesce(v_err, 'no error'));
  perform pg_temp.chk('D3 damaged line written off: received gift line qty_received = 1, warehouse gift untouched, Total (warehouse + technician) down by 1',
    (select qty_received from spare_return_items where return_id = v_r1 and item_id = v_g1) = 1
    and pg_temp.wh(v_org, 'gift', v_g1) + pg_temp.held(v_t1, 'gift', v_g1) = 5);

  -- ── RC replay ──
  perform pg_temp.as_user(v_ops);
  v_res2 := public.receive_spare_return(v_r1, c_sig, null);
  perform pg_temp.as_pg();
  perform pg_temp.chk('RC receiving again: already=true, nothing moves twice',
    (v_res2->>'already')::boolean and pg_temp.held(v_t1, 'spare', v_s1) = 5 and pg_temp.wh(v_org, 'spare', v_s1) = 14
    and (select count(*) from inventory_movements where ref_id = v_r1) = 4
    and (select count(*) from notifications where ref_id = v_r1 and type = 'return_damaged') = 2, v_res2::text);
  v_err := null;
  begin perform pg_temp.as_user(v_ops); perform public.reject_spare_return(v_r1, 'changed my mind');
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RJ a received return cannot be rejected', v_err like '%already received%', coalesce(v_err, 'no error'));

  -- ── RC stock used since the request: refused, nothing moves ──
  -- r2 asks 4 of spare s1; he now holds 5. Simulate a job bill using 2 -> 3 left.
  update technician_stock_levels set stock_qty = 3 where technician_id = v_t1 and item_type = 'spare' and item_id = v_s1;
  v_err := null;
  begin perform pg_temp.as_user(v_ops); perform public.receive_spare_return(v_r2, c_sig, null);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RC refused when he no longer holds enough; nothing moved',
    v_err like '%holds only 3%' and pg_temp.held(v_t1, 'spare', v_s1) = 3 and pg_temp.wh(v_org, 'spare', v_s1) = 14
    and (select status from spare_returns where id = v_r2) = 'requested'
    and not exists (select 1 from inventory_movements where ref_id = v_r2), coalesce(v_err, 'no error'));
  update technician_stock_levels set stock_qty = 5 where technician_id = v_t1 and item_type = 'spare' and item_id = v_s1;

  -- ── RJ ──
  v_err := null;
  begin perform pg_temp.as_user(v_tp1); perform public.reject_spare_return(v_r2, 'no');
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RJ technician cannot reject', v_err like '%not ops staff%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_ops); perform public.reject_spare_return(v_r2, '   ');
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RJ reason required', v_err like '%reason is required%', coalesce(v_err, 'no error'));
  perform pg_temp.as_user(v_master);
  perform public.reject_spare_return(v_r2, 'Items not brought to the office');
  perform public.reject_spare_return(v_r2, 'again');
  perform pg_temp.as_pg();
  perform pg_temp.chk('RJ rejected moves nothing; reason, who, when stored; second reject is a no-op',
    (select status = 'rejected' and rejected_reason = 'Items not brought to the office' and rejected_by = v_master and rejected_at is not null
     from spare_returns where id = v_r2)
    and pg_temp.held(v_t1, 'spare', v_s1) = 5 and pg_temp.wh(v_org, 'spare', v_s1) = 14
    and not exists (select 1 from inventory_movements where ref_id = v_r2));
  v_err := null;
  begin perform pg_temp.as_user(v_ops); perform public.receive_spare_return(v_r2, c_sig, null);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('RJ a rejected return cannot be received', v_err like '%was rejected%', coalesce(v_err, 'no error'));

  -- A rejected request no longer holds stock back: he can ask for all 5 again.
  v_k3 := gen_random_uuid();
  perform pg_temp.as_user(v_tp1);
  v_res := public.request_spare_return(v_k3, jsonb_build_array(pg_temp.line('spare', v_s1, 5, 'unused')), c_tsig);
  perform pg_temp.as_pg();
  v_r3 := (v_res->>'return_id')::uuid;
  perform pg_temp.chk('RJ rejected request frees the quantity for a new request', (select status = 'requested' from spare_returns where id = v_r3));

  -- ── DE staff direct entry ──
  v_err := null;
  begin perform pg_temp.as_user(v_sales);
    perform public.create_spare_return(v_org, v_t1, current_date, jsonb_build_array(pg_temp.line('gift', v_g1, 1, 'unused')));
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('DE sales_admin refused', v_err like '%not ops staff%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_tp1);
    perform public.create_spare_return(v_org, v_t1, current_date, jsonb_build_array(pg_temp.line('gift', v_g1, 1, 'unused')));
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('DE technician refused', v_err like '%not ops staff%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_ops2);
    perform public.create_spare_return(v_org2, v_t1, current_date, jsonb_build_array(pg_temp.line('gift', v_g1, 1, 'unused')));
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('DE technician of another org refused', v_err like '%technician not found%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_ops);
    perform public.create_spare_return(v_org, v_t1, current_date, jsonb_build_array(pg_temp.line('spare', v_s1, 1, 'unused')));
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('DE same stock rule: all 5 held are in an open request, direct entry of 1 refused',
    v_err like '%cannot return 1%open return requests 5%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_ops);
    perform public.create_spare_return(v_org, v_t1, current_date, jsonb_build_array(pg_temp.line('gift', v_g1, 1, 'damaged')));
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('DE damaged needs a photo or a note', v_err like '%needs a photo or a note%', coalesce(v_err, 'no error'));
  v_err := null;
  begin perform pg_temp.as_user(v_ops);
    perform public.create_spare_return(v_org, v_t1, current_date, '[]'::jsonb);
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.as_pg();
  perform pg_temp.chk('DE empty list refused (live version saved an empty return)', v_err like '%add at least one item%', coalesce(v_err, 'no error'));

  -- Gift: 1 damaged (written off) + 1 unused. Product: old {spare_id, qty_returned} shape cannot name a product, so use new shape.
  perform pg_temp.as_user(v_ops);
  v_de := public.create_spare_return(v_org, v_t1, current_date, jsonb_build_array(
    pg_temp.line('gift', v_g1, 1, 'damaged', 'wet'), pg_temp.line('gift', v_g1, 1, 'unused'), pg_temp.line('product', v_p1, 1, 'unused')));
  perform pg_temp.as_pg();
  perform pg_temp.chk('DE recorded as received by the caller, not a technician request',
    (select status = 'received' and not requested_by_technician and received_by = v_ops from spare_returns where id = v_de)
    and not exists (select 1 from spare_return_items where return_id = v_de and qty_received is distinct from qty_returned));
  perform pg_temp.chk('DE stock: gift 2 -> 0 held, warehouse +1 (damaged one written off), product 1 -> 0 held, warehouse +1',
    pg_temp.held(v_t1, 'gift', v_g1) = 0 and pg_temp.wh(v_org, 'gift', v_g1) = 4
    and pg_temp.held(v_t1, 'product', v_p1) = 0 and pg_temp.wh(v_org, 'product', v_p1) = 5);
  perform pg_temp.chk('DE damaged alert to both roles',
    (select count(*) from notifications where ref_id = v_de and type = 'return_damaged') = 2);

  -- Old direct-entry shape still works (spare, reason unused). Free some s1 first: reject r3.
  perform pg_temp.as_user(v_ops);
  perform public.reject_spare_return(v_r3, 'test');
  v_de2 := public.create_spare_return(v_org, v_t1, current_date, jsonb_build_array(jsonb_build_object('spare_id', v_s1, 'qty_returned', 2)));
  perform pg_temp.as_pg();
  perform pg_temp.chk('DE old {spare_id, qty_returned} line: spare, unused, warehouse +2, held -2, return_unused movement',
    (select item_type = 'spare' and item_id = v_s1 and spare_id = v_s1 and reason = 'unused' and qty_received = 2 from spare_return_items where return_id = v_de2)
    and pg_temp.held(v_t1, 'spare', v_s1) = 3 and pg_temp.wh(v_org, 'spare', v_s1) = 16
    and (select change_qty = 2 and reason = 'return_unused' from inventory_movements where ref_id = v_de2));

  -- ── AC8 ledger reconciles (spares): handed over - used - returned = balance ──
  -- No job use in this test (the simulated use above was put back), so handed 8 - returned (3 + 2) = 3.
  perform pg_temp.chk('AC8 ledger: returned counts unused + damaged; handed - used - returned = balance',
    (select qty_handed_over = 8 and qty_returned = 5 and balance = 3 and qty_handed_over - qty_used - qty_returned = balance
     from technician_spare_ledger where technician_id = v_t1 and spare_id = v_s1),
    (select row_to_json(l)::text from technician_spare_ledger l where technician_id = v_t1 and spare_id = v_s1));

  -- ── concurrency guard present ──
  perform pg_temp.chk('lock: request and direct entry take the per-technician advisory lock',
    (select bool_and(p.prosrc like '%pg_advisory_xact_lock%') from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname in ('request_spare_return', 'create_spare_return')));

  -- ── AC10 ──
  perform pg_temp.chk('AC10 no negative balances',
    not exists (select 1 from inventory where org_id = v_org and stock_qty < 0)
    and not exists (select 1 from technician_stock_levels where org_id = v_org and stock_qty < 0));

  select count(*) filter (where line like 'PASS%'), count(*) filter (where line like 'FAIL%') into v_pass, v_fail from pg_temp.res;
  raise exception 'RESULTS: % passed, % failed%', v_pass, v_fail, E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
