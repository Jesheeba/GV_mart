-- 20270310100000 tech-stock-handover-accept (build-docs/features/technician-stock.md, step 1.1; owner decisions D1-D6 in PLAN.md)
-- Fixes the four hand-over bugs and moves stock only when the technician accepts:
--   bug 1/2: the office signs at create (stored); the technician can never supply or replace the admin signature.
--   bug 3:  (app side) every pending hand-over is listed; nothing here limits a technician to one per day.
--   bug 4:  create_spare_handover moves no stock; accept_spare_handover moves the received quantity
--           warehouse -> technician_stock_levels, with inventory_movements rows.
-- Lines carry item_type + item_id (any inventory item, D4), but create_spare_handover accepts SPARES ONLY for now:
-- nothing yet takes a product or gift back out of technician stock (sales and gift redemption draw from the
-- warehouse, returns are spare-only), so handing one over would leave a phantom balance. Lift the gate in the step
-- that makes those paths draw from technician stock (MEMORY.md 2026-12-21). Warehouse short (D2): the warehouse
-- row goes to 0 only, the technician is still credited, master + operation_admin are told to recount.
-- Stock now changes only through these RPCs: the ops FOR ALL write policies on spare_handovers /
-- spare_handover_items are dropped (select policies stay), and admin_sign_spare_handover becomes SECURITY DEFINER,
-- pending + unsigned only, and never changes status.
--
-- Pinned live definitions (copied from _local_only/rehearsal-files/tech-stock/live_*.sql):
--   create_spare_handover(uuid, uuid, date, jsonb)                 md5 5cffd70abece1294533a16905f89d61b  -> dropped, new 5-arg version
--   confirm_spare_handover(uuid, text, text)                       md5 b52249474be2ac9b50a976b240ba4718  -> re-issued (old outbox replays)
--   report_spare_handover_discrepancy(uuid, uuid, integer, text)   md5 82c52cf17553542b6623143eaeb19d25  -> re-issued (pending only)
--   admin_sign_spare_handover(uuid, text)                          md5 14add16db9e6237a08183078fae4ef29  -> re-issued (definer, pending + unsigned only)
-- Not touched (read only for context):
--   create_spare_return 9de755e86f2c28af0f43d77b38d4455d (its spare_id-only insert is filled in by the new line trigger),
--   create_service_invoice d6917f7b4a83336ffa7b162255e9c6a3 (reads technician_stock_levels, columns unchanged).
-- Live usage at build time: 0 hand-over rows, 0 returns.

do $g$
declare
  v_pin record;
begin
  for v_pin in
    select * from (values
      ('create_spare_handover', 'public.create_spare_handover(uuid, uuid, date, jsonb)', '5cffd70abece1294533a16905f89d61b'),
      ('confirm_spare_handover', 'public.confirm_spare_handover(uuid, text, text)', 'b52249474be2ac9b50a976b240ba4718'),
      ('report_spare_handover_discrepancy', 'public.report_spare_handover_discrepancy(uuid, uuid, integer, text)', '82c52cf17553542b6623143eaeb19d25'),
      ('admin_sign_spare_handover', 'public.admin_sign_spare_handover(uuid, text)', '14add16db9e6237a08183078fae4ef29')
    ) as x(name, sig, md5)
  loop
    if (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = v_pin.name) <> 1 then
      raise exception 'ABORT: % overload count changed', v_pin.name;
    end if;
    if md5(pg_get_functiondef(v_pin.sig::regprocedure)) <> v_pin.md5 then
      raise exception 'ABORT: % changed since the pin', v_pin.name;
    end if;
  end loop;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proname in ('accept_spare_handover', 'cancel_spare_handover', '_stock_item_name', '_spare_handover_result', '_stock_line_item_sync')) then
    raise exception 'ABORT: a function this migration creates already exists';
  end if;
  -- A pending hand-over made by the old create already moved its stock; accepting it again would move it twice.
  if exists (select 1 from public.spare_handovers h
             where h.status = 'pending'
               and exists (select 1 from public.inventory_movements m where m.ref_id = h.id and m.reason = 'spare_handover')) then
    raise exception 'ABORT: pending hand-overs whose stock already moved exist; confirm or clear them first';
  end if;
end $g$;

-- ── 1. Lines carry any item type ─────────────────────────────────────────────────────────────────────────────────────
-- item_type + item_id are the truth; spare_id stays (nullable) for old readers and delete_spare's reference check,
-- and is kept equal to item_id on spare lines by the trigger below, whichever column a writer fills.
alter table public.spare_handover_items
  add column item_type public.item_type not null default 'spare',
  add column item_id uuid;
