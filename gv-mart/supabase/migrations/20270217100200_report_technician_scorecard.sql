-- Technician scorecard, feature 3: report_technician_scorecard(p_month) — build-docs/features/tech-scorecard-report.md
-- Read only. Per active, non-test technician for one month (current month = to date):
--   P1 attendance & work time (photo 2 left), P2 call productivity (photo 2 right), P3 employee cost (photo 1),
--   P4 cost & profitability (photo 3 left), P5 tech contribution (photo 3 right + photo 5), and the photo-4 score.
-- Rules (owner decisions 2026-12-15, build-docs/PLAN.md §3-4):
--   * Working days = org work weekdays (settings.lead_work_days, ISO 1=Mon) from the later of month start / technician
--     created date, up to today; approved leave days are left out; absent = working day with no check-in and no leave.
--   * Paid (on-duty) hours = check-in -> check-out minus ended breaks (and the attendance lunch window when no lunch break
--     row exists); overtime = per day beyond settings work_end - work_start; productive = visit minutes; travel (estimate)
--     = km logged x per_km_minutes; idle = paid - productive - travel (floored at 0).
--   * Calls = report_service_dashboard's call set (call date in month, AMC contract visit = first appointment, no
--     delivery, no test customer); not-yet-due AMC visits left out. A call belongs to the technician on its latest
--     appointment, else on its latest visit. Converted (to sale) calls count as completed.
--   * Money is ex-GST. Revenue = this technician's service bills (bill -> earliest linked ticket -> its technician) +
--     non-service bills with invoices.sold_by = this technician's profile, from _report_invoice_base (returns included).
--     Spare/product cost = bill line cost snapshots, plus spares used on visits whose ticket has no bill (warranty/AMC)
--     at spares.cost_price; a line with no cost (null or 0) is counted in missing_cost_lines.
--     Overhead pool = non-voided expenses in the month except purchase, petrol, parking and anything tagged to a
--     technician (already in employee cost); each technician carries pool x (technician revenue / company revenue).
--     Gross = revenue - spare cost - employee cost; Net = gross - overhead.
--   * Referral revenue = bills in the month of customers this technician referred (customers.referred_by_user_id, or a
--     won lead with leads.owner_id), minus bills already counted as the technician's own (P4): AMC / Service / Product
--     (sales + rental).
--   * Metric with no data -> excluded and the score rescaled over the points available.

-- The technician a ticket belongs to: latest appointment's technician, else latest visit's.
create or replace function public._ticket_technician(p_ticket_id uuid)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select a.technician_id from public.appointments a
      where a.ticket_id = p_ticket_id and a.technician_id is not null
      order by a.scheduled_at desc nulls last, a.created_at desc limit 1),
    (select v.technician_id from public.service_visits v
      where v.ticket_id = p_ticket_id
      order by coalesce(v.timer_start, v.created_at) desc limit 1));
$$;
revoke all on function public._ticket_technician(uuid) from public, anon, authenticated;

