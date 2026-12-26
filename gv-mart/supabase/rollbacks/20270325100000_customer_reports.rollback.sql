-- Rollback for 20270325100000_customer_reports.sql (build-docs/features/customer-reports.md).
-- Drops the Phase 6 functions and columns (inactivity reasons / follow-up dates / dissatisfaction reasons entered since are
-- lost), then re-creates the Phase 5 functions exactly as 20270322100000_customer_dashboard.sql made them.
-- Roll back the app first (it calls the new RPCs and the p_filters argument).
drop function public.log_customer_report_export(text, text, date, date, jsonb, integer);
drop function public.set_rating_dissatisfaction_reason(uuid, text);
drop function public.set_customer_inactivity(uuid, text, date);
drop function public.report_customer_feedback_list(date, date, jsonb, integer, text, integer, integer);
drop function public.report_customer_new_by_month(integer, jsonb);
drop function public.report_customer_inactive_list(date, date, jsonb, text, boolean, integer, integer);
drop function public.report_customer_reports_list(text[], date, date, jsonb, integer, integer);
drop function public.report_customer_reports(date, date, jsonb);
drop function public.report_customer_referrals(date, date, integer, integer, jsonb);
drop function public.report_customer_dashboard_list(text, date, date, integer, integer, jsonb);
drop function public.report_customer_dashboard(date, date, jsonb);
drop function public._customer_metrics_filtered(uuid, date, date, jsonb);
drop function public._customer_filter_options(uuid);
drop function public._customer_report_keys(uuid, date, date, jsonb);
drop function public._customer_dims(uuid, date);
drop function public._customer_units(uuid, date);
drop function public._customer_filter_match(text, text, text, uuid[], boolean, jsonb);
drop function public._customer_filters_check(jsonb);
drop function public._customer_metrics(uuid, date, date);
drop function public._customer_metric_keys();
drop function public._customer_dashboard_org(date, date);
alter table public.ratings drop column dissatisfaction_reason;
alter table public.customers drop column inactivity_reason, drop column next_follow_up_date;
alter table public.settings drop column customer_value_bands, drop column upgrade_eligible_years;
drop function public._customer_value_bands_ok(numeric[]);

