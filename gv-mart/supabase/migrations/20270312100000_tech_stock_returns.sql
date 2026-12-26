-- 20270312100000 tech-stock-returns (build-docs/features/technician-stock.md, step 1.3 / step C; owner decisions in PLAN.md)
-- 1. D4: create_spare_handover accepts products, spares and gifts (step A's spares-only gate lifted). A product or gift
--    now has a way back out of technician stock (returns below).
-- 2. Returns requested by the technician, received (or rejected) by the office:
--    spare_returns: status requested | received | rejected, requested_by_technician, request_key (offline replay key),
--      received_by / received_at, rejected_by / rejected_at / rejected_reason, tech_sign_url, staff_sign_url.
--    spare_return_items: reason unused | damaged, note, photo_url, qty_received.
--    request_spare_return(request_id, items, tech_sign): own technician. Per item, qty <= his balance minus his other
--      open requests. Rule for Damaged: a photo OR a note is required (at least one; a note is always possible when the
--      camera fails). Same request_id again = same answer, nothing written twice. Nothing moves until received.
--    receive_spare_return(return_id, staff_sign, lines): ops staff. Technician -qty_received; Unused -> warehouse +qty
--      (movement return_unused); Damaged -> written off (movement return_damaged, change -qty, no warehouse change, D3)
--      + alert to operation_admin AND master. What is not received stays with the technician.
--    reject_spare_return(return_id, reason): ops staff; moves nothing.
--    create_spare_return (staff direct entry): same signature, any item type + reason, same stock rules
--      (qty <= balance minus open requests), recorded as received.
-- 3. technician_spare_ledger: "returned" counts the new reasons too (unused + damaged), so balance still reconciles.
--    A separate Damaged column comes with step D.
-- 4. RLS: the ops FOR ALL write policies on spare_returns / spare_return_items are dropped (select policies stay);
--    every write goes through the definer RPCs above (a direct write could re-open a received return and move stock twice).
-- 5. Photo and signatures must be in-app images (data:image/...): the admin page shows them, no outside URL is stored.
--    A received request gets date = the IST day it was received (stock moved then); the request day stays in created_at.
-- 6. gift_has_references / product_has_references also see technician stock, hand-over and return lines (and gift
--    movements), so delete_gift / delete_product refuse an item a technician holds or one on a pending hand-over.
--
-- Base definitions (guards below abort when they differ):
--   create_spare_return(uuid, uuid, date, jsonb): LIVE md5 9de755e86f2c28af0f43d77b38d4455d (pg_get_functiondef),
--     copied from _local_only/rehearsal-files/tech-stock/live_create_spare_return.sql; steps A/B did not touch it.
--     Re-issued same signature, now SECURITY DEFINER.
--   create_spare_handover(uuid, uuid, date, jsonb, text): step A (20270310100000, not live yet) body,
--     md5 of prosrc (CR stripped) 3b467d282e160dfa1406c2f184efd8ee. Re-issued same signature, gate removed only.
--   gift_has_references(uuid), product_has_references(uuid): 20260923100100 bodies, md5 of prosrc (CR stripped)
--     576ef8dce2cbdf8757845172b3d0ce8a / 956ea33e1394d305eb59524997b9eadc, computed from the repo file (no DB access to
--     read live); no later migration re-issues them. If live differs the guard aborts: re-base on the live body.
-- Builds on 20270310100000 (item_type / item_id on return lines, _stock_item_name) and 20270311100000.
-- Deploy order: this migration BEFORE the app. Rollback: app first, then the rollback file.

do $g$
begin
  if (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'create_spare_return') <> 1 then
    raise exception 'ABORT: create_spare_return overload count changed';
  end if;
  if md5(pg_get_functiondef('public.create_spare_return(uuid, uuid, date, jsonb)'::regprocedure)) <> '9de755e86f2c28af0f43d77b38d4455d' then
    raise exception 'ABORT: create_spare_return changed since the pin';
  end if;
  if (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'create_spare_handover') <> 1 then
    raise exception 'ABORT: create_spare_handover overload count changed (step A 20270310100000 must be applied first)';
  end if;
  if (select md5(replace(p.prosrc, chr(13), '')) from pg_proc p
      where p.oid = 'public.create_spare_handover(uuid, uuid, date, jsonb, text)'::regprocedure) <> '3b467d282e160dfa1406c2f184efd8ee' then
    raise exception 'ABORT: create_spare_handover is not the step A body';
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public'
               and p.proname in ('request_spare_return', 'receive_spare_return', 'reject_spare_return',
                                 '_spare_return_lines', '_spare_return_apply', '_spare_return_result')) then
    raise exception 'ABORT: a function this migration creates already exists';
  end if;
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'spare_returns' and column_name = 'status') then
    raise exception 'ABORT: spare_returns.status already exists';
  end if;
  if (select md5(replace(p.prosrc, chr(13), '')) from pg_proc p
      where p.oid = 'public.gift_has_references(uuid)'::regprocedure) <> '576ef8dce2cbdf8757845172b3d0ce8a' then
    raise exception 'ABORT: gift_has_references is not the 20260923100100 body';
  end if;
  if (select md5(replace(p.prosrc, chr(13), '')) from pg_proc p
      where p.oid = 'public.product_has_references(uuid)'::regprocedure) <> '956ea33e1394d305eb59524997b9eadc' then
    raise exception 'ABORT: product_has_references is not the 20260923100100 body';
  end if;
