-- Rollback of 20270318100000_quote_line_pricing.sql: restores the 20270103100000 / 20270104100000 bodies.
-- Roll the app back FIRST. Refuses while quote-only items exist. Specs, terms and advances on quotes are lost;
-- prices changed on a quote stay as quoted.
begin;

do $g$ begin
  if exists (select 1 from public.quotation_items where item_id is null) then
    raise exception 'rollback refused: quotations still hold quote-only items';
  end if;
end $g$;

drop function public.create_quotation(uuid, uuid, date, jsonb, uuid, boolean, boolean, numeric, text, jsonb);
drop function public.update_quotation(uuid, jsonb, numeric, text, date, text, jsonb);
drop function public._check_quote_advance(uuid);
drop function public._insert_quotation_lines(uuid, uuid, jsonb);
drop function public._check_quotation_pricing(uuid, jsonb, numeric, text);
drop function public._resolve_quotation_lines(uuid, uuid, jsonb);
drop function public._clean_quote_content(jsonb, text);

create or replace function public._trg_quotation_locked()
returns trigger language plpgsql set search_path to 'public' as $$
begin
  if tg_table_name = 'quotations' then
    if old.status <> 'open'
       and (new.total is distinct from old.total
            or new.discount_amount is distinct from old.discount_amount
            or new.discount_reason is distinct from old.discount_reason) then
      raise exception 'quotation % is %, its amount can no longer change', old.id, old.status;
    end if;
    return new;
  end if;
  if exists (select 1 from public.quotations q
             where q.id = coalesce(new.quotation_id, old.quotation_id) and q.status <> 'open') then
    raise exception 'quotation % is no longer open, its items can no longer change', coalesce(new.quotation_id, old.quotation_id);
  end if;
  return coalesce(new, old);
end;
$$;
revoke all on function public._trg_quotation_locked() from public, anon, authenticated;

create or replace function public._check_quotation_discount(p_org_id uuid, p_subtotal numeric, p_discount numeric, p_reason text)
returns void language plpgsql stable set search_path to 'public' as $$
declare
  v_max numeric := coalesce((select discount_admin_max from public.settings where org_id = p_org_id), 10);
begin
  if p_discount < 0 then
    raise exception 'quotation discount cannot be negative';
  end if;
  if p_discount > trunc(p_subtotal * v_max / 100, 2) then
    raise exception 'quotation discount % is more than % percent of the subtotal (max %)', p_discount, v_max, trunc(p_subtotal * v_max / 100, 2);
  end if;
  if p_discount > 0 and btrim(coalesce(p_reason, '')) = '' then
    raise exception 'quotation discount needs a reason';
  end if;
end;
$$;
revoke all on function public._check_quotation_discount(uuid, numeric, numeric, text) from public, anon;
grant execute on function public._check_quotation_discount(uuid, numeric, numeric, text) to authenticated, service_role;

create or replace function public.update_quotation(
  p_quotation_id uuid,
  p_items jsonb,
  p_discount_amount numeric,
  p_discount_reason text,
  p_valid_until date,
  p_reason text
) returns void
 language plpgsql security definer set search_path to 'public' as $$
declare
  v_q public.quotations;
  v_items_before jsonb;
  v_items_after jsonb := '[]'::jsonb;
  v_item record;
  v_price numeric(12, 2);
  v_subtotal numeric(12, 2) := 0;
  v_discount numeric(12, 2) := coalesce(p_discount_amount, 0);
