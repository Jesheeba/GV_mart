-- Service Management dashboard, phase 1 (owner sheets 2026-12-14 + ChatGPT "Service Management Report",
-- build-docs/features/service-management-dashboard.md). Two new read-only functions. No table, trigger, policy or
-- existing function is changed.
--
-- report_service_dashboard: the Service tab's figures split by call type, so every column adds back up to the headline:
--   Group  = ticket type: paid / warranty / amc / rework, everything else (installation, rental, none) = 'other'.
--   Calls  = same call set as report_service_overview (call date in the period; AMC contract visit = earliest appointment;
--            delivery tickets and test customers left out).
--   Money  = same bill set as report_service_overview (_report_invoice_base class 'service'); a bill follows the earliest
--            ticket it is linked to (as report_service_by_product). Discount, gift cost and outstanding are on those bills.
--            Outstanding = unpaid amount on the period's bills as of now (cancelled bills left out).
--   Speed  = response: call time -> first visit start; work time: visit minutes (actual_duration_minutes, else timer span);
--            on time: first visit started by the end of the first appointment window (available_to on the appointment day,
--            else ends_at, else scheduled_at + 1 hour); same day / ageing: IST calendar days call date -> completion.
--   Pending ageing = pending calls of the period, IST days from call date to today.
--   Ratings = ratings on the call's visits; feedback rate base = completed calls.
--   Costs  = (master only) technician salaries (test technicians left out) and petrol + parking in the period, the same
--            operating costs report_service_overview uses; the app splits them over completed calls.
--   company_revenue = every bill in the period (all classes), for "service revenue as a share of GV Mart revenue".
-- report_service_monthly_revenue: report_sales_monthly_revenue's shape for service bills only, revenue incl. GST (the
--   Service tab's revenue rule).
begin;

create or replace function public.report_service_dashboard(p_from date, p_to date)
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
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_master boolean := coalesce(public.is_master(), false);
  v_groups jsonb;
  v_company numeric;
  v_salary numeric;
  v_travel numeric;
