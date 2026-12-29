-- Accounts upgrade, release 1 (build-docs/PLAN.md "Accounts upgrade", approved 2026-12-28).
--  1. expense groups and classes (Sales/Service/Common, Direct/Indirect, Fixed/Variable) + correct / remove an expense
--  2. fixed assets with straight-line monthly depreciation, calculated on read
--  3. report_accounts / report_accounts_expenses: the one source for every Accounts screen
-- Additive. No existing report, bill or salary function is re-issued.

-- ── 1a. Category classes ───────────────────────────────────────────────────────────────────────────────────────────
alter table public.expense_categories
  add column main_group text not null default 'other' check (main_group in
    ('employee', 'travel', 'office', 'rent_utilities', 'marketing', 'repair', 'professional', 'other')),
  add column cost_centre text not null default 'common' check (cost_centre in ('sales', 'service', 'common')),
  add column nature text not null default 'indirect' check (nature in ('direct', 'indirect')),
  add column behaviour text not null default 'fixed' check (behaviour in ('fixed', 'variable')),
  add column is_classified boolean not null default false;
comment on column public.expense_categories.is_classified is 'false = still on the default class; Accounts asks the master to check it.';

-- Classes by category name, for this org's existing categories and for new organisations.
create function public._expense_category_defaults()
returns table(name text, enum_value public.expense_category, is_system boolean, main_group text, cost_centre text, nature text, behaviour text)
language sql immutable set search_path = public as $$
  values
    ('Salary', 'salary'::public.expense_category, true, 'employee', 'common', 'indirect', 'fixed'),
    ('Incentives', null, true, 'employee', 'common', 'indirect', 'variable'),
    ('Petrol', 'petrol', true, 'travel', 'service', 'direct', 'variable'),
    ('Parking', 'parking', true, 'travel', 'service', 'direct', 'variable'),
    ('Stationery', 'stationery', true, 'office', 'common', 'indirect', 'fixed'),
    ('Rent', 'rent', true, 'rent_utilities', 'common', 'indirect', 'fixed'),
    ('Electricity', 'electricity', true, 'rent_utilities', 'common', 'indirect', 'fixed'),
    ('Marketing Expenses', 'marketing', true, 'marketing', 'sales', 'indirect', 'fixed'),
    ('Ad Campaign', 'ad_campaign', true, 'marketing', 'sales', 'indirect', 'fixed'),
    ('Video Generation', 'video_generation', true, 'marketing', 'sales', 'indirect', 'fixed'),
    ('Purchase', 'purchase', true, 'other', 'common', 'direct', 'variable'),
    ('Other', 'other', true, 'other', 'common', 'indirect', 'fixed'),
    ('Staff Welfare', null, false, 'employee', 'common', 'indirect', 'fixed'),
    ('Two-wheeler Maintenance', null, false, 'travel', 'service', 'direct', 'variable'),
    ('Mobile', null, false, 'office', 'common', 'indirect', 'fixed'),
    ('Internet & Software', null, false, 'office', 'common', 'indirect', 'fixed'),
    ('Housekeeping', null, false, 'rent_utilities', 'common', 'indirect', 'fixed'),
    ('Repairs', null, false, 'repair', 'common', 'indirect', 'fixed'),
    ('Auditor Fees', null, false, 'professional', 'common', 'indirect', 'fixed'),
    ('Bank Charges', null, false, 'professional', 'common', 'indirect', 'fixed'),
    ('Loan Interest', null, false, 'professional', 'common', 'indirect', 'fixed'),
    ('Insurance', null, false, 'professional', 'common', 'indirect', 'fixed'),
    ('Courier', null, false, 'other', 'common', 'indirect', 'variable')
$$;
revoke all on function public._expense_category_defaults() from public, anon, authenticated;

create or replace function public.seed_system_expense_categories(p_org_id uuid)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.expense_categories (org_id, name, is_system, enum_value, main_group, cost_centre, nature, behaviour, is_classified)
  select p_org_id, d.name, d.is_system, d.enum_value, d.main_group, d.cost_centre, d.nature, d.behaviour, true
  from public._expense_category_defaults() d
  on conflict (org_id, lower(name)) do update
    set main_group = excluded.main_group, cost_centre = excluded.cost_centre, nature = excluded.nature,
        behaviour = excluded.behaviour, is_classified = true
    where not expense_categories.is_classified;
$$;
revoke execute on function public.seed_system_expense_categories(uuid) from public, anon, authenticated;

select public.seed_system_expense_categories(id) from public.organizations;

