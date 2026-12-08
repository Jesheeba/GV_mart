-- Rollback for 20270209100000_used_stock. Drops the used-stock tables (their rows: units, history, parts) and functions.
-- Stock moved by refurbish/strip stays as it is (inventory + inventory_movements rows with reason used_unit_*), and
-- bills made by sell_used_unit stay as normal bills. Payout tasks (ref_type used_unit_exchange_payout) stay as tasks.
begin;
drop trigger if exists zz_sale_cancel_used_units on public.sale_cancellations;
drop trigger if exists zz_trade_in_to_used_unit on public.trade_ins;
drop function if exists public._trg_sale_cancel_used_units();
drop function if exists public._trg_trade_in_to_used_unit();
drop function if exists public.add_used_unit(text, text, numeric, text, uuid, text);
drop function if exists public.start_used_refurbish(uuid, text);
drop function if exists public.add_used_unit_parts(uuid, jsonb, text);
drop function if exists public.mark_used_unit_ready(uuid, numeric, integer, text);
drop function if exists public.sell_used_unit(uuid, uuid, jsonb);
drop function if exists public.scrap_used_unit(uuid, text);
drop function if exists public.strip_used_unit(uuid, text, jsonb);
drop function if exists public._used_unit_parts_input(uuid, jsonb, text);
drop function if exists public._used_unit_master(uuid);
drop function if exists public._used_unit_lock(uuid, text, text[]);
drop function if exists public._used_unit_event(public.used_units, text, text);
drop table if exists public.used_unit_parts;
drop table if exists public.used_unit_events;
drop table if exists public.used_units;
alter table public.settings drop constraint if exists settings_refurb_warranty_months_chk;
alter table public.settings drop column if exists refurb_warranty_months;
delete from supabase_migrations.schema_migrations where version = '20270209100000';
commit;
