-- Technician scorecard, feature 2: scoring targets (client photo "final score card").
-- build-docs/features/tech-scorecard-scoring.md
--
-- 14 metrics in 6 pillars (Attendance 10, Productivity 20, Profitability 25, Service Quality 25, Customer Experience 10,
-- Sales Contribution 10 by default). Each metric scores linearly: 0 points at zero_at, full points at full_at, clamped;
-- full_at < zero_at means lower is better. All numbers are owner-editable data (no fixed numbers in code, v2.2 scope guard).
-- Master only; written only through set_scorecard_metrics, which keeps the active points at exactly 100.

create table public.scorecard_metrics (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  key text not null,
  pillar text not null,
  sort smallint not null,
  points numeric(5, 2) not null check (points > 0 and points <= 100),
  zero_at numeric(14, 2) not null,
  full_at numeric(14, 2) not null,
  is_active boolean not null default true,
  updated_by uuid references public.profiles (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, key),
  check (full_at <> zero_at),
  check ((pillar, key) in (
    ('attendance', 'attendance_pct'), ('attendance', 'late_days'),
    ('productivity', 'completion_pct'), ('productivity', 'calls_per_day'), ('productivity', 'productive_hours_pct'),
    ('profitability', 'net_margin_pct'), ('profitability', 'gross_margin_pct'),
    ('service_quality', 'rework_pct'), ('service_quality', 'first_time_fix_pct'), ('service_quality', 'pending_pct'),
    ('customer_experience', 'avg_rating'), ('customer_experience', 'review_count'),
    ('sales_contribution', 'referral_revenue'), ('sales_contribution', 'lead_conversion_pct')
  ))
);

alter table public.scorecard_metrics enable row level security;
create policy scorecard_metrics_select_master on public.scorecard_metrics for select
  using (org_id = public.current_org_id() and public.is_master());
revoke all on table public.scorecard_metrics from public, anon, authenticated;
grant select on table public.scorecard_metrics to authenticated;

create trigger scorecard_metrics_updated_at before update on public.scorecard_metrics
  for each row execute function public.set_updated_at();
create trigger audit_scorecard_metrics after insert or update or delete on public.scorecard_metrics
  for each row execute function public.audit_master_change();

-- Defaults (build-docs/features/tech-scorecard-scoring.md). Never overwrites an org's edited rows.
create or replace function public._seed_scorecard_metrics(p_org_id uuid)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.scorecard_metrics (org_id, pillar, key, sort, points, zero_at, full_at)
  values
    (p_org_id, 'attendance', 'attendance_pct', 1, 6, 80, 100),
    (p_org_id, 'attendance', 'late_days', 2, 4, 6, 0),
    (p_org_id, 'productivity', 'completion_pct', 3, 8, 70, 95),
    (p_org_id, 'productivity', 'calls_per_day', 4, 6, 2, 5),
    (p_org_id, 'productivity', 'productive_hours_pct', 5, 6, 40, 70),
    (p_org_id, 'profitability', 'net_margin_pct', 6, 15, 0, 20),
    (p_org_id, 'profitability', 'gross_margin_pct', 7, 10, 10, 40),
    (p_org_id, 'service_quality', 'rework_pct', 8, 12, 10, 2),
    (p_org_id, 'service_quality', 'first_time_fix_pct', 9, 8, 70, 95),
    (p_org_id, 'service_quality', 'pending_pct', 10, 5, 25, 5),
    (p_org_id, 'customer_experience', 'avg_rating', 11, 7, 3.5, 4.8),
    (p_org_id, 'customer_experience', 'review_count', 12, 3, 0, 20),
    (p_org_id, 'sales_contribution', 'referral_revenue', 13, 5, 0, 100000),
    (p_org_id, 'sales_contribution', 'lead_conversion_pct', 14, 5, 0, 25)
  on conflict (org_id, key) do nothing;
$$;
revoke all on function public._seed_scorecard_metrics(uuid) from public, anon, authenticated;

select public._seed_scorecard_metrics(id) from public.organizations;

create or replace function public._trg_seed_scorecard_metrics()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public._seed_scorecard_metrics(new.id);
  return new;
end;
$$;
revoke all on function public._trg_seed_scorecard_metrics() from public, anon, authenticated;

create trigger seed_scorecard_metrics_on_org after insert on public.organizations
  for each row execute function public._trg_seed_scorecard_metrics();

-- Save the master's edits atomically. p_rows: [{key, points, zero_at, full_at, is_active}, ...]; keys not sent stay as they are.
create or replace function public.set_scorecard_metrics(p_rows jsonb)
returns setof public.scorecard_metrics
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org uuid := public.current_org_id();
  r jsonb;
  v_total numeric;
  v_empty text;
begin
  if v_org is null or not coalesce(public.is_master(), false) then
    raise exception 'not permitted: only the master can change scorecard targets';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then
    raise exception 'set_scorecard_metrics: rows are required';
  end if;

  for r in select * from jsonb_array_elements(p_rows) loop
    update public.scorecard_metrics m
       set points = (r ->> 'points')::numeric,
           zero_at = (r ->> 'zero_at')::numeric,
           full_at = (r ->> 'full_at')::numeric,
           is_active = coalesce((r ->> 'is_active')::boolean, m.is_active),
           updated_by = auth.uid()
     where m.org_id = v_org and m.key = r ->> 'key';
    if not found then
      raise exception 'unknown scorecard metric: %', coalesce(r ->> 'key', '(none)');
    end if;
  end loop;

  select coalesce(sum(points) filter (where is_active), 0) into v_total from public.scorecard_metrics where org_id = v_org;
  if v_total <> 100 then
    raise exception 'Points must total 100 (now %)', trim(trailing '.' from trim(trailing '0' from v_total::text));
  end if;
  select string_agg(p, ', ') into v_empty from (
    select pillar as p from public.scorecard_metrics where org_id = v_org group by pillar having not bool_or(is_active)
  ) x;
  if v_empty is not null then
    raise exception 'Each pillar needs at least one active metric (none in: %)', v_empty;
  end if;

  return query select * from public.scorecard_metrics where org_id = v_org order by sort;
end;
$$;
revoke all on function public.set_scorecard_metrics(jsonb) from public, anon;
grant execute on function public.set_scorecard_metrics(jsonb) to authenticated;

-- Scoring maths, shared by the report (feature 3) and the technician's own card (feature 5); mirrored in src/lib/scorecard.ts.
create or replace function public._scorecard_points(p_value numeric, p_points numeric, p_zero numeric, p_full numeric)
returns numeric
language sql
immutable
set search_path = public
as $$
  select case when p_value is null or p_full = p_zero then null
              else round(p_points * least(greatest((p_value - p_zero) / (p_full - p_zero), 0), 1), 2) end;
$$;

create or replace function public._scorecard_grade(p_score numeric)
returns text
language sql
immutable
set search_path = public
as $$
  select case when p_score is null then null
              when p_score >= 90 then 'A+' when p_score >= 80 then 'A' when p_score >= 70 then 'B'
              when p_score >= 60 then 'C' else 'D' end;
$$;

revoke all on function public._scorecard_points(numeric, numeric, numeric, numeric) from public, anon, authenticated;
revoke all on function public._scorecard_grade(numeric) from public, anon, authenticated;
