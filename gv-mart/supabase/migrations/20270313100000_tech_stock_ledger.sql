-- 20270313100000 tech-stock-ledger (build-docs/features/technician-stock.md, step 1.4 / step D; owner decisions in PLAN.md)
-- 1. Hand-over disputes can be closed: spare_handover_items.resolved_at / resolved_by / resolved_note, written only by
--    resolve_handover_dispute(item_id, note) - ops staff (master / operation_admin), own org, a line of an ACCEPTED
--    hand-over received short (received_qty < qty_given), not closed yet, note required. Moves no stock: the part
--    not received never left the warehouse (step A moves only what the technician accepted). A line whose hand-over
--    moved more than was received (pre-step-A create moved the full qty_given) is refused: take it back with a return.
-- 2. technician_spare_ledger covers every item type (product / spare / gift) and gains item_type + qty_damaged.
--    Existing columns keep their names and meaning (spare_id / spare_name / spare_sku = the item's id / name / sku,
--    any type; qty_returned = unused + damaged, so handed - used - returned = balance still holds); qty_damaged is
--    the part of qty_returned written off (D3). Old readers and old SQL tests keep working.
-- 3. my_stock_ledger(from, to): the technician's own stock movements (he cannot read inventory_movements). Only
--    movements that changed HIS stock: handed over (+), used on a job from his stock (-), returned unused (-),
--    damaged written off (-). Warehouse corrections (handover_warehouse_short) and parts taken from the warehouse
--    (service_use_shortfall) are not his stock and are left out. Dates are IST days; default last 30 days; at most 366 days (both ends included).
-- 4. technician_stock_levels_write_ops (ops FOR ALL) dropped: every writer is SECURITY DEFINER now (create /
--    accept / confirm hand-over 20270310100000, create_service_invoice, create_spare_return + receive 20270312100000),
--    so a balance changes only through the RPCs. Select policies stay.
-- 5. refresh_operational_alerts: the 24h 'handover_pending' alert now says the hand-over is waiting for the
--    technician to accept (the office signs at create since step A; nothing moves until he accepts), names the
--    technician, and goes to operation_admin AND master (deduped per role). An old unsigned pending hand-over says it
--    is waiting for the office signature instead. Rest of the body is the live text.
--
-- Base definitions (guards below abort when they differ):
--   refresh_operational_alerts(uuid): LIVE md5 679582253cac2c71c2980b7c12a2a721 (pg_get_functiondef), copied from
--     _local_only/rehearsal-files/tech-stock/live_refresh_operational_alerts.sql; steps A/B/C do not touch it.
--   technician_spare_ledger: step C (20270312100000) view (counts return_damaged).
-- Builds on 20270310100000 (_stock_item_name, item_type/item_id lines), 20270311100000, 20270312100000.
-- Deploy order: this migration BEFORE the app. Rollback: app first, then the rollback file.

do $g$
begin
  if (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'refresh_operational_alerts') <> 1 then
    raise exception 'ABORT: refresh_operational_alerts overload count changed';
  end if;
  if md5(pg_get_functiondef('public.refresh_operational_alerts(uuid)'::regprocedure)) <> '679582253cac2c71c2980b7c12a2a721' then
    raise exception 'ABORT: refresh_operational_alerts changed since the pin';
  end if;
  if to_regprocedure('public.request_spare_return(uuid,jsonb,text)') is null then
    raise exception 'ABORT: step C (20270312100000) must be applied first';
  end if;
  if position('return_damaged' in pg_get_viewdef('public.technician_spare_ledger'::regclass)) = 0 then
    raise exception 'ABORT: technician_spare_ledger is not the step C view';
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proname in ('resolve_handover_dispute', 'my_stock_ledger')) then
    raise exception 'ABORT: a function this migration creates already exists';
  end if;
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'spare_handover_items' and column_name = 'resolved_at') then
    raise exception 'ABORT: spare_handover_items.resolved_at already exists';
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'technician_stock_levels'
                 and policyname = 'technician_stock_levels_write_ops') then
    raise exception 'ABORT: technician_stock_levels_write_ops not found (already dropped?)';
  end if;
end $g$;

-- ── 1. Dispute close ─────────────────────────────────────────────────────────────────────────────────────────────────
-- resolved_by has no FK: a second FK to profiles would make PostgREST embeds ambiguous (given_by already points there).
alter table public.spare_handover_items
  add column resolved_at timestamptz,
  add column resolved_by uuid,
  add column resolved_note text,
  add constraint spare_handover_items_resolved_all_or_none check (
    (resolved_at is null) = (resolved_by is null) and (resolved_at is null) = (resolved_note is null));

