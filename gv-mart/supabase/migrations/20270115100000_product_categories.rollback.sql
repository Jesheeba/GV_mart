-- Rollback for 20270115100000_product_categories.sql. Removes the category list and the product link.
-- Product line (products.category enum) is untouched by both files.
drop trigger if exists seed_product_categories_on_org on public.organizations;
drop function if exists public.trg_seed_product_categories();
drop function if exists public.seed_product_categories(uuid);
drop index if exists public.products_product_category_id_idx;
alter table public.products drop constraint if exists products_product_category_fkey;
alter table public.products drop column if exists product_category_id;
drop table if exists public.product_categories;