update public.spare_handover_items set item_id = spare_id where item_id is null;
alter table public.spare_handover_items
  alter column item_id set not null,
  alter column spare_id drop not null,
  add constraint spare_handover_items_spare_id_matches check (spare_id is null or (item_type = 'spare' and spare_id = item_id));

alter table public.spare_return_items
  add column item_type public.item_type not null default 'spare',
  add column item_id uuid;
update public.spare_return_items set item_id = spare_id where item_id is null;
alter table public.spare_return_items
  alter column item_id set not null,
  alter column spare_id drop not null,
  add constraint spare_return_items_spare_id_matches check (spare_id is null or (item_type = 'spare' and spare_id = item_id));

create function public._stock_line_item_sync()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.item_id := coalesce(new.item_id, new.spare_id);
  new.spare_id := case when new.item_type = 'spare' then new.item_id end;
  return new;
end;
$$;
revoke all on function public._stock_line_item_sync() from public, anon, authenticated;

create trigger spare_handover_items_item_sync before insert or update on public.spare_handover_items
  for each row execute function public._stock_line_item_sync();
create trigger spare_return_items_item_sync before insert or update on public.spare_return_items
  for each row execute function public._stock_line_item_sync();

-- ── 2. Hand-over status: pending -> confirmed | cancelled ─────────────────────────────────────────────────────────────
alter table public.spare_handovers
  add column accepted_at timestamptz,
  add column cancelled_at timestamptz,
  add column cancelled_by uuid references public.profiles (id) on delete set null;

do $c$
declare v_name text;
begin
  for v_name in
    select conname from pg_constraint
    where conrelid = 'public.spare_handovers'::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%status%'
  loop
    execute format('alter table public.spare_handovers drop constraint %I', v_name);
  end loop;
end $c$;
alter table public.spare_handovers
  add constraint spare_handovers_status_check check (status in ('pending', 'confirmed', 'cancelled'));

-- ── 3. Helpers (internal) ────────────────────────────────────────────────────────────────────────────────────────────
-- Name of a product / spare / gift in this org; null when it doesn't exist (or is inactive and p_active_only).
create function public._stock_item_name(p_org_id uuid, p_item_type public.item_type, p_item_id uuid, p_active_only boolean)
returns text
language sql
stable
set search_path = public
as $$
  select case p_item_type
    when 'product' then (select name from public.products where id = p_item_id and org_id = p_org_id and (is_active or not p_active_only))
    when 'spare' then (select name from public.spares where id = p_item_id and org_id = p_org_id and (is_active or not p_active_only))
    when 'gift' then (select name from public.gifts where id = p_item_id and org_id = p_org_id and (is_active or not p_active_only))
  end;
$$;
revoke all on function public._stock_item_name(uuid, public.item_type, uuid, boolean) from public, anon, authenticated;

create function public._spare_handover_result(p_handover_id uuid, p_already_accepted boolean)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'handover_id', h.id,
    'status', h.status,
    'already_accepted', p_already_accepted,
    'lines', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'item_type', i.item_type, 'item_id', i.item_id,
                                                           'qty_given', i.qty_given, 'received_qty', i.received_qty) order by i.created_at, i.id)
                       from public.spare_handover_items i where i.handover_id = h.id), '[]'::jsonb))
  from public.spare_handovers h where h.id = p_handover_id;
$$;
revoke all on function public._spare_handover_result(uuid, boolean) from public, anon, authenticated;

-- ── 4. create_spare_handover: office signs, nothing moves ───────────────────────────────────────────────────────────
drop function public.create_spare_handover(uuid, uuid, date, jsonb);