create function public.set_expense_category_class(p_id uuid, p_main_group text, p_cost_centre text, p_nature text, p_behaviour text)
returns public.expense_categories
language plpgsql security definer set search_path = public as $$
declare v_row public.expense_categories;
begin
  if public.current_org_id() is null or not coalesce(public.is_master(), false) then
    raise exception 'set_expense_category_class: master only';
  end if;
  update public.expense_categories
    set main_group = p_main_group, cost_centre = p_cost_centre, nature = p_nature, behaviour = p_behaviour, is_classified = true
    where id = p_id and org_id = public.current_org_id()
    returning * into v_row;
  if v_row.id is null then
    raise exception 'set_expense_category_class: category not found';
  end if;
  return v_row;
end;
$$;
revoke all on function public.set_expense_category_class(uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.set_expense_category_class(uuid, text, text, text, text) to authenticated;

-- ── 1b. Expense overrides, bill photo, correct / remove ────────────────────────────────────────────────────────────
alter table public.expenses
  add column cost_centre text check (cost_centre in ('sales', 'service', 'common')),
  add column nature text check (nature in ('direct', 'indirect')),
  add column behaviour text check (behaviour in ('fixed', 'variable')),
  add column bill_path text;
comment on column public.expenses.cost_centre is 'Null = the category''s class. Same for nature and behaviour.';

-- Clients could update or delete any expense row, which skips the void trail. They only ever insert; changes go through
-- the functions below (create_bill_entry and the salary functions are SECURITY DEFINER and unaffected).
drop policy expenses_write_ops on public.expenses;
create policy expenses_insert_ops on public.expenses for insert
  with check (org_id = public.current_org_id() and public.is_ops_staff() and voided_at is null and salary_id is null and ref_id is null);

-- The row, locked, if it may be changed by hand; otherwise an error that names the right screen.
create function public._editable_expense(p_id uuid)
returns public.expenses
language plpgsql security definer set search_path = public as $$
declare v public.expenses;
begin
  if public.current_org_id() is null or not coalesce(public.is_master(), false) then
    raise exception 'Only the master can change an expense';
  end if;
  select * into v from public.expenses where id = p_id and org_id = public.current_org_id() for update;
  if v.id is null then raise exception 'Expense not found'; end if;
  if v.voided_at is not null then raise exception 'This expense was already removed'; end if;
  if v.salary_id is not null then raise exception 'This is a posted salary. Reopen it in HR > Salary'; end if;
  if v.ref_id is not null then raise exception 'This is a supplier bill. Change it in Purchase'; end if;
  return v;
end;
$$;
revoke all on function public._editable_expense(uuid) from public, anon, authenticated;

create function public.update_expense(
  p_id uuid, p_category_id uuid, p_amount numeric, p_date date, p_note text default null,
  p_cost_centre text default null, p_nature text default null, p_behaviour text default null, p_bill_path text default null)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v public.expenses := public._editable_expense(p_id);
  v_cat public.expense_categories;
begin
  select * into v_cat from public.expense_categories where id = p_category_id and org_id = v.org_id;
  if v_cat.id is null then raise exception 'Choose a category'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Amount must be more than zero'; end if;
  if p_date is null then raise exception 'Choose a date'; end if;
  if p_bill_path is not null and split_part(p_bill_path, '/', 1) <> v.org_id::text then
    raise exception 'Bill photo must be stored in your organisation''s folder';
  end if;
  update public.expenses set
    category_id = v_cat.id,
    category = coalesce(v_cat.enum_value, 'other'),
    staff_id = case when v_cat.enum_value = 'salary' then staff_id end,
    amount = p_amount, date = p_date, note = nullif(btrim(p_note), ''),
    cost_centre = p_cost_centre, nature = p_nature, behaviour = p_behaviour, bill_path = p_bill_path
  where id = v.id;
end;
$$;
revoke all on function public.update_expense(uuid, uuid, numeric, date, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.update_expense(uuid, uuid, numeric, date, text, text, text, text, text) to authenticated;

create function public.void_expense(p_id uuid, p_reason text)
returns void
language plpgsql security definer set search_path = public as $$
declare v public.expenses := public._editable_expense(p_id);
begin
  if nullif(btrim(p_reason), '') is null then raise exception 'Give a reason'; end if;
  update public.expenses set voided_at = now(), voided_by = auth.uid(), void_reason = btrim(p_reason) where id = v.id;
end;
$$;
revoke all on function public.void_expense(uuid, text) from public, anon, authenticated;
grant execute on function public.void_expense(uuid, text) to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('accounts-bills', 'accounts-bills', false, 5242880, array['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])
on conflict (id) do nothing;
create policy accounts_bills_storage_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'accounts-bills' and (storage.foldername(name))[1] = public.current_org_id()::text and public.is_master());
create policy accounts_bills_storage_select on storage.objects for select to authenticated
  using (bucket_id = 'accounts-bills' and (storage.foldername(name))[1] = public.current_org_id()::text and public.is_master());

-- ── 2. Fixed assets ────────────────────────────────────────────────────────────────────────────────────────────────
create table public.fixed_assets (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  category text not null check (category in
    ('interior', 'furniture', 'computers', 'office_equipment', 'cctv', 'electrical', 'signage', 'vehicles', 'tools')),
  name text not null check (char_length(btrim(name)) between 1 and 200),
  purchase_date date not null,
  in_use_date date not null,
  cost numeric(12, 2) not null check (cost > 0),
  life_months integer not null check (life_months between 1 and 600),
  residual_value numeric(12, 2) not null default 0 check (residual_value >= 0),
  cost_centre text not null default 'common' check (cost_centre in ('sales', 'service', 'common')),
  bill_path text check (split_part(bill_path, '/', 1) = org_id::text),
  note text check (char_length(note) <= 500),
  source_expense_id uuid unique references public.expenses (id) on delete set null,
  disposed_on date,
  disposal_amount numeric(12, 2) check (disposal_amount >= 0),
  disposal_reason text,
  created_by uuid references public.profiles (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint fixed_assets_in_use_after_purchase check (in_use_date >= purchase_date),
  constraint fixed_assets_residual_within_cost check (residual_value <= cost),
  constraint fixed_assets_disposal check ((disposed_on is null) = (disposal_amount is null) and (disposed_on is null or disposed_on >= in_use_date))
);
create index fixed_assets_org_idx on public.fixed_assets (org_id);
alter table public.fixed_assets enable row level security;
revoke all on public.fixed_assets from public, anon, authenticated;
grant select, insert on public.fixed_assets to authenticated;
grant update (category, name, purchase_date, in_use_date, cost, life_months, residual_value, cost_centre, bill_path, note,
              disposed_on, disposal_amount, disposal_reason) on public.fixed_assets to authenticated;
create policy fixed_assets_select_master on public.fixed_assets for select
  using (org_id = public.current_org_id() and public.is_master());
create policy fixed_assets_insert_master on public.fixed_assets for insert
  with check (org_id = public.current_org_id() and public.is_master() and source_expense_id is null);
create policy fixed_assets_update_master on public.fixed_assets for update
  using (org_id = public.current_org_id() and public.is_master())
  with check (org_id = public.current_org_id() and public.is_master());
create trigger set_updated_at before update on public.fixed_assets for each row execute function public.set_updated_at();
create trigger audit_fixed_assets after insert or update or delete on public.fixed_assets
  for each row execute function public.audit_master_change();

-- Moves a logged expense into assets: the expense is removed and the asset made together, so the cost is never in both.
create function public.convert_expense_to_asset(
  p_expense_id uuid, p_category text, p_name text, p_in_use_date date, p_life_months integer,
  p_residual_value numeric default 0, p_cost_centre text default 'common')
returns uuid
language plpgsql security definer set search_path = public as $$
declare v public.expenses := public._editable_expense(p_expense_id); v_id uuid;
begin
  insert into public.fixed_assets (org_id, category, name, purchase_date, in_use_date, cost, life_months, residual_value, cost_centre, bill_path, note, source_expense_id)
  values (v.org_id, p_category, btrim(p_name), v.date, coalesce(p_in_use_date, v.date), v.amount, p_life_months, coalesce(p_residual_value, 0), p_cost_centre, v.bill_path, left(v.note, 500), v.id)
  returning id into v_id;
  update public.expenses set voided_at = now(), voided_by = auth.uid(), void_reason = 'Moved to assets' where id = v.id;
  return v_id;
end;
$$;
revoke all on function public.convert_expense_to_asset(uuid, text, text, date, integer, numeric, text) from public, anon, authenticated;
grant execute on function public.convert_expense_to_asset(uuid, text, text, date, integer, numeric, text) to authenticated;

-- For an asset entered by mistake (sold or scrapped = set disposed_on). A converted expense comes back.
create function public.remove_fixed_asset(p_id uuid)
returns void
language plpgsql security definer set search_path = public as $$
declare v public.fixed_assets;
begin
  if public.current_org_id() is null or not coalesce(public.is_master(), false) then
    raise exception 'Only the master can remove an asset';
  end if;
  delete from public.fixed_assets where id = p_id and org_id = public.current_org_id() returning * into v;
  if v.id is null then raise exception 'Asset not found'; end if;
  update public.expenses set voided_at = null, voided_by = null, void_reason = null where id = v.source_expense_id;
end;
$$;
revoke all on function public.remove_fixed_asset(uuid) from public, anon, authenticated;
grant execute on function public.remove_fixed_asset(uuid) to authenticated;

-- Depreciation written off after p_months whole months. Cumulative rounding, so the months always add up to cost - residual.
create function public._asset_written_off(p_cost numeric, p_residual numeric, p_life integer, p_months integer)
returns numeric language sql immutable set search_path = public as $$
  select round((p_cost - p_residual) * least(greatest(p_months, 0), p_life) / p_life, 2)
$$;
revoke all on function public._asset_written_off(numeric, numeric, integer, integer) from public, anon, authenticated;

-- Per asset: depreciation of a date range (whole months from the in-use month; part months by days) and any sale gain / loss.
create function public._asset_costs(p_org uuid, p_from date, p_to date)
returns table(asset_id uuid, cost_centre text, depreciation numeric, disposal_gain numeric)
language sql stable security definer set search_path = public as $$
  with a as (
    select f.*, date_trunc('month', f.in_use_date)::date as m0,
           case when f.disposed_on is null then f.life_months
                else least(f.life_months, (extract(year from age(date_trunc('month', f.disposed_on), date_trunc('month', f.in_use_date))) * 12
                     + extract(month from age(date_trunc('month', f.disposed_on), date_trunc('month', f.in_use_date))) + 1)::int) end as months
    from public.fixed_assets f where f.org_id = p_org
  )
  select a.id, a.cost_centre,
    coalesce((
      select round(sum((public._asset_written_off(a.cost, a.residual_value, a.life_months, k) - public._asset_written_off(a.cost, a.residual_value, a.life_months, k - 1))
                 * (least(p_to, m.m_end) - greatest(p_from, m.m_start) + 1) / (m.m_end - m.m_start + 1)), 2)
      from generate_series(1, a.months) k
      cross join lateral (select (a.m0 + make_interval(months => k - 1))::date as m_start, (a.m0 + make_interval(months => k))::date - 1 as m_end) m
      where m.m_start <= p_to and m.m_end >= p_from), 0),
    case when a.disposed_on between p_from and p_to
         then a.disposal_amount - (a.cost - public._asset_written_off(a.cost, a.residual_value, a.life_months, a.months)) else 0 end
  from a
$$;
revoke all on function public._asset_costs(uuid, date, date) from public, anon, authenticated;

create function public.report_fixed_assets()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_org uuid := public._report_org(); v_today date := (now() at time zone 'Asia/Kolkata')::date; v jsonb;
begin
  if not coalesce(public.is_master(), false) then raise exception 'not permitted: master only'; end if;
  select coalesce(jsonb_agg(to_jsonb(f) - 'org_id' || jsonb_build_object(
      'monthly', round((f.cost - f.residual_value) / f.life_months, 2),
      'months_used', w.used,
      'written_off', public._asset_written_off(f.cost, f.residual_value, f.life_months, w.used),
      'book_value', case when f.disposed_on is null then f.cost - public._asset_written_off(f.cost, f.residual_value, f.life_months, w.used) else 0 end)
    order by f.disposed_on nulls first, f.purchase_date desc, f.name), '[]'::jsonb) into v
  from public.fixed_assets f
  cross join lateral (select least(f.life_months, greatest(0, (extract(year from age(date_trunc('month', d.d), date_trunc('month', f.in_use_date))) * 12
      + extract(month from age(date_trunc('month', d.d), date_trunc('month', f.in_use_date))) + 1)::int)) as used
    from (select least(v_today, coalesce(f.disposed_on, v_today))::timestamp as d) d) w
  where f.org_id = v_org;
  return v;
end;
$$;
revoke all on function public.report_fixed_assets() from public, anon, authenticated;
grant execute on function public.report_fixed_assets() to authenticated;

-- ── 3a. Expense lines, classed ─────────────────────────────────────────────────────────────────────────────────────
-- One row per expense, except a posted technician salary, which is read as its parts (petrol + bike repair, mobile,
-- incentive, salary). Parts always add up to the posted amount; the salary part gives way first when deductions ate into it.
-- is_stock: supplier bills (whatever category was picked) and Purchase entries. Stock is a cost when it is sold.
create function public._accounts_expense_lines(p_org uuid, p_from date, p_to date)
returns table(expense_id uuid, date date, main_group text, category_id uuid, category_name text, cost_centre text, nature text, behaviour text,
              amount numeric, is_stock boolean, part text)
language sql stable security definer set search_path = public as $$
  with e as (
    select x.*, c.id as cat_id, c.name as cat_name, c.main_group, x.cost_centre as own_centre, x.nature as own_nature,
           c.cost_centre as cat_centre, c.nature as cat_nature, c.behaviour as cat_behaviour, pr.role,
           x.category = 'purchase' or exists (select 1 from public.purchase_bills b where b.id = x.ref_id) as stock,
           s.id is not null as split,
           least(x.amount, greatest(coalesce(s.petrol_amount, 0) + coalesce(s.maintenance_amount, 0), 0)) as p_travel,
           greatest(coalesce(s.recharge_amount, 0), 0) as raw_mobile,
           greatest(coalesce(s.incentives, 0), 0) as raw_incentive
    from public.expenses x
    left join public.expense_categories c on c.org_id = x.org_id
      and (c.id = x.category_id or (x.category_id is null and c.is_system and c.enum_value = x.category))
    left join public.salaries s on s.id = x.salary_id
    left join public.profiles pr on pr.id = x.staff_id
    where x.org_id = p_org and x.date between p_from and p_to and x.voided_at is null
  ),
  m as (select e.*, least(e.amount - e.p_travel, e.raw_mobile) as p_mobile from e),
  i as (select m.*, least(m.amount - m.p_travel - m.p_mobile, m.raw_incentive) as p_incentive from m)
  select i.id, i.date, i.main_group, i.cat_id, i.cat_name,
         coalesce(i.own_centre, case when i.category = 'salary' then case i.role when 'technician' then 'service' when 'sales_admin' then 'sales' end end, i.cat_centre, 'common'),
         coalesce(i.own_nature, case when i.category = 'salary' and i.role = 'technician' then 'direct' end, i.cat_nature, 'indirect'),
         coalesce(i.behaviour, i.cat_behaviour, 'fixed'), i.amount, i.stock, null
  from i where not i.split
  union all
  select i.id, i.date, v.grp, i.cat_id, i.cat_name, 'service', 'direct', v.beh, v.amt, false, v.part
  from i cross join lateral (values
    ('employee', 'fixed', i.amount - i.p_travel - i.p_mobile - i.p_incentive, 'salary'),
    ('employee', 'variable', i.p_incentive, 'incentive'),
    ('travel', 'variable', i.p_travel, 'travel'),
    ('office', 'fixed', i.p_mobile, 'mobile')) v(grp, beh, amt, part)
  where i.split and v.amt <> 0
$$;
revoke all on function public._accounts_expense_lines(uuid, date, date) from public, anon, authenticated;

create function public.report_accounts_expenses(p_from date, p_to date)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_org uuid := public._report_org(); v jsonb;
begin
  if not coalesce(public.is_master(), false) then raise exception 'not permitted: master only'; end if;
  if p_from is null or p_to is null or p_to < p_from then raise exception 'report_accounts_expenses: choose a valid period'; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', l.expense_id, 'part', l.part, 'date', l.date, 'main_group', coalesce(l.main_group, 'other'), 'category_id', l.category_id,
      'category_name', l.category_name, 'cost_centre', l.cost_centre, 'nature', l.nature, 'behaviour', l.behaviour, 'amount', l.amount,
      'is_stock', l.is_stock, 'note', e.note, 'staff_name', st.full_name, 'logged_by_name', lb.full_name, 'bill_path', e.bill_path,
      'own_cost_centre', e.cost_centre, 'own_nature', e.nature, 'own_behaviour', e.behaviour,
      'locked_by', case when e.salary_id is not null then 'salary' when e.ref_id is not null then 'bill' end)
    order by l.date desc, e.created_at desc, l.expense_id, l.part), '[]'::jsonb) into v
  from public._accounts_expense_lines(v_org, p_from, p_to) l
  join public.expenses e on e.id = l.expense_id
  left join public.profiles st on st.id = e.staff_id
  left join public.profiles lb on lb.id = e.logged_by;
  return v;
end;
$$;
revoke all on function public.report_accounts_expenses(date, date) from public, anon, authenticated;
grant execute on function public.report_accounts_expenses(date, date) to authenticated;

-- ── 3b. Revenue and cost of items sold ─────────────────────────────────────────────────────────────────────────────
-- Per revenue source, without GST, returns netted in their refund month (same bill set and cost rule as
-- report_sales_management). Bills holding an item with no cost price take the cost share of that source's other bills;
-- est_cost says how much of the cost is estimated that way, no_basis_rev the revenue that had nothing to go by.
create function public._accounts_items(p_org uuid, p_from date, p_to date)
returns table(pillar text, division text, revenue numeric, collected numeric, item_cost numeric, est_cost numeric, uncosted_bills bigint, no_basis_rev numeric)
language sql stable security definer set search_path = public as $$
  with w as (select public._report_ist_start(p_from) as f, public._report_ist_start(p_to + 1) as t),
  b as (
    select bb.invoice_id, bb.is_return, bb.total - bb.gst as net,
           bb.amount_paid - case when bb.total <> 0 then bb.amount_paid * bb.gst / bb.total else 0 end as paid,
           case when bb.class = 'service' then 'service' else bb.invoice_type::text end as pillar
    from w cross join lateral public._report_invoice_base(p_org, w.f, w.t) bb
  ),
  ln as (select l.* from w cross join lateral public._sales_mgmt_lines(p_org, w.f, w.t) l),
  bc as (
    select b.invoice_id, b.is_return, b.pillar, b.net, b.paid, coalesce(sum(ln.cost_total), 0) as cost,
           case when b.pillar in ('amc', 'rent') then true
                when b.pillar = 'service' then count(ln.invoice_id) filter (where ln.cost_total is null) = 0
                else count(ln.invoice_id) > 0 and count(ln.invoice_id) filter (where ln.cost_total is null) = 0 end as covered
    from b left join ln on ln.invoice_id = b.invoice_id and ln.is_return = b.is_return
    group by b.invoice_id, b.is_return, b.pillar, b.net, b.paid
  ),
  p as (
    select k.pillar, k.division, coalesce(sum(bc.net), 0) as rev, coalesce(sum(bc.paid), 0) as paid,
           coalesce(sum(bc.cost) filter (where bc.covered), 0) as cost,
           coalesce(sum(bc.net) filter (where bc.covered), 0) as cov_rev,
           coalesce(sum(bc.net) filter (where not bc.covered), 0) as unc_rev,
           count(*) filter (where not bc.covered) as unc
    from (values ('product', 'sales'), ('spare', 'sales'), ('service', 'service'), ('amc', 'service'), ('rent', 'service')) k(pillar, division)
    left join bc on bc.pillar = k.pillar
    group by k.pillar, k.division
  ),
  q as (select p.*, case when cov_rev > 0 and cost >= 0 then round(unc_rev * cost / cov_rev, 2) end as est from p)
  select pillar, division, round(rev, 2), round(paid, 2), round(cost + coalesce(est, 0), 2), coalesce(est, 0), unc,
         case when est is null then round(unc_rev, 2) else 0 end
  from q
$$;
revoke all on function public._accounts_items(uuid, date, date) from public, anon, authenticated;

-- ── 3c. The Accounts report ────────────────────────────────────────────────────────────────────────────────────────
create function public.report_accounts(p_from date, p_to date)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_org uuid := public._report_org();
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_running_month boolean;
  v_div jsonb; v_items jsonb; v_groups jsonb; v_attention jsonb;
  v_rev numeric; v_gifts numeric; v_var numeric; v_fixed numeric; v_expected numeric := 0;
  v_dep numeric; v_margin numeric; v_basis text := 'period'; v_be numeric; v_be_cash numeric;
  v_prev_from date; v_prev_to date; v_prev_rev numeric; v_prev_var numeric;
begin
  if not coalesce(public.is_master(), false) then raise exception 'not permitted: master only'; end if;
  if p_from is null or p_to is null or p_to < p_from then raise exception 'report_accounts: choose a valid period'; end if;
  v_running_month := p_from = date_trunc('month', v_today)::date and p_to = (p_from + interval '1 month')::date - 1;

  with it as materialized (select * from public._accounts_items(v_org, p_from, p_to)),
  gl as (
    select case when i.type in ('amc', 'rent') then 'service' else 'sales' end as division, coalesce(sum(g.cost), 0) as cost
    from public.gift_logs g left join public.invoices i on i.id = g.invoice_id
    where g.org_id = v_org and g.created_at >= public._report_ist_start(p_from) and g.created_at < public._report_ist_start(p_to + 1)
      and (g.invoice_id is null or not public._invoice_is_test(g.invoice_id))
    group by 1
  ),
  ex as materialized (select * from public._accounts_expense_lines(v_org, p_from, p_to) where not is_stock),
  -- profit carries depreciation up to today only, so a running month is compared like for like
  ac as materialized (select * from public._asset_costs(v_org, p_from, least(p_to, v_today))),
  rv as (
    select d.division, coalesce((select sum(revenue) from it where it.division = d.division), 0) as revenue,
           coalesce((select sum(collected) from it where it.division = d.division), 0) as collected,
           coalesce((select sum(item_cost) from it where it.division = d.division), 0) + coalesce((select cost from gl where gl.division = d.division), 0) as item_cost
    from (values ('sales'), ('service')) d(division)
  ),
  sh as (
    select case when greatest(s.revenue, 0) + greatest(v.revenue, 0) > 0
                then greatest(s.revenue, 0) / (greatest(s.revenue, 0) + greatest(v.revenue, 0)) else 0.5 end as sales
    from rv s cross join rv v where s.division = 'sales' and v.division = 'service'
  ),
  -- every cost that is not tied to an item, by kind and side
  c as (
    select nature as kind, cost_centre, sum(amount) as amount from ex group by 1, 2
    union all select 'depreciation', cost_centre, sum(depreciation) from ac group by 2
    union all select 'disposal_gain', cost_centre, sum(disposal_gain) from ac group by 2
  ),
  k as (
    select kd.kind, coalesce(sum(c.amount) filter (where c.cost_centre = 'sales'), 0) as own_sales,
           coalesce(sum(c.amount) filter (where c.cost_centre = 'service'), 0) as own_service,
           coalesce(sum(c.amount) filter (where c.cost_centre = 'common'), 0) as common,
           round(coalesce(sum(c.amount) filter (where c.cost_centre = 'common'), 0) * (select sales from sh), 2) as common_sales
    from (values ('direct'), ('indirect'), ('depreciation'), ('disposal_gain')) kd(kind) left join c on c.kind = kd.kind
    group by kd.kind
  ),
  d as (
    select rv.division, rv.revenue, rv.collected, rv.item_cost,
           (select case when rv.division = 'sales' then own_sales + common_sales else own_service + common - common_sales end from k where kind = 'direct') as direct,
           (select case when rv.division = 'sales' then own_sales + common_sales else own_service + common - common_sales end from k where kind = 'indirect') as indirect,
           (select case when rv.division = 'sales' then own_sales + common_sales else own_service + common - common_sales end from k where kind = 'depreciation') as depreciation,
           (select case when rv.division = 'sales' then own_sales + common_sales else own_service + common - common_sales end from k where kind = 'disposal_gain') as disposal_gain,
           (select sum(case when rv.division = 'sales' then common_sales else common - common_sales end) from k where kind <> 'disposal_gain') as common_share
    from rv
    union all
    select 'total', sum(rv.revenue), sum(rv.collected), sum(rv.item_cost),
           (select own_sales + own_service + common from k where kind = 'direct'), (select own_sales + own_service + common from k where kind = 'indirect'),
           (select own_sales + own_service + common from k where kind = 'depreciation'), (select own_sales + own_service + common from k where kind = 'disposal_gain'),
           (select sum(common) from k where kind <> 'disposal_gain')
    from rv
  )
  select
    (select jsonb_object_agg(d.division, jsonb_build_object(
        'revenue', round(d.revenue, 2), 'collected', round(d.collected, 2), 'item_cost', round(d.item_cost, 2),
        'direct_expenses', round(d.direct, 2), 'gross_profit', round(d.revenue - d.item_cost - d.direct, 2),
        'gross_margin', case when d.revenue > 0 then round((d.revenue - d.item_cost - d.direct) / d.revenue * 100, 1) end,
        'indirect_expenses', round(d.indirect, 2), 'depreciation', round(d.depreciation, 2), 'disposal_gain', round(d.disposal_gain, 2),
        'common_share', round(d.common_share, 2),
        'total_cost', round(d.item_cost + d.direct + d.indirect + d.depreciation, 2),
        'net_profit', round(d.revenue - d.item_cost - d.direct - d.indirect - d.depreciation + d.disposal_gain, 2))) from d),
    (select jsonb_agg(jsonb_build_object('source', pillar, 'division', division, 'revenue', revenue, 'collected', collected,
        'item_cost', item_cost, 'est_cost', est_cost, 'uncosted_bills', uncosted_bills)
        order by array_position(array['product', 'spare', 'service', 'amc', 'rent'], pillar)) from it),
    coalesce((select jsonb_agg(jsonb_build_object('main_group', g.grp, 'amount', g.amount) order by g.amount desc)
        from (select coalesce(main_group, 'other') as grp, sum(amount) as amount from ex group by 1) g), '[]'::jsonb),
    (select coalesce(sum(revenue), 0) from rv),
    (select coalesce(sum(item_cost), 0) from rv) + (select coalesce(sum(amount) filter (where behaviour = 'variable'), 0) from ex),
    (select coalesce(sum(amount) filter (where behaviour = 'fixed'), 0) from ex),
    (select coalesce(sum(cost), 0) from gl),
    jsonb_build_object(
      'uncosted_bills', (select sum(uncosted_bills) from it), 'est_cost', (select sum(est_cost) from it), 'no_basis_revenue', (select sum(no_basis_rev) from it),
      'gifts_missing_cost', (select count(*) from public.gift_logs g where g.org_id = v_org and g.created_at >= public._report_ist_start(p_from)
          and g.created_at < public._report_ist_start(p_to + 1) and coalesce(g.cost, 0) <= 0 and (g.invoice_id is null or not public._invoice_is_test(g.invoice_id))),
      'unclassified_categories', (select count(*) from public.expense_categories where org_id = v_org and is_active and not is_classified),
      'salaries_not_posted', (select count(*) from public.salaries s join public.technicians t on t.id = s.technician_id
          where s.org_id = v_org and s.locked_at is null and s.net > 0 and not t.is_test and s.period >= date_trunc('month', p_from)::date and s.period <= p_to),
      -- petrol typed by hand while posted salaries already hold petrol: possible double count
      'petrol_overlap', case when exists (select 1 from ex where part = 'travel')
          then (select coalesce(sum(l.amount), 0) from ex l join public.expense_categories ec on ec.id = l.category_id where ec.enum_value = 'petrol') else 0 end,
      'stock_purchases', (select coalesce(sum(amount), 0) from public._accounts_expense_lines(v_org, p_from, p_to) where is_stock))
  into v_div, v_items, v_groups, v_rev, v_var, v_fixed, v_gifts, v_attention;

  -- Break-even carries the whole period's depreciation, and for the running month the fixed costs still to come
  -- (what each category cost last month, when that is more than what is logged so far).
  select coalesce(sum(depreciation), 0) into v_dep from public._asset_costs(v_org, p_from, p_to);
  if v_running_month then
    v_prev_from := (p_from - interval '1 month')::date;
    select coalesce(sum(greatest(l.amount - coalesce(n.amount, 0), 0)), 0) into v_expected
    from (select category_id, part, sum(amount) as amount from public._accounts_expense_lines(v_org, v_prev_from, p_from - 1)
          where not is_stock and behaviour = 'fixed' group by 1, 2) l
    left join (select category_id, part, sum(amount) as amount from public._accounts_expense_lines(v_org, p_from, p_to)
          where not is_stock and behaviour = 'fixed' group by 1, 2) n
      on n.category_id is not distinct from l.category_id and n.part is not distinct from l.part;
  end if;

  if v_rev > 0 then
    v_margin := (v_rev - v_var) / v_rev;
  else
    -- nothing billed yet: the margin of the three full months before
    v_basis := 'last_3_months';
    v_prev_to := date_trunc('month', p_from)::date - 1;
    v_prev_from := (date_trunc('month', p_from) - interval '3 months')::date;
    select coalesce(sum(revenue), 0), coalesce(sum(item_cost), 0) into v_prev_rev, v_prev_var from public._accounts_items(v_org, v_prev_from, v_prev_to);
    select v_prev_var + coalesce(sum(amount), 0) into v_prev_var from public._accounts_expense_lines(v_org, v_prev_from, v_prev_to) where not is_stock and behaviour = 'variable';
    v_margin := case when v_prev_rev > 0 then (v_prev_rev - v_prev_var) / v_prev_rev end;
  end if;
  if v_margin > 0 then
    v_be := round((v_fixed + v_expected + v_dep) / v_margin, 2);
    v_be_cash := round((v_fixed + v_expected) / v_margin, 2);
  end if;

  return jsonb_build_object(
    'from', p_from, 'to', p_to, 'running_month', v_running_month,
    'divisions', v_div, 'sources', v_items, 'expense_groups', v_groups, 'gifts_cost', round(v_gifts, 2),
    'breakeven', jsonb_build_object(
      'status', case when v_margin is null then 'no_data' when v_margin <= 0 then 'no_margin' else 'ok' end,
      'margin', round(v_margin * 100, 1), 'margin_basis', v_basis,
      'variable_cost', round(v_var, 2), 'fixed_logged', round(v_fixed, 2), 'fixed_expected', round(v_expected, 2),
      'depreciation', round(v_dep, 2), 'fixed_total', round(v_fixed + v_expected + v_dep, 2),
      'revenue_needed', v_be, 'revenue_needed_cash', v_be_cash, 'revenue', round(v_rev, 2),
      'achieved', case when v_be > 0 then round(v_rev / v_be * 100, 1) end, 'gap', round(v_rev - v_be, 2)),
    'attention', v_attention);
end;
$$;
revoke all on function public.report_accounts(date, date) from public, anon, authenticated;
grant execute on function public.report_accounts(date, date) to authenticated;
