-- 20270314100000 tech-stock-suggest (build-docs/features/technician-stock.md, step 1.5 / step E; owner decisions in PLAN.md)
-- suggest_handover_qty(technician_id): what to hand a technician so he carries his usual month of spares.
--   Per ACTIVE spare: his use in the last 30 days (inventory_movements service_use_van + service_use_shortfall for him,
--   i.e. parts billed on his jobs from his stock or from the warehouse) minus his current balance
--   (technician_stock_levels) minus what is already on its way to him (his PENDING hand-overs; stock only moves on his
--   accept, D1/D6; a flagged line counts what he said he received), never below 0; only rows with something to
--   suggest, biggest first, then name. Without the pending deduction a second Suggest re-offers the same stock.
--   Not counted: service_use_no_stock (no movement row is written) and typed spares (hidden inactive rows).
--   Ops staff (master / operation_admin) only, technician of the caller's org. Read-only, moves nothing.
-- New function only; no live function is re-issued, so there is no md5 pin.
-- Builds on 20270310100000 .. 20270313100000 (step A..D, not applied yet). Deploy: this migration BEFORE the app.
-- Rollback: app first, then rollbacks/20270314100000_tech_stock_suggest.rollback.sql.

do $g$
begin
  if to_regprocedure('public.my_stock_ledger(date,date)') is null then
    raise exception 'ABORT: step D (20270313100000) must be applied first';
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proname = 'suggest_handover_qty') then
    raise exception 'ABORT: suggest_handover_qty already exists';
  end if;
end $g$;

create function public.suggest_handover_qty(p_technician_id uuid)
returns table (
  spare_id uuid,
  spare_name text,
  spare_sku text,
  used_30d integer,      -- units billed on his jobs in the last 30 days
  balance integer,       -- what he holds now
  on_the_way integer,    -- on his pending (not yet accepted) hand-overs
  suggested_qty integer  -- used_30d - balance - on_the_way, > 0
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_org uuid := public.current_org_id();
begin
  if not public.is_ops_staff() then
    raise exception 'suggest_handover_qty: only master or operation_admin can see suggestions';
  end if;
  if p_technician_id is null
     or not exists (select 1 from public.technicians t where t.id = p_technician_id and t.org_id = v_org) then
    raise exception 'suggest_handover_qty: technician not found';
  end if;

  return query
  with used as (
    select m.item_id, sum(-m.change_qty)::integer as qty
    from public.inventory_movements m
    where m.org_id = v_org and m.technician_id = p_technician_id and m.item_type = 'spare'
      and m.reason in ('service_use_van', 'service_use_shortfall')
      and m.created_at >= now() - interval '30 days'
    group by m.item_id
  ),
  pend as (
    select i.item_id, sum(coalesce(least(i.received_qty, i.qty_given), i.qty_given))::integer as qty
    from public.spare_handover_items i
    join public.spare_handovers h on h.id = i.handover_id
    where h.org_id = v_org and h.technician_id = p_technician_id and h.status = 'pending' and i.item_type = 'spare'
    group by i.item_id
  )
  select s.id, s.name, s.sku, u.qty, coalesce(l.stock_qty, 0), coalesce(pd.qty, 0),
         u.qty - coalesce(l.stock_qty, 0) - coalesce(pd.qty, 0)
  from used u
  join public.spares s on s.id = u.item_id and s.org_id = v_org and s.is_active
  left join public.technician_stock_levels l
    on l.org_id = v_org and l.technician_id = p_technician_id and l.item_type = 'spare' and l.item_id = u.item_id
  left join pend pd on pd.item_id = u.item_id
  where u.qty - coalesce(l.stock_qty, 0) - coalesce(pd.qty, 0) > 0
  order by 7 desc, s.name, s.id;
end;
$$;
revoke all on function public.suggest_handover_qty(uuid) from public, anon;
grant execute on function public.suggest_handover_qty(uuid) to authenticated;
