-- Rollback of 20270323100000_quote_templates. Deletes every product template, saved clause and the default advance.
-- Quotations keep their own copy. The app hides its screens again once the columns are gone.
begin;
drop table public.quote_clauses;
alter table public.settings drop constraint settings_quote_advance_valid, drop column quote_advance_type, drop column quote_advance_value;
drop trigger products_clean_quote_template on public.products;
drop function public._trg_clean_quote_template();
alter table public.products drop column quote_template;
notify pgrst, 'reload schema';
commit;