end $g$;

-- ── 1. Return tables ─────────────────────────────────────────────────────────────────────────────────────────────────
-- Existing rows (0 live) were staff direct entries that already moved stock: they become 'received'.
alter table public.spare_returns
  add column status text not null default 'received',
  add column requested_by_technician boolean not null default false,
  add column request_key uuid,
  add column received_by uuid references public.profiles (id) on delete set null,
  add column received_at timestamptz,
  -- No FK: a second FK from spare_returns to profiles would make a profiles(...) embed ambiguous (MEMORY: second FK breaks embeds).
  add column rejected_by uuid,
  add column rejected_at timestamptz,
  add column rejected_reason text,
  add column tech_sign_url text,
  add column staff_sign_url text,
  add constraint spare_returns_status_check check (status in ('requested', 'received', 'rejected')),
  add constraint spare_returns_rejected_reason_check check (status <> 'rejected' or nullif(btrim(coalesce(rejected_reason, '')), '') is not null);
alter table public.spare_returns alter column status set default 'requested';
create unique index spare_returns_request_key_idx on public.spare_returns (technician_id, request_key) where request_key is not null;
create index spare_returns_open_idx on public.spare_returns (org_id, technician_id) where status = 'requested';

alter table public.spare_return_items
  add column reason text not null default 'unused',
  add column note text,
  add column photo_url text,
  add column qty_received integer,
  add constraint spare_return_items_reason_check check (reason in ('unused', 'damaged')),
  add constraint spare_return_items_qty_received_check check (qty_received is null or (qty_received >= 0 and qty_received <= qty_returned));
update public.spare_return_items set qty_received = qty_returned where qty_received is null;

