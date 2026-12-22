-- Rollback for 20270310100000 tech-stock-handover-accept.
-- Restores the live defs taken 2026-12-21: create_spare_handover (md5 5cffd70abece1294533a16905f89d61b),
-- confirm_spare_handover (b52249474be2ac9b50a976b240ba4718), report_spare_handover_discrepancy (82c52cf17553542b6623143eaeb19d25),
-- admin_sign_spare_handover (14add16db9e6237a08183078fae4ef29, SECURITY INVOKER) and the two ops write policies it relied on,
-- and drops the new columns, trigger and functions. Stock already moved by accepts stays moved (it is real stock).
-- Refuses while rows exist that the old shape cannot hold: pending hand-overs (the old confirm would mark them
-- confirmed without moving stock), cancelled ones, or non-spare lines.
do $g$ begin
  if exists (select 1 from public.spare_handovers where status in ('pending', 'cancelled')) then
    raise exception 'ABORT: pending or cancelled hand-overs exist; accept or delete them before rolling back';
  end if;
  if exists (select 1 from public.spare_handover_items where item_type <> 'spare')
     or exists (select 1 from public.spare_return_items where item_type <> 'spare') then
    raise exception 'ABORT: product or gift hand-over / return lines exist; the old tables hold spares only';
  end if;
end $g$;

drop function public.accept_spare_handover(uuid, text, jsonb);
drop function public.cancel_spare_handover(uuid);
drop function public.create_spare_handover(uuid, uuid, date, jsonb, text);

