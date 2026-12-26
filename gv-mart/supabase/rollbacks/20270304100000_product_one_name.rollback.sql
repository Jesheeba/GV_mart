-- Rolls back 20270304100000_product_one_name. Put the previous UI back first: the new one saves products without brand/model.
-- Products, brands and models already created stay (all rows are valid for the old UI).
drop function if exists public.quick_add_item(public.item_type, text, numeric, text, public.brand_category, uuid, integer, integer);
drop trigger if exists products_fill_brand_model on public.products;
drop function if exists public._products_fill_brand_model();
drop function if exists public._name_words(text);
notify pgrst, 'reload schema';
