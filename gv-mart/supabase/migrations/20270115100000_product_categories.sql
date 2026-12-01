-- Product categories (2026-11-30, build-docs/features/product-categories.md, Phase 1).
--
-- A per-business list (Domestic RO, Commercial RO, Softener, ...) that the
-- master can extend. It sits NEXT TO products.category (the brand_category
-- enum RO / AC / Inverter / Battery, shown as "Product line"), which keeps
-- driving technician skills, incentives, complaint types, the WA bot and
-- segments — none of that is touched here.
-- Pattern copied from lead_sources (20261005130000).

create table public.product_categories (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  name text not null,
  is_default boolean not null default false,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint product_categories_name_check check (btrim(name) <> '' and char_length(name) <= 60 and name = btrim(name)),
  -- (id, org_id) lets products reference a category of its OWN org only (composite FK below).
  constraint product_categories_id_org_key unique (id, org_id)
);

-- "Softener" and "softener" are the same category.
create unique index product_categories_org_name_key on public.product_categories (org_id, lower(name));

alter table public.product_categories enable row level security;

create policy product_categories_select_org on public.product_categories for select
  using (org_id = public.current_org_id());
-- Defaults (is_default) can be renamed or switched off, never deleted. Done in RLS + column grants rather
-- than a trigger, so an organisation delete (cascade, which bypasses RLS) still cleans them up.
create policy product_categories_insert_master on public.product_categories for insert
  with check (org_id = public.current_org_id() and public.is_master());
create policy product_categories_update_master on public.product_categories for update
  using (org_id = public.current_org_id() and public.is_master())
  with check (org_id = public.current_org_id() and public.is_master());
create policy product_categories_delete_master on public.product_categories for delete
  using (org_id = public.current_org_id() and public.is_master() and not is_default);

revoke all on public.product_categories from public, anon, authenticated;
grant select, delete on public.product_categories to authenticated;
-- Clients can't set is_default (only the seed can), so a master can't mint or un-mark a default.
grant insert (org_id, name, is_active) on public.product_categories to authenticated;
grant update (name, is_active) on public.product_categories to authenticated;

create trigger set_updated_at before update on public.product_categories
  for each row execute function public.set_updated_at();
create trigger audit_product_categories after insert or update or delete on public.product_categories
  for each row execute function public.audit_master_change();

create or replace function public.seed_product_categories(p_org_id uuid)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.product_categories (org_id, name, is_default)
  values
    (p_org_id, 'Domestic RO', true),
    (p_org_id, 'Commercial RO', true),
    (p_org_id, 'Softener', true),
    (p_org_id, 'Multi Grade Filter', true),
    (p_org_id, 'Scale Remover', true),
    (p_org_id, 'Water Conditioner', true),
    (p_org_id, 'Water Ionizer', true)
  on conflict (org_id, lower(name)) do nothing;
$$;
revoke execute on function public.seed_product_categories(uuid) from public, anon, authenticated;

select public.seed_product_categories(id) from public.organizations;

create or replace function public.trg_seed_product_categories()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.seed_product_categories(new.id);
  return new;
end;
$$;
revoke execute on function public.trg_seed_product_categories() from public, anon, authenticated;

create trigger seed_product_categories_on_org after insert on public.organizations
  for each row execute function public.trg_seed_product_categories();

-- Nullable: the existing products start as "Not set". The composite FK makes a
-- category from another org impossible. NO ACTION (not RESTRICT) blocks deleting a
-- category that products still use, while an organisation delete — which removes the
-- products in the same statement — still goes through.
alter table public.products add column product_category_id uuid;
alter table public.products
  add constraint products_product_category_fkey
  foreign key (product_category_id, org_id) references public.product_categories (id, org_id);
create index products_product_category_id_idx on public.products (product_category_id) where product_category_id is not null;
