-- Sales KPI cards + monthly sales target (owner 2026-12-21, build-docs/features/sales-kpi-cards.md).
-- New objects only: table sales_targets, set_sales_target, report_sales_kpi. Nothing existing is changed.
--
-- Bills     = _report_invoice_base (same set as every report: test customers out, cancellations as negative rows on
--             their approval date). Pillar = same rule as report_sales_management.
-- With GST  = bill total. Without GST = total - gst (= the "Revenue" card on the tab).
-- Collected = amount paid so far on the period's bills, capped at the bill; Outstanding = total - collected, so the
--             two always add up to Total Sales. Without GST both are scaled per bill by (total - gst) / total.
--             Master only (same rule as Outstanding on the tab today).
-- Target    = one per org per month, with the GST basis it was set on; achieved = that month's sales (inside the
--             asked range) on the target's own basis.
begin;

create table public.sales_targets (
  org_id uuid not null references public.organizations (id) on delete cascade,
  month date not null check (month = date_trunc('month', month)::date),
  amount numeric(14, 2) not null check (amount > 0 and amount <= 1000000000),
  gst_basis text not null check (gst_basis in ('incl', 'excl')),
  set_by uuid references public.profiles (id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (org_id, month)
);
alter table public.sales_targets enable row level security;
-- no policies: read through report_sales_kpi, written through set_sales_target
revoke all on table public.sales_targets from public, anon, authenticated;

-- master sets, changes or (p_amount null) removes the target for one month
create function public.set_sales_target(p_month date, p_amount numeric, p_basis text)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid := public.current_org_id();
begin
  if v_org is null or not public.is_master() then
    raise exception 'not permitted: only master can set sales targets';
  end if;
  if p_month is null or p_month <> date_trunc('month', p_month)::date then
    raise exception 'set_sales_target: month must be the first day of a month';
  end if;
  if p_amount is null then
    delete from public.sales_targets where org_id = v_org and month = p_month;
    return;
  end if;
  if p_amount <= 0 or p_amount > 1000000000 then
    raise exception 'set_sales_target: amount must be more than 0 and at most 100 crore';
  end if;
  if p_basis is null or p_basis not in ('incl', 'excl') then
    raise exception 'set_sales_target: basis must be incl or excl';
  end if;
  insert into public.sales_targets (org_id, month, amount, gst_basis, set_by, updated_at)
  values (v_org, p_month, round(p_amount, 2), p_basis, auth.uid(), now())
  on conflict (org_id, month) do update
    set amount = excluded.amount, gst_basis = excluded.gst_basis, set_by = excluded.set_by, updated_at = excluded.updated_at;
end;
$$;

create function public.report_sales_kpi(p_from date, p_to date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_org uuid := public._report_org();
  v_master boolean := coalesce(public.is_master(), false);
  v_from timestamptz;
  v_to timestamptz;
  v_result jsonb;
begin
  if p_from is null or p_to is null then
    raise exception 'report_sales_kpi: p_from and p_to are required';
  end if;
  if p_to < p_from then
    raise exception 'report_sales_kpi: p_to is before p_from';
  end if;
  v_from := public._report_ist_start(p_from);
  v_to := public._report_ist_start(p_to + 1);

  with b as (
    select bb.invoice_id, bb.is_return, bb.total, bb.gst,
           case when bb.is_return then bb.amount_paid else least(bb.amount_paid, bb.total) end as paid,
           case when bb.total <> 0 then (bb.total - bb.gst) / bb.total else 0 end as f,
           case when bb.class = 'service' then 'service' else bb.invoice_type::text end as pillar,
           date_trunc('month', bb.created_at at time zone 'Asia/Kolkata')::date as month
    from public._report_invoice_base(v_org, v_from, v_to) bb
  ),
  units as (
    select coalesce(sum(qty), 0) as qty
    from public._sales_mgmt_lines(v_org, v_from, v_to)
    where pillar = 'product' and item_type = 'product'
  ),
  tot as (
    select
      coalesce(sum(total), 0) as total_incl,
      coalesce(sum(total - gst), 0) as total_excl,
      coalesce(sum(total) filter (where pillar = 'product'), 0) as product_incl,
      coalesce(sum(total - gst) filter (where pillar = 'product'), 0) as product_excl,
      coalesce(sum(total) filter (where pillar = 'spare'), 0) as spare_incl,
      coalesce(sum(total - gst) filter (where pillar = 'spare'), 0) as spare_excl,
      coalesce(sum(total) filter (where pillar = 'amc'), 0) as amc_incl,
      coalesce(sum(total - gst) filter (where pillar = 'amc'), 0) as amc_excl,
      coalesce(sum(paid), 0) as collected_incl,
      coalesce(sum(paid * f), 0) as collected_excl,
      coalesce(sum(total - paid), 0) as outstanding_incl,
      coalesce(sum((total - paid) * f), 0) as outstanding_excl,
      count(*) filter (where not is_return) as bills,
      count(*) filter (where not is_return and pillar = 'spare') as spare_bills,
      count(*) filter (where not is_return and pillar = 'amc') as amc_bills,
      -- a bill whose cancellation row in the same period clears it is not counted
      (select count(*) from (select 1 from b b2 group by b2.invoice_id having sum(b2.total - b2.paid) > 0) o) as outstanding_bills
    from b
  ),
  mon as (
    select month, sum(total) as incl, sum(total - gst) as excl from b group by month
  ),
  tg as (
    select t.month, t.amount, t.gst_basis, t.updated_at, p.full_name as set_by_name,
           coalesce(case t.gst_basis when 'incl' then m.incl else m.excl end, 0) as achieved
    from public.sales_targets t
    left join mon m on m.month = t.month
    left join public.profiles p on p.id = t.set_by
    where t.org_id = v_org
      and t.month between date_trunc('month', p_from)::date and date_trunc('month', p_to)::date
  )
  select jsonb_build_object(
    'can_see_money', v_master,
    'incl', jsonb_build_object(
      'total', round(t.total_incl, 2), 'product', round(t.product_incl, 2), 'spare', round(t.spare_incl, 2), 'amc', round(t.amc_incl, 2),
      'collected', case when v_master then round(t.collected_incl, 2) end,
      'outstanding', case when v_master then round(t.outstanding_incl, 2) end),
    'excl', jsonb_build_object(
      'total', round(t.total_excl, 2), 'product', round(t.product_excl, 2), 'spare', round(t.spare_excl, 2), 'amc', round(t.amc_excl, 2),
      'collected', case when v_master then round(t.collected_excl, 2) end,
      'outstanding', case when v_master then round(t.outstanding_excl, 2) end),
    'bills', t.bills,
    'units', (select qty from units),
    'spare_bills', t.spare_bills,
    'amc_bills', t.amc_bills,
    'outstanding_bills', case when v_master then t.outstanding_bills end,
    'targets', coalesce((
      select jsonb_agg(jsonb_build_object(
               'month', tg.month, 'amount', tg.amount, 'basis', tg.gst_basis, 'achieved', round(tg.achieved, 2),
               'set_by_name', tg.set_by_name, 'updated_at', tg.updated_at) order by tg.month)
      from tg), '[]'::jsonb)
  ) into v_result
  from tot t;
  return v_result;
end;
$$;

revoke all on function public.set_sales_target(date, numeric, text) from public, anon;
grant execute on function public.set_sales_target(date, numeric, text) to authenticated;
revoke all on function public.report_sales_kpi(date, date) from public, anon;
grant execute on function public.report_sales_kpi(date, date) to authenticated;

commit;
