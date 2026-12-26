-- quote-line-pricing (2026-12-26). Spec: build-docs/features/quote-line-pricing.md
-- APPLIED LIVE 2026-12-26. Order: this migration first, then the app, then the wa edge functions (wa-event-context reads quotation_items.name).
-- create_sale is NOT touched: it bills quotation_items.price, and its status update hits the convert guard below.
--
-- 1. quotation_items: name + catalog_price snapshots, details, sort_order; item_id may be null (quote-only item).
--    quotations.content (inclusions, exclusions, terms, advance); quotation_revisions.content_before/after.
-- 2. Price can differ from the catalogue on one quote; price cuts + discount stay within settings.discount_admin_max.
-- 3. A quotation holding quote-only items cannot be converted.
-- 4. Lines are written only by create_quotation / update_quotation (the direct-write policy skipped the limit).

begin;

-- Abort if a parallel session changed the functions re-issued here.
do $guard$
declare r record;
begin
  for r in select * from (values
    ('public._trg_quotation_locked()', '6aebc811c4065f8979081053b482b88d'),
    ('public.update_quotation(uuid, jsonb, numeric, text, date, text)', '3023da3210ce98e9ad7648d8ca1e8024'),
    ('public.create_quotation(uuid, uuid, date, jsonb, uuid, boolean, boolean, numeric, text)', '4dcc581cfca8592bece92151bd542475'),
    ('public._check_quotation_discount(uuid, numeric, numeric, text)', 'fd2d84e6afa72b2be311ac560051b5bb')
  ) as x(fn, want) loop
    if (select md5(replace(prosrc, E'\r', '')) from pg_proc where oid = to_regprocedure(r.fn)) is distinct from r.want then
      raise exception 'quote-line-pricing: live % differs from the repo body; stop and compare', r.fn;
    end if;
  end loop;
end $guard$;

-- 1 ---------------------------------------------------------------------------------------------
alter table public.quotation_items
  alter column item_id drop not null,
  add column name text,
  add column catalog_price numeric(12, 2),
  add column sort_order integer not null default 0,
  add column details jsonb not null default '{}'::jsonb;
alter table public.quotations add column content jsonb not null default '{}'::jsonb;
alter table public.quotation_revisions add column content_before jsonb, add column content_after jsonb;

-- Backfill. Triggers off: the lock refuses updates on converted/lost quotes, and this is not an edit.
-- Before this feature the quoted price always WAS the catalogue price of that day.
alter table public.quotation_items disable trigger user;
update public.quotation_items qi
   set catalog_price = qi.price,
       name = coalesce(case when qi.item_type = 'product' then (select p.name from public.products p where p.id = qi.item_id)
                            else (select s.name from public.spares s where s.id = qi.item_id) end, 'Item'),
       sort_order = o.n
  from (select id, row_number() over (partition by quotation_id order by created_at, id) as n from public.quotation_items) o
 where o.id = qi.id;
alter table public.quotation_items enable trigger user;
alter table public.quotation_items
  alter column name set not null,
  add constraint quotation_items_name_not_blank check (btrim(name) <> ''),
  -- null catalog_price <=> quote-only item
  add constraint quotation_items_catalog_price_iff_item check ((item_id is null) = (catalog_price is null));
comment on column public.quotation_items.catalog_price is 'Catalogue price when the line was added, stamped by the server. Null = quote-only item.';

drop policy quotation_items_write_sales on public.quotation_items;

-- helpers ----------------------------------------------------------------------------------------
-- Cleans a quote (p_scope 'quote') or line ('line') content object: known keys only, blank rows dropped, sizes capped.
-- Extras are quantity-only: any key besides text/qty (a price, say) is refused.
create function public._clean_quote_content(p jsonb, p_scope text) returns jsonb
language plpgsql immutable set search_path to 'public' as $$
declare
  v_out jsonb := '{}'::jsonb;
  v_rows jsonb;
  k text; v jsonb; r jsonb; v_bad text; v_num numeric;