-- Internal: every figure for the month, money included. p_technician_id null = all active non-test technicians;
-- given = only that technician (test or inactive included, for the technician's own card). Callers check permissions.
create or replace function public._technician_scorecard_rows(p_org uuid, p_month date, p_technician_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_first date := date_trunc('month', p_month)::date;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_last date := least((date_trunc('month', p_month) + interval '1 month - 1 day')::date, v_today);
  v_from timestamptz := public._report_ist_start(v_first);
  v_to timestamptz := public._report_ist_start(v_last + 1);
  s record;
  v_pool numeric;
  v_company numeric;
  v_unassigned integer;
  v_rows jsonb;
begin
  select coalesce(st.lead_work_days, '{1,2,3,4,5,6}'::smallint[]) as work_days,
         coalesce(st.late_cutoff, '09:15'::time) as late_cutoff,
         coalesce(st.per_km_minutes, 2) as per_km_minutes,
         coalesce(extract(epoch from (st.work_end - st.work_start)) / 3600.0, 10.5) as shift_h
    into s
    from (select 1) d
    left join public.settings st on st.org_id = p_org;

  select coalesce(sum(e.amount), 0) into v_pool
    from public.expenses e
   where e.org_id = p_org and e.voided_at is null and e.date >= v_first and e.date <= v_last
     and e.category not in ('purchase', 'petrol', 'parking')
     and not exists (select 1 from public.technicians t where t.org_id = p_org and t.profile_id = e.staff_id);
  select coalesce(sum(b.total - b.gst), 0) into v_company from public._report_invoice_base(p_org, v_from, v_to) b;

  with
  tech as (
    select t.id, t.profile_id, coalesce(p.full_name, '—') as name,
           greatest(v_first, (t.created_at at time zone 'Asia/Kolkata')::date) as start_d
      from public.technicians t
      left join public.profiles p on p.id = t.profile_id
     where t.org_id = p_org
       and case when p_technician_id is not null then t.id = p_technician_id
                else t.is_active and not coalesce(t.is_test, false) end
       and (t.created_at at time zone 'Asia/Kolkata')::date <= v_last
  ),
  -- ------------------------------------------------------------------ P1 attendance & work time
  days as (
    select tech.id as technician_id, d::date as d
      from tech, generate_series(tech.start_d, v_last, interval '1 day') d
     where extract(isodow from d)::smallint = any (s.work_days)
  ),
  lv as (
    select dd.technician_id, dd.d
      from days dd
     where exists (select 1 from public.technician_leave_requests lr
                    where lr.org_id = p_org and lr.technician_id = dd.technician_id and lr.status = 'approved'
                      and dd.d between lr.start_date and lr.end_date)
  ),
  att as (
    select a.technician_id, a.date, a.is_late,
           (a.check_in_at at time zone 'Asia/Kolkata')::time as in_time,
           exists (select 1 from days where days.technician_id = a.technician_id and days.d = a.date)
             and not exists (select 1 from lv where lv.technician_id = a.technician_id and lv.d = a.date) as on_working_day,
           case when a.check_out_at > a.check_in_at then greatest(
             extract(epoch from (a.check_out_at - a.check_in_at)) / 3600.0
             - coalesce((select sum(extract(epoch from (b.ended_at - b.started_at))) / 3600.0
                           from public.technician_breaks b where b.attendance_id = a.id and b.ended_at > b.started_at), 0)
             - case when a.lunch_end > a.lunch_start
                     and not exists (select 1 from public.technician_breaks b where b.attendance_id = a.id and b.kind = 'lunch')
                    then extract(epoch from (a.lunch_end - a.lunch_start)) / 3600.0 else 0 end, 0) end as duty_h
      from public.attendance a
      join tech on tech.id = a.technician_id
     where a.org_id = p_org and a.date between tech.start_d and v_last and a.check_in_at is not null
  ),
  p1 as (
    select tech.id as technician_id,
           (select count(*) from days where days.technician_id = tech.id) as working_days,
           (select count(*) from lv where lv.technician_id = tech.id) as leave_days,
           (select count(*) from att where att.technician_id = tech.id) as present_days,
           (select count(*) from att where att.technician_id = tech.id and att.on_working_day) as present_working,
           (select count(*) from att where att.technician_id = tech.id and att.is_late) as late_days,
           (select coalesce(sum(greatest(0, extract(epoch from (att.in_time - s.late_cutoff)) / 3600.0)), 0)
              from att where att.technician_id = tech.id and att.is_late) as late_h,
           (select coalesce(sum(att.duty_h), 0) from att where att.technician_id = tech.id) as paid_h,
           (select coalesce(sum(greatest(att.duty_h - s.shift_h, 0)), 0) from att where att.technician_id = tech.id) as overtime_h,
           (select coalesce(sum(greatest(coalesce(v.actual_duration_minutes::numeric,
                                                  extract(epoch from (v.timer_end - v.timer_start)) / 60), 0)), 0) / 60.0
              from public.service_visits v
             where v.org_id = p_org and v.technician_id = tech.id and v.timer_start >= v_from and v.timer_start < v_to
               and not public._visit_is_test(v.id)) as productive_h,
           (select coalesce(sum(k.km), 0) * s.per_km_minutes / 60.0
              from public.technician_km_log k
             where k.org_id = p_org and k.technician_id = tech.id and k.entry_date between tech.start_d and v_last) as travel_h
      from tech
  ),
  -- ------------------------------------------------------------------ P2 calls
  c0 as (
    select t.id, t.type, t.status, t.invoice_id, t.rework_responsible_technician_id,
           case when t.contract_id is not null and t.type = 'amc'
                then coalesce((select min(a.scheduled_at) from public.appointments a where a.ticket_id = t.id), t.created_at)
                else t.created_at end as call_at
      from public.service_tickets t
     where t.org_id = p_org and t.type is distinct from 'delivery' and not public.is_test_customer(t.customer_id)
  ),
  calls as (
    select c0.*, public._ticket_technician(c0.id) as technician_id,
           c0.status in ('completed', 'converted') as done,
           c0.status in ('open', 'assigned', 'in_progress') as pending,
           c0.status = 'completed' and c0.type is distinct from 'rework' as ftf_base,
           c0.status = 'completed' and c0.type is distinct from 'rework'
             and (select count(*) = 1 and not bool_or(coalesce(v.needs_revisit, false) or coalesce(v.outcome = 'passed', false))
                    from public.service_visits v where v.ticket_id = c0.id)
             and not exists (select 1 from public.service_tickets r where r.rework_of_ticket_id = c0.id) as ftf_ok
      from c0
     where c0.call_at >= v_from and c0.call_at < v_to
       and not (c0.status in ('open', 'assigned', 'in_progress') and public._ticket_is_future_amc_visit(c0.id))
  ),
  p2 as (
    select c.technician_id,
           count(*) as assigned,
           count(*) filter (where c.done) as completed,
           count(*) filter (where c.pending) as pending,
           count(*) filter (where c.status = 'cancelled') as cancelled,
           count(*) filter (where c.type = 'paid') as paid,
           count(*) filter (where c.type = 'amc') as amc,
           count(*) filter (where c.type = 'warranty') as warranty,
           count(*) filter (where c.type = 'rework') as rework_calls,
           count(*) filter (where c.type is null or c.type not in ('paid', 'amc', 'warranty', 'rework')) as other,
           count(*) filter (where c.ftf_base) as ftf_base,
           count(*) filter (where c.ftf_ok) as ftf_ok,
           count(*) filter (where c.done and c.type = 'paid') as paid_done,
           coalesce(sum(i.total - i.gst) filter (where c.done and c.type = 'paid' and i.cancelled_at is null), 0) as paid_revenue
      from calls c
      left join public.invoices i on i.id = c.invoice_id
     where c.technician_id is not null
     group by c.technician_id
  ),
  rw as (
    select c.rework_responsible_technician_id as technician_id, count(*) as n
      from calls c
     where c.type = 'rework' and c.rework_responsible_technician_id is not null
     group by 1
  ),
  -- ------------------------------------------------------------------ P4 money
  bt as (
    select bb.invoice_id, bb.class, bb.total - bb.gst as net, bb.is_return, bb.customer_id,
           case when bb.class = 'service'
                then public._ticket_technician((select t.id from public.service_tickets t
                                                 where t.org_id = p_org and t.invoice_id = bb.invoice_id
                                                 order by t.created_at, t.id limit 1))
                else (select t.id from public.technicians t where t.org_id = p_org and t.profile_id = i.sold_by limit 1)
           end as technician_id
      from public._report_invoice_base(p_org, v_from, v_to) bb
      join public.invoices i on i.id = bb.invoice_id
  ),
  li as (
    select ii.invoice_id,
           coalesce(sum(ii.qty * ii.cost) filter (where ii.cost > 0), 0) as cost,
           count(*) filter (where ii.item_type in ('spare', 'product') and ii.qty > 0 and coalesce(ii.cost, 0) = 0) as missing
      from public.invoice_items ii
     where ii.invoice_id in (select bt.invoice_id from bt where bt.technician_id is not null and not bt.is_return)
     group by ii.invoice_id
  ),
  p4 as (
    select bt.technician_id,
           coalesce(sum(bt.net), 0) as revenue,
           coalesce(sum(li.cost), 0) as bill_cost,
           coalesce(sum(li.missing), 0) as bill_missing
      from bt
      left join li on li.invoice_id = bt.invoice_id and not bt.is_return
     where bt.technician_id is not null
     group by bt.technician_id
  ),
  free_sp as (
    select v.technician_id,
           coalesce(sum(u.qty * sp.cost_price) filter (where sp.cost_price > 0), 0) as cost,
           count(*) filter (where coalesce(sp.cost_price, 0) = 0) as missing
      from public.service_spares_used u
      join public.service_visits v on v.id = u.visit_id
      join public.service_tickets t on t.id = v.ticket_id
      left join public.spares sp on sp.id = u.spare_id
     where v.org_id = p_org and v.timer_start >= v_from and v.timer_start < v_to
       and t.invoice_id is null and not public._visit_is_test(v.id)
     group by v.technician_id
  ),
  -- ------------------------------------------------------------------ P5 contribution
  ref_cust as (
    select tech.id as technician_id, c.id as customer_id
      from tech join public.customers c on c.org_id = p_org and c.referred_by_user_id = tech.profile_id
    union
    select l.owner_id, l.customer_id
      from public.leads l
     where l.org_id = p_org and l.status = 'won' and l.customer_id is not null and not l.is_test
       and l.owner_id in (select tech.id from tech)
  ),
  p5rev as (
    select rc.technician_id,
           coalesce(sum(bt.net) filter (where bt.class = 'amc'), 0) as amc,
           coalesce(sum(bt.net) filter (where bt.class = 'service'), 0) as service,
           coalesce(sum(bt.net) filter (where bt.class in ('sales', 'rental')), 0) as product
      from ref_cust rc
      join bt on bt.customer_id = rc.customer_id
     where bt.technician_id is distinct from rc.technician_id
     group by rc.technician_id
  ),
  leads5 as (
    select tech.id as technician_id, count(l.id) as leads, count(l.id) filter (where l.status = 'won') as won
      from tech
      join public.leads l on l.org_id = p_org and not l.is_test and l.created_at >= v_from and l.created_at < v_to
                         and (l.owner_id = tech.id or l.referred_by_user_id = tech.profile_id)
     group by tech.id
  ),
  rat as (
    select v.technician_id, count(r.id) as n, avg(r.stars) as stars
      from public.ratings r
      join public.service_visits v on v.id = r.visit_id
     where r.org_id = p_org and v.org_id = p_org and v.timer_start >= v_from and v.timer_start < v_to
       and not public._visit_is_test(v.id)
     group by v.technician_id
  ),
  grev as (
    select cm.google_review_technician_id as technician_id, count(*) as n
      from public.customer_members cm
     where cm.google_review_technician_id in (select tech.id from tech) and cm.google_review_photo_url is not null
       and cm.google_review_logged_at >= v_from and cm.google_review_logged_at < v_to
       and not public.is_test_customer(cm.customer_id)
     group by 1
  ),
  -- ------------------------------------------------------------------ assemble
  base as (
    select tech.id, tech.name, p1.*,
           coalesce(p2.assigned, 0) as assigned, coalesce(p2.completed, 0) as completed, coalesce(p2.pending, 0) as pending,
           coalesce(p2.cancelled, 0) as cancelled, coalesce(p2.paid, 0) as paid, coalesce(p2.amc, 0) as amc,
           coalesce(p2.warranty, 0) as warranty, coalesce(p2.rework_calls, 0) as rework_calls, coalesce(p2.other, 0) as other,
           coalesce(p2.ftf_base, 0) as ftf_base, coalesce(p2.ftf_ok, 0) as ftf_ok,
           coalesce(p2.paid_done, 0) as paid_done, coalesce(p2.paid_revenue, 0) as paid_revenue,
           coalesce(rw.n, 0) as rework_n,
           public._technician_employee_cost(p_org, tech.id, v_first) as emp,
           coalesce(p4.revenue, 0) as revenue,
           coalesce(p4.bill_cost, 0) + coalesce(free_sp.cost, 0) as spare_cost,
           coalesce(p4.bill_missing, 0) + coalesce(free_sp.missing, 0) as missing_cost_lines,
           coalesce(p5rev.amc, 0) as ref_amc, coalesce(p5rev.service, 0) as ref_service, coalesce(p5rev.product, 0) as ref_product,
           coalesce(leads5.leads, 0) as leads, coalesce(leads5.won, 0) as won,
           coalesce(rat.n, 0) as rating_n, rat.stars as rating_avg, coalesce(grev.n, 0) as google_reviews
      from tech
      join p1 on p1.technician_id = tech.id
      left join p2 on p2.technician_id = tech.id
      left join rw on rw.technician_id = tech.id
      left join p4 on p4.technician_id = tech.id
      left join free_sp on free_sp.technician_id = tech.id
      left join p5rev on p5rev.technician_id = tech.id
      left join leads5 on leads5.technician_id = tech.id
      left join rat on rat.technician_id = tech.id
      left join grev on grev.technician_id = tech.id
  ),
  mny as (
    select b.*, (b.emp ->> 'total')::numeric as emp_cost,
           case when v_company > 0 and b.revenue > 0 then round(v_pool * b.revenue / v_company, 2) else 0 end as overhead
      from base b
  ),
  calc as (
    select m.*,
           m.spare_cost + m.emp_cost + m.overhead as total_cost,
           m.revenue - m.spare_cost - m.emp_cost as gross,
           m.revenue - m.spare_cost - m.emp_cost - m.overhead as net,
           greatest(m.working_days - m.leave_days - m.present_working, 0) as absent_days,
           greatest(m.paid_h - m.productive_h - m.travel_h, 0) as idle_h
      from mny m
  ),
  vals as (
    select c.*,
           case when c.working_days - c.leave_days > 0
                then least(round(c.present_working * 100.0 / (c.working_days - c.leave_days), 1), 100) end as v_attendance_pct,
           case when c.present_days > 0 then c.late_days end as v_late_days,
           case when c.assigned > 0 then round(c.completed * 100.0 / c.assigned, 1) end as v_completion_pct,
           case when c.present_days > 0 then round(c.completed::numeric / c.present_days, 2) end as v_calls_per_day,
           case when c.paid_h > 0 then least(round(c.productive_h * 100 / c.paid_h, 1), 100) end as v_productive_hours_pct,
           case when c.revenue > 0 then round(c.net * 100 / c.revenue, 1) when c.total_cost > 0 then -100 end as v_net_margin_pct,
           case when c.revenue > 0 then round(c.gross * 100 / c.revenue, 1) when c.spare_cost + c.emp_cost > 0 then -100 end as v_gross_margin_pct,
           case when c.ftf_base > 0 then round(c.rework_n * 100.0 / c.ftf_base, 1) end as v_rework_pct,
           case when c.ftf_base > 0 then round(c.ftf_ok * 100.0 / c.ftf_base, 1) end as v_first_time_fix_pct,
           case when c.assigned > 0 then round(c.pending * 100.0 / c.assigned, 1) end as v_pending_pct,
           round(c.rating_avg, 2) as v_avg_rating,
           case when c.completed > 0 or c.rating_n > 0 then c.rating_n end as v_review_count,
           c.ref_amc + c.ref_service + c.ref_product as v_referral_revenue,
           case when c.leads > 0 then round(c.won * 100.0 / c.leads, 1) end as v_lead_conversion_pct
      from calc c
  ),
  scored as (
    select v.id, m.key, m.pillar, m.sort, m.points, m.zero_at, m.full_at, x.value,
           public._scorecard_points(x.value, m.points, m.zero_at, m.full_at) as earned
      from vals v
      join public.scorecard_metrics m on m.org_id = p_org and m.is_active
      cross join lateral (select case m.key
          when 'attendance_pct' then v.v_attendance_pct when 'late_days' then v.v_late_days
          when 'completion_pct' then v.v_completion_pct when 'calls_per_day' then v.v_calls_per_day
          when 'productive_hours_pct' then v.v_productive_hours_pct when 'net_margin_pct' then v.v_net_margin_pct
          when 'gross_margin_pct' then v.v_gross_margin_pct when 'rework_pct' then v.v_rework_pct
          when 'first_time_fix_pct' then v.v_first_time_fix_pct when 'pending_pct' then v.v_pending_pct
          when 'avg_rating' then v.v_avg_rating when 'review_count' then v.v_review_count
          when 'referral_revenue' then v.v_referral_revenue when 'lead_conversion_pct' then v.v_lead_conversion_pct
        end::numeric as value) x
  ),
  totals as (
    select sc.id,
           sum(sc.earned) as earned,
           sum(sc.points) filter (where sc.value is not null) as available,
           jsonb_agg(jsonb_build_object('key', sc.key, 'pillar', sc.pillar, 'value', sc.value, 'points', sc.points,
                                        'earned', sc.earned, 'zero_at', sc.zero_at, 'full_at', sc.full_at) order by sc.sort) as metrics
      from scored sc
     group by sc.id
  ),
  pillars as (
    select p.id, jsonb_agg(jsonb_build_object('pillar', p.pillar, 'earned', p.earned, 'max', p.max, 'available', p.available)
                           order by p.first_sort) as pillars
      from (select sc.id, sc.pillar, min(sc.sort) as first_sort, round(coalesce(sum(sc.earned), 0), 2) as earned,
                   sum(sc.points) as max, coalesce(sum(sc.points) filter (where sc.value is not null), 0) as available
              from scored sc group by sc.id, sc.pillar) p
     group by p.id
  ),
  fin as (
    select v.*, tt.metrics, pl.pillars, tt.available,
           case when tt.available > 0 then round(coalesce(tt.earned, 0) * 100 / tt.available, 1) end as score
      from vals v
      left join totals tt on tt.id = v.id
      left join pillars pl on pl.id = v.id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'technician_id', f.id,
           'name', f.name,
           'attendance', jsonb_build_object(
             'working_days', f.working_days, 'leave_days', f.leave_days, 'present_days', f.present_days,
             'absent_days', f.absent_days, 'late_days', f.late_days, 'late_hours', round(f.late_h, 2),
             'paid_hours', round(f.paid_h, 2), 'overtime_hours', round(f.overtime_h, 2), 'productive_hours', round(f.productive_h, 2),
             'travel_hours', round(f.travel_h, 2), 'idle_hours', round(f.idle_h, 2)),
           'calls', jsonb_build_object(
             'assigned', f.assigned, 'completed', f.completed, 'pending', f.pending, 'cancelled', f.cancelled,
             'paid', f.paid, 'amc', f.amc, 'warranty', f.warranty, 'rework', f.rework_calls, 'other', f.other,
             'rework_responsible', f.rework_n, 'first_time_fix', f.ftf_ok, 'first_time_fix_base', f.ftf_base,
             'paid_completed', f.paid_done,
             'paid_call_avg', case when f.paid_done > 0 then round(f.paid_revenue / f.paid_done, 2) end),
           'employee_cost', f.emp,
           'profit', jsonb_build_object(
             'revenue', round(f.revenue, 2), 'spare_cost', round(f.spare_cost, 2), 'employee_cost', round(f.emp_cost, 2),
             'overhead', f.overhead, 'total_cost', round(f.total_cost, 2), 'gross_profit', round(f.gross, 2),
             'net_profit', round(f.net, 2), 'missing_cost_lines', f.missing_cost_lines,
             'avg_cost_per_call', case when f.completed > 0 then round(f.total_cost / f.completed, 2) end),
           'contribution', jsonb_build_object(
             'leads', f.leads, 'converted', f.won, 'amc_value', round(f.ref_amc, 2), 'service_value', round(f.ref_service, 2),
             'product_value', round(f.ref_product, 2), 'referral_revenue', round(f.ref_amc + f.ref_service + f.ref_product, 2),
             'avg_rating', round(f.rating_avg, 2), 'rating_count', f.rating_n, 'google_reviews', f.google_reviews,
             'incentive', (f.emp ->> 'incentive')::numeric),
           'metrics', coalesce(f.metrics, '[]'::jsonb),
           'pillars', coalesce(f.pillars, '[]'::jsonb),
           'score', f.score,
           'grade', public._scorecard_grade(f.score),
           'points_available', coalesce(f.available, 0)
         ) order by f.score desc nulls last, f.name, f.id), '[]'::jsonb),
         (select count(*) from calls where calls.technician_id is null)
    into v_rows, v_unassigned
    from fin f;

  return jsonb_build_object(
    'month', v_first,
    'as_of', v_last,
    'technicians', v_rows,
    'unassigned_calls', v_unassigned,
    'overhead_pool', v_pool,
    'company_revenue', round(v_company, 2),
    'config_missing', not exists (select 1 from public.scorecard_metrics m where m.org_id = p_org and m.is_active)
  );