begin
  if not public.is_sales_staff() then
    raise exception 'update_quotation: only sales staff may edit a quotation';
  end if;
  if btrim(coalesce(p_reason, '')) = '' then
    raise exception 'update_quotation: a reason for the change is required';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'update_quotation: at least one item is required';
  end if;
  if exists (select 1 from jsonb_to_recordset(p_items) as x(item_id uuid, qty integer)
             where x.item_id is null or x.qty is null or x.qty <= 0) then
    raise exception 'update_quotation: every item needs a positive qty';
  end if;

  select * into v_q from public.quotations
   where id = p_quotation_id and org_id = public.current_org_id()
   for update;
  if not found then
    raise exception 'update_quotation: quotation % not found', p_quotation_id;
  end if;
  if v_q.status <> 'open' then
    raise exception 'update_quotation: quotation is %, only open quotations can be edited', v_q.status;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('item_type', item_type, 'item_id', item_id, 'qty', qty, 'price', price) order by created_at), '[]'::jsonb)
    into v_items_before from public.quotation_items where quotation_id = p_quotation_id;

  -- Lines already on the quote keep their quoted price; newly added lines take today's master price.
  for v_item in
    select x.item_type, x.item_id, sum(x.qty)::integer as qty
      from jsonb_to_recordset(p_items) as x(item_type item_type, item_id uuid, qty integer)
     group by x.item_type, x.item_id
  loop
    v_price := public._quoted_price(p_quotation_id, v_q.org_id, v_item.item_type, v_item.item_id);
    if v_price is null then
      if v_item.item_type = 'product' then
        select price into v_price from public.products where id = v_item.item_id and org_id = v_q.org_id and is_active;
      else
        select price into v_price from public.spares where id = v_item.item_id and org_id = v_q.org_id and is_active;
      end if;
    end if;
    if v_price is null then
      raise exception 'update_quotation: item % not found or not active', v_item.item_id;
    end if;
    v_subtotal := v_subtotal + v_price * v_item.qty;
    v_items_after := v_items_after || jsonb_build_object('item_type', v_item.item_type, 'item_id', v_item.item_id, 'qty', v_item.qty, 'price', v_price);
  end loop;

  perform public._check_quotation_discount(v_q.org_id, v_subtotal, v_discount, p_discount_reason);

  delete from public.quotation_items where quotation_id = p_quotation_id;
  insert into public.quotation_items (org_id, quotation_id, item_type, item_id, qty, price)
  select v_q.org_id, p_quotation_id, (e ->> 'item_type')::item_type, (e ->> 'item_id')::uuid, (e ->> 'qty')::integer, (e ->> 'price')::numeric
    from jsonb_array_elements(v_items_after) e;

  update public.quotations
     set total = v_subtotal - v_discount,
         discount_amount = v_discount,
         discount_reason = case when v_discount > 0 then btrim(p_discount_reason) end,
         valid_until = p_valid_until
   where id = p_quotation_id;

  insert into public.quotation_revisions (org_id, quotation_id, reason, old_total, new_total, old_discount, new_discount,
                                          old_valid_until, new_valid_until, items_before, items_after)
  values (v_q.org_id, p_quotation_id, btrim(p_reason), v_q.total, v_subtotal - v_discount, v_q.discount_amount, v_discount,
          v_q.valid_until, p_valid_until, v_items_before, v_items_after);