begin
  if p is null or p = 'null'::jsonb then return v_out; end if;
  if jsonb_typeof(p) <> 'object' then raise exception 'quotation content must be an object'; end if;
  for k, v in select * from jsonb_each(p) loop
    if not (k = any (case p_scope when 'quote' then array['inclusions', 'exclusions', 'terms', 'advance', 'show']
                                  else array['description', 'specs', 'extras', 'inclusions', 'exclusions', 'clauses', 'show'] end)) then
      raise exception 'quotation content: unknown field %', k;
    end if;
    if v = 'null'::jsonb then continue; end if;

    if k = 'description' then
      if jsonb_typeof(v) <> 'string' or length(v #>> '{}') > 2000 then raise exception 'quotation description must be text up to 2000 characters'; end if;
    elsif k = 'show' then
      if jsonb_typeof(v) <> 'object' then raise exception 'quotation content: show must be an object'; end if;
      select min(s.key) into v_bad from jsonb_each(v) s
       where jsonb_typeof(s.value) <> 'boolean'
          or not (s.key = any (case p_scope when 'quote' then array['inclusions', 'exclusions', 'terms', 'advance'] else array['description', 'specs'] end));
      if v_bad is not null then raise exception 'quotation content: bad show switch %', v_bad; end if;
    elsif k = 'advance' then
      if jsonb_typeof(v) <> 'object' or coalesce(v ->> 'type', '') not in ('percent', 'amount') or jsonb_typeof(v -> 'value') is distinct from 'number' then
        raise exception 'quotation advance needs a type (percent or amount) and a value';
      end if;
      v_num := round((v ->> 'value')::numeric, 2);
      if v_num <= 0 or (v ->> 'type' = 'percent' and v_num > 100) then
        raise exception 'quotation advance must be more than 0 and at most 100 percent';
      end if;
      v := jsonb_build_object('type', v ->> 'type', 'value', v_num);
    else
      if jsonb_typeof(v) <> 'array' or jsonb_array_length(v) > 40 then raise exception 'quotation %: must be a list of up to 40 rows', k; end if;
      v_rows := '[]'::jsonb;
      for r in select * from jsonb_array_elements(v) loop
        if k in ('inclusions', 'exclusions') then
          if jsonb_typeof(r) <> 'string' or length(r #>> '{}') > 300 then raise exception 'quotation %: each row must be text up to 300 characters', k; end if;
          if btrim(r #>> '{}') <> '' then v_rows := v_rows || jsonb_build_array(btrim(r #>> '{}')); end if;
        elsif jsonb_typeof(r) <> 'object' then
          raise exception 'quotation %: bad row', k;
        elsif k in ('specs', 'extras') then
          select min(f) into v_bad from jsonb_object_keys(r) f where f not in ('text', 'qty');
          if v_bad is not null then raise exception 'quotation %: only text and quantity are allowed, not %', k, v_bad; end if;
          if jsonb_typeof(r -> 'text') is distinct from 'string' or length(r ->> 'text') > 300 then
            raise exception 'quotation %: each row needs text up to 300 characters', k;
          end if;
          if btrim(r ->> 'text') = '' then continue; end if;
          if coalesce(jsonb_typeof(r -> 'qty'), 'null') = 'null' then
            if k = 'extras' then raise exception 'quotation additional item "%" needs a quantity', btrim(r ->> 'text'); end if;
            v_rows := v_rows || jsonb_build_object('text', btrim(r ->> 'text'));
          else
            if jsonb_typeof(r -> 'qty') <> 'number' or (r ->> 'qty')::numeric <= 0 then raise exception 'quotation %: quantity must be more than 0', k; end if;
            v_rows := v_rows || jsonb_build_object('text', btrim(r ->> 'text'), 'qty', (r ->> 'qty')::numeric);
          end if;
        else -- terms / clauses
          select min(f) into v_bad from jsonb_object_keys(r) f where f not in ('kind', 'title', 'body');
          if v_bad is not null then raise exception 'quotation %: unknown field %', k, v_bad; end if;
          if coalesce(r ->> 'kind', 'other') not in ('payment', 'delivery', 'warranty', 'other')
             or length(coalesce(r ->> 'title', '')) > 120 or length(coalesce(r ->> 'body', '')) > 2000 then
            raise exception 'quotation %: title up to 120 and text up to 2000 characters', k;
          end if;
          if btrim(coalesce(r ->> 'body', '')) = '' then continue; end if;
          v_rows := v_rows || jsonb_build_object('kind', coalesce(r ->> 'kind', 'other'), 'title', btrim(coalesce(r ->> 'title', '')), 'body', btrim(r ->> 'body'));
        end if;
      end loop;
      v := v_rows;
    end if;
    v_out := v_out || jsonb_build_object(k, v);
  end loop;
  return v_out;
end;
$$;

-- Turns the browser's lines into the lines to store, in order. A key that is missing keeps the stored value
-- (or the catalogue's, for a new line), so an old browser tab cannot wipe anything. catalog_price is never
-- taken from the browser.
create function public._resolve_quotation_lines(p_org_id uuid, p_quotation_id uuid, p_items jsonb) returns jsonb
language plpgsql stable set search_path to 'public' as $$
declare
  v_out jsonb := '[]'::jsonb;
  v_seen text[] := '{}';
  e jsonb; n bigint;
  v_type item_type; v_item uuid; v_qty integer; v_name text;
  v_old public.quotation_items;
  v_cat_name text; v_cat_price numeric; v_price numeric;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'quotation: at least one item is required';
  end if;
  if jsonb_array_length(p_items) > 100 then
    raise exception 'quotation: at most 100 items';
  end if;

  for e, n in select value, ordinality from jsonb_array_elements(p_items) with ordinality loop
    v_type := (e ->> 'item_type')::item_type;
    v_item := (e ->> 'item_id')::uuid;
    v_qty := (e ->> 'qty')::integer;
    v_old := null; v_cat_name := null; v_cat_price := null;
    if v_type is null then
      raise exception 'quotation: line % needs an item type', n;
    end if;
    if v_qty is null or v_qty <= 0 then
      raise exception 'quotation: line % needs a positive qty', n;
    end if;

    if v_item is not null then
      if format('%s:%s', v_type, v_item) = any (v_seen) then
        raise exception 'quotation: the same item is on two lines; use one line with the full quantity';
      end if;
      v_seen := v_seen || format('%s:%s', v_type, v_item);
      select * into v_old from public.quotation_items
       where quotation_id = p_quotation_id and item_type = v_type and item_id = v_item
       order by sort_order limit 1;
    end if;
    -- a quote-only line is found by its id: either unchanged, or now being matched to a catalogue item
    if v_old.id is null and e ->> 'id' is not null then
      select * into v_old from public.quotation_items
       where quotation_id = p_quotation_id and id = (e ->> 'id')::uuid and item_id is null;
    end if;

    if v_old.id is not null and v_old.item_id is not distinct from v_item then
      v_cat_price := v_old.catalog_price;
    elsif v_item is not null then
      -- (an edit adds only active items, as before; create accepts what a lead asked for)
      if v_type = 'product' then
        select name, price into v_cat_name, v_cat_price from public.products
         where id = v_item and org_id = p_org_id and (is_active or p_quotation_id is null);
      else
        select name, price into v_cat_name, v_cat_price from public.spares
         where id = v_item and org_id = p_org_id and (is_active or p_quotation_id is null);
      end if;
      if v_cat_price is null then
        raise exception 'quotation: item % not found or not active', v_item;
      end if;
    end if;

    v_price := round(coalesce((e ->> 'price')::numeric, v_old.price, v_cat_price), 2);
    v_name := coalesce(nullif(btrim(e ->> 'name'), ''), v_old.name, v_cat_name);
    if v_name is null or length(v_name) > 200 then
      raise exception 'quotation: line % needs a name of up to 200 characters', n;
    end if;
    if v_price is null or v_price = 'NaN'::numeric or (v_price <= 0 and v_price is distinct from v_cat_price) then
      raise exception 'quotation: "%" needs a price above 0', v_name;
    end if;

    v_out := v_out || jsonb_build_object(
      'item_type', v_type, 'item_id', v_item, 'name', v_name, 'qty', v_qty, 'price', v_price, 'catalog_price', v_cat_price,
      'details', case when coalesce(jsonb_typeof(e -> 'details'), 'null') = 'null' then coalesce(v_old.details, '{}'::jsonb)
                      else public._clean_quote_content(e -> 'details', 'line') end);
  end loop;
  return v_out;
end;
$$;

-- Price cuts + discount together stay within the discount limit (owner 2026-12-26). A raised line does not
-- offset a lowered one. What is left for the discount always fits create_sale's own limit. Returns the subtotal.
create function public._check_quotation_pricing(p_org_id uuid, p_lines jsonb, p_discount numeric, p_reason text) returns numeric
language plpgsql stable set search_path to 'public' as $$
declare
  v_max numeric := coalesce((select discount_admin_max from public.settings where org_id = p_org_id), 10);
  v_subtotal numeric; v_base numeric; v_cut numeric; v_allowed numeric;
begin
  select sum(x.price * x.qty), sum(coalesce(x.catalog_price, x.price) * x.qty), sum(greatest(x.catalog_price - x.price, 0) * x.qty)
    into v_subtotal, v_base, v_cut
    from jsonb_to_recordset(p_lines) as x(price numeric, catalog_price numeric, qty integer);
  v_cut := coalesce(v_cut, 0);
  v_allowed := trunc(v_base * v_max / 100, 2);
  if p_discount < 0 or p_discount = 'NaN'::numeric then
    raise exception 'quotation discount cannot be negative';
  end if;
  if v_cut + p_discount > v_allowed then
    raise exception 'quotation discount % (price cuts % included) is more than % percent of the subtotal (max %)', v_cut + p_discount, v_cut, v_max, v_allowed;
  end if;
  if p_discount > 0 and btrim(coalesce(p_reason, '')) = '' then
    raise exception 'quotation discount needs a reason';
  end if;
  return v_subtotal;
end;
$$;

create function public._insert_quotation_lines(p_org_id uuid, p_quotation_id uuid, p_lines jsonb) returns void
language sql set search_path to 'public' as $$
  insert into public.quotation_items (org_id, quotation_id, item_type, item_id, name, qty, price, catalog_price, details, sort_order)
  select p_org_id, p_quotation_id, (e ->> 'item_type')::item_type, (e ->> 'item_id')::uuid, e ->> 'name', (e ->> 'qty')::integer,
         (e ->> 'price')::numeric, (e ->> 'catalog_price')::numeric, e -> 'details', n
    from jsonb_array_elements(p_lines) with ordinality as t(e, n)
$$;

-- A fixed ₹ advance cannot be more than what the customer pays (GST on top included).
create function public._check_quote_advance(p_quotation_id uuid) returns void
language plpgsql stable set search_path to 'public' as $$
declare v_adv jsonb; v_payable numeric;
begin
  select q.content -> 'advance',
         round(q.total * (1 + case when q.gst_inclusive is false and not q.no_gst then coalesce(s.gst_rate, 0) else 0 end / 100), 2)
    into v_adv, v_payable
    from public.quotations q left join public.settings s on s.org_id = q.org_id where q.id = p_quotation_id;
  if v_adv ->> 'type' = 'amount' and (v_adv ->> 'value')::numeric > v_payable then
    raise exception 'quotation advance % is more than the total %', v_adv ->> 'value', v_payable;
  end if;
end;
$$;

-- 2 / 3 -----------------------------------------------------------------------------------------
create or replace function public._trg_quotation_locked()
returns trigger language plpgsql set search_path to 'public' as $$
begin
  if tg_table_name = 'quotations' then
    if old.status <> 'open'
       and (new.total is distinct from old.total
            or new.discount_amount is distinct from old.discount_amount
            or new.discount_reason is distinct from old.discount_reason
            or new.content is distinct from old.content) then
      raise exception 'quotation % is %, its amount can no longer change', old.id, old.status;
    end if;
    -- quote-line-pricing: a bill line needs a real catalogue item (stock, warranty, serials).
    if new.status = 'converted' and old.status <> 'converted'
       and exists (select 1 from public.quotation_items qi where qi.quotation_id = new.id and qi.item_id is null) then
      raise exception 'quotation % has items that are not in the catalogue; match or add them before converting to a sale', new.id;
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

drop function public.update_quotation(uuid, jsonb, numeric, text, date, text);
create or replace function public.update_quotation(
  p_quotation_id uuid,
  p_items jsonb,
  p_discount_amount numeric,
  p_discount_reason text,
  p_valid_until date,
  p_reason text,
  p_content jsonb default null
) returns void
 language plpgsql security definer set search_path to 'public' as $$
declare
  v_q public.quotations;
  v_items_before jsonb;
  v_items_after jsonb;
  v_content jsonb;
  v_subtotal numeric(12, 2) := 0;
  v_discount numeric(12, 2) := coalesce(p_discount_amount, 0);
begin
  if not public.is_sales_staff() then
    raise exception 'update_quotation: only sales staff may edit a quotation';
  end if;
  if btrim(coalesce(p_reason, '')) = '' then
    raise exception 'update_quotation: a reason for the change is required';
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

  select coalesce(jsonb_agg(jsonb_build_object('item_type', item_type, 'item_id', item_id, 'name', name, 'qty', qty, 'price', price,
                                               'catalog_price', catalog_price, 'details', details) order by sort_order, created_at), '[]'::jsonb)
    into v_items_before from public.quotation_items where quotation_id = p_quotation_id;

  v_items_after := public._resolve_quotation_lines(v_q.org_id, p_quotation_id, p_items);
  v_subtotal := public._check_quotation_pricing(v_q.org_id, v_items_after, v_discount, p_discount_reason);
  -- An old browser tab sends no content: keep what is stored.
  v_content := case when p_content is null then v_q.content else public._clean_quote_content(p_content, 'quote') end;

  delete from public.quotation_items where quotation_id = p_quotation_id;
  perform public._insert_quotation_lines(v_q.org_id, p_quotation_id, v_items_after);

  update public.quotations
     set total = v_subtotal - v_discount,
         discount_amount = v_discount,
         discount_reason = case when v_discount > 0 then btrim(p_discount_reason) end,
         valid_until = p_valid_until,
         content = v_content
   where id = p_quotation_id;
  perform public._check_quote_advance(p_quotation_id);

  insert into public.quotation_revisions (org_id, quotation_id, reason, old_total, new_total, old_discount, new_discount,
                                          old_valid_until, new_valid_until, items_before, items_after, content_before, content_after)
  values (v_q.org_id, p_quotation_id, btrim(p_reason), v_q.total, v_subtotal - v_discount, v_q.discount_amount, v_discount,
          v_q.valid_until, p_valid_until, v_items_before, v_items_after, v_q.content, v_content);
end;
$$;
revoke all on function public.update_quotation(uuid, jsonb, numeric, text, date, text, jsonb) from public, anon;
grant execute on function public.update_quotation(uuid, jsonb, numeric, text, date, text, jsonb) to authenticated, service_role;

drop function public.create_quotation(uuid, uuid, date, jsonb, uuid, boolean, boolean, numeric, text);
CREATE OR REPLACE FUNCTION public.create_quotation(p_org_id uuid, p_customer_id uuid, p_valid_until date, p_items jsonb, p_lead_id uuid DEFAULT NULL::uuid, p_gst_inclusive boolean DEFAULT NULL::boolean, p_no_gst boolean DEFAULT NULL::boolean, p_discount_amount numeric DEFAULT 0, p_discount_reason text DEFAULT NULL::text, p_content jsonb DEFAULT NULL::jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_quotation_id uuid;
  v_total numeric(12, 2) := 0;
  v_lines jsonb;
  v_content jsonb;
  v_lead_id uuid := p_lead_id;
  v_discount numeric(12, 2) := coalesce(p_discount_amount, 0);
begin
  -- SECURITY DEFINER since quote-line-pricing (staff can no longer write quotation_items directly).
  if not public.is_sales_staff() or p_org_id is distinct from public.current_org_id() then
    raise exception 'create_quotation: only sales staff may create a quotation';
  end if;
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

  v_lines := public._resolve_quotation_lines(p_org_id, null, p_items);
  v_total := public._check_quotation_pricing(p_org_id, v_lines, v_discount, p_discount_reason);
  v_content := public._clean_quote_content(p_content, 'quote');
  perform public._insert_quotation_lines(p_org_id, v_quotation_id, v_lines);

  update public.quotations
    set total = v_total - v_discount,
        discount_amount = v_discount,
        discount_reason = case when v_discount > 0 then btrim(p_discount_reason) end,
        content = v_content
    where id = v_quotation_id;
  perform public._check_quote_advance(v_quotation_id);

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
revoke all on function public.create_quotation(uuid, uuid, date, jsonb, uuid, boolean, boolean, numeric, text, jsonb) from public, anon;
grant execute on function public.create_quotation(uuid, uuid, date, jsonb, uuid, boolean, boolean, numeric, text, jsonb) to authenticated, service_role;

drop function public._check_quotation_discount(uuid, numeric, numeric, text);

-- internal: only the two functions above call these
revoke all on function public._trg_quotation_locked() from public, anon, authenticated;
revoke all on function public._clean_quote_content(jsonb, text) from public, anon, authenticated;
revoke all on function public._resolve_quotation_lines(uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public._check_quotation_pricing(uuid, jsonb, numeric, text) from public, anon, authenticated;
revoke all on function public._insert_quotation_lines(uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public._check_quote_advance(uuid) from public, anon, authenticated;

notify pgrst, 'reload schema';

commit;