-- Phase 5 functions as they were ----------------------------------------------------------------------------------------
-- 1. the shared metric rows ----------------------------------------------------------------------------------------------
create function public._customer_metrics(p_org uuid, p_from date, p_to date)
returns table (
  customer_id uuid,
  metrics text[],
  revenue numeric,
  rating_sum numeric,
  rating_n integer,
  points_earned integer,
  points_redeemed integer
)
language sql
stable
set search_path = public, pg_temp
as $$
  with prm as (
    select a.as_of,
           public._report_ist_start(p_from) as from_ts,
           public._report_ist_start(a.as_of + 1) as end_ts,
           least(public._report_ist_start(a.as_of + 1), now()) as cut_ts,  -- "past SLA" can't be later than now
           coalesce((select s.paid_service_due_window_days from public.settings s where s.org_id = p_org), 7) as win
    from (select least(p_to, (now() at time zone 'Asia/Kolkata')::date) as as_of) a
  ),
  fe as (select f.* from prm cross join lateral public._customer_card_facts(p_org, prm.as_of) f),
  fs as (select f.customer_id, f.is_active from prm cross join lateral public._customer_card_facts(p_org, p_from - 1) f),
  base as (
    select fe.customer_id, fe.created_at, fe.is_active, fe.last_activity_at, fe.amc_renewal_due,
           coalesce(c.notes ilike 'Legacy Optech%', false) as legacy,  -- Section 0 decision 1: imports are existing customers
           fs.customer_id is not null as existed_at_start, coalesce(fs.is_active, false) as active_at_start
    from fe
    join public.customers c on c.id = fe.customer_id
    left join fs on fs.customer_id = fe.customer_id
  ),
  -- transactions = invoices not cancelled by the as-of date (same set as the Working Dashboard's activity)
  inv as (
    select i.customer_id, min(i.created_at) as first_at,
           bool_or(i.created_at >= prm.from_ts) as in_period,
           bool_or(i.created_at < prm.from_ts) as before_period
    from public.invoices i cross join prm
    where i.org_id = p_org and i.customer_id is not null and i.created_at < prm.end_ts
      and (i.cancelled_at is null or i.cancelled_at >= prm.end_ts)
    group by i.customer_id
  ),
  rev as (
    select b.customer_id, sum(b.total - b.gst) as amount
    from prm cross join lateral public._report_invoice_base(p_org, prm.from_ts, prm.end_ts) b
    where b.customer_id is not null
    group by b.customer_id
  ),
  rat as (
    select t.customer_id, sum(r.stars) as s, count(*)::integer as n
    from public.ratings r
    join public.service_visits v on v.id = r.visit_id
    join public.service_tickets t on t.id = v.ticket_id
    cross join prm
    where r.org_id = p_org and r.created_at >= prm.from_ts and r.created_at < prm.end_ts
    group by t.customer_id
  ),
  svc_due as (
    select u.customer_id from prm cross join lateral public._paid_service_units(p_org, prm.as_of) u
    where u.status = 'due' and u.due_date <= prm.as_of + prm.win
    union
    select a.customer_id from public.amc_contracts a cross join prm
    where a.org_id = p_org and (a.cancelled_at is null or a.cancelled_at >= prm.end_ts)
      and a.start_date <= prm.as_of and a.expiry_date >= prm.as_of and a.next_service_date <= prm.as_of + prm.win
  ),
  cross_sell as (
    select distinct o.customer_id from public.customer_opportunities o cross join prm
    where o.org_id = p_org and o.type = 'sales' and o.created_at < prm.end_ts
      and (o.closed_at is null or o.closed_at >= prm.end_ts)
  ),
  esc as (
    select t.customer_id
    from public.service_tickets t
    left join lateral (select max(sv.timer_end) as done_at from public.service_visits sv where sv.ticket_id = t.id) v on true
    cross join prm
    where t.org_id = p_org and t.created_at < prm.end_ts and t.sla_due_at < prm.cut_ts
      and coalesce(case t.status
                     when 'completed' then coalesce(v.done_at, t.updated_at)
                     when 'cancelled' then coalesce(t.cancelled_at, t.updated_at)
                     when 'converted' then coalesce(t.converted_at, t.updated_at)
                   end, 'infinity'::timestamptz) >= prm.end_ts
    union
    select t.customer_id
    from public.approvals a
    join public.service_tickets t on t.id = a.ref_id
    cross join prm
    where a.org_id = p_org and a.type::text = 'rework' and a.created_at < prm.end_ts
      and (a.status::text = 'pending' or a.updated_at >= prm.end_ts)
  ),
  pts as (
    select rp.customer_id,
           coalesce(sum(rp.points) filter (where rp.points > 0), 0)::integer as earned,
           coalesce(-sum(rp.points) filter (where rp.points < 0), 0)::integer as redeemed
    from public.referral_points rp cross join prm
    where rp.org_id = p_org and rp.created_at >= prm.from_ts and rp.created_at < prm.end_ts
    group by rp.customer_id
  ),
  referred as (
    select c.id as customer_id from public.customers c cross join prm
    where c.org_id = p_org and (c.referred_by_customer_id is not null or c.referred_by_user_id is not null)
      and coalesce(c.referred_at, c.created_at) >= prm.from_ts and coalesce(c.referred_at, c.created_at) < prm.end_ts
  ),
  f as (
    select b.*,
      coalesce(inv.in_period, false) as transacting,
      coalesce(inv.before_period, false) as had_before,
      inv.first_at is not null and inv.first_at >= prm.from_ts and not b.legacy as is_new,
      coalesce(b.last_activity_at >= prm.from_ts, false) as active_in_period,
      rev.amount, rat.s, rat.n, pts.earned, pts.redeemed,
      sd.customer_id is not null as service_due,
      cs.customer_id is not null as cross_sell,
      e.customer_id is not null as escalation,
      rf.customer_id is not null as referred
    from base b
    cross join prm
    left join inv on inv.customer_id = b.customer_id
    left join rev on rev.customer_id = b.customer_id
    left join rat on rat.customer_id = b.customer_id
    left join pts on pts.customer_id = b.customer_id
    left join (select distinct customer_id from svc_due) sd on sd.customer_id = b.customer_id
    left join cross_sell cs on cs.customer_id = b.customer_id
    left join (select distinct customer_id from esc) e on e.customer_id = b.customer_id
    left join referred rf on rf.customer_id = b.customer_id
  )
  select f.customer_id,
    array_remove(array[
      'total',
      case when f.is_new then 'new' end,
      case when f.is_active then 'active' else 'inactive' end,
      case when f.transacting then 'transacting' end,
      case when f.transacting and f.had_before then 'repeat' end,
      case when f.existed_at_start and not f.active_at_start and f.active_in_period and not f.is_new then 'reactivated' end,
      case when f.active_at_start then 'activeAtStart' end,
      case when f.active_at_start and f.is_active then 'retained' end,
      case when f.amount is not null and f.is_new then 'newRevenue' end,
      case when f.amount is not null and not f.is_new then 'existingRevenue' end,
      case when f.n > 0 then 'rated' end,
      case when f.service_due then 'serviceDue' end,
      case when f.amc_renewal_due then 'amcRenewalDue' end,
      case when f.cross_sell then 'crossSell' end,
      case when f.escalation then 'escalation' end,
      case when f.referred then 'referred' end,
      case when f.earned is not null then 'rewards' end
    ], null),
    f.amount, f.s, f.n, f.earned, f.redeemed
  from f
$$;
revoke all on function public._customer_metrics(uuid, date, date) from public, anon, authenticated;

-- the keys a list can be opened for (Customer Dashboard boxes)
create function public._customer_metric_keys()
returns text[]
language sql
immutable
set search_path = public, pg_temp
as $$
  select array['total', 'new', 'active', 'inactive', 'transacting', 'repeat', 'reactivated', 'activeAtStart', 'retained',
               'newRevenue', 'existingRevenue', 'rated', 'serviceDue', 'amcRenewalDue', 'crossSell', 'escalation',
               'referred', 'rewards']
$$;
revoke all on function public._customer_metric_keys() from public, anon, authenticated;

-- caller gate + period check shared by the three report functions
create function public._customer_dashboard_org(p_from date, p_to date)
returns uuid
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid := public._report_org();
begin
  if not coalesce(public.is_master(), false) then
    raise exception 'customer dashboard: master only' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_from > p_to or p_from < date '2000-01-01' or p_to - p_from > 3660
     or p_from > (now() at time zone 'Asia/Kolkata')::date then
    raise exception 'customer dashboard: invalid period' using errcode = '22023';
  end if;
  return v_org;
end;
$$;
revoke all on function public._customer_dashboard_org(date, date) from public, anon, authenticated;

-- 2. the dashboard: count per key + revenue, rating, points ----------------------------------------------------------------
create function public.report_customer_dashboard(p_from date, p_to date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid := public._customer_dashboard_org(p_from, p_to);
  v_as_of date := least(p_to, (now() at time zone 'Asia/Kolkata')::date);
  v_total_rev numeric;
  v_res jsonb;
begin
  -- all period net revenue (the sales reports' figure); Existing = this minus New
  select coalesce(sum(b.total - b.gst), 0) into v_total_rev
  from public._report_invoice_base(v_org, public._report_ist_start(p_from), public._report_ist_start(v_as_of + 1)) b;

  with m as (select * from public._customer_metrics(v_org, p_from, p_to))
  select jsonb_build_object(
    'as_of', v_as_of,
    'counts', (select jsonb_object_agg(k.key, (select count(*) from m where k.key = any(m.metrics)))
               from unnest(public._customer_metric_keys()) as k(key)),
    'revenue', jsonb_build_object(
      'total', round(v_total_rev, 2),
      'new', round(coalesce((select sum(m.revenue) from m where 'new' = any(m.metrics)), 0), 2),
      'existing', round(v_total_rev - coalesce((select sum(m.revenue) from m where 'new' = any(m.metrics)), 0), 2)),
    'rating', jsonb_build_object(
      'count', coalesce((select sum(m.rating_n) from m), 0),
      'average', (select round(sum(m.rating_sum) / nullif(sum(m.rating_n), 0), 2) from m)),
    'points', jsonb_build_object(
      'earned', coalesce((select sum(m.points_earned) from m), 0),
      'redeemed', coalesce((select sum(m.points_redeemed) from m), 0)),
    'window_days', coalesce((select s.paid_service_due_window_days from public.settings s where s.org_id = v_org), 7)
  ) into v_res;
  return v_res;
end;
$$;
revoke all on function public.report_customer_dashboard(date, date) from public, anon;
grant execute on function public.report_customer_dashboard(date, date) to authenticated;

-- 3. one page of a box's customers (newest first) + the exact total --------------------------------------------------------
create function public.report_customer_dashboard_list(
  p_metric text,
  p_from date,
  p_to date,
  p_limit integer default 20,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid := public._customer_dashboard_org(p_from, p_to);
  v_res jsonb;
begin
  if p_metric is null or not (p_metric = any(public._customer_metric_keys())) then
    raise exception 'customer dashboard: unknown metric %', coalesce(p_metric, 'null') using errcode = '22023';
  end if;
  if p_limit is null or p_limit not between 1 and 200 or p_offset is null or p_offset < 0 then
    raise exception 'customer dashboard: invalid page' using errcode = '22023';
  end if;
  with m as (
    select m.customer_id, c.created_at
    from public._customer_metrics(v_org, p_from, p_to) m
    join public.customers c on c.id = m.customer_id
    where p_metric = any(m.metrics)
  )
  select jsonb_build_object(
    'total', (select count(*) from m),
    'ids', coalesce((select jsonb_agg(p.customer_id order by p.created_at desc, p.customer_id)
                     from (select * from m order by m.created_at desc, m.customer_id limit p_limit offset p_offset) p), '[]'::jsonb)
  ) into v_res;
  return v_res;
end;
$$;
revoke all on function public.report_customer_dashboard_list(text, date, date, integer, integer) from public, anon;
grant execute on function public.report_customer_dashboard_list(text, date, date, integer, integer) to authenticated;

-- 4. Referral Customer List: referrer, referred customer, date, status (same set as the 'referred' key) --------------------
create function public.report_customer_referrals(p_from date, p_to date, p_limit integer default 20, p_offset integer default 0)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid := public._customer_dashboard_org(p_from, p_to);
  v_res jsonb;
begin
  if p_limit is null or p_limit not between 1 and 200 or p_offset is null or p_offset < 0 then
    raise exception 'customer dashboard: invalid page' using errcode = '22023';
  end if;
  with r as (
    select c.id, c.name, coalesce(c.referred_at, c.created_at) as referred_on,
           case when c.referred_by_customer_id is not null then 'customer' else 'staff' end as referrer_kind,
           coalesce(rc.name, rp.full_name) as referrer_name,
           c.referred_by_customer_id as referrer_customer_id,
           -- [ASSUMED] converted = the referred customer has a bill that is not cancelled
           case when exists (select 1 from public.invoices i where i.customer_id = c.id and i.cancelled_at is null)
                then 'converted' else 'pending' end as status
    from public._customer_metrics(v_org, p_from, p_to) m
    join public.customers c on c.id = m.customer_id
    left join public.customers rc on rc.id = c.referred_by_customer_id
    left join public.profiles rp on rp.id = c.referred_by_user_id
    where 'referred' = any(m.metrics)
  )
  select jsonb_build_object(
    'total', (select count(*) from r),
    'rows', coalesce((select jsonb_agg(jsonb_build_object(
                        'customer_id', p.id, 'customer_name', p.name, 'referred_on', p.referred_on,
                        'referrer_kind', p.referrer_kind, 'referrer_name', p.referrer_name,
                        'referrer_customer_id', p.referrer_customer_id, 'status', p.status) order by p.referred_on desc, p.id)
                      from (select * from r order by r.referred_on desc, r.id limit p_limit offset p_offset) p), '[]'::jsonb)
  ) into v_res;
  return v_res;
end;
$$;
revoke all on function public.report_customer_referrals(date, date, integer, integer) from public, anon;
grant execute on function public.report_customer_referrals(date, date, integer, integer) to authenticated;

delete from supabase_migrations.schema_migrations where version = '20270325100000';
notify pgrst, 'reload schema';