CREATE OR REPLACE FUNCTION public.create_spare_handover(p_org_id uuid, p_technician_id uuid, p_date date, p_items jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  v_handover_id uuid;
  v_item record;
  v_new_stock integer;
  v_have integer;
begin
  if p_org_id is distinct from public.current_org_id() then
    raise exception 'create_spare_handover: org mismatch';
  end if;
  if not public.is_ops_staff() then
    raise exception 'create_spare_handover: caller is not ops staff';
  end if;

  insert into public.spare_handovers (org_id, technician_id, date, status, given_by)
  values (p_org_id, p_technician_id, p_date, 'pending', auth.uid())
  on conflict do nothing
  returning id into v_handover_id;

  -- date has no unique constraint (a technician can have more than one handover per day in
  -- principle), so on_conflict above never actually fires today -- kept defensive, unchanged
  -- from the live body.
  if v_handover_id is null then
    insert into public.spare_handovers (org_id, technician_id, date, status, given_by)
    values (p_org_id, p_technician_id, p_date, 'pending', auth.uid())
    returning id into v_handover_id;
  end if;

  if p_items is not null and jsonb_array_length(p_items) > 0 then
    for v_item in select * from jsonb_to_recordset(p_items) as x(spare_id uuid, qty_given integer)
    loop
      if v_item.qty_given is null or v_item.qty_given <= 0 then
        continue;
      end if;
      insert into public.spare_handover_items (org_id, handover_id, spare_id, qty_given)
      values (p_org_id, v_handover_id, v_item.spare_id, v_item.qty_given);

      -- Warehouse-side decrement, unchanged conditional UPDATE.
      update public.inventory
        set stock_qty = stock_qty - v_item.qty_given
        where org_id = p_org_id and item_type = 'spare' and item_id = v_item.spare_id
          and location = 'warehouse' and stock_qty >= v_item.qty_given
        returning stock_qty into v_new_stock;

      if v_new_stock is null then
        select stock_qty into v_have
          from public.inventory
          where org_id = p_org_id and item_type = 'spare' and item_id = v_item.spare_id
            and location = 'warehouse';
        raise exception 'create_spare_handover: insufficient warehouse stock for spare % (need %, have %)',
          v_item.spare_id, v_item.qty_given, coalesce(v_have, 0);
      end if;

      -- Per-technician van-side increment, unchanged.
      insert into public.technician_stock_levels (org_id, technician_id, item_type, item_id, stock_qty)
      values (p_org_id, p_technician_id, 'spare', v_item.spare_id, v_item.qty_given)
      on conflict (org_id, technician_id, item_type, item_id)
      do update set stock_qty = technician_stock_levels.stock_qty + excluded.stock_qty, updated_at = now();

      insert into public.inventory_movements (org_id, item_type, item_id, change_qty, reason, ref_id, technician_id)
      values (p_org_id, 'spare', v_item.spare_id, -v_item.qty_given, 'spare_handover', v_handover_id, p_technician_id);
    end loop;
  end if;

  return v_handover_id;
end;
$function$
;
revoke all on function public.create_spare_handover(uuid, uuid, date, jsonb) from public, anon, authenticated;
grant execute on function public.create_spare_handover(uuid, uuid, date, jsonb) to authenticated;

CREATE OR REPLACE FUNCTION public.confirm_spare_handover(p_handover_id uuid, p_tech_sign_url text, p_admin_sign_url text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_tech_id uuid;
begin
  v_tech_id := public.current_technician_id();
  if v_tech_id is null then
    raise exception 'confirm_spare_handover: caller is not a technician';
  end if;
  if nullif(p_tech_sign_url, '') is null or nullif(p_admin_sign_url, '') is null then
    raise exception 'confirm_spare_handover: both technician and admin signatures are required';
  end if;

  update public.spare_handovers
    set tech_sign_url = p_tech_sign_url, admin_sign_url = p_admin_sign_url, status = 'confirmed'
    where id = p_handover_id and technician_id = v_tech_id;

  if not found then
    raise exception 'confirm_spare_handover: handover % not found for this technician', p_handover_id;
  end if;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.report_spare_handover_discrepancy(p_org_id uuid, p_item_id uuid, p_received_qty integer, p_note text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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

  select * into v_handover from public.spare_handovers where id = v_item.handover_id and org_id = p_org_id;
  if v_handover is null or v_handover.technician_id is distinct from v_tech_id then
    raise exception 'report_spare_handover_discrepancy: item % does not belong to the calling technician', p_item_id;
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
  select name into v_spare_name from public.spares where id = v_item.spare_id;

  insert into public.notifications (org_id, role, type, title, body, ref_id)
  values (
    p_org_id, 'operation_admin', 'spare_handover_disputed', 'Spare hand-over quantity disputed',
    format('%s reports receiving %s of %s on the %s hand-over (handed over: %s).',
      coalesce(v_tech_name, 'A technician'), p_received_qty, coalesce(v_spare_name, 'a spare'),
      to_char(v_handover.date, 'DD Mon YYYY'), v_item.qty_given),
    v_handover.id
  );
end;
$function$
;

drop function public._spare_handover_result(uuid, boolean);
drop function public._stock_item_name(uuid, public.item_type, uuid, boolean);
drop trigger spare_handover_items_item_sync on public.spare_handover_items;
drop trigger spare_return_items_item_sync on public.spare_return_items;
drop function public._stock_line_item_sync();

alter table public.spare_handover_items drop constraint spare_handover_items_spare_id_matches;
alter table public.spare_handover_items alter column spare_id set not null;
alter table public.spare_handover_items drop column item_type, drop column item_id;
alter table public.spare_return_items drop constraint spare_return_items_spare_id_matches;
alter table public.spare_return_items alter column spare_id set not null;
alter table public.spare_return_items drop column item_type, drop column item_id;

alter table public.spare_handovers drop constraint spare_handovers_status_check;
alter table public.spare_handovers add constraint spare_handovers_status_check check (status in ('pending', 'confirmed'));
alter table public.spare_handovers drop column accepted_at, drop column cancelled_at, drop column cancelled_by;

-- Ops write policies (20260701091300_rls.sql) and the live invoker admin_sign that relies on them.
create policy spare_handovers_write_ops on public.spare_handovers for all
  using (org_id = public.current_org_id() and public.is_ops_staff())
  with check (org_id = public.current_org_id() and public.is_ops_staff());
create policy spare_handover_items_write_ops on public.spare_handover_items for all
  using (org_id = public.current_org_id() and public.is_ops_staff())
  with check (org_id = public.current_org_id() and public.is_ops_staff());

CREATE OR REPLACE FUNCTION public.admin_sign_spare_handover(p_handover_id uuid, p_admin_sign_url text)
 RETURNS void
 LANGUAGE plpgsql
AS $function$
declare
  v_row public.spare_handovers;
begin
  if not public.is_ops_staff() then
    raise exception 'admin_sign_spare_handover: caller is not ops staff';
  end if;
  if nullif(p_admin_sign_url, '') is null then
    raise exception 'admin_sign_spare_handover: signature is required';
  end if;

  select * into v_row from public.spare_handovers where id = p_handover_id and org_id = public.current_org_id();
  if v_row is null then
    raise exception 'admin_sign_spare_handover: handover % not found', p_handover_id;
  end if;

  update public.spare_handovers
    set admin_sign_url = p_admin_sign_url,
        status = case when tech_sign_url is not null then 'confirmed' else status end
    where id = p_handover_id;
end;
$function$;
-- CREATE OR REPLACE keeps the grants; the live function had EXECUTE for authenticated, not anon.

notify pgrst, 'reload schema';
