-- Service by product (owner 2026-12-11, build-docs/features/service-management-dashboard.md).
-- One new read-only function. No table, trigger, policy or existing function is changed.
--
-- Same call set and money set as report_service_overview, split by the product on the ticket, so every column adds back
-- up to the Service tab's headline figures:
-- Calls  = service tickets whose call date is in the period (created_at; AMC contract visit: earliest appointment),
--          delivery tickets and test customers left out.
-- Money  = service bills dated in the period (_report_invoice_base class 'service', return rows in their refund month).
--          A bill follows the earliest ticket it is linked to (service_tickets.invoice_id), so it is never counted twice.
-- Key    = product on the ticket -> its product category ('category'), product without a category ('uncategorised'),
--          no product but a typed name ('unlisted'), nothing ('none'). Brand/model = the ticket's, else the product's.
-- Rows are at category x brand x model grain with additive fields only; the app sums them to category and total.
-- Cost visibility matches the Service tab today: spare cost is shown to all staff (owner 2026-12-12: "as per the service
-- dashboard"); expense-based figures are not in this function.
begin;

create or replace function public.report_service_by_product(p_from date, p_to date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_org uuid := public._report_org();
  v_from timestamptz;
  v_to timestamptz;
  v_sla_hours integer;
  v_result jsonb;
begin
  if p_from is null or p_to is null then
    raise exception 'report_service_by_product: p_from and p_to are required';
  end if;
  if p_to < p_from then
    raise exception 'report_service_by_product: p_to is before p_from';
  end if;
  v_from := public._report_ist_start(p_from);
  v_to := public._report_ist_start(p_to + 1);
  select s.ops_resolution_sla_hours into v_sla_hours from public.settings s where s.org_id = v_org;
  v_sla_hours := coalesce(v_sla_hours, 24);

  with
  -- product key of every ticket of the org (one definition for the call side and the money side)
  tkey as (
    select t.id as ticket_id,
           case when p.id is not null then case when p.product_category_id is not null then 'category' else 'uncategorised' end
                when nullif(btrim(t.unlisted_product_name), '') is not null then 'unlisted'
                else 'none' end as kind,
           p.product_category_id as category_id,
           coalesce(t.brand_id, p.brand_id) as brand_id,
           coalesce(t.model_id, p.model_id) as model_id
    from public.service_tickets t
    left join public.products p on p.id = t.product_id and p.org_id = v_org
    where t.org_id = v_org
  ),
  -- ------------------------------------------------------------ calls (same rules as report_service_overview)
  tk as (
    select t.id, t.type, t.status, t.sla_due_at, t.updated_at,
           case when t.contract_id is not null and t.type = 'amc'
                then coalesce((select min(a.scheduled_at) from public.appointments a where a.ticket_id = t.id), t.created_at)
                else t.created_at end as call_at
    from public.service_tickets t
    where t.org_id = v_org
      and t.type is distinct from 'delivery'
      and not public.is_test_customer(t.customer_id)
  ),
  c as (
    select tk.*,
           tk.status in ('open', 'assigned', 'in_progress') and public._ticket_is_future_amc_visit(tk.id) as not_due,
           (select max(v.timer_end) from public.service_visits v where v.ticket_id = tk.id) as last_visit_end
    from tk
    where tk.call_at >= v_from and tk.call_at < v_to
  ),
  c2 as (
    select c.*,
           c.status in ('open', 'assigned', 'in_progress') and not c.not_due as pending,
           case when c.status = 'completed' then coalesce(c.last_visit_end, c.updated_at) end as done_at
    from c
  ),
  ftf as (
    select c2.id,
           (select count(*) from public.service_visits v where v.ticket_id = c2.id) = 1
           and not exists (select 1 from public.service_visits v where v.ticket_id = c2.id and (v.needs_revisit or v.outcome = 'passed'))
           and not exists (select 1 from public.service_tickets r where r.rework_of_ticket_id = c2.id) as ok
    from c2
    where c2.status = 'completed' and c2.type is distinct from 'rework'
  ),
  calls as (
    select k.kind, k.category_id, k.brand_id, k.model_id,
           count(*) as calls,
           count(*) filter (where c2.status = 'completed') as completed,
           count(*) filter (where c2.pending) as pending,
           count(*) filter (where c2.status = 'cancelled') as cancelled,
           count(*) filter (where c2.type = 'rework') as rework,
           count(*) filter (where c2.type = 'amc') as amc,
           count(*) filter (where c2.type = 'warranty') as warranty,
           count(*) filter (where c2.type = 'paid') as paid,
           count(*) filter (where f.ok) as ftf_count,
           count(f.id) as ftf_base,
           count(*) filter (where c2.done_at is not null and c2.done_at >= c2.call_at) as resolved,
           coalesce(sum(extract(epoch from (c2.done_at - c2.call_at)) / 3600) filter (where c2.done_at is not null and c2.done_at >= c2.call_at), 0) as resolution_hours_sum,
           count(*) filter (where c2.done_at is not null and c2.done_at >= c2.call_at and c2.done_at - c2.call_at <= make_interval(hours => v_sla_hours)) as within_sla
    from c2
    join tkey k on k.ticket_id = c2.id
    left join ftf f on f.id = c2.id
    group by k.kind, k.category_id, k.brand_id, k.model_id
  ),
  -- ------------------------------------------------------------ money (same bill set as report_service_overview)
  b as (
    select bb.*,
           (select t.id from public.service_tickets t
             where t.org_id = v_org and t.invoice_id = bb.invoice_id
             order by t.created_at, t.id limit 1) as ticket_id
    from public._report_invoice_base(v_org, v_from, v_to) bb
    where bb.class = 'service'
  ),
  li as (
    select ii.invoice_id,
           coalesce(sum(ii.qty * ii.cost) filter (where ii.cost is not null), 0) as spare_cost,
           count(*) filter (where ii.cost is null and ii.qty > 0) as missing
    from public.invoice_items ii
    where ii.invoice_id in (select b.invoice_id from b where not b.is_return)
    group by ii.invoice_id
  ),
  money as (
    select k.kind, k.category_id, k.brand_id, k.model_id,
           count(*) filter (where not b.is_return) as bills,
           coalesce(sum(b.total), 0) as revenue,
           coalesce(sum(b.total - b.gst), 0) as net_revenue,
           coalesce(sum(li.spare_cost) filter (where not b.is_return), 0) as spare_cost,
           coalesce(sum(li.missing) filter (where not b.is_return), 0) as missing_cost_lines
    from b
    join tkey k on k.ticket_id = b.ticket_id
    left join li on li.invoice_id = b.invoice_id
    group by k.kind, k.category_id, k.brand_id, k.model_id
  ),
  u as (
    select kind, category_id, brand_id, model_id, calls, completed, pending, cancelled, rework, amc, warranty, paid,
           ftf_count, ftf_base, resolved, resolution_hours_sum, within_sla,
           0::bigint as bills, 0::numeric as revenue, 0::numeric as net_revenue, 0::numeric as spare_cost, 0::bigint as missing_cost_lines
    from calls
    union all
    select kind, category_id, brand_id, model_id, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
           bills, revenue, net_revenue, spare_cost, missing_cost_lines
    from money
  ),
  g as (
    select kind, category_id, brand_id, model_id,
           sum(calls) as calls, sum(completed) as completed, sum(pending) as pending, sum(cancelled) as cancelled,
           sum(rework) as rework, sum(amc) as amc, sum(warranty) as warranty, sum(paid) as paid,
           sum(ftf_count) as ftf_count, sum(ftf_base) as ftf_base, sum(resolved) as resolved,
           sum(resolution_hours_sum) as resolution_hours_sum, sum(within_sla) as within_sla,
           sum(bills) as bills, sum(revenue) as revenue, sum(net_revenue) as net_revenue,
           sum(spare_cost) as spare_cost, sum(missing_cost_lines) as missing_cost_lines
    from u
    group by kind, category_id, brand_id, model_id
  )
  select jsonb_build_object(
    'sla_hours', v_sla_hours,
    'categories', coalesce((select jsonb_agg(jsonb_build_object('id', pc.id, 'name', pc.name, 'active', pc.is_active) order by pc.name)
                            from public.product_categories pc where pc.org_id = v_org), '[]'::jsonb),
    'rows', coalesce((select jsonb_agg(jsonb_build_object(
        'kind', g.kind,
        'category_id', g.category_id,
        'brand_id', g.brand_id,
        'brand', br.name,
        'model_id', g.model_id,
        'model', md.name,
        'calls', g.calls, 'completed', g.completed, 'pending', g.pending, 'cancelled', g.cancelled,
        'rework', g.rework, 'amc', g.amc, 'warranty', g.warranty, 'paid', g.paid,
        'ftf_count', g.ftf_count, 'ftf_base', g.ftf_base,
        'resolved', g.resolved, 'resolution_hours_sum', round(g.resolution_hours_sum::numeric, 4), 'within_sla', g.within_sla,
        'bills', g.bills, 'revenue', round(g.revenue, 2), 'net_revenue', round(g.net_revenue, 2),
        'spare_cost', round(g.spare_cost, 2), 'missing_cost_lines', g.missing_cost_lines)
      order by g.kind, br.name nulls last, md.name nulls last)
      from g
      left join public.brands br on br.id = g.brand_id and br.org_id = v_org
      left join public.models md on md.id = g.model_id and md.org_id = v_org), '[]'::jsonb)
  ) into v_result;
  return v_result;
end;
$$;

revoke all on function public.report_service_by_product(date, date) from public, anon;
grant execute on function public.report_service_by_product(date, date) to authenticated;

commit;
