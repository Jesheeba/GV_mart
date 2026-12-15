-- Technician scorecard, feature 1: technician cost inputs (client photo "3-B Technician Total Employee Cost").
-- build-docs/features/tech-scorecard-cost-inputs.md
--
-- The sheet's 11 cost lines per technician per month:
--   from payroll (salaries row of the month, never computed here):
--     Salary    = base + revenue_component - late_deduction - rework_deduction
--     Incentive = incentives
--     Petrol    = petrol_amount + maintenance_amount
--     Mobile    = recharge_amount
--   fixed monthly, set once and repeated until changed (technician_cost_profile, latest effective_month <= month):
--     Accommodation, Food, ESI/PF, Other expenses
--   per month (technician_month_costs):
--     Overtime, Travel, Rewards
-- Master only (read and write), same RLS-write pattern as person_allowances. Payroll is not changed.

create table public.technician_cost_profile (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  technician_id uuid not null references public.technicians (id) on delete cascade,
  effective_month date not null check (effective_month = date_trunc('month', effective_month)::date),
  accommodation numeric(12, 2) not null default 0 check (accommodation >= 0),
  food numeric(12, 2) not null default 0 check (food >= 0),
  esi_pf numeric(12, 2) not null default 0 check (esi_pf >= 0),
  other numeric(12, 2) not null default 0 check (other >= 0),
  note text check (note is null or char_length(note) <= 500),
  updated_by uuid references public.profiles (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (technician_id, effective_month)
);

create table public.technician_month_costs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  technician_id uuid not null references public.technicians (id) on delete cascade,
  period date not null check (period = date_trunc('month', period)::date),
  overtime numeric(12, 2) not null default 0 check (overtime >= 0),
  travel numeric(12, 2) not null default 0 check (travel >= 0),
  rewards numeric(12, 2) not null default 0 check (rewards >= 0),
  note text check (note is null or char_length(note) <= 500),
  updated_by uuid references public.profiles (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (technician_id, period)
);

create index technician_cost_profile_org_idx on public.technician_cost_profile (org_id);
create index technician_month_costs_org_period_idx on public.technician_month_costs (org_id, period);

alter table public.technician_cost_profile enable row level security;
alter table public.technician_month_costs enable row level security;

create policy technician_cost_profile_master on public.technician_cost_profile for all
  using (org_id = public.current_org_id() and public.is_master())
  with check (
    org_id = public.current_org_id() and public.is_master()
    and exists (select 1 from public.technicians t where t.id = technician_id and t.org_id = technician_cost_profile.org_id)
  );
create policy technician_month_costs_master on public.technician_month_costs for all
  using (org_id = public.current_org_id() and public.is_master())
  with check (
    org_id = public.current_org_id() and public.is_master()
    and exists (select 1 from public.technicians t where t.id = technician_id and t.org_id = technician_month_costs.org_id)
  );

revoke all on table public.technician_cost_profile from public, anon, authenticated;
revoke all on table public.technician_month_costs from public, anon, authenticated;
grant select, insert, update, delete on table public.technician_cost_profile to authenticated;
grant select, insert, update on table public.technician_month_costs to authenticated;

create trigger technician_cost_profile_updated_at before update on public.technician_cost_profile
  for each row execute function public.set_updated_at();
create trigger technician_month_costs_updated_at before update on public.technician_month_costs
  for each row execute function public.set_updated_at();
create trigger audit_technician_cost_profile after insert or update or delete on public.technician_cost_profile
  for each row execute function public.audit_master_change();
create trigger audit_technician_month_costs after insert or update or delete on public.technician_month_costs
  for each row execute function public.audit_master_change();

-- Internal: the 11 lines for one technician and month. No permission check (callers check); not callable by clients.
create or replace function public._technician_employee_cost(p_org_id uuid, p_technician_id uuid, p_period date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_period date := date_trunc('month', p_period)::date;
  s public.salaries%rowtype;
  f public.technician_cost_profile%rowtype;
  m public.technician_month_costs%rowtype;
  v jsonb;
begin
  select * into s from public.salaries
   where org_id = p_org_id and technician_id = p_technician_id and period = v_period;
  select * into f from public.technician_cost_profile
   where org_id = p_org_id and technician_id = p_technician_id and effective_month <= v_period
   order by effective_month desc limit 1;
  select * into m from public.technician_month_costs
   where org_id = p_org_id and technician_id = p_technician_id and period = v_period;

  v := jsonb_build_object(
    'salary', coalesce(s.base, 0) + coalesce(s.revenue_component, 0) - coalesce(s.late_deduction, 0) - coalesce(s.rework_deduction, 0),
    'incentive', coalesce(s.incentives, 0),
    'petrol', coalesce(s.petrol_amount, 0) + coalesce(s.maintenance_amount, 0),
    'mobile', coalesce(s.recharge_amount, 0),
    'accommodation', coalesce(f.accommodation, 0),
    'food', coalesce(f.food, 0),
    'esi_pf', coalesce(f.esi_pf, 0),
    'other', coalesce(f.other, 0),
    'overtime', coalesce(m.overtime, 0),
    'travel', coalesce(m.travel, 0),
    'rewards', coalesce(m.rewards, 0)
  );
  return v || jsonb_build_object(
    'total', (select sum(value::numeric) from jsonb_each_text(v)),
    'payroll_computed', s.id is not null,
    'fixed_from', f.effective_month
  );
end;
$$;

revoke all on function public._technician_employee_cost(uuid, uuid, date) from public, anon, authenticated;

-- Client RPC for the Technician -> Costs tab. Master only, same org.
create or replace function public.technician_employee_cost(p_technician_id uuid, p_period date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_org uuid := public.current_org_id();
begin
  if v_org is null or not coalesce(public.is_master(), false) then
    raise exception 'not permitted: only the master can view technician costs';
  end if;
  if p_technician_id is null or p_period is null then
    raise exception 'technician_employee_cost: technician and month are required';
  end if;
  if not exists (select 1 from public.technicians t where t.id = p_technician_id and t.org_id = v_org) then
    raise exception 'technician not found';
  end if;
  return public._technician_employee_cost(v_org, p_technician_id, p_period);
end;
$$;

revoke all on function public.technician_employee_cost(uuid, date) from public, anon;
grant execute on function public.technician_employee_cost(uuid, date) to authenticated;