create function public.create_spare_handover(
  p_org_id uuid,
  p_technician_id uuid,
  p_date date,
  p_items jsonb, -- [{item_type: 'spare' (product|gift refused for now), item_id, qty}]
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

  -- Spares only until product/gift stock can leave a technician again (see header).
  if exists (select 1 from jsonb_to_recordset(p_items) as x(item_type text) where x.item_type in ('product', 'gift')) then
    raise exception 'create_spare_handover: only spares can be handed over for now';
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

-- ── 5. accept_spare_handover: the technician signs, stock moves ─────────────────────────────────────────────────────
create function public.accept_spare_handover(
  p_handover_id uuid,
  p_tech_sign_url text,
  p_lines jsonb -- [{item_id: spare_handover_items.id, received_qty}]; a missing line = received what was given
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tech_id uuid := public.current_technician_id();
  v_h public.spare_handovers;
  v_item record;
  v_recv integer;
  v_have integer;
  v_take integer;
  v_name text;
  v_tech_name text;
  v_diff text[] := '{}';
begin
  if v_tech_id is null then
    raise exception 'accept_spare_handover: caller is not a technician';
  end if;

  select * into v_h from public.spare_handovers
  where id = p_handover_id and technician_id = v_tech_id
  for update;
  if not found then
    raise exception 'accept_spare_handover: hand-over % not found for this technician', p_handover_id;
  end if;

  -- Offline replay of an accept that already landed: same answer, nothing moves again.
  if v_h.status = 'confirmed' then
    return public._spare_handover_result(v_h.id, true);
  end if;
  if v_h.status = 'cancelled' then
    raise exception 'accept_spare_handover: this hand-over was cancelled by the office';
  end if;
  if nullif(v_h.admin_sign_url, '') is null then
    raise exception 'accept_spare_handover: the office has not signed this hand-over yet';
  end if;
  if nullif(btrim(coalesce(p_tech_sign_url, '')), '') is null then
    raise exception 'accept_spare_handover: your signature is required';
  end if;

  if p_lines is not null then
    if jsonb_typeof(p_lines) <> 'array' then
      raise exception 'accept_spare_handover: lines must be a list';
    end if;
    if exists (select 1 from jsonb_to_recordset(p_lines) as l(item_id uuid, received_qty integer)
               left join public.spare_handover_items i on i.id = l.item_id and i.handover_id = v_h.id
               where i.id is null) then
      raise exception 'accept_spare_handover: a line does not belong to this hand-over';
    end if;
    if (select count(*) <> count(distinct l.item_id) from jsonb_to_recordset(p_lines) as l(item_id uuid, received_qty integer)) then
      raise exception 'accept_spare_handover: a line is listed twice';
    end if;
    if exists (select 1 from jsonb_to_recordset(p_lines) as l(item_id uuid, received_qty integer)
               where l.received_qty is null or l.received_qty < 0) then
      raise exception 'accept_spare_handover: received quantity must be 0 or more';
    end if;
    if exists (select 1 from jsonb_to_recordset(p_lines) as l(item_id uuid, received_qty integer)
               join public.spare_handover_items i on i.id = l.item_id
               where l.received_qty > i.qty_given) then
      raise exception 'accept_spare_handover: received quantity cannot be more than what was handed over';
    end if;
  end if;

  select p.full_name into v_tech_name
  from public.technicians t join public.profiles p on p.id = t.profile_id
  where t.id = v_tech_id;

  for v_item in
    select i.*, l.received_qty as line_qty
    from public.spare_handover_items i
    left join jsonb_to_recordset(coalesce(p_lines, '[]'::jsonb)) as l(item_id uuid, received_qty integer) on l.item_id = i.id
    where i.handover_id = v_h.id
    order by i.item_type, i.item_id
  loop
    -- No line sent (old confirm path): what an old queued discrepancy report said, else what was given.
    v_recv := coalesce(v_item.line_qty, least(v_item.received_qty, v_item.qty_given), v_item.qty_given);
    v_name := coalesce(public._stock_item_name(v_h.org_id, v_item.item_type, v_item.item_id, false), 'an item');

    if v_recv > 0 then
      select stock_qty into v_have from public.inventory
      where org_id = v_h.org_id and item_type = v_item.item_type and item_id = v_item.item_id and location = 'warehouse'
      for update;
      v_take := least(coalesce(v_have, 0), v_recv);
      if v_take > 0 then
        update public.inventory set stock_qty = stock_qty - v_take, updated_at = now()
        where org_id = v_h.org_id and item_type = v_item.item_type and item_id = v_item.item_id and location = 'warehouse';
      end if;

      insert into public.technician_stock_levels (org_id, technician_id, item_type, item_id, stock_qty)
      values (v_h.org_id, v_tech_id, v_item.item_type, v_item.item_id, v_recv)
      on conflict (org_id, technician_id, item_type, item_id)
      do update set stock_qty = technician_stock_levels.stock_qty + excluded.stock_qty, updated_at = now();

      insert into public.inventory_movements (org_id, item_type, item_id, change_qty, reason, ref_id, technician_id)
      values (v_h.org_id, v_item.item_type, v_item.item_id, -v_recv, 'spare_handover', v_h.id, v_tech_id);

      -- D2: the warehouse record showed less than the technician received. It stops at 0; this row keeps the
      -- movement log equal to what the warehouse actually lost, and the office is asked to recount.
      if v_recv > v_take then
        insert into public.inventory_movements (org_id, item_type, item_id, change_qty, reason, ref_id, technician_id)
        values (v_h.org_id, v_item.item_type, v_item.item_id, v_recv - v_take, 'handover_warehouse_short', v_h.id, v_tech_id);

        insert into public.notifications (org_id, role, type, title, body, ref_id)
        select v_h.org_id, r.role, 'warehouse_short_at_handover', 'Warehouse count short',
          format('Warehouse count short by %s for %s — please recount. %s received %s on the %s hand-over; the warehouse showed %s.',
            v_recv - v_take, v_name, coalesce(v_tech_name, 'A technician'), v_recv, to_char(v_h.date, 'DD Mon YYYY'), coalesce(v_have, 0)),
          v_h.id
        from unnest(array['operation_admin', 'master']::public.user_role[]) as r(role);
      end if;
    end if;

    update public.spare_handover_items set received_qty = v_recv, updated_at = now() where id = v_item.id;
    if v_recv < v_item.qty_given then
      v_diff := v_diff || format('%s: received %s of %s', v_name, v_recv, v_item.qty_given);
    end if;
  end loop;

  update public.spare_handovers
  set status = 'confirmed', tech_sign_url = p_tech_sign_url, accepted_at = now(), updated_at = now()
  where id = v_h.id;

  if cardinality(v_diff) > 0 then
    insert into public.notifications (org_id, role, type, title, body, ref_id)
    select v_h.org_id, r.role, 'handover_qty_difference', 'Hand-over received short',
      format('%s accepted the %s hand-over with less than given — %s.',
        coalesce(v_tech_name, 'A technician'), to_char(v_h.date, 'DD Mon YYYY'), array_to_string(v_diff, '; ')),
      v_h.id
    from unnest(array['operation_admin', 'master']::public.user_role[]) as r(role);
  end if;

  return public._spare_handover_result(v_h.id, false);
end;
$$;

revoke all on function public.accept_spare_handover(uuid, text, jsonb) from public, anon;
grant execute on function public.accept_spare_handover(uuid, text, jsonb) to authenticated;

-- ── 6. confirm_spare_handover: kept for jobs queued by old app versions ─────────────────────────────────────────────
-- Same signature. p_admin_sign_url is ignored: only the signature stored by the office counts (bug 2).
create or replace function public.confirm_spare_handover(p_handover_id uuid, p_tech_sign_url text, p_admin_sign_url text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.accept_spare_handover(p_handover_id, p_tech_sign_url, null);
end;
$$;

revoke all on function public.confirm_spare_handover(uuid, text, text) from public, anon;
grant execute on function public.confirm_spare_handover(uuid, text, text) to authenticated;

-- ── 7. cancel_spare_handover: office withdraws a pending hand-over ─────────────────────────────────────────────────
create function public.cancel_spare_handover(p_handover_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_h public.spare_handovers;
begin
  if not public.is_ops_staff() then
    raise exception 'cancel_spare_handover: caller is not ops staff';
  end if;
  select * into v_h from public.spare_handovers
  where id = p_handover_id and org_id = public.current_org_id()
  for update;
  if not found then
    raise exception 'cancel_spare_handover: hand-over % not found', p_handover_id;
  end if;
  if v_h.status = 'cancelled' then
    return;
  end if;
  if v_h.status <> 'pending' then
    raise exception 'cancel_spare_handover: the technician already accepted this hand-over; take the stock back with a return';
  end if;
  update public.spare_handovers
  set status = 'cancelled', cancelled_at = now(), cancelled_by = auth.uid(), updated_at = now()
  where id = v_h.id;
end;
$$;

revoke all on function public.cancel_spare_handover(uuid) from public, anon;
grant execute on function public.cancel_spare_handover(uuid) to authenticated;

-- ── 8. report_spare_handover_discrepancy: old queued reports, pending hand-overs only ───────────────────────────────
-- Live body except: hand-over row locked + pending-only check, any item type's name, notification to operation_admin AND master.
create or replace function public.report_spare_handover_discrepancy(p_org_id uuid, p_item_id uuid, p_received_qty integer, p_note text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tech_id uuid;
  v_item public.spare_handover_items;
  v_handover public.spare_handovers;
  v_tech_name text;
  v_spare_name text;
begin
  v_tech_id := public.current_technician_id();
  if v_tech_id is null then
    raise exception 'report_spare_handover_discrepancy: caller is not a technician';
  end if;
  if p_org_id is distinct from public.current_org_id() then
    raise exception 'report_spare_handover_discrepancy: org mismatch';
  end if;
  if p_received_qty is null or p_received_qty < 0 then
    raise exception 'report_spare_handover_discrepancy: received quantity must be zero or more';
  end if;

  select * into v_item from public.spare_handover_items where id = p_item_id and org_id = p_org_id;
  if v_item is null then
    raise exception 'report_spare_handover_discrepancy: item % not found', p_item_id;
  end if;

  -- Locked: waits for an accept / cancel in flight, then sees its final status.
  select * into v_handover from public.spare_handovers where id = v_item.handover_id and org_id = p_org_id for update;
  if v_handover is null or v_handover.technician_id is distinct from v_tech_id then
    raise exception 'report_spare_handover_discrepancy: item % does not belong to the calling technician', p_item_id;
  end if;
  if v_handover.status <> 'pending' then
    raise exception 'report_spare_handover_discrepancy: this hand-over is already %, nothing to flag', v_handover.status;
  end if;
  if p_received_qty = v_item.qty_given then
    raise exception 'report_spare_handover_discrepancy: received quantity matches the handed-over quantity, nothing to flag';
  end if;

  update public.spare_handover_items
    set received_qty = p_received_qty, dispute_note = nullif(btrim(coalesce(p_note, '')), '')
    where id = p_item_id;

  select p.full_name into v_tech_name
    from public.technicians t join public.profiles p on p.id = t.profile_id
    where t.id = v_tech_id;
  v_spare_name := public._stock_item_name(p_org_id, v_item.item_type, v_item.item_id, false);

  insert into public.notifications (org_id, role, type, title, body, ref_id)
  select
    p_org_id, r.role, 'spare_handover_disputed', 'Spare hand-over quantity disputed',
    format('%s reports receiving %s of %s on the %s hand-over (handed over: %s).',
      coalesce(v_tech_name, 'A technician'), p_received_qty, coalesce(v_spare_name, 'an item'),
      to_char(v_handover.date, 'DD Mon YYYY'), v_item.qty_given),
    v_handover.id
  from unnest(array['operation_admin', 'master']::public.user_role[]) as r(role);
end;
$$;

revoke all on function public.report_spare_handover_discrepancy(uuid, uuid, integer, text) from public, anon;
grant execute on function public.report_spare_handover_discrepancy(uuid, uuid, integer, text) to authenticated;

-- ── 9. admin_sign_spare_handover: signs an old unsigned pending hand-over, nothing else ─────────────────────────────
-- Live body (SECURITY INVOKER, relied on spare_handovers_write_ops) except: definer, row locked, pending + unsigned
-- only, status never changed (only accept_spare_handover confirms, and only it moves stock).
create or replace function public.admin_sign_spare_handover(p_handover_id uuid, p_admin_sign_url text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.spare_handovers;
begin
  if not public.is_ops_staff() then
    raise exception 'admin_sign_spare_handover: caller is not ops staff';
  end if;
  if nullif(btrim(coalesce(p_admin_sign_url, '')), '') is null then
    raise exception 'admin_sign_spare_handover: signature is required';
  end if;

  select * into v_row from public.spare_handovers
  where id = p_handover_id and org_id = public.current_org_id()
  for update;
  if not found then
    raise exception 'admin_sign_spare_handover: handover % not found', p_handover_id;
  end if;
  if v_row.status <> 'pending' then
    raise exception 'admin_sign_spare_handover: this hand-over is already %', v_row.status;
  end if;
  if nullif(v_row.admin_sign_url, '') is not null then
    raise exception 'admin_sign_spare_handover: this hand-over is already signed by the office';
  end if;

  update public.spare_handovers set admin_sign_url = p_admin_sign_url, updated_at = now() where id = v_row.id;
end;
$$;

revoke all on function public.admin_sign_spare_handover(uuid, text) from public, anon;
grant execute on function public.admin_sign_spare_handover(uuid, text) to authenticated;

-- ── 10. Ops can read, not write, hand-over tables ───────────────────────────────────────────────────────────────────
-- With stock moving on accept, a direct write could re-open a confirmed hand-over (stock moves twice) or insert lines
-- that skip create's checks. Every writer is now a SECURITY DEFINER RPC above; the app only reads these tables.
-- spare_handovers_select_staff / spare_handover_items_select_staff (and the technician select policies) stay.
drop policy spare_handovers_write_ops on public.spare_handovers;
drop policy spare_handover_items_write_ops on public.spare_handover_items;

notify pgrst, 'reload schema';