begin
  if p_from is null or p_to is null then
    raise exception 'report_service_dashboard: p_from and p_to are required';
  end if;
  if p_to < p_from then
    raise exception 'report_service_dashboard: p_to is before p_from';
  end if;
  v_from := public._report_ist_start(p_from);
  v_to := public._report_ist_start(p_to + 1);

  with
  -- ------------------------------------------------------------ calls (same rules as report_service_overview)
  tk as (
    select t.id, t.type, t.status, t.updated_at,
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
           tk.status in ('open', 'assigned', 'in_progress') and public._ticket_is_future_amc_visit(tk.id) as not_due
    from tk
    where tk.call_at >= v_from and tk.call_at < v_to
  ),
  vis as (
    select v.ticket_id,
           min(v.timer_start) as first_start,
           max(v.timer_end) as last_end,
           count(*) as n,
           bool_or(coalesce(v.needs_revisit, false) or coalesce(v.outcome = 'passed', false)) as bad,
           sum(greatest(coalesce(v.actual_duration_minutes::numeric, extract(epoch from (v.timer_end - v.timer_start)) / 60), 0)) as work_min
    from public.service_visits v
    where v.ticket_id in (select c.id from c)
    group by v.ticket_id
  ),
  appt as (
    select distinct on (a.ticket_id) a.ticket_id,
           coalesce(case when a.available_to is not null
                         then ((a.scheduled_at at time zone 'Asia/Kolkata')::date + a.available_to) at time zone 'Asia/Kolkata' end,
                    a.ends_at, a.scheduled_at + interval '1 hour') as due_by
    from public.appointments a
    where a.ticket_id in (select c.id from c) and a.scheduled_at is not null
    order by a.ticket_id, a.scheduled_at
  ),
  rat as (
    select v.ticket_id, count(r.id) as n, sum(r.stars) as stars
    from public.ratings r
    join public.service_visits v on v.id = r.visit_id
    where v.ticket_id in (select c.id from c)
    group by v.ticket_id
  ),
  c2 as (
    select c.id, c.type, c.status, c.call_at,
           case when c.type in ('paid', 'warranty', 'amc', 'rework') then c.type::text else 'other' end as grp,
           c.status in ('open', 'assigned', 'in_progress') and not c.not_due as pending,
           case when c.status = 'completed' then coalesce(vis.last_end, c.updated_at) end as done_at,
           vis.first_start, vis.n as visits, vis.bad, vis.work_min, appt.due_by,
           coalesce(rat.n, 0) as rating_n, coalesce(rat.stars, 0) as rating_stars,
           c.status = 'completed' and c.type is distinct from 'rework' as ftf_base,
           c.status = 'completed' and c.type is distinct from 'rework' and vis.n = 1 and not vis.bad
             and not exists (select 1 from public.service_tickets r where r.rework_of_ticket_id = c.id) as ftf_ok
    from c
    left join vis on vis.ticket_id = c.id
    left join appt on appt.ticket_id = c.id
    left join rat on rat.ticket_id = c.id
  ),
  c3 as (
    select c2.*,
           case when c2.done_at is not null and c2.done_at >= c2.call_at
                then (c2.done_at at time zone 'Asia/Kolkata')::date - (c2.call_at at time zone 'Asia/Kolkata')::date end as done_days,
           case when c2.pending then v_today - (c2.call_at at time zone 'Asia/Kolkata')::date end as pend_days
    from c2
  ),
  grps as (select unnest(array['paid', 'warranty', 'amc', 'rework', 'other']) as grp),
  -- every group appears, with zeros when it had no calls
  calls as (
    select g.grp,
           count(c3.id) as calls,
           count(*) filter (where status = 'completed') as completed,
           count(*) filter (where pending) as pending,
           count(*) filter (where status = 'cancelled') as cancelled,
           count(*) filter (where type = 'rework') as rework,
           count(*) filter (where ftf_ok) as ftf_count,
           count(*) filter (where ftf_base) as ftf_base,
           count(done_days) as resolved,
           coalesce(sum(extract(epoch from (done_at - call_at)) / 3600) filter (where done_days is not null), 0) as resolution_hours_sum,
           count(*) filter (where done_days = 0) as age_d0,
           count(*) filter (where done_days = 1) as age_d1,
           count(*) filter (where done_days = 2) as age_d2,
           count(*) filter (where done_days between 3 and 4) as age_d3_4,
           count(*) filter (where done_days between 5 and 6) as age_d5_6,
           count(*) filter (where done_days >= 7) as age_d7p,
           count(*) filter (where pend_days <= 0) as pend_d0,
           count(*) filter (where pend_days between 1 and 2) as pend_d1_2,
           count(*) filter (where pend_days between 3 and 5) as pend_d3_5,
           count(*) filter (where pend_days between 6 and 7) as pend_d6_7,
           count(*) filter (where pend_days > 7) as pend_d7p,
           count(first_start) as responded,
           coalesce(sum(greatest(extract(epoch from (first_start - call_at)) / 3600, 0)) filter (where first_start is not null), 0) as response_hours_sum,
           coalesce(sum(work_min), 0) as work_minutes,
           count(*) filter (where status = 'completed' and work_min is not null) as work_calls,
           count(*) filter (where first_start is not null and due_by is not null) as on_time_base,
           count(*) filter (where first_start is not null and due_by is not null and first_start <= due_by) as on_time,
           count(*) filter (where status = 'completed' and rating_n > 0) as rated_calls,
           coalesce(sum(rating_n), 0) as rating_n,
           coalesce(sum(rating_stars), 0) as rating_stars
    from grps g
    left join c3 on c3.grp = g.grp
    group by g.grp
  ),
  -- ------------------------------------------------------------ money (same bill set as report_service_overview)
  b as (
    select bb.*,
           (select t.type from public.service_tickets t
             where t.org_id = v_org and t.invoice_id = bb.invoice_id
             order by t.created_at, t.id limit 1) as ticket_type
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
  gf as (
    select gl.invoice_id, coalesce(sum(gl.cost), 0) as cost
    from public.gift_logs gl
    where gl.org_id = v_org and gl.invoice_id in (select b.invoice_id from b where not b.is_return)
    group by gl.invoice_id
  ),
  money as (
    select case when b.ticket_type in ('paid', 'warranty', 'amc', 'rework') then b.ticket_type::text else 'other' end as grp,
           count(*) filter (where not b.is_return) as bills,
           coalesce(sum(b.total), 0) as revenue,
           coalesce(sum(b.total - b.gst), 0) as net_revenue,
           coalesce(sum(li.spare_cost) filter (where not b.is_return), 0) as spare_cost,
           coalesce(sum(li.missing) filter (where not b.is_return), 0) as missing_cost_lines,
           coalesce(sum(i.discount) filter (where not b.is_return), 0) as discount,
           coalesce(sum(gf.cost) filter (where not b.is_return), 0) as gift_cost,
           coalesce(sum(greatest(i.total - i.amount_paid, 0)) filter (where not b.is_return and i.cancelled_at is null), 0) as outstanding
    from b
    join public.invoices i on i.id = b.invoice_id
    left join li on li.invoice_id = b.invoice_id
    left join gf on gf.invoice_id = b.invoice_id
    group by 1
  )
  select jsonb_agg(
           (to_jsonb(cl) - 'grp' - 'resolution_hours_sum' - 'response_hours_sum' - 'work_minutes')
           || jsonb_build_object(
                'grp', cl.grp,
                'resolution_hours_sum', round(coalesce(cl.resolution_hours_sum, 0)::numeric, 4),
                'response_hours_sum', round(coalesce(cl.response_hours_sum, 0)::numeric, 4),
                'work_minutes', round(coalesce(cl.work_minutes, 0)::numeric, 2),
                'bills', coalesce(m.bills, 0), 'revenue', round(coalesce(m.revenue, 0), 2),
                'net_revenue', round(coalesce(m.net_revenue, 0), 2), 'spare_cost', round(coalesce(m.spare_cost, 0), 2),
                'missing_cost_lines', coalesce(m.missing_cost_lines, 0), 'discount', round(coalesce(m.discount, 0), 2),
                'gift_cost', round(coalesce(m.gift_cost, 0), 2), 'outstanding', round(coalesce(m.outstanding, 0), 2))
           order by array_position(array['paid', 'warranty', 'amc', 'rework', 'other'], cl.grp))
  into v_groups
  from calls cl
  left join money m on m.grp = cl.grp;

  select coalesce(sum(total), 0) into v_company from public._report_invoice_base(v_org, v_from, v_to);

  -- operating costs (master only, same rule as report_service_overview)
  if v_master then
    select coalesce(sum(e.amount) filter (where e.category = 'salary'), 0),
           coalesce(sum(e.amount) filter (where e.category in ('petrol', 'parking')), 0)
      into v_salary, v_travel
    from public.expenses e
    where e.org_id = v_org and e.date >= p_from and e.date <= p_to and e.voided_at is null
      and (e.category in ('petrol', 'parking')
           or (e.category = 'salary' and exists (
                 select 1 from public.technicians t
                 where t.profile_id = e.staff_id and t.org_id = v_org and not coalesce(t.is_test, false))));
  end if;

  return jsonb_build_object(
    'groups', v_groups,
    'company_revenue', round(v_company, 2),
    'technician_salary', v_salary,   -- null for non-master
    'travel_cost', v_travel,         -- null for non-master
    'can_see_costs', v_master
  );
end;
$$;

revoke all on function public.report_service_dashboard(date, date) from public, anon;
grant execute on function public.report_service_dashboard(date, date) to authenticated;

create or replace function public.report_service_monthly_revenue(p_as_of date, p_months integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_org uuid := public._report_org();
  v_result jsonb;
begin
  if p_as_of is null or p_months is null or p_months < 1 or p_months > 24 then
    raise exception 'report_service_monthly_revenue: p_as_of is required and p_months must be 1–24';
  end if;

  with w as (
    select (date_trunc('month', p_as_of::timestamp) - make_interval(months => g.i))::date as m_start
    from generate_series(0, p_months - 1) g(i)
  ),
  win as (
    select w.m_start, least((w.m_start + interval '1 month')::date - 1, p_as_of) as m_end from w
  ),
  v as (
    select win.m_start, win.m_end,
           (select jsonb_build_object('rev', coalesce(sum(total), 0), 'bills', count(*) filter (where not is_return))
              from public._report_invoice_base(v_org, public._report_ist_start(win.m_start), public._report_ist_start(win.m_end + 1))
             where class = 'service') as cur,
           (select jsonb_build_object('rev', coalesce(sum(total), 0), 'bills', count(*) filter (where not is_return))
              from public._report_invoice_base(v_org,
                     public._report_ist_start((win.m_start - interval '1 year')::date),
                     public._report_ist_start((win.m_end - interval '1 year')::date + 1))
             where class = 'service') as prev
    from win
  )
  select jsonb_agg(jsonb_build_object(
      'month', to_char(v.m_start, 'YYYY-MM'),
      'through', v.m_end,
      'to_date', v.m_end < (v.m_start + interval '1 month')::date - 1,
      'this_year', round((v.cur ->> 'rev')::numeric, 2),
      'this_year_bills', (v.cur ->> 'bills')::int,
      'last_year', round((v.prev ->> 'rev')::numeric, 2),
      'last_year_bills', (v.prev ->> 'bills')::int)
    order by v.m_start)
  into v_result
  from v;
  return v_result;
end;
$$;

revoke all on function public.report_service_monthly_revenue(date, integer) from public, anon;
grant execute on function public.report_service_monthly_revenue(date, integer) to authenticated;

commit;
