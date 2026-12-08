-- Service Overview report (owner mockup 2026-12-04, build-docs/features/service-overview.md).
-- One new read-only function. No table, trigger or existing function is changed.
--
-- Calls  = service tickets whose CALL DATE falls in the period (IST). Call date = created_at, except an AMC contract visit,
--          which is a call in the month it is due (its earliest appointment), not the month the contract was sold.
--          Delivery tickets (sale deliveries) and test customers are left out.
-- Money  = service invoices dated in the period (_report_invoice_base class 'service'), so revenue matches the
--          Sales & Service tab to the paisa.
-- Costs  = spare cost on those invoices + (master only) technician salary expenses + petrol + parking expenses in the
--          period (owner 2026-12-07). Test technicians' salaries are left out.
begin;

create or replace function public.report_service_overview(p_from date, p_to date)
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
  v_master boolean := coalesce(public.is_master(), false);
  v_calls jsonb;
  v_money jsonb;
  v_opex numeric;
  v_result jsonb;
begin
  if p_from is null or p_to is null then
    raise exception 'report_service_overview: p_from and p_to are required';
  end if;
  if p_to < p_from then
    raise exception 'report_service_overview: p_to is before p_from';
  end if;
  v_from := public._report_ist_start(p_from);
  v_to := public._report_ist_start(p_to + 1);
  select s.ops_resolution_sla_hours into v_sla_hours from public.settings s where s.org_id = v_org;
  v_sla_hours := coalesce(v_sla_hours, 24);

  -- ---------------------------------------------------------------- calls
  with tk as (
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
  -- first-time fix: a completed (non-rework) call closed on one visit, never passed on, never needing a revisit,
  -- and with no rework raised against it
  ftf as (
    select c2.id,
           (select count(*) from public.service_visits v where v.ticket_id = c2.id) = 1
           and not exists (select 1 from public.service_visits v where v.ticket_id = c2.id and (v.needs_revisit or v.outcome = 'passed'))
           and not exists (select 1 from public.service_tickets r where r.rework_of_ticket_id = c2.id) as ok
    from c2
    where c2.status = 'completed' and c2.type is distinct from 'rework'
  )
  select jsonb_build_object(
    'total', count(*),
    'completed', count(*) filter (where status = 'completed'),
    'cancelled', count(*) filter (where status = 'cancelled'),
    'converted', count(*) filter (where status = 'converted'),
    'pending', count(*) filter (where pending),
    'not_yet_due', count(*) filter (where not_due),
    'open', count(*) filter (where pending and status = 'open'),
    'assigned', count(*) filter (where pending and status = 'assigned'),
    'in_progress', count(*) filter (where pending and status = 'in_progress'),
    'overdue', count(*) filter (where pending and sla_due_at is not null and sla_due_at < now()),
    'rework', count(*) filter (where type = 'rework'),
    'amc', count(*) filter (where type = 'amc'),
    'warranty', count(*) filter (where type = 'warranty'),
    'paid', count(*) filter (where type = 'paid'),
    'other_types', count(*) filter (where type is null or type not in ('amc', 'warranty', 'paid')),
    'ftf_count', (select count(*) from ftf where ok),
    'ftf_base', (select count(*) from ftf),
    'avg_resolution_hours', round((avg(extract(epoch from (done_at - call_at)) / 3600) filter (where done_at is not null and done_at >= call_at))::numeric, 1),
    'resolved_within_sla', count(*) filter (where done_at is not null and done_at >= call_at and done_at - call_at <= make_interval(hours => v_sla_hours)),
    'sla_hours', v_sla_hours
  ) into v_calls
  from c2;

  -- ---------------------------------------------------------------- money
  with b as (
    select * from public._report_invoice_base(v_org, v_from, v_to) where class = 'service'
  ),
  inv as (
    select distinct b.invoice_id from b where not b.is_return
  ),
  hdr as (
    select coalesce(sum(i.subtotal), 0) as subtotal, coalesce(sum(i.discount), 0) as discount
    from public.invoices i join inv on inv.invoice_id = i.id
  ),
  lines as (
    select coalesce(sum(ii.qty * ii.price), 0) as spare_gross,
           coalesce(sum(ii.qty * ii.cost) filter (where ii.cost is not null), 0) as spare_cost,
           count(*) filter (where ii.cost is null and ii.qty > 0) as missing_cost
    from public.invoice_items ii join inv on inv.invoice_id = ii.invoice_id
  )
  select jsonb_build_object(
    'revenue', (select coalesce(sum(total), 0) from b),
    'gst', (select coalesce(sum(gst), 0) from b),
    'net_revenue', (select coalesce(sum(total) - sum(gst), 0) from b),
    'bills', (select count(*) from b where not is_return),
    'subtotal', hdr.subtotal,
    'discount', hdr.discount,
    'labour', hdr.subtotal - lines.spare_gross,
    'spare_cost', lines.spare_cost,
    'missing_cost_count', lines.missing_cost
  ) into v_money
  from hdr, lines;

  -- ---------------------------------------------------------------- operating costs (master only, like report_pnl)
  if v_master then
    select coalesce(sum(e.amount), 0) into v_opex
    from public.expenses e
    where e.org_id = v_org and e.date >= p_from and e.date <= p_to and e.voided_at is null
      and (e.category in ('petrol', 'parking')
           or (e.category = 'salary' and exists (
                 select 1 from public.technicians t
                 where t.profile_id = e.staff_id and t.org_id = v_org and not coalesce(t.is_test, false))));
  end if;

  select jsonb_build_object(
    'calls', v_calls,
    'money', v_money,
    'operating_costs', v_opex,           -- null for non-master
    'can_see_costs', v_master
  ) into v_result;
  return v_result;
end;
$$;

revoke all on function public.report_service_overview(date, date) from public, anon;
grant execute on function public.report_service_overview(date, date) to authenticated;

commit;
