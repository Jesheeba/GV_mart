-- Rollback for 20270329100000_accounts_upgrade.sql (build-docs/features/accounts-*.md).
-- Roll back the app first (its Accounts screens call these functions).
-- LOST: every fixed asset, expense class overrides, category classes, bill photo links. Expenses moved to assets come back
-- as expenses, so no spending disappears. Categories added by the seed stay (expenses may use them).
-- The accounts-bills bucket stays when it holds files; its policies go.
drop function public.report_accounts(date, date);
drop function public.report_accounts_expenses(date, date);
drop function public.report_fixed_assets();
drop function public._accounts_items(uuid, date, date);
drop function public._accounts_expense_lines(uuid, date, date);
drop function public._asset_costs(uuid, date, date);
drop function public._asset_written_off(numeric, numeric, integer, integer);
drop function public.remove_fixed_asset(uuid);
drop function public.convert_expense_to_asset(uuid, text, text, date, integer, numeric, text);
update public.expenses set voided_at = null, voided_by = null, void_reason = null
  where id in (select source_expense_id from public.fixed_assets where source_expense_id is not null);
drop table public.fixed_assets;
drop policy accounts_bills_storage_insert on storage.objects;
drop policy accounts_bills_storage_select on storage.objects;
drop function public.void_expense(uuid, text);
drop function public.update_expense(uuid, uuid, numeric, date, text, text, text, text, text);
drop function public._editable_expense(uuid);
drop policy expenses_insert_ops on public.expenses;
create policy expenses_write_ops on public.expenses for all
  using (org_id = public.current_org_id() and public.is_ops_staff())
  with check (org_id = public.current_org_id() and public.is_ops_staff());
alter table public.expenses drop column cost_centre, drop column nature, drop column behaviour, drop column bill_path;
drop function public.set_expense_category_class(uuid, text, text, text, text);
create or replace function public.seed_system_expense_categories(p_org_id uuid)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.expense_categories (org_id, name, is_system, enum_value)
  values
    (p_org_id, 'Marketing Expenses', true, 'marketing'),
    (p_org_id, 'Stationery', true, 'stationery'),
    (p_org_id, 'Salary', true, 'salary'),
    (p_org_id, 'Petrol', true, 'petrol'),
    (p_org_id, 'Purchase', true, 'purchase'),
    (p_org_id, 'Other', true, 'other'),
    (p_org_id, 'Rent', true, 'rent'),
    (p_org_id, 'Electricity', true, 'electricity'),
    (p_org_id, 'Parking', true, 'parking'),
    (p_org_id, 'Ad Campaign', true, 'ad_campaign'),
    (p_org_id, 'Video Generation', true, 'video_generation'),
    (p_org_id, 'Incentives', true, null)
  on conflict (org_id, lower(name)) do nothing;
$$;
revoke execute on function public.seed_system_expense_categories(uuid) from public, anon, authenticated;
drop function public._expense_category_defaults();
alter table public.expense_categories
  drop column main_group, drop column cost_centre, drop column nature, drop column behaviour, drop column is_classified;
