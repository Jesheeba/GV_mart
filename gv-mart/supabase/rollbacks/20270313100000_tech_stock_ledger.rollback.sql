-- Rollback for 20270313100000 tech-stock-ledger.
-- Restores: refresh_operational_alerts LIVE def (md5 679582253cac2c71c2980b7c12a2a721), the ops write policy on
-- technician_stock_levels (20260921121000), the step C technician_spare_ledger view. Drops resolve_handover_dispute,
-- my_stock_ledger and the resolved_* columns (closing notes are lost; the hand-over lines themselves stay).
-- The view is dropped and re-created (a view cannot lose columns in place); nothing else depends on it.
-- ORDER: roll the app back FIRST (dispute close button, technician ledger, ledger Damaged column), then run this file.
-- Afterwards check: md5(pg_get_functiondef('public.refresh_operational_alerts(uuid)'::regprocedure)) = '679582253cac2c71c2980b7c12a2a721'.
-- 'handover_pending' notification rows written with the new wording / for master stay (they are history).

drop function public.resolve_handover_dispute(uuid, text);
drop function public.my_stock_ledger(date, date);

alter table public.spare_handover_items
  drop constraint spare_handover_items_resolved_all_or_none,
  drop column resolved_at,
  drop column resolved_by,
  drop column resolved_note;

create policy technician_stock_levels_write_ops on public.technician_stock_levels for all
  using (org_id = public.current_org_id() and public.is_ops_staff())
  with check (org_id = public.current_org_id() and public.is_ops_staff());

drop view public.technician_spare_ledger;
create view public.technician_spare_ledger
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

  -- Spare handovers still 'pending' (unsigned/unconfirmed) 24h+ after creation.
  insert into public.notifications (org_id, role, type, title, body, ref_id)
  select
    h.org_id, 'operation_admin', 'handover_pending', 'Spare handover unsigned',
    format('Handover dated %s has been pending confirmation since %s.', h.date, to_char(h.created_at, 'DD Mon HH24:MI')),
    h.id
  from public.spare_handovers h
  where h.org_id = p_org_id
    and h.status = 'pending'
    and h.created_at < now() - interval '24 hours'
    and not exists (
      select 1 from public.notifications n
      where n.org_id = p_org_id and n.type = 'handover_pending' and n.ref_id = h.id
    );
end;
$function$;

notify pgrst, 'reload schema';
