-- product-one-name (build-docs/features/product-one-name.md, owner approved 2026-12-24).
--
-- 1. products.name is the one full name (product + model + brand). brand_id / model_id stay (NOT NULL; tickets,
--    reports, customer app and WhatsApp segments read them) and are filled here from the name:
--      brand = the org brand whose name appears as whole words in the product name (longest wins),
--              else the hidden "... (spreadsheet import)" placeholder brand;
--      model = same text as the product name.
--    A caller that still sends both ids on insert keeps them, so the UI before this change goes on working.
-- 2. quick_add_item: "+ Add product / spare" from any office picker, without widening products/spares RLS.
--    Everything (brand, model, item, opening stock) is one transaction.

create or replace function public._name_words(p_text text)
returns text language sql immutable set search_path = public
as $$ select ' ' || btrim(regexp_replace(lower(coalesce(p_text, '')), '[[:space:][:punct:]]+', ' ', 'g')) || ' ' $$;

revoke all on function public._name_words(text) from public, anon;
grant execute on function public._name_words(text) to authenticated;

-- SECURITY INVOKER on purpose: only a master (RLS) or a definer RPC can write products, and both may write brands/models.
create or replace function public._products_fill_brand_model()
returns trigger language plpgsql set search_path = public
as $$
declare
  v_brand uuid;
  v_model uuid;
begin
  if tg_op = 'INSERT' then
    if new.brand_id is not null and new.model_id is not null then
      return new;
    end if;
  elsif new.name is not distinct from old.name
     or new.brand_id is distinct from old.brand_id
     or new.model_id is distinct from old.model_id then
    return new; -- not a rename, or brand/model set by hand
  end if;

  new.name := regexp_replace(btrim(new.name), '\s+', ' ', 'g');

  select b.id into v_brand
    from public.brands b
   where b.org_id = new.org_id
     and b.name !~* '\(spreadsheet import\)\s*$'
     and btrim(public._name_words(b.name)) <> ''
     and position(public._name_words(b.name) in public._name_words(new.name)) > 0
   order by length(b.name) desc, b.created_at
   limit 1;
  if v_brand is null then
    -- one placeholder per org, even when two products are saved at the same moment
    perform pg_advisory_xact_lock(hashtextextended(new.org_id::text || ':placeholder_brand', 0));
    select b.id into v_brand from public.brands b
     where b.org_id = new.org_id and b.name ~* '\(spreadsheet import\)\s*$'
     order by b.created_at limit 1;
  end if;
  if v_brand is null then
    insert into public.brands (org_id, name, category)
    values (new.org_id, 'RO (spreadsheet import)', new.category) returning id into v_brand;
  end if;

  -- Rename: keep the model row (old tickets point at it) when no other product shares it.
  if tg_op = 'UPDATE' and not exists (select 1 from public.products p where p.model_id = old.model_id and p.id <> old.id) then
    update public.models set name = new.name, brand_id = v_brand where id = old.model_id;
    v_model := old.model_id;
  else
    select m.id into v_model from public.models m
     where m.org_id = new.org_id and m.brand_id = v_brand and lower(m.name) = lower(new.name)
     order by m.created_at limit 1;
    if v_model is null then
      insert into public.models (org_id, brand_id, name) values (new.org_id, v_brand, new.name) returning id into v_model;
    end if;
  end if;

  new.brand_id := v_brand;
  new.model_id := v_model;
  return new;
end;
$$;
revoke all on function public._products_fill_brand_model() from public, anon, authenticated;

drop trigger if exists products_fill_brand_model on public.products;
create trigger products_fill_brand_model before insert or update of name on public.products
  for each row execute function public._products_fill_brand_model();

create or replace function public.quick_add_item(
  p_item_type public.item_type,
  p_name text,
  p_price numeric,
  p_hsn_code text default null,
  p_category public.brand_category default null,
  p_product_category_id uuid default null,
  p_warranty_months integer default null,
  p_opening_stock integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org uuid := public.current_org_id();
  v_name text := regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g');
  v_hsn text := nullif(btrim(coalesce(p_hsn_code, '')), '');
  v_id uuid;
  v_row jsonb;
begin
  if v_org is null or not (public.is_ops_staff() or public.is_sales_staff()) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  -- Stock out of nothing stays with the owner (decision 2026-12-21).
  if p_opening_stock is not null and not public.is_master() then
    raise exception 'only the owner can add opening stock' using errcode = '42501';
  end if;
  if p_item_type is null or p_item_type not in ('product', 'spare') then
    raise exception 'item type must be product or spare' using errcode = '22023';
  end if;
  if length(v_name) = 0 or length(v_name) > 120 then
    raise exception 'name must be 1-120 characters' using errcode = '22023';
  end if;
  -- 'NaN'::numeric compares greater than every number, so it needs its own check.
  if p_price is null or p_price = 'NaN'::numeric or p_price < 1 then
    raise exception 'price must be at least 1' using errcode = '22023';
  end if;
  if v_hsn is not null and v_hsn !~ '^\d{4,8}$' then
    raise exception 'HSN must be 4-8 digits' using errcode = '22023';
  end if;
  if p_opening_stock is not null and p_opening_stock < 1 then
    raise exception 'opening stock must be at least 1' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_org::text || ':' || p_item_type::text || ':' || lower(v_name), 0));

  if p_item_type = 'product' then
    if p_category is null then
      raise exception 'product line required' using errcode = '22023';
    end if;
    if p_warranty_months is not null and p_warranty_months < 1 then
      raise exception 'warranty must be at least 1 month' using errcode = '22023';
    end if;
    if p_product_category_id is not null and not exists (
      select 1 from public.product_categories c where c.id = p_product_category_id and c.org_id = v_org and c.is_active
    ) then
      raise exception 'category not found' using errcode = '22023';
    end if;
    if exists (select 1 from public.products p
                where p.org_id = v_org and lower(regexp_replace(btrim(p.name), '\s+', ' ', 'g')) = lower(v_name)) then
      raise exception 'item already exists' using errcode = '23505';
    end if;
    insert into public.products (org_id, name, category, product_category_id, price, hsn_code, warranty_months)
    values (v_org, v_name, p_category, p_product_category_id, p_price, v_hsn, coalesce(p_warranty_months, 12))
    returning id into v_id;
    select to_jsonb(p) into v_row from public.products p where p.id = v_id;
  else
    -- one-off spares typed by technicians are not catalogue items (20270218100000)
    if exists (select 1 from public.spares s
                where s.org_id = v_org and s.added_by_technician is null
                  and lower(regexp_replace(btrim(s.name), '\s+', ' ', 'g')) = lower(v_name)) then
      raise exception 'item already exists' using errcode = '23505';
    end if;
    insert into public.spares (org_id, name, price, hsn_code) values (v_org, v_name, p_price, v_hsn) returning id into v_id;
    select to_jsonb(s) into v_row from public.spares s where s.id = v_id;
  end if;

  if p_opening_stock is not null then
    insert into public.inventory (org_id, item_type, item_id, location, stock_qty)
    values (v_org, p_item_type, v_id, 'warehouse', p_opening_stock);
    insert into public.inventory_movements (org_id, item_type, item_id, change_qty, reason)
    values (v_org, p_item_type, v_id, p_opening_stock, 'manual_adjustment');
  end if;
  return v_row;
end;
$$;
revoke all on function public.quick_add_item(public.item_type, text, numeric, text, public.brand_category, uuid, integer, integer) from public, anon;
grant execute on function public.quick_add_item(public.item_type, text, numeric, text, public.brand_category, uuid, integer, integer) to authenticated;

notify pgrst, 'reload schema';