-- ── 2. Helpers (internal) ────────────────────────────────────────────────────────────────────────────────────────────
-- Validates + normalises return lines for one technician and locks his stock rows. Accepts the new shape
-- {item_type, item_id, qty, reason, note, photo_url} and the old direct-entry shape {spare_id, qty_returned}.
-- Raises '<p_fn>: ...' on the first problem; returns the normalised lines.
create function public._spare_return_lines(p_fn text, p_org_id uuid, p_tech_id uuid, p_items jsonb, p_reason_required boolean)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_lines jsonb;
  v_bad record;
  v_sum record;
  v_held integer;
  v_open integer;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception '%: add at least one item', p_fn;
  end if;
  if jsonb_array_length(p_items) > 50 then
    raise exception '%: too many lines (50 at most)', p_fn;
  end if;

  select coalesce(jsonb_agg(to_jsonb(l)), '[]'::jsonb) into v_lines
  from (
    select coalesce(x.item_type, case when x.spare_id is not null then 'spare' end) as item_type,
           coalesce(x.item_id, x.spare_id) as item_id,
           coalesce(x.qty, x.qty_returned) as qty,
           case when p_reason_required then x.reason else coalesce(x.reason, 'unused') end as reason,
           nullif(btrim(coalesce(x.note, '')), '') as note,
           nullif(btrim(coalesce(x.photo_url, '')), '') as photo_url
    from jsonb_to_recordset(p_items) as x(item_type text, item_id uuid, spare_id uuid, qty integer, qty_returned integer,
                                          reason text, note text, photo_url text)
  ) l;

  select * into v_bad from jsonb_to_recordset(v_lines) as l(item_type text, item_id uuid, qty integer)
  where l.qty is null or l.qty <= 0
     or (case when l.item_type in ('product', 'spare', 'gift')
              then public._stock_item_name(p_org_id, l.item_type::public.item_type, l.item_id, false) end) is null
  limit 1;
  if found then
    raise exception '%: item % % is not a product, spare or gift of this business, or its quantity is not above 0 (qty %)',
      p_fn, coalesce(v_bad.item_type, '?'), coalesce(v_bad.item_id::text, '?'), coalesce(v_bad.qty::text, 'missing');
  end if;
  if exists (select 1 from jsonb_to_recordset(v_lines) as l(reason text) where l.reason is null or l.reason not in ('unused', 'damaged')) then
    raise exception '%: reason must be unused or damaged', p_fn;
  end if;
  if exists (select 1 from jsonb_to_recordset(v_lines) as l(note text) where length(l.note) > 1000) then
    raise exception '%: note is too long', p_fn;
  end if;
  if exists (select 1 from jsonb_to_recordset(v_lines) as l(photo_url text) where length(l.photo_url) > 3000000) then
    raise exception '%: photo is too large', p_fn;
  end if;
  -- Only a photo taken in the app (an inline image): the admin page shows it, so no outside URL may be stored.
  if exists (select 1 from jsonb_to_recordset(v_lines) as l(photo_url text) where l.photo_url not like 'data:image/%') then
    raise exception '%: photo must be taken in the app', p_fn;
  end if;
  if exists (select 1 from jsonb_to_recordset(v_lines) as l(reason text, note text, photo_url text)
             where l.reason = 'damaged' and l.note is null and l.photo_url is null) then
    raise exception '%: a damaged item needs a photo or a note', p_fn;
  end if;
  if exists (select 1 from jsonb_to_recordset(v_lines) as l(item_type text, item_id uuid, reason text)
             group by l.item_type, l.item_id, l.reason having count(*) > 1) then
    raise exception '%: an item is listed twice with the same reason', p_fn;
  end if;

  -- Per item (unused + damaged together): his balance minus what his other open requests already ask for.
  -- Rows locked in a fixed order so concurrent requests / bills / receipts for the same stock queue up.
  for v_sum in
    select l.item_type, l.item_id, sum(l.qty)::integer as qty
    from jsonb_to_recordset(v_lines) as l(item_type public.item_type, item_id uuid, qty integer)
    group by l.item_type, l.item_id
    order by l.item_type, l.item_id
  loop
    select stock_qty into v_held from public.technician_stock_levels
    where org_id = p_org_id and technician_id = p_tech_id and item_type = v_sum.item_type and item_id = v_sum.item_id
    for update;
    select coalesce(sum(ri.qty_returned), 0) into v_open
    from public.spare_return_items ri join public.spare_returns r on r.id = ri.return_id
    where r.technician_id = p_tech_id and r.status = 'requested' and ri.item_type = v_sum.item_type and ri.item_id = v_sum.item_id;
    if v_sum.qty > coalesce(v_held, 0) - v_open then
      raise exception '%: cannot return % of % (held %, already in open return requests %)',
        p_fn, v_sum.qty, coalesce(public._stock_item_name(p_org_id, v_sum.item_type, v_sum.item_id, false), 'an item'), coalesce(v_held, 0), v_open;
    end if;
  end loop;

  return v_lines;
end;
$$;
revoke all on function public._spare_return_lines(text, uuid, uuid, jsonb, boolean) from public, anon, authenticated;

-- Moves the received quantities of one return (spare_return_items.qty_received): technician -qty; unused -> warehouse +qty;
-- damaged -> written off (D3) + one alert to operation_admin and master.
create function public._spare_return_apply(p_return_id uuid)
returns void
language plpgsql
set search_path = public
as $$
declare
  v_r public.spare_returns;
  v_line record;
  v_have integer;
  v_name text;
  v_tech_name text;
  v_damaged text[] := '{}';