end;
$$;
revoke all on function public._technician_scorecard_rows(uuid, date, uuid) from public, anon, authenticated;

-- Reports -> Technician Scorecard. Staff only (_report_org); every money figure is master only.
create or replace function public.report_technician_scorecard(p_month date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_org uuid := public._report_org();
  v_master boolean := coalesce(public.is_master(), false);
  r jsonb;
begin
  if p_month is null then
    raise exception 'report_technician_scorecard: p_month is required';
  end if;
  if date_trunc('month', p_month) > date_trunc('month', (now() at time zone 'Asia/Kolkata')::date) then
    raise exception 'report_technician_scorecard: month is in the future';
  end if;

  r := public._technician_scorecard_rows(v_org, p_month, null);
  if v_master then
    return r || jsonb_build_object('can_see_costs', true);
  end if;

  return r - 'overhead_pool' - 'company_revenue' || jsonb_build_object(
    'can_see_costs', false,
    'technicians', coalesce((
      select jsonb_agg(e - 'employee_cost' - 'profit' || jsonb_build_object(
               'calls', (e -> 'calls') - 'paid_call_avg',
               'contribution', (e -> 'contribution') - 'amc_value' - 'service_value' - 'product_value' - 'referral_revenue' - 'incentive',
               'metrics', (select coalesce(jsonb_agg(case when m ->> 'key' in ('net_margin_pct', 'gross_margin_pct', 'referral_revenue')
                                                       then m - 'value' - 'zero_at' - 'full_at' else m end order by o), '[]'::jsonb)
                             from jsonb_array_elements(e -> 'metrics') with ordinality as x(m, o)))
             order by n)
        from jsonb_array_elements(r -> 'technicians') with ordinality as t(e, n)), '[]'::jsonb));
end;
$$;
revoke all on function public.report_technician_scorecard(date) from public, anon;
grant execute on function public.report_technician_scorecard(date) to authenticated;