create function public.resolve_handover_dispute(p_item_id uuid, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_note text := btrim(coalesce(p_note, ''));
  v_item public.spare_handover_items;
  v_status text;
  v_moved integer;
  v_received integer;
begin
  if not public.is_ops_staff() then
    raise exception 'resolve_handover_dispute: only master or operation_admin can close a difference';
  end if;
  if v_note = '' then
    raise exception 'resolve_handover_dispute: a note is required';
  end if;
  if length(v_note) > 500 then
    raise exception 'resolve_handover_dispute: note is too long (500 characters at most)';
  end if;

  select i.* into v_item
  from public.spare_handover_items i
  where i.id = p_item_id and i.org_id = public.current_org_id()
  for update;
  if not found then
    raise exception 'resolve_handover_dispute: hand-over line % not found', p_item_id;
  end if;
  select h.status into v_status from public.spare_handovers h where h.id = v_item.handover_id;

  if v_item.resolved_at is not null then
    raise exception 'resolve_handover_dispute: this difference is already closed';
  end if;
  if v_status <> 'confirmed' or v_item.received_qty is null or v_item.received_qty >= v_item.qty_given then
    raise exception 'resolve_handover_dispute: this line has no difference to close';
  end if;
  -- Closing is only safe when the technician was credited with what he received. A hand-over from before step A
  -- moved the full qty_given at create, so his balance still holds the missing part: refuse, the office takes it back
  -- with a return instead. Checked on the movements (not accepted_at) so a pre-step-A create accepted later is caught too.
  select coalesce(sum(-m.change_qty), 0) into v_moved
  from public.inventory_movements m
  where m.org_id = v_item.org_id and m.ref_id = v_item.handover_id and m.reason = 'spare_handover'
    and m.item_type = v_item.item_type and m.item_id = v_item.item_id;
  select coalesce(sum(coalesce(i.received_qty, i.qty_given)), 0) into v_received
  from public.spare_handover_items i
  where i.handover_id = v_item.handover_id and i.item_type = v_item.item_type and i.item_id = v_item.item_id;
  if v_moved <> v_received then
    raise exception 'resolve_handover_dispute: this older hand-over moved the full quantity to the technician; take the missing part back with a return';
  end if;

  update public.spare_handover_items
  set resolved_at = now(), resolved_by = auth.uid(), resolved_note = v_note, updated_at = now()
  where id = v_item.id;

  return jsonb_build_object('item_id', v_item.id, 'resolved_at', now(), 'resolved_note', v_note);
end;
$$;
revoke all on function public.resolve_handover_dispute(uuid, text) from public, anon;
grant execute on function public.resolve_handover_dispute(uuid, text) to authenticated;

-- ── 2. Staff ledger: all item types + damaged ───────────────────────────────────────────────────────────────────────
create or replace view public.technician_spare_ledger
with (security_invoker = on) as
select
  m.org_id,
  m.technician_id,
  t.profile_id,
  p.full_name as technician_name,
  m.item_id as spare_id,
  coalesce(pr.name, s.name, g.name) as spare_name,
  s.sku as spare_sku,
  coalesce(sum(case when m.reason = 'spare_handover' then -m.change_qty else 0 end), 0)::integer as qty_handed_over,
  coalesce(sum(case when m.reason in ('service_use_van', 'service_use_shortfall') then -m.change_qty else 0 end), 0)::integer as qty_used,
  coalesce(sum(case when m.reason in ('return', 'return_unused') then m.change_qty
                    when m.reason = 'return_damaged' then -m.change_qty else 0 end), 0)::integer as qty_returned,
  coalesce(tsl.stock_qty, 0) as balance,
  m.item_type,
  coalesce(sum(case when m.reason = 'return_damaged' then -m.change_qty else 0 end), 0)::integer as qty_damaged
from public.inventory_movements m
join public.technicians t on t.id = m.technician_id
join public.profiles p on p.id = t.profile_id
left join public.products pr on m.item_type = 'product' and pr.id = m.item_id
left join public.spares s on m.item_type = 'spare' and s.id = m.item_id
left join public.gifts g on m.item_type = 'gift' and g.id = m.item_id
left join public.technician_stock_levels tsl
  on tsl.org_id = m.org_id and tsl.technician_id = m.technician_id
 and tsl.item_type = m.item_type and tsl.item_id = m.item_id
where m.technician_id is not null
  and m.reason in ('spare_handover', 'service_use_van', 'service_use_shortfall', 'return', 'return_unused', 'return_damaged')
group by m.org_id, m.technician_id, t.profile_id, p.full_name, m.item_type, m.item_id, pr.name, s.name, g.name, s.sku, tsl.stock_qty;

revoke all on public.technician_spare_ledger from public, anon;
grant select on public.technician_spare_ledger to authenticated, service_role;

-- ── 3. my_stock_ledger: the technician's own movements ──────────────────────────────────────────────────────────────
create function public.my_stock_ledger(p_from date default null, p_to date default null)
returns table (
  moved_at timestamptz,
  item_type public.item_type,
  item_id uuid,
  item_name text,
  kind text,     -- handed_over | used | returned | damaged
  qty integer,   -- change to HIS stock: + in, - out
  ref_id uuid
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tech_id uuid := public.current_technician_id();
  v_org uuid := public.current_org_id();
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_to date := coalesce(p_to, v_today);
  v_from date := coalesce(p_from, coalesce(p_to, v_today) - 29);
begin
  if v_tech_id is null then
    raise exception 'my_stock_ledger: caller is not a technician';
  end if;
  if v_from > v_to then
    raise exception 'my_stock_ledger: from date is after to date';
  end if;
  if v_to - v_from > 365 then -- at most 366 calendar days, both ends included (a leap year)
    raise exception 'my_stock_ledger: pick at most one year';
  end if;

  return query
  select m.created_at,
    m.item_type,
    m.item_id,
    coalesce(public._stock_item_name(m.org_id, m.item_type, m.item_id, false), 'an item'),
    case m.reason
      when 'spare_handover' then 'handed_over'
      when 'service_use_van' then 'used'
      when 'return_damaged' then 'damaged'
      else 'returned' end,
    case when m.reason in ('spare_handover', 'return', 'return_unused') then -m.change_qty else m.change_qty end,
    m.ref_id
  from public.inventory_movements m
  where m.org_id = v_org and m.technician_id = v_tech_id
    and m.reason in ('spare_handover', 'service_use_van', 'return', 'return_unused', 'return_damaged')
    and (m.created_at at time zone 'Asia/Kolkata')::date between v_from and v_to
  order by m.created_at desc, m.id;
end;
$$;
revoke all on function public.my_stock_ledger(date, date) from public, anon;
grant execute on function public.my_stock_ledger(date, date) to authenticated;

-- ── 4. Technician balances change only through the RPCs ────────────────────────────────────────────────────────────
drop policy technician_stock_levels_write_ops on public.technician_stock_levels;

-- ── 5. refresh_operational_alerts: hand-over waiting for the technician, to ops + master ────────────────────────────
-- Live body; only the hand-over block changed.
CREATE OR REPLACE FUNCTION public.refresh_operational_alerts(p_org_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not public.is_staff() then
    raise exception 'refresh_operational_alerts: only master, operation_admin, or sales_admin may run this';
  end if;
  if p_org_id is distinct from public.current_org_id() then
    raise exception 'refresh_operational_alerts: org mismatch';
  end if;

  -- Open tickets whose SLA has already lapsed.
  insert into public.notifications (org_id, role, type, title, body, ref_id)
  select
    t.org_id, 'operation_admin', 'sla_breach', 'SLA breached',
    format('Ticket %s missed its SLA (was due %s).', t.id, to_char(t.sla_due_at, 'DD Mon HH24:MI')),
    t.id
  from public.service_tickets t
  where t.org_id = p_org_id
    and t.status not in ('completed', 'cancelled', 'converted')
    and t.sla_due_at is not null
    and t.sla_due_at < now()
    and not exists (
      select 1 from public.notifications n
      where n.org_id = p_org_id and n.type = 'sla_breach' and n.ref_id = t.id
    );

  -- 20270313100000: hand-overs still waiting for the technician to accept 24h+ after creation (the office signs at
  -- create; nothing moves until he accepts). One row each for operation_admin and master, deduped per role.
  -- A pending hand-over from before step A may still lack the office signature: the technician cannot accept it, so
  -- that alert asks the office to sign instead.
  insert into public.notifications (org_id, role, type, title, body, ref_id)
  select
    h.org_id, r.role, 'handover_pending',
    case when v_unsigned then 'Hand-over waiting for office signature' else 'Hand-over waiting for technician' end,
    case when v_unsigned then
      format('The hand-over dated %s for %s is waiting for the office signature (since %s). The technician cannot accept it until the office signs.',
        to_char(h.date, 'DD Mon YYYY'), coalesce(pf.full_name, 'a technician'),
        to_char(h.created_at at time zone 'Asia/Kolkata', 'DD Mon HH24:MI'))
    else
      format('%s has not accepted the hand-over dated %s yet (waiting since %s). Nothing has left the warehouse.',
        coalesce(pf.full_name, 'A technician'), to_char(h.date, 'DD Mon YYYY'),
        to_char(h.created_at at time zone 'Asia/Kolkata', 'DD Mon HH24:MI'))
    end,
    h.id
  from public.spare_handovers h
  left join public.technicians tc on tc.id = h.technician_id
  left join public.profiles pf on pf.id = tc.profile_id
  cross join unnest(array['operation_admin', 'master']::public.user_role[]) as r(role)
  cross join lateral (select nullif(h.admin_sign_url, '') is null as v_unsigned) u
  where h.org_id = p_org_id
    and h.status = 'pending'
    and h.created_at < now() - interval '24 hours'
    and not exists (
      select 1 from public.notifications n
      where n.org_id = p_org_id and n.type = 'handover_pending' and n.ref_id = h.id and n.role = r.role
    );
end;
$function$;
revoke all on function public.refresh_operational_alerts(uuid) from public, anon;
grant execute on function public.refresh_operational_alerts(uuid) to authenticated;

notify pgrst, 'reload schema';