begin
  select * into v_r from public.spare_returns where id = p_return_id;

  for v_line in
    select * from public.spare_return_items
    where return_id = p_return_id and coalesce(qty_received, 0) > 0
    order by item_type, item_id, reason
  loop
    v_name := coalesce(public._stock_item_name(v_r.org_id, v_line.item_type, v_line.item_id, false), 'an item');

    update public.technician_stock_levels
    set stock_qty = stock_qty - v_line.qty_received, updated_at = now()
    where org_id = v_r.org_id and technician_id = v_r.technician_id
      and item_type = v_line.item_type and item_id = v_line.item_id and stock_qty >= v_line.qty_received;
    if not found then
      select stock_qty into v_have from public.technician_stock_levels
      where org_id = v_r.org_id and technician_id = v_r.technician_id and item_type = v_line.item_type and item_id = v_line.item_id;
      raise exception 'spare return: the technician holds only % of % now, cannot take back %',
        coalesce(v_have, 0), v_name, v_line.qty_received;
    end if;

    if v_line.reason = 'unused' then
      insert into public.inventory (org_id, item_type, item_id, stock_qty, location)
      values (v_r.org_id, v_line.item_type, v_line.item_id, v_line.qty_received, 'warehouse')
      on conflict (org_id, item_type, item_id, location)
      do update set stock_qty = inventory.stock_qty + excluded.stock_qty, updated_at = now();
      insert into public.inventory_movements (org_id, item_type, item_id, change_qty, reason, ref_id, technician_id)
      values (v_r.org_id, v_line.item_type, v_line.item_id, v_line.qty_received, 'return_unused', v_r.id, v_r.technician_id);
    else
      -- D3: written off. Leaves stock altogether (Total drops), the warehouse is not touched.
      insert into public.inventory_movements (org_id, item_type, item_id, change_qty, reason, ref_id, technician_id)
      values (v_r.org_id, v_line.item_type, v_line.item_id, -v_line.qty_received, 'return_damaged', v_r.id, v_r.technician_id);
      v_damaged := v_damaged || format('%s x%s%s', v_name, v_line.qty_received, coalesce(' (' || v_line.note || ')', ''));
    end if;
  end loop;

  if cardinality(v_damaged) > 0 then
    select p.full_name into v_tech_name
    from public.technicians t join public.profiles p on p.id = t.profile_id
    where t.id = v_r.technician_id;
    insert into public.notifications (org_id, role, type, title, body, ref_id)
    select v_r.org_id, r.role, 'return_damaged', 'Damaged stock written off',
      format('%s returned damaged stock; written off: %s.', coalesce(v_tech_name, 'A technician'), array_to_string(v_damaged, '; ')),
      v_r.id
    from unnest(array['operation_admin', 'master']::public.user_role[]) as r(role);
  end if;
end;
$$;
revoke all on function public._spare_return_apply(uuid) from public, anon, authenticated;

create function public._spare_return_result(p_return_id uuid, p_already boolean)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'return_id', r.id,
    'status', r.status,
    'already', p_already,
    'lines', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'item_type', i.item_type, 'item_id', i.item_id, 'reason', i.reason,
                                                           'qty_returned', i.qty_returned, 'qty_received', i.qty_received) order by i.created_at, i.id)
                       from public.spare_return_items i where i.return_id = r.id), '[]'::jsonb))
  from public.spare_returns r where r.id = p_return_id;
$$;
revoke all on function public._spare_return_result(uuid, boolean) from public, anon, authenticated;

