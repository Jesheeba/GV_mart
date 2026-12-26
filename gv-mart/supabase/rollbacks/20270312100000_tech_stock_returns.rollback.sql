-- Rollback for 20270312100000 tech-stock-returns.
-- Restores: create_spare_return LIVE def (md5 9de755e86f2c28af0f43d77b38d4455d, SECURITY INVOKER) + the two ops write
-- policies it relies on; create_spare_handover step A body (spares-only gate back); gift_has_references /
-- product_has_references 20260923100100 bodies. Drops request/receive/reject_spare_return, the helpers and the new
-- return columns.
-- The technician_spare_ledger view is KEPT as step C left it: it counts 'return' + 'return_unused' and the
-- 'return_damaged' write-offs, so handed - used - returned = balance still holds for returns made while step C was
-- live (the 20261114100000 view counted only 'return' and would drop them). It is a superset of the old view.
-- Stock already moved by received returns stays moved (it is real stock). Before the columns go, each line's
-- qty_returned is set to what was really received (lines received as 0 are deleted), so the old shape shows only
-- what moved. Rejected requests (they moved nothing) are deleted, because the old table shape cannot tell them from
-- real returns.
-- ORDER: roll the app back FIRST (technician Return screen + outbox op, admin Returns tab), then run this file.
-- Refuses while a request is still open (receive or reject it first), while technicians hold products / gifts, or
-- while a pending hand-over has product / gift lines (step A's accept would still move them; cancel them first):
-- the restored spares-only code cannot take them back.
-- Afterwards check: md5(pg_get_functiondef('public.create_spare_return(uuid, uuid, date, jsonb)'::regprocedure)) = '9de755e86f2c28af0f43d77b38d4455d'.
do $g$ begin
  if exists (select 1 from public.spare_returns where status = 'requested') then
    raise exception 'ABORT: open return requests exist; receive or reject them before rolling back';
  end if;
  if exists (select 1 from public.technician_stock_levels where item_type <> 'spare' and stock_qty > 0) then
    raise exception 'ABORT: technicians hold products or gifts; take them back with a return before rolling back';
  end if;
  if exists (select 1 from public.spare_handovers h join public.spare_handover_items i on i.handover_id = h.id
             where h.status = 'pending' and i.item_type <> 'spare') then
    raise exception 'ABORT: pending hand-overs contain products or gifts; cancel them first';
  end if;
end $g$;

drop function public.request_spare_return(uuid, jsonb, text);
drop function public.receive_spare_return(uuid, text, jsonb);
drop function public.reject_spare_return(uuid, text);

CREATE OR REPLACE FUNCTION public.create_spare_return(p_org_id uuid, p_technician_id uuid, p_date date, p_items jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
AS $function$
declare
  v_return_id uuid;
  v_item record;
  v_new_tech_stock integer;
  v_have integer;
begin
  if p_org_id is distinct from public.current_org_id() then
    raise exception 'create_spare_return: org mismatch';
  end if;
  if not public.is_ops_staff() then
    raise exception 'create_spare_return: caller is not ops staff';
  end if;

  insert into public.spare_returns (org_id, technician_id, date)
  values (p_org_id, p_technician_id, p_date)
  returning id into v_return_id;

  if p_items is not null and jsonb_array_length(p_items) > 0 then
    for v_item in select * from jsonb_to_recordset(p_items) as x(spare_id uuid, qty_returned integer)
    loop
      if v_item.qty_returned is null or v_item.qty_returned <= 0 then
        continue;
      end if;

      -- Van-side decrement — conditional UPDATE guarded by the technician's
      -- own ledger balance, mirrors create_spare_handover's warehouse guard.
      update public.technician_stock_levels
        set stock_qty = stock_qty - v_item.qty_returned, updated_at = now()
        where org_id = p_org_id and technician_id = p_technician_id
          and item_type = 'spare' and item_id = v_item.spare_id and stock_qty >= v_item.qty_returned
        returning stock_qty into v_new_tech_stock;

      if v_new_tech_stock is null then
        select stock_qty into v_have
          from public.technician_stock_levels
          where org_id = p_org_id and technician_id = p_technician_id
            and item_type = 'spare' and item_id = v_item.spare_id;
        raise exception 'create_spare_return: technician does not hold enough of spare % to return (need %, have %)',
          v_item.spare_id, v_item.qty_returned, coalesce(v_have, 0);
      end if;

      insert into public.spare_return_items (org_id, return_id, spare_id, qty_returned)
      values (p_org_id, v_return_id, v_item.spare_id, v_item.qty_returned);

      -- Warehouse-side increment. Same unique index
      -- (org_id, item_type, item_id, location) create_spare_handover already
      -- relies on makes this a safe atomic upsert.
      insert into public.inventory (org_id, item_type, item_id, stock_qty, location)
      values (p_org_id, 'spare', v_item.spare_id, v_item.qty_returned, 'warehouse')
      on conflict (org_id, item_type, item_id, location)
      do update set stock_qty = inventory.stock_qty + excluded.stock_qty;

      insert into public.inventory_movements (org_id, item_type, item_id, change_qty, reason, ref_id, technician_id)
      values (p_org_id, 'spare', v_item.spare_id, v_item.qty_returned, 'return', v_return_id, p_technician_id);
    end loop;
  end if;

  return v_return_id;
end;
$function$;
revoke all on function public.create_spare_return(uuid, uuid, date, jsonb) from public, anon;
grant execute on function public.create_spare_return(uuid, uuid, date, jsonb) to authenticated;

drop function public._spare_return_apply(uuid);
drop function public._spare_return_lines(text, uuid, uuid, jsonb, boolean);
drop function public._spare_return_result(uuid, boolean);

create or replace function public.create_spare_handover(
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

create or replace function public.gift_has_references(p_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select
    exists (select 1 from public.invoices where gift_id = p_id)
    or exists (select 1 from public.gift_logs where gift_id = p_id);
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

delete from public.spare_returns where status = 'rejected';
-- Old shape has only qty_returned: make it what really moved (partial receipts), drop lines that moved nothing.
delete from public.spare_return_items where qty_received = 0;
update public.spare_return_items set qty_returned = qty_received where qty_received is not null and qty_received < qty_returned;
drop index public.spare_returns_request_key_idx;
drop index public.spare_returns_open_idx;
alter table public.spare_returns
  drop constraint spare_returns_status_check,
  drop constraint spare_returns_rejected_reason_check,
  drop column status, drop column requested_by_technician, drop column request_key,
  drop column received_by, drop column received_at, drop column rejected_by, drop column rejected_at, drop column rejected_reason,
  drop column tech_sign_url, drop column staff_sign_url;
alter table public.spare_return_items
  drop constraint spare_return_items_reason_check,
  drop constraint spare_return_items_qty_received_check,
  drop column reason, drop column note, drop column photo_url, drop column qty_received;

create policy spare_returns_write_ops on public.spare_returns for all
  using (org_id = public.current_org_id() and public.is_ops_staff())
  with check (org_id = public.current_org_id() and public.is_ops_staff());
create policy spare_return_items_write_ops on public.spare_return_items for all
  using (org_id = public.current_org_id() and public.is_ops_staff())
  with check (org_id = public.current_org_id() and public.is_ops_staff());

notify pgrst, 'reload schema';