end;
$$;
revoke all on function public.update_quotation(uuid, jsonb, numeric, text, date, text) from public, anon;
grant execute on function public.update_quotation(uuid, jsonb, numeric, text, date, text) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.create_quotation(p_org_id uuid, p_customer_id uuid, p_valid_until date, p_items jsonb, p_lead_id uuid DEFAULT NULL::uuid, p_gst_inclusive boolean DEFAULT NULL::boolean, p_no_gst boolean DEFAULT NULL::boolean, p_discount_amount numeric DEFAULT 0, p_discount_reason text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
AS $function$
declare
  v_quotation_id uuid;
  v_total numeric(12, 2) := 0;
  v_item record;
  v_price numeric(12, 2);
  v_lead_id uuid := p_lead_id;
  v_discount numeric(12, 2) := coalesce(p_discount_amount, 0);
begin
  if p_items is null or jsonb_array_length(p_items) = 0 then
    raise exception 'create_quotation: at least one item is required';
  end if;

  -- Mirrors the quotations_customer_or_lead check constraint so a bad call
  -- fails with a clear message here rather than a generic constraint error.
  if p_customer_id is null and p_lead_id is null then
    raise exception 'create_quotation: either a customer or a lead is required';
  end if;

  if p_lead_id is not null and not exists (
    select 1 from public.leads where id = p_lead_id and org_id = p_org_id
  ) then
    raise exception 'create_quotation: lead % not found in org %', p_lead_id, p_org_id;
  end if;

  -- quotation-edit-discount (owner D1): a direct quotation always opens a new lead from the
  -- customer, so it reaches Leads / Daily Follow Up.
  if v_lead_id is null then
    -- (leads.owner_id references technicians, not staff, so it stays null; assignment is below.)
    insert into public.leads (org_id, customer_id, name, mobile, source, status)
    select p_org_id, c.id, c.name, c.mobile, 'direct_quotation', 'quoted'
      from public.customers c where c.id = p_customer_id and c.org_id = p_org_id
    returning id into v_lead_id;
    if v_lead_id is null then
      raise exception 'create_quotation: customer % not found in org %', p_customer_id, p_org_id;
    end if;
  end if;

  insert into public.quotations (org_id, customer_id, lead_id, status, valid_until, total, gst_inclusive, no_gst)
  values (p_org_id, p_customer_id, v_lead_id, 'open', p_valid_until, 0,
    coalesce(p_gst_inclusive, (select st.prices_include_gst from public.settings st where st.org_id = p_org_id), false),
    coalesce(p_no_gst, false))
  returning id into v_quotation_id;

  for v_item in select * from jsonb_to_recordset(p_items) as x(item_type item_type, item_id uuid, qty integer)
  loop
    if v_item.qty is null or v_item.qty <= 0 then
      raise exception 'create_quotation: qty must be positive for item %', v_item.item_id;
    end if;

    if v_item.item_type = 'product' then
      select price into v_price from public.products where id = v_item.item_id and org_id = p_org_id;
    else
      select price into v_price from public.spares where id = v_item.item_id and org_id = p_org_id;
    end if;
    if v_price is null then
      raise exception 'create_quotation: item % not found in org %', v_item.item_id, p_org_id;
    end if;

    insert into public.quotation_items (org_id, quotation_id, item_type, item_id, qty, price)
    values (p_org_id, v_quotation_id, v_item.item_type, v_item.item_id, v_item.qty, v_price);

    v_total := v_total + (v_price * v_item.qty);
  end loop;

  perform public._check_quotation_discount(p_org_id, v_total, v_discount, p_discount_reason);
  update public.quotations
    set total = v_total - v_discount,
        discount_amount = v_discount,
        discount_reason = case when v_discount > 0 then btrim(p_discount_reason) end
    where id = v_quotation_id;

  if p_lead_id is null then
    perform public.add_lead_note(v_lead_id, null, 'quotation_created');
    -- Daily Follow Up lists scheduled follow-ups, not bare leads: book a call 2 days out.
    -- Assign it to whoever made the quote (assign_lead only accepts an active master/sales_admin), then
    -- book the call. Either step being refused must not block the quote itself.
    begin
      if (select assigned_to from public.leads where id = v_lead_id) is null then
        perform public.assign_lead(v_lead_id, auth.uid(), 'Direct quotation');
      end if;
    exception when others then
      raise warning 'create_quotation: lead % not assigned to the quote creator: %', v_lead_id, sqlerrm;
    end;
    begin
      perform public.set_lead_followup(v_lead_id, now() + interval '2 days', 'call'::lead_followup_type, null, false);
    exception when others then
      raise warning 'create_quotation: follow-up not booked for lead %: %', v_lead_id, sqlerrm;
    end;
  end if;

  return v_quotation_id;
end;
$function$;
revoke all on function public.create_quotation(uuid, uuid, date, jsonb, uuid, boolean, boolean, numeric, text) from public, anon;
grant execute on function public.create_quotation(uuid, uuid, date, jsonb, uuid, boolean, boolean, numeric, text) to authenticated, service_role;

create policy quotation_items_write_sales on public.quotation_items for all
  using (org_id = public.current_org_id() and public.is_sales_staff())
  with check (org_id = public.current_org_id() and public.is_sales_staff());

alter table public.quotation_items
  drop constraint quotation_items_catalog_price_iff_item,
  drop constraint quotation_items_name_not_blank,
  drop column details, drop column sort_order, drop column catalog_price, drop column name,
  alter column item_id set not null;
alter table public.quotations drop column content;
alter table public.quotation_revisions drop column content_before, drop column content_after;

notify pgrst, 'reload schema';

commit;