-- ── 3. request_spare_return: the technician asks to return stock ─────────────────────────────────────────────────────
create function public.request_spare_return(
  p_request_id uuid,  -- made on the phone; the offline replay key
  p_items jsonb,      -- [{item_type, item_id, qty, reason: unused|damaged, note, photo_url}]
  p_tech_sign_url text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tech_id uuid := public.current_technician_id();
  v_org_id uuid;
  v_tech_name text;
  v_id uuid;
  v_lines jsonb;
  v_list text;
begin
  if v_tech_id is null then
    raise exception 'request_spare_return: caller is not a technician';
  end if;
  if p_request_id is null then
    raise exception 'request_spare_return: request id is required';
  end if;
  select t.org_id, p.full_name into v_org_id, v_tech_name
  from public.technicians t left join public.profiles p on p.id = t.profile_id
  where t.id = v_tech_id;

  -- One return change per technician at a time (requests + staff direct entries), so the "open requests" sum is exact.
  perform pg_advisory_xact_lock(hashtextextended('spare_return:' || v_tech_id::text, 0));

  -- Offline replay of a request that already landed: same answer, nothing written again.
  select id into v_id from public.spare_returns where technician_id = v_tech_id and request_key = p_request_id;
  if found then
    return public._spare_return_result(v_id, true);
  end if;

  if nullif(btrim(coalesce(p_tech_sign_url, '')), '') is null then
    raise exception 'request_spare_return: your signature is required';
  end if;
  if p_tech_sign_url not like 'data:image/%' or length(p_tech_sign_url) > 1000000 then
    raise exception 'request_spare_return: signature must be drawn in the app';
  end if;
  v_lines := public._spare_return_lines('request_spare_return', v_org_id, v_tech_id, p_items, true);

  insert into public.spare_returns (org_id, technician_id, status, requested_by_technician, request_key, tech_sign_url)
  values (v_org_id, v_tech_id, 'requested', true, p_request_id, p_tech_sign_url)
  returning id into v_id;

  insert into public.spare_return_items (org_id, return_id, item_type, item_id, qty_returned, reason, note, photo_url)
  select v_org_id, v_id, l.item_type, l.item_id, l.qty, l.reason, l.note, l.photo_url
  from jsonb_to_recordset(v_lines) as l(item_type public.item_type, item_id uuid, qty integer, reason text, note text, photo_url text);

  select string_agg(format('%s x%s (%s)', public._stock_item_name(v_org_id, l.item_type, l.item_id, false), l.qty, l.reason), ', ')
  into v_list
  from jsonb_to_recordset(v_lines) as l(item_type public.item_type, item_id uuid, qty integer, reason text);

  insert into public.notifications (org_id, role, type, title, body, ref_id)
  select v_org_id, r.role, 'return_requested', 'Stock return requested',
    format('%s wants to return: %s. Receive or reject it in Technicians > Stock > Return.', coalesce(v_tech_name, 'A technician'), v_list),
    v_id
  from unnest(array['operation_admin', 'master']::public.user_role[]) as r(role);

  return public._spare_return_result(v_id, false);
end;
$$;
revoke all on function public.request_spare_return(uuid, jsonb, text) from public, anon;
grant execute on function public.request_spare_return(uuid, jsonb, text) to authenticated;

-- ── 4. receive_spare_return: the office signs for what came back; stock moves ───────────────────────────────────────
create function public.receive_spare_return(
  p_return_id uuid,
  p_staff_sign_url text,
  p_lines jsonb -- [{item_id: spare_return_items.id, qty_received}]; a missing line = received what was asked
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_r public.spare_returns;
begin
  if not public.is_ops_staff() then
    raise exception 'receive_spare_return: caller is not ops staff';
  end if;
  select * into v_r from public.spare_returns
  where id = p_return_id and org_id = public.current_org_id()
  for update;
  if not found then
    raise exception 'receive_spare_return: return % not found', p_return_id;
  end if;
  if v_r.status = 'received' then
    return public._spare_return_result(v_r.id, true);
  end if;
  if v_r.status = 'rejected' then
    raise exception 'receive_spare_return: this return request was rejected';
  end if;
  if nullif(btrim(coalesce(p_staff_sign_url, '')), '') is null then
    raise exception 'receive_spare_return: your signature is required';
  end if;
  if p_staff_sign_url not like 'data:image/%' or length(p_staff_sign_url) > 1000000 then
    raise exception 'receive_spare_return: signature must be drawn in the app';
  end if;

  if p_lines is not null then
    if jsonb_typeof(p_lines) <> 'array' then
      raise exception 'receive_spare_return: lines must be a list';
    end if;
    if exists (select 1 from jsonb_to_recordset(p_lines) as l(item_id uuid, qty_received integer)
               left join public.spare_return_items i on i.id = l.item_id and i.return_id = v_r.id
               where i.id is null) then
      raise exception 'receive_spare_return: a line does not belong to this return';
    end if;
    if (select count(*) <> count(distinct l.item_id) from jsonb_to_recordset(p_lines) as l(item_id uuid, qty_received integer)) then
      raise exception 'receive_spare_return: a line is listed twice';
    end if;
    if exists (select 1 from jsonb_to_recordset(p_lines) as l(item_id uuid, qty_received integer)
               join public.spare_return_items i on i.id = l.item_id
               where l.qty_received is null or l.qty_received < 0 or l.qty_received > i.qty_returned) then
      raise exception 'receive_spare_return: received quantity must be between 0 and what was asked';
    end if;
  end if;

  update public.spare_return_items i
  set qty_received = coalesce(
    (select l.qty_received from jsonb_to_recordset(coalesce(p_lines, '[]'::jsonb)) as l(item_id uuid, qty_received integer) where l.item_id = i.id),
    i.qty_returned)
  where i.return_id = v_r.id;
  if not exists (select 1 from public.spare_return_items where return_id = v_r.id and qty_received > 0) then
    raise exception 'receive_spare_return: nothing received; reject the request instead';
  end if;

  perform public._spare_return_apply(v_r.id);

  -- date = the day stock moved (IST), so the daily stock log shows the return on the day it was received;
  -- the request day stays in created_at.
  update public.spare_returns
  set status = 'received', received_by = auth.uid(), received_at = now(), staff_sign_url = p_staff_sign_url, updated_at = now(),
      date = (now() at time zone 'Asia/Kolkata')::date
  where id = v_r.id;

  return public._spare_return_result(v_r.id, false);
end;
$$;
revoke all on function public.receive_spare_return(uuid, text, jsonb) from public, anon;
grant execute on function public.receive_spare_return(uuid, text, jsonb) to authenticated;

-- ── 5. reject_spare_return: nothing moves ─────────────────────────────────────────────────────────────────────────────
create function public.reject_spare_return(p_return_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_r public.spare_returns;
begin
  if not public.is_ops_staff() then
    raise exception 'reject_spare_return: caller is not ops staff';
  end if;
  if nullif(btrim(coalesce(p_reason, '')), '') is null then
    raise exception 'reject_spare_return: a reason is required';
  end if;
  if length(p_reason) > 500 then
    raise exception 'reject_spare_return: reason is too long';
  end if;
  select * into v_r from public.spare_returns
  where id = p_return_id and org_id = public.current_org_id()
  for update;
  if not found then
    raise exception 'reject_spare_return: return % not found', p_return_id;
  end if;
  if v_r.status = 'rejected' then
    return;
  end if;
  if v_r.status <> 'requested' then
    raise exception 'reject_spare_return: this return is already received';
  end if;
  update public.spare_returns
  set status = 'rejected', rejected_reason = btrim(p_reason), rejected_by = auth.uid(), rejected_at = now(), updated_at = now()
  where id = v_r.id;
end;
$$;
revoke all on function public.reject_spare_return(uuid, text) from public, anon;
grant execute on function public.reject_spare_return(uuid, text) to authenticated;

-- ── 6. create_spare_return: staff direct entry ───────────────────────────────────────────────────────────────────────
-- Live (SECURITY INVOKER, spares only, no reason, skipped bad lines, no technician org check) except: definer, any item
-- type + reason (old {spare_id, qty_returned} lines still accepted, reason unused), bad lines refused, technician must
-- be in the org, qty <= balance minus his open requests, recorded as received by the caller, damaged written off.
create or replace function public.create_spare_return(p_org_id uuid, p_technician_id uuid, p_date date, p_items jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_return_id uuid;
  v_lines jsonb;
begin
  if p_org_id is distinct from public.current_org_id() then
    raise exception 'create_spare_return: org mismatch';
  end if;
  if not public.is_ops_staff() then
    raise exception 'create_spare_return: caller is not ops staff';
  end if;
  if p_date is null then
    raise exception 'create_spare_return: date is required';
  end if;
  -- Active or not: a deactivated technician's stock must still come back.
  if not exists (select 1 from public.technicians where id = p_technician_id and org_id = p_org_id) then
    raise exception 'create_spare_return: technician not found';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('spare_return:' || p_technician_id::text, 0));
  v_lines := public._spare_return_lines('create_spare_return', p_org_id, p_technician_id, p_items, false);

  insert into public.spare_returns (org_id, technician_id, date, status, requested_by_technician, received_by, received_at)
  values (p_org_id, p_technician_id, p_date, 'received', false, auth.uid(), now())
  returning id into v_return_id;

  insert into public.spare_return_items (org_id, return_id, item_type, item_id, qty_returned, qty_received, reason, note, photo_url)
  select p_org_id, v_return_id, l.item_type, l.item_id, l.qty, l.qty, l.reason, l.note, l.photo_url
  from jsonb_to_recordset(v_lines) as l(item_type public.item_type, item_id uuid, qty integer, reason text, note text, photo_url text);

  perform public._spare_return_apply(v_return_id);
  return v_return_id;
end;
$$;
revoke all on function public.create_spare_return(uuid, uuid, date, jsonb) from public, anon;
grant execute on function public.create_spare_return(uuid, uuid, date, jsonb) to authenticated;

-- ── 7. create_spare_handover: any item type (D4) ─────────────────────────────────────────────────────────────────────
-- Step A body; only the spares-only gate is removed.
create or replace function public.create_spare_handover(
  p_org_id uuid,
  p_technician_id uuid,
  p_date date,
  p_items jsonb, -- [{item_type: product|spare|gift, item_id, qty}]
  p_admin_sign_url text
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_handover_id uuid;
  v_bad record;
begin
  if p_org_id is distinct from public.current_org_id() then
    raise exception 'create_spare_handover: org mismatch';
  end if;
  if not public.is_ops_staff() then
    raise exception 'create_spare_handover: caller is not ops staff';
  end if;
  if nullif(btrim(coalesce(p_admin_sign_url, '')), '') is null then
    raise exception 'create_spare_handover: your signature is required';
  end if;
  if p_date is null then
    raise exception 'create_spare_handover: date is required';
  end if;
  if not exists (select 1 from public.technicians where id = p_technician_id and org_id = p_org_id and is_active) then
    raise exception 'create_spare_handover: technician not found or inactive';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'create_spare_handover: add at least one item';
  end if;

  select x.item_type, x.item_id, x.qty into v_bad
  from jsonb_to_recordset(p_items) as x(item_type text, item_id uuid, qty integer)
  where x.qty is null or x.qty <= 0
     or (case when x.item_type in ('product', 'spare', 'gift')
              then public._stock_item_name(p_org_id, x.item_type::public.item_type, x.item_id, true) end) is null
  limit 1;
  if found then
    raise exception 'create_spare_handover: item % % is not an active product, spare or gift, or its quantity is not above 0 (qty %)',
      coalesce(v_bad.item_type, '?'), coalesce(v_bad.item_id::text, '?'), coalesce(v_bad.qty::text, 'missing');
  end if;

  insert into public.spare_handovers (org_id, technician_id, date, status, given_by, admin_sign_url)
  values (p_org_id, p_technician_id, p_date, 'pending', auth.uid(), p_admin_sign_url)
  returning id into v_handover_id;

  -- The same item listed twice becomes one line.
  insert into public.spare_handover_items (org_id, handover_id, item_type, item_id, qty_given)
  select p_org_id, v_handover_id, x.item_type::public.item_type, x.item_id, sum(x.qty)
  from jsonb_to_recordset(p_items) as x(item_type text, item_id uuid, qty integer)
  group by x.item_type, x.item_id;

  return v_handover_id;
end;
$$;
revoke all on function public.create_spare_handover(uuid, uuid, date, jsonb, text) from public, anon;
grant execute on function public.create_spare_handover(uuid, uuid, date, jsonb, text) to authenticated;

-- ── 8. Ledger: returned = unused + damaged (old 'return' rows still counted) ────────────────────────────────────────
create or replace view public.technician_spare_ledger
with (security_invoker = on) as
select
  m.org_id,
  m.technician_id,
  t.profile_id,
  p.full_name as technician_name,
  m.item_id as spare_id,
  s.name as spare_name,
  s.sku as spare_sku,
  coalesce(sum(case when m.reason = 'spare_handover' then -m.change_qty else 0 end), 0)::integer as qty_handed_over,
  coalesce(sum(case when m.reason in ('service_use_van', 'service_use_shortfall') then -m.change_qty else 0 end), 0)::integer as qty_used,
  coalesce(sum(case when m.reason in ('return', 'return_unused') then m.change_qty
                    when m.reason = 'return_damaged' then -m.change_qty else 0 end), 0)::integer as qty_returned,
  coalesce(tsl.stock_qty, 0) as balance
from public.inventory_movements m
join public.technicians t on t.id = m.technician_id
join public.profiles p on p.id = t.profile_id
join public.spares s on s.id = m.item_id
left join public.technician_stock_levels tsl
  on tsl.org_id = m.org_id and tsl.technician_id = m.technician_id
 and tsl.item_type = 'spare' and tsl.item_id = m.item_id
where m.item_type = 'spare' and m.technician_id is not null
group by m.org_id, m.technician_id, t.profile_id, p.full_name, m.item_id, s.name, s.sku, tsl.stock_qty;

revoke all on public.technician_spare_ledger from public, anon;
grant select on public.technician_spare_ledger to authenticated, service_role;

-- ── 9. Ops read, not write, return tables ───────────────────────────────────────────────────────────────────────────
drop policy spare_returns_write_ops on public.spare_returns;
drop policy spare_return_items_write_ops on public.spare_return_items;

-- ── 10. Delete guards know about technician stock (D4) ─────────────────────────────────────────────────────────────
-- A gift (or product) a technician holds, or one on a hand-over / return, must not be hard-deleted: its stock row
-- would be orphaned and could never be returned (_stock_item_name finds no name). 20260923100100 bodies + these lines.
create or replace function public.gift_has_references(p_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select
    exists (select 1 from public.invoices where gift_id = p_id)
    or exists (select 1 from public.gift_logs where gift_id = p_id)
    or exists (select 1 from public.technician_stock_levels where item_type = 'gift' and item_id = p_id)
    or exists (select 1 from public.spare_handover_items where item_type = 'gift' and item_id = p_id)
    or exists (select 1 from public.spare_return_items where item_type = 'gift' and item_id = p_id)
    or exists (select 1 from public.inventory_movements where item_type = 'gift' and item_id = p_id);
$$;

create or replace function public.product_has_references(p_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select
    exists (select 1 from public.inventory where item_type = 'product' and item_id = p_id)
    or exists (select 1 from public.inventory_movements where item_type = 'product' and item_id = p_id)
    or exists (select 1 from public.quotation_items where item_type = 'product' and item_id = p_id)
    or exists (select 1 from public.invoice_items where item_type = 'product' and item_id = p_id)
    or exists (select 1 from public.technician_stock_levels where item_type = 'product' and item_id = p_id)
    or exists (select 1 from public.spare_handover_items where item_type = 'product' and item_id = p_id)
    or exists (select 1 from public.spare_return_items where item_type = 'product' and item_id = p_id)
    or exists (select 1 from public.service_tickets where product_id = p_id)
    or exists (select 1 from public.amc_contracts where product_id = p_id)
    or exists (select 1 from public.warranties where product_id = p_id)
    or exists (select 1 from public.complaint_types where product_id = p_id)
    or exists (select 1 from public.product_spares where product_id = p_id)
    or exists (select 1 from public.sop_step_templates where product_id = p_id)
    or exists (select 1 from public.product_images where product_id = p_id)
    or exists (select 1 from public.product_documents where product_id = p_id)
    or exists (select 1 from public.product_videos where product_id = p_id)
    or exists (select 1 from public.product_related where product_id = p_id or related_product_id = p_id)
    or exists (select 1 from public.product_cta_overrides where product_id = p_id)
    or exists (select 1 from public.leads where product_id = p_id)
    or exists (select 1 from public.lead_items where product_id = p_id)
    or exists (select 1 from public.gift_exclusion_products where product_id = p_id)
    or exists (select 1 from public.product_tds_recommendations where product_id = p_id)
    or exists (select 1 from public.rental_contracts where product_id = p_id);
$$;
-- create or replace keeps the existing grants (authenticated only, 20260923100100 + 20261024100000); restated anyway.
revoke all on function public.gift_has_references(uuid) from public, anon;
revoke all on function public.product_has_references(uuid) from public, anon;
grant execute on function public.gift_has_references(uuid) to authenticated;
grant execute on function public.product_has_references(uuid) to authenticated;

notify pgrst, 'reload schema';
