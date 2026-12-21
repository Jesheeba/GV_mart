-- Rollback of 20270223100000_customer_cards.sql (new objects only; the app must be on the previous build first).
drop function if exists public.customer_card_list(text, jsonb, integer, integer);
drop function if exists public.customer_card_counts();
drop function if exists public._customer_card_facts(uuid, date);
drop function if exists public._customer_card_keys();
alter table public.settings drop column if exists customer_inactive_months;
delete from supabase_migrations.schema_migrations where version = '20270223100000';
