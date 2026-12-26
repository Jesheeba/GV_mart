-- Customer reports + common filters / export log (build-docs/features/customer-reports.md, Customer Management Phase 6).
--
-- One shared place again: _customer_report_keys extends _customer_metrics (Phase 5) with every report bucket a customer
-- falls in (inactivity, value band, product ownership, water problem, segment, data completeness). Each report number is a
-- count of one key and its list pages the customers holding that key, so a number always equals its list (AC2).
-- Adds: 2 settings, 2 customer columns (inactivity reason, next follow-up), 1 rating column (dissatisfaction reason).
-- Re-issues _customer_metrics (+ last activity, purchases, 'churned') and the 3 dashboard RPCs (+ optional p_filters).

-- 1. columns ---------------------------------------------------------------------------------------------------------------
-- value bands: exactly 4 thresholds, strictly falling -> 5 ranges with no gap or overlap (each range includes its lower bound)
create function public._customer_value_bands_ok(p numeric[])
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $$
  select coalesce(cardinality(p) = 4 and array_position(p, null) is null
                  and p[1] <= 1000000000 and p[1] > p[2] and p[2] > p[3] and p[3] > p[4] and p[4] > 0, false)
$$;
revoke all on function public._customer_value_bands_ok(numeric[]) from public, anon;
-- a CHECK runs as the saving user: staff saving Settings must be able to call it (pure, reads nothing)
grant execute on function public._customer_value_bands_ok(numeric[]) to authenticated;

alter table public.settings
  add column customer_value_bands numeric[] not null default array[100000, 50000, 25000, 10000]::numeric[]
    constraint settings_customer_value_bands_chk check (public._customer_value_bands_ok(customer_value_bands)),
  add column upgrade_eligible_years smallint not null default 5  -- [ASSUMED] spec 4A: unit older than 5 years
    constraint settings_upgrade_eligible_years_chk check (upgrade_eligible_years between 1 and 30);

alter table public.customers
  add column inactivity_reason text
    constraint customers_inactivity_reason_chk check (inactivity_reason is null or (inactivity_reason = btrim(inactivity_reason) and char_length(inactivity_reason) between 1 and 200)),
  add column next_follow_up_date date;

-- spec 6D reasons; recorded on ratings of 3 stars or fewer (Section 0 decision 15), by set_rating_dissatisfaction_reason
alter table public.ratings
  add column dissatisfaction_reason text
    constraint ratings_dissatisfaction_reason_chk check (dissatisfaction_reason in ('delayed_service', 'repeat_issue', 'pricing', 'staff_behaviour', 'communication'));

-- 2. the shared metric rows, re-issued: + last_activity_at, txn_n (purchases in the period), key 'churned' ---------------
drop function public._customer_metrics(uuid, date, date);
create function public._customer_metrics(p_org uuid, p_from date, p_to date)
returns table (
  customer_id uuid,
  metrics text[],
  revenue numeric,
  rating_sum numeric,
  rating_n integer,
  points_earned integer,
  points_redeemed integer,
  last_activity_at timestamptz,
  txn_n integer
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
           bool_or(i.created_at < prm.from_ts) as before_period,
           (count(*) filter (where i.created_at >= prm.from_ts))::integer as n_in_period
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
      coalesce(inv.n_in_period, 0) as n_in_period,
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
      case when f.active_at_start and not f.is_active then 'churned' end,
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
    f.amount, f.s, f.n, f.earned, f.redeemed, f.last_activity_at, f.n_in_period
  from f
$$;
revoke all on function public._customer_metrics(uuid, date, date) from public, anon, authenticated;

create or replace function public._customer_metric_keys()
returns text[]
language sql
immutable
set search_path = public, pg_temp
as $$
  select array['total', 'new', 'active', 'inactive', 'transacting', 'repeat', 'reactivated', 'activeAtStart', 'retained',
               'churned', 'newRevenue', 'existingRevenue', 'rated', 'serviceDue', 'amcRenewalDue', 'crossSell', 'escalation',
               'referred', 'rewards']
$$;

-- 3. filters (Area, Product, Customer Type, Source, Customer Status; no Branch: Section 0 decision 13) -------------------
create function public._customer_filters_check(p jsonb)
returns void
language plpgsql
immutable
set search_path = public, pg_temp
as $$
begin
  if p is null then
    return;
  end if;
  if jsonb_typeof(p) <> 'object'
     or exists (select 1 from jsonb_object_keys(p) k where k not in ('area', 'product', 'customer_type', 'source', 'status'))
     or exists (select 1 from jsonb_each(p) e where jsonb_typeof(e.value) <> 'string' or char_length(e.value #>> '{}') > 120)
     or (p ? 'product' and (p ->> 'product') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$')
     or (p ? 'status' and (p ->> 'status') not in ('active', 'inactive')) then
    raise exception 'customer reports: invalid filters' using errcode = '22023';
  end if;
end;
$$;
revoke all on function public._customer_filters_check(jsonb) from public, anon, authenticated;

-- '' = not set (the list shows "Not set"); product = owns that category
create function public._customer_filter_match(p_area text, p_type text, p_source text, p_cats uuid[], p_active boolean, p jsonb)
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $$
  select p is null or (
        (not p ? 'area' or p_area = p ->> 'area')
    and (not p ? 'customer_type' or p_type = p ->> 'customer_type')
    and (not p ? 'source' or p_source = p ->> 'source')
    and (not p ? 'product' or (p ->> 'product')::uuid = any (p_cats))
    and (not p ? 'status' or (p ->> 'status' = 'active') = p_active))
$$;
revoke all on function public._customer_filter_match(text, text, text, uuid[], boolean, jsonb) from public, anon, authenticated;

-- active units on the as-of day with their category (unit's own, else its product's)
create function public._customer_units(p_org uuid, p_as_of date)
returns table (unit_id uuid, customer_id uuid, cat uuid, unit_date date)
language sql
stable
set search_path = public, pg_temp
as $$
  select x.id, x.customer_id, x.cat, x.d
  from (
    select u.id, u.customer_id, coalesce(u.product_category_id, p.product_category_id) as cat,
           coalesce(u.installation_date, u.purchase_date, (u.created_at at time zone 'Asia/Kolkata')::date) as d
    from public.customer_installed_products u
    left join public.products p on p.id = u.product_id
    where u.org_id = p_org and u.status = 'active'
  ) x
  where x.d <= p_as_of
$$;
revoke all on function public._customer_units(uuid, date) from public, anon, authenticated;

-- the filter / segment dimensions of every base customer (same base as _customer_card_facts)
create function public._customer_dims(p_org uuid, p_as_of date)
returns table (customer_id uuid, area text, ctype text, source text, cats uuid[], probs uuid[])
language sql
stable
set search_path = public, pg_temp
as $$
  with own as (  -- owned categories: an active unit or a "has it" answer (Phase 3 rule)
    select u.customer_id, u.cat from public._customer_units(p_org, p_as_of) u where u.cat is not null
    union
    select a.customer_id, a.product_category_id from public.customer_product_answers a where a.org_id = p_org and a.has_it
  )
  select c.id,
         coalesce(btrim(pa.area), ''),
         coalesce(pa.address_type::text, ''),
         coalesce(btrim(c.source), ''),
         coalesce((select array_agg(o.cat order by o.cat) from own o where o.customer_id = c.id), '{}'),
         coalesce((select array_agg(cp.problem_id order by cp.problem_id)
                   from public.customer_water_problems cp
                   join public.water_problems wp on wp.id = cp.problem_id and wp.is_active
                   where cp.customer_id = c.id), '{}')
  from public.customers c
  left join public.addresses pa on pa.customer_id = c.id and pa.is_primary
  where c.org_id = p_org and not c.is_test and c.archived_at is null
    and c.created_at < public._report_ist_start(p_as_of + 1)
$$;
revoke all on function public._customer_dims(uuid, date) from public, anon, authenticated;

-- 4. every report bucket per customer -------------------------------------------------------------------------------------
create function public._customer_report_keys(p_org uuid, p_from date, p_to date, p_filters jsonb)
returns table (
  customer_id uuid,
  keys text[],
  revenue numeric,
  lifetime numeric,
  txn_n integer,
  is_active boolean,
  opp boolean,
  area text,
  ctype text,
  source text,
  cats uuid[],
  probs uuid[]
)
language sql
stable
set search_path = public, pg_temp
as $$
  with prm as (
    select a.as_of,
           public._report_ist_start(a.as_of + 1) as end_ts,
           coalesce(s.paid_service_due_window_days, 7) as win,
           coalesce(s.customer_value_bands, array[100000, 50000, 25000, 10000]::numeric[]) as bands,
           coalesce(s.upgrade_eligible_years, 5) as up_years,
           coalesce(s.suggest_ro_tds_ppm, 500) as tds_lim
    from (select least(p_to, (now() at time zone 'Asia/Kolkata')::date) as as_of) a
    left join public.settings s on s.org_id = p_org
  ),
  d as (select x.* from prm cross join lateral public._customer_dims(p_org, prm.as_of) x),
  b as (
    select m.customer_id, m.metrics, m.revenue, m.txn_n, m.last_activity_at,
           'active' = any (m.metrics) as is_active, 'crossSell' = any (m.metrics) as opp,
           d.area, d.ctype, d.source, d.cats, d.probs
    from public._customer_metrics(p_org, p_from, p_to) m
    join d on d.customer_id = m.customer_id
    where public._customer_filter_match(d.area, d.ctype, d.source, d.cats, 'active' = any (m.metrics), p_filters)
  ),
  units as (select x.* from prm cross join lateral public._customer_units(p_org, prm.as_of) x),
  amc as (  -- AMC active on the as-of day, by its product's category
    select a.customer_id, p.product_category_id as cat, bool_or(a.next_service_date <= prm.as_of + prm.win) as due
    from public.amc_contracts a
    join public.products p on p.id = a.product_id
    cross join prm
    where a.org_id = p_org and (a.cancelled_at is null or a.cancelled_at >= prm.end_ts)
      and a.start_date <= prm.as_of and a.expiry_date >= prm.as_of and p.product_category_id is not null
    group by 1, 2
  ),
  paid as (  -- paid service due within the window (Phase 4 rule)
    select distinct un.customer_id, un.cat
    from prm
    cross join lateral public._paid_service_units(p_org, prm.as_of) ps
    join units un on un.unit_id = ps.unit_id
    where ps.status = 'due' and ps.due_date <= prm.as_of + prm.win
  ),
  upg as (
    select distinct un.customer_id, un.cat from units un cross join prm
    where un.unit_date <= prm.as_of - make_interval(years => prm.up_years::integer)
  ),
  own_keys as (
    select b.customer_id, array_agg(k.k) as ks
    from b
    cross join lateral unnest(b.cats) as o(cat)
    left join amc on amc.customer_id = b.customer_id and amc.cat = o.cat
    left join paid on paid.customer_id = b.customer_id and paid.cat = o.cat
    left join upg on upg.customer_id = b.customer_id and upg.cat = o.cat
    cross join lateral unnest(array_remove(array[
      'own:' || o.cat,
      case when amc.cat is not null then 'ownAmc:' || o.cat end,
      case when paid.cat is not null or coalesce(amc.due, false) then 'ownDue:' || o.cat end,
      case when upg.cat is not null then 'ownUp:' || o.cat end], null)) as k(k)
    group by b.customer_id
  ),
  prob_keys as (  -- solved = owns a category linked to the problem (water_problem_solutions)
    select b.customer_id,
           array_agg(case when exists (select 1 from public.water_problem_solutions s
                                       where s.problem_id = pr.id and s.product_category_id = any (b.cats))
                          then 'probSol:' else 'probOpen:' end || pr.id) || array_agg('prob:' || pr.id) as ks
    from b cross join lateral unnest(b.probs) as pr(id)
    group by b.customer_id
  ),
  -- latest reading: water test, else technician visit reading, else the customer's stored TDS (Phase 3 rule)
  tds as (
    select distinct on (x.customer_id) x.customer_id, x.tds
    from (
      select t.customer_id, t.tested_on as d, 0 as pri, t.created_at as at, t.tds_ppm::numeric as tds
      from public.customer_water_tests t where t.org_id = p_org
      union all
      select st.customer_id, (rc.created_at at time zone 'Asia/Kolkata')::date, 1, rc.created_at, coalesce(rc.water_tds_ppm, rc.tds_before)::numeric
      from public.ro_checklists rc
      join public.service_visits sv on sv.id = rc.visit_id
      join public.service_tickets st on st.id = sv.ticket_id
      where st.org_id = p_org and num_nonnulls(rc.water_tds_ppm, rc.tds_before, rc.water_ph, rc.water_hardness_ppm) > 0
    ) x
    order by x.customer_id, x.d desc, x.pri, x.at desc
  ),
  life as (  -- lifetime net revenue: first transaction to today (the sales reports' net)
    select x.customer_id, sum(x.total - x.gst) as amt
    from public._report_invoice_base(p_org, '2000-01-01 00:00+05:30'::timestamptz, now()) x
    where x.customer_id is not null
    group by x.customer_id
  ),
  info as (
    select b.customer_id,
           coalesce(case when t.customer_id is not null then t.tds else c.water_tds_ppm end, 0) >= prm.tds_lim as high_tds,
           exists (select 1 from public.product_categories pc
                   where pc.id = any (b.cats) and lower(btrim(pc.name)) ~ '(^|\s)ro(\s|$)') as owns_ro,
           nullif(btrim(c.mobile), '') is null or b.area = '' as miss_basic,
           not exists (select 1 from public.customer_product_answers a where a.customer_id = b.customer_id)
             and not exists (select 1 from units un where un.customer_id = b.customer_id) as miss_product,
           c.water_source is null as miss_source,
           (t.customer_id is null and c.water_tds_ppm is null and c.water_ph is null and c.water_hardness_ppm is null)
             or c.water_problems_reviewed_at is null as miss_test,
           c.family_size is null or b.ctype = '' or pa.ownership is null as miss_household
    from b
    cross join prm
    join public.customers c on c.id = b.customer_id
    left join public.addresses pa on pa.customer_id = b.customer_id and pa.is_primary
    left join tds t on t.customer_id = b.customer_id
  )
  select b.customer_id,
    b.metrics
      || array_remove(array[
           case
             when b.last_activity_at is null then 'inact:none'
             when b.last_activity_at >= prm.end_ts - interval '6 months' then 'inact:0_6'
             when b.last_activity_at >= prm.end_ts - interval '12 months' then 'inact:6_12'
             when b.last_activity_at >= prm.end_ts - interval '18 months' then 'inact:12_18'
             when b.last_activity_at >= prm.end_ts - interval '24 months' then 'inact:18_24'
             else 'inact:over24'
           end,
           -- value:0 = at or above the top threshold ... value:4 = below the lowest; none = no purchase yet
           case when l.customer_id is null then 'value:none'
                else 'value:' || (select count(*) from unnest(prm.bands) th where l.amt < th) end,
           case when i.high_tds then 'prob:tds' end,
           case when i.high_tds and i.owns_ro then 'probSol:tds' end,
           case when i.high_tds and not i.owns_ro then 'probOpen:tds' end,
           case when i.miss_basic then 'missing:basic' end,
           case when i.miss_product then 'missing:product' end,
           case when i.miss_source then 'missing:source' end,
           case when i.miss_test then 'missing:test' end,
           case when i.miss_household then 'missing:household' end,
           'seg:customer_type:' || b.ctype,
           'seg:area:' || b.area,
           'seg:source:' || b.source
         ], null)
      || case when cardinality(b.cats) = 0 then array['seg:product:']
              else array(select 'seg:product:' || x from unnest(b.cats) x) end
      || case when cardinality(b.probs) = 0 then array['seg:problem:']
              else array(select 'seg:problem:' || x from unnest(b.probs) x) end
      || coalesce(ok.ks, '{}')
      || coalesce(pk.ks, '{}'),
    b.revenue, l.amt, b.txn_n, b.is_active, b.opp, b.area, b.ctype, b.source, b.cats, b.probs
  from b
  cross join prm
  join info i on i.customer_id = b.customer_id
  left join life l on l.customer_id = b.customer_id
  left join own_keys ok on ok.customer_id = b.customer_id
  left join prob_keys pk on pk.customer_id = b.customer_id
$$;
revoke all on function public._customer_report_keys(uuid, date, date, jsonb) from public, anon, authenticated;

-- 5. Customer Dashboard RPCs re-issued with the common filters (p_filters optional: the old 2-argument calls still work) --
drop function public.report_customer_dashboard(date, date);
drop function public.report_customer_dashboard_list(text, date, date, integer, integer);
drop function public.report_customer_referrals(date, date, integer, integer);


-- filter choices (from all customers, not only the filtered ones) + the product categories, for both tabs
create function public._customer_filter_options(p_org uuid)
returns jsonb
language sql
stable
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'categories', coalesce((select jsonb_agg(jsonb_build_object('id', pc.id, 'name', pc.name) order by pc.name)
                            from public.product_categories pc where pc.org_id = p_org and pc.is_active), '[]'::jsonb),
    'areas', coalesce((select jsonb_agg(x.v order by lower(x.v)) from (
               select distinct btrim(a.area) as v from public.addresses a join public.customers c on c.id = a.customer_id
               where c.org_id = p_org and not c.is_test and c.archived_at is null and a.is_primary and nullif(btrim(a.area), '') is not null) x), '[]'::jsonb),
    'sources', coalesce((select jsonb_agg(x.v order by x.v) from (
               select distinct btrim(c.source) as v from public.customers c
               where c.org_id = p_org and not c.is_test and c.archived_at is null and nullif(btrim(c.source), '') is not null) x), '[]'::jsonb),
    'types', coalesce((select jsonb_agg(x.v order by x.v) from (
               select distinct a.address_type::text as v from public.addresses a join public.customers c on c.id = a.customer_id
               where c.org_id = p_org and not c.is_test and c.archived_at is null and a.is_primary and a.address_type is not null) x), '[]'::jsonb))
$$;
revoke all on function public._customer_filter_options(uuid) from public, anon, authenticated;

-- metric rows that pass the filters (no filters: _customer_metrics as is, dims not computed)
create function public._customer_metrics_filtered(p_org uuid, p_from date, p_to date, p_filters jsonb)
returns table (customer_id uuid, metrics text[], revenue numeric, rating_sum numeric, rating_n integer, points_earned integer, points_redeemed integer)
language sql
stable
set search_path = public, pg_temp
as $$
  select m.customer_id, m.metrics, m.revenue, m.rating_sum, m.rating_n, m.points_earned, m.points_redeemed
  from public._customer_metrics(p_org, p_from, p_to) m
  where coalesce(p_filters, '{}'::jsonb) = '{}'::jsonb
  union all
  select m.customer_id, m.metrics, m.revenue, m.rating_sum, m.rating_n, m.points_earned, m.points_redeemed
  from public._customer_metrics(p_org, p_from, p_to) m
  join public._customer_dims(p_org, least(p_to, (now() at time zone 'Asia/Kolkata')::date)) d on d.customer_id = m.customer_id
  where coalesce(p_filters, '{}'::jsonb) <> '{}'::jsonb
    and public._customer_filter_match(d.area, d.ctype, d.source, d.cats, 'active' = any (m.metrics), p_filters)
$$;
revoke all on function public._customer_metrics_filtered(uuid, date, date, jsonb) from public, anon, authenticated;

create function public.report_customer_dashboard(p_from date, p_to date, p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid := public._customer_dashboard_org(p_from, p_to);
  v_as_of date := least(p_to, (now() at time zone 'Asia/Kolkata')::date);
  v_f jsonb := coalesce(p_filters, '{}'::jsonb);
  v_total_rev numeric;
  v_res jsonb;
begin
  perform public._customer_filters_check(v_f);
  -- no filters: all period net revenue (the sales reports' figure); with filters: the filtered customers' revenue
  if v_f = '{}'::jsonb then
    select coalesce(sum(b.total - b.gst), 0) into v_total_rev
    from public._report_invoice_base(v_org, public._report_ist_start(p_from), public._report_ist_start(v_as_of + 1)) b;
  end if;

  with m as (select * from public._customer_metrics_filtered(v_org, p_from, p_to, v_f)),
  t as (select coalesce(v_total_rev, (select sum(m.revenue) from m), 0) as total,
               coalesce((select sum(m.revenue) from m where 'new' = any (m.metrics)), 0) as new_rev)
  select jsonb_build_object(
    'as_of', v_as_of,
    'counts', (select jsonb_object_agg(k.key, (select count(*) from m where k.key = any (m.metrics)))
               from unnest(public._customer_metric_keys()) as k(key)),
    'revenue', (select jsonb_build_object('total', round(t.total, 2), 'new', round(t.new_rev, 2), 'existing', round(t.total - t.new_rev, 2)) from t),
    'rating', jsonb_build_object(
      'count', coalesce((select sum(m.rating_n) from m), 0),
      'average', (select round(sum(m.rating_sum) / nullif(sum(m.rating_n), 0), 2) from m)),
    'points', jsonb_build_object(
      'earned', coalesce((select sum(m.points_earned) from m), 0),
      'redeemed', coalesce((select sum(m.points_redeemed) from m), 0)),
    'window_days', coalesce((select s.paid_service_due_window_days from public.settings s where s.org_id = v_org), 7),
    'filter_options', public._customer_filter_options(v_org)
  ) into v_res;
  return v_res;
end;
$$;
revoke all on function public.report_customer_dashboard(date, date, jsonb) from public, anon;
grant execute on function public.report_customer_dashboard(date, date, jsonb) to authenticated;

create function public.report_customer_dashboard_list(
  p_metric text,
  p_from date,
  p_to date,
  p_limit integer default 20,
  p_offset integer default 0,
  p_filters jsonb default '{}'::jsonb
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
  perform public._customer_filters_check(p_filters);
  if p_metric is null or not (p_metric = any (public._customer_metric_keys())) then
    raise exception 'customer dashboard: unknown metric %', coalesce(p_metric, 'null') using errcode = '22023';
  end if;
  if p_limit is null or p_limit not between 1 and 200 or p_offset is null or p_offset < 0 then
    raise exception 'customer dashboard: invalid page' using errcode = '22023';
  end if;
  with m as (
    select m.customer_id, c.created_at
    from public._customer_metrics_filtered(v_org, p_from, p_to, p_filters) m
    join public.customers c on c.id = m.customer_id
    where p_metric = any (m.metrics)
  )
  select jsonb_build_object(
    'total', (select count(*) from m),
    'ids', coalesce((select jsonb_agg(p.customer_id order by p.created_at desc, p.customer_id)
                     from (select * from m order by m.created_at desc, m.customer_id limit p_limit offset p_offset) p), '[]'::jsonb)
  ) into v_res;
  return v_res;
end;
$$;
revoke all on function public.report_customer_dashboard_list(text, date, date, integer, integer, jsonb) from public, anon;
grant execute on function public.report_customer_dashboard_list(text, date, date, integer, integer, jsonb) to authenticated;

create function public.report_customer_referrals(
  p_from date,
  p_to date,
  p_limit integer default 20,
  p_offset integer default 0,
  p_filters jsonb default '{}'::jsonb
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
  perform public._customer_filters_check(p_filters);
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
    from public._customer_metrics_filtered(v_org, p_from, p_to, p_filters) m
    join public.customers c on c.id = m.customer_id
    left join public.customers rc on rc.id = c.referred_by_customer_id
    left join public.profiles rp on rp.id = c.referred_by_user_id
    where 'referred' = any (m.metrics)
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
revoke all on function public.report_customer_referrals(date, date, integer, integer, jsonb) from public, anon;
grant execute on function public.report_customer_referrals(date, date, integer, integer, jsonb) to authenticated;

-- 6. the reports: one payload for Reports 1, 2, 3C, 4A-D, 6B, 6D ------------------------------------------------------------
create function public.report_customer_reports(p_from date, p_to date, p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid := public._customer_dashboard_org(p_from, p_to);
  v_as_of date := least(p_to, (now() at time zone 'Asia/Kolkata')::date);
  v_res jsonb;
begin
  perform public._customer_filters_check(p_filters);
  with k as materialized (select * from public._customer_report_keys(v_org, p_from, p_to, p_filters)),
  seg as (
    select 'customer_type' as dim, k.ctype as val, k.customer_id, k.is_active, k.opp, k.revenue from k
    union all select 'area', k.area, k.customer_id, k.is_active, k.opp, k.revenue from k
    union all select 'source', k.source, k.customer_id, k.is_active, k.opp, k.revenue from k
    union all select 'product', coalesce(x::text, ''), k.customer_id, k.is_active, k.opp, k.revenue from k left join lateral unnest(k.cats) x on true
    union all select 'problem', coalesce(x::text, ''), k.customer_id, k.is_active, k.opp, k.revenue from k left join lateral unnest(k.probs) x on true
  ),
  fb as (  -- feedback in the period from the filtered customers (spec 6B / 6D)
    select greatest(1, least(5, round(r.stars)))::integer as s, r.dissatisfaction_reason as reason
    from public.ratings r
    join public.service_visits v on v.id = r.visit_id
    join public.service_tickets t on t.id = v.ticket_id
    join k on k.customer_id = t.customer_id
    where r.org_id = v_org and r.created_at >= public._report_ist_start(p_from) and r.created_at < public._report_ist_start(v_as_of + 1)
  )
  select jsonb_build_object(
    'as_of', v_as_of,
    'days', v_as_of - p_from + 1,
    'counts', coalesce((select jsonb_object_agg(x.key, x.n)
                        from (select kk as key, count(*) as n from k cross join lateral unnest(k.keys) kk where kk not like 'seg:%' group by kk) x), '{}'::jsonb),
    'purchases', coalesce((select sum(k.txn_n) from k), 0),
    'segments', coalesce((select jsonb_agg(jsonb_build_object(
                            'dim', g.dim, 'value', g.val, 'customers', g.n, 'active', g.a, 'inactive', g.n - g.a,
                            'revenue', g.rev, 'opportunities', g.o) order by g.dim, g.n desc, g.val)
                          from (select seg.dim, seg.val, count(*) as n, count(*) filter (where seg.is_active) as a,
                                       round(coalesce(sum(seg.revenue), 0), 2) as rev, count(*) filter (where seg.opp) as o
                                from seg group by seg.dim, seg.val) g), '[]'::jsonb),
    'units', coalesce((select jsonb_object_agg(u.cat, u.n)
                       from (select un.cat, count(*) as n from public._customer_units(v_org, v_as_of) un
                             join k on k.customer_id = un.customer_id where un.cat is not null group by un.cat) u), '{}'::jsonb),
    'feedback', jsonb_build_object(
      'total', (select count(*) from fb),
      'stars', (select jsonb_object_agg(s.s, (select count(*) from fb where fb.s = s.s)) from generate_series(1, 5) s(s)),
      'low', (select count(*) from fb where fb.s <= 3),
      'reasons', (select jsonb_object_agg(r.r, (select count(*) from fb where fb.s <= 3 and fb.reason is not distinct from nullif(r.r, 'none')))
                  from unnest(array['delayed_service', 'repeat_issue', 'pricing', 'staff_behaviour', 'communication', 'none']) r(r))),
    'problems', coalesce((select jsonb_agg(jsonb_build_object('id', wp.id, 'name', wp.name) order by wp.sort_order, wp.name)
                          from public.water_problems wp where wp.org_id = v_org and wp.is_active), '[]'::jsonb),
    'settings', (select jsonb_build_object(
                   'bands', coalesce(s.customer_value_bands, array[100000, 50000, 25000, 10000]::numeric[]),
                   'upgrade_years', coalesce(s.upgrade_eligible_years, 5),
                   'tds_limit', coalesce(s.suggest_ro_tds_ppm, 500),
                   'inactive_months', coalesce(s.customer_inactive_months, 12),
                   'window_days', coalesce(s.paid_service_due_window_days, 7))
                 from (select 1) one left join public.settings s on s.org_id = v_org),
    'filter_options', public._customer_filter_options(v_org)
  ) into v_res;
  return v_res;
end;
$$;
revoke all on function public.report_customer_reports(date, date, jsonb) from public, anon;
grant execute on function public.report_customer_reports(date, date, jsonb) to authenticated;

-- one page of the customers holding ALL the given keys (e.g. {seg:area:Kattur, active}) + the exact total
create function public.report_customer_reports_list(
  p_keys text[],
  p_from date,
  p_to date,
  p_filters jsonb default '{}'::jsonb,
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
  perform public._customer_filters_check(p_filters);
  if p_keys is null or cardinality(p_keys) not between 1 and 3 or array_position(p_keys, null) is not null
     or exists (select 1 from unnest(p_keys) x where char_length(x) not between 1 and 200) then
    raise exception 'customer reports: invalid keys' using errcode = '22023';
  end if;
  if p_limit is null or p_limit not between 1 and 200 or p_offset is null or p_offset < 0 then
    raise exception 'customer reports: invalid page' using errcode = '22023';
  end if;
  with m as (
    select k.customer_id, c.created_at
    from public._customer_report_keys(v_org, p_from, p_to, p_filters) k
    join public.customers c on c.id = k.customer_id
    where k.keys @> p_keys
  )
  select jsonb_build_object(
    'total', (select count(*) from m),
    'ids', coalesce((select jsonb_agg(p.customer_id order by p.created_at desc, p.customer_id)
                     from (select * from m order by m.created_at desc, m.customer_id limit p_limit offset p_offset) p), '[]'::jsonb)
  ) into v_res;
  return v_res;
end;
$$;
revoke all on function public.report_customer_reports_list(text[], date, date, jsonb, integer, integer) from public, anon;
grant execute on function public.report_customer_reports_list(text[], date, date, jsonb, integer, integer) to authenticated;

-- Report 1 chart: New Customers per month, the year and the one before. Same rule as the 'new' key for that month
-- (first invoice not cancelled by the month end falls in the month, not a legacy import), so a bar = its month's list.
create function public.report_customer_new_by_month(p_year integer, p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_org uuid;
  v_res jsonb;
begin
  if p_year is null or p_year < 2001 or p_year > extract(year from v_today)::integer then
    raise exception 'customer reports: invalid year' using errcode = '22023';
  end if;
  v_org := public._customer_dashboard_org(make_date(p_year - 1, 1, 1), least(make_date(p_year, 12, 31), v_today));
  perform public._customer_filters_check(p_filters);
  with mm as (
    select g.m::date as m,
           public._report_ist_start(g.m::date) as from_ts,
           public._report_ist_start(least((g.m + interval '1 month')::date - 1, v_today) + 1) as end_ts,
           least((g.m + interval '1 month')::date - 1, v_today) as as_of
    from generate_series(make_date(p_year - 1, 1, 1), make_date(p_year, 12, 1), interval '1 month') g(m)
    where g.m::date <= v_today
  ),
  firsts as (
    select mm.m, mm.from_ts, mm.end_ts, mm.as_of, i.customer_id, min(i.created_at) as first_at
    from mm
    join public.invoices i on i.org_id = v_org and i.customer_id is not null and i.created_at < mm.end_ts
                          and (i.cancelled_at is null or i.cancelled_at >= mm.end_ts)
    group by mm.m, mm.from_ts, mm.end_ts, mm.as_of, i.customer_id
  ),
  d as (select * from public._customer_dims(v_org, v_today)),  -- area / type / source are current, as in the reports
  n as (
    select f.m, count(*) as n
    from firsts f
    join public.customers c on c.id = f.customer_id
    join d on d.customer_id = f.customer_id
    where f.first_at >= f.from_ts and c.created_at < f.end_ts and not coalesce(c.notes ilike 'Legacy Optech%', false)
      -- a new customer is active at the month end; product = owned by the month end (unit dated by then, or "has it")
      and public._customer_filter_match(d.area, d.ctype, d.source,
            array(select u.cat from public._customer_units(v_org, f.as_of) u where u.customer_id = f.customer_id and u.cat is not null
                  union select a.product_category_id from public.customer_product_answers a where a.customer_id = f.customer_id and a.has_it),
            true, p_filters)
    group by f.m
  )
  select jsonb_build_object(
    'this', (select jsonb_agg(case when make_date(p_year, g, 1) > v_today then null else coalesce((select n.n from n where n.m = make_date(p_year, g, 1)), 0) end order by g)
             from generate_series(1, 12) g),
    'last', (select jsonb_agg(coalesce((select n.n from n where n.m = make_date(p_year - 1, g, 1)), 0) order by g)
             from generate_series(1, 12) g)
  ) into v_res;
  return v_res;
end;
$$;
revoke all on function public.report_customer_new_by_month(integer, jsonb) from public, anon;
grant execute on function public.report_customer_new_by_month(integer, jsonb) to authenticated;

-- Report 2 inactive customer list (sortable by every column) -- same set as the 'inactive' key
create function public.report_customer_inactive_list(
  p_from date,
  p_to date,
  p_filters jsonb default '{}'::jsonb,
  p_sort text default 'last_txn',
  p_desc boolean default true,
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
  v_end timestamptz := public._report_ist_start(least(p_to, (now() at time zone 'Asia/Kolkata')::date) + 1);
  v_res jsonb;
begin
  perform public._customer_filters_check(p_filters);
  if p_sort is null or p_sort not in ('name', 'mobile', 'area', 'products', 'last_service', 'last_txn', 'reason', 'follow_up') or p_desc is null then
    raise exception 'customer reports: invalid sort' using errcode = '22023';
  end if;
  -- up to 20,000 rows in one call so the CSV export can take the whole list
  if p_limit is null or p_limit not between 1 and 20000 or p_offset is null or p_offset < 0 then
    raise exception 'customer reports: invalid page' using errcode = '22023';
  end if;
  with k as (
    select k.customer_id, k.area, k.cats
    from public._customer_report_keys(v_org, p_from, p_to, p_filters) k
    where 'inactive' = any (k.keys)
  ),
  svc as (  -- last completed service (latest visit end, else last update), as in the Working Dashboard's activity
    select t.customer_id, max(coalesce(v.done_at, t.updated_at)) as at
    from public.service_tickets t
    left join lateral (select max(sv.timer_end) as done_at from public.service_visits sv where sv.ticket_id = t.id) v on true
    where t.org_id = v_org and t.status = 'completed'
    group by t.customer_id
  ),
  txn as (
    select i.customer_id, max(i.created_at) as at
    from public.invoices i
    where i.org_id = v_org and i.created_at < v_end and (i.cancelled_at is null or i.cancelled_at >= v_end)
    group by i.customer_id
  ),
  r as (
    select k.customer_id, c.name, c.mobile, k.area,
           (select string_agg(pc.name, ', ' order by pc.name) from public.product_categories pc where pc.id = any (k.cats)) as products,
           (svc.at at time zone 'Asia/Kolkata')::date as last_service,
           (txn.at at time zone 'Asia/Kolkata')::date as last_txn,
           c.inactivity_reason as reason, c.next_follow_up_date as follow_up
    from k
    join public.customers c on c.id = k.customer_id
    left join svc on svc.customer_id = k.customer_id and svc.at < v_end
    left join txn on txn.customer_id = k.customer_id
  ),
  o as (
    select r.*, row_number() over (order by
      case when not p_desc then case p_sort when 'name' then lower(r.name) when 'mobile' then r.mobile when 'area' then lower(r.area)
                                            when 'products' then lower(r.products) when 'reason' then lower(r.reason) end end asc nulls last,
      case when p_desc then case p_sort when 'name' then lower(r.name) when 'mobile' then r.mobile when 'area' then lower(r.area)
                                        when 'products' then lower(r.products) when 'reason' then lower(r.reason) end end desc nulls last,
      case when not p_desc then case p_sort when 'last_service' then r.last_service when 'last_txn' then r.last_txn
                                            when 'follow_up' then r.follow_up end end asc nulls last,
      case when p_desc then case p_sort when 'last_service' then r.last_service when 'last_txn' then r.last_txn
                                        when 'follow_up' then r.follow_up end end desc nulls last,
      r.customer_id) as rn
    from r
  ),
  p as (
    select * from o where o.rn > p_offset and o.rn <= p_offset + p_limit
  )
  select jsonb_build_object(
    'total', (select count(*) from r),
    'rows', coalesce((select jsonb_agg(to_jsonb(p.*) - 'rn' order by p.rn) from p), '[]'::jsonb)
  ) into v_res;
  return v_res;
end;
$$;
revoke all on function public.report_customer_inactive_list(date, date, jsonb, text, boolean, integer, integer) from public, anon;
grant execute on function public.report_customer_inactive_list(date, date, jsonb, text, boolean, integer, integer) to authenticated;

-- Report 6B / 6D feedback rows: by stars (1-5), by reason (a 6D reason, or 'none' = low rating without one), or all
create function public.report_customer_feedback_list(
  p_from date,
  p_to date,
  p_filters jsonb default '{}'::jsonb,
  p_stars integer default null,
  p_reason text default null,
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
  v_as_of date := least(p_to, (now() at time zone 'Asia/Kolkata')::date);
  v_res jsonb;
begin
  perform public._customer_filters_check(p_filters);
  if (p_stars is not null and p_stars not between 1 and 5)
     or (p_reason is not null and p_reason not in ('delayed_service', 'repeat_issue', 'pricing', 'staff_behaviour', 'communication', 'none'))
     or (p_stars is not null and p_reason is not null) then
    raise exception 'customer reports: invalid feedback filter' using errcode = '22023';
  end if;
  if p_limit is null or p_limit not between 1 and 200 or p_offset is null or p_offset < 0 then
    raise exception 'customer reports: invalid page' using errcode = '22023';
  end if;
  with f as (
    select r.id as rating_id, t.customer_id, c.name as customer_name, greatest(1, least(5, round(r.stars)))::integer as stars,
           r.dissatisfaction_reason as reason, r.review, r.created_at, t.id as ticket_id
    from public.ratings r
    join public.service_visits v on v.id = r.visit_id
    join public.service_tickets t on t.id = v.ticket_id
    join public.customers c on c.id = t.customer_id
    where r.org_id = v_org and r.created_at >= public._report_ist_start(p_from) and r.created_at < public._report_ist_start(v_as_of + 1)
      and t.customer_id in (select k.customer_id from public._customer_report_keys(v_org, p_from, p_to, p_filters) k)
  ),
  s as (
    select * from f
    where (p_stars is null or f.stars = p_stars)
      and (p_reason is null or (f.stars <= 3 and f.reason is not distinct from nullif(p_reason, 'none')))
  )
  select jsonb_build_object(
    'total', (select count(*) from s),
    'rows', coalesce((select jsonb_agg(to_jsonb(p.*) order by p.created_at desc, p.rating_id)
                      from (select * from s order by s.created_at desc, s.rating_id limit p_limit offset p_offset) p), '[]'::jsonb)
  ) into v_res;
  return v_res;
end;
$$;
revoke all on function public.report_customer_feedback_list(date, date, jsonb, integer, text, integer, integer) from public, anon;
grant execute on function public.report_customer_feedback_list(date, date, jsonb, integer, text, integer, integer) to authenticated;

-- 7. edits from the reports (master only, audited) + export log --------------------------------------------------------------
create function public.set_customer_inactivity(p_customer_id uuid, p_reason text, p_next_follow_up date)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid := public._report_org();
  v_reason text := nullif(btrim(p_reason), '');
  v_before jsonb;
begin
  if not coalesce(public.is_master(), false) then
    raise exception 'customer reports: master only' using errcode = '42501';
  end if;
  if char_length(v_reason) > 200 or p_next_follow_up < date '2000-01-01'
     or p_next_follow_up > (now() at time zone 'Asia/Kolkata')::date + 3660 then
    raise exception 'customer reports: invalid inactivity details' using errcode = '22023';
  end if;
  select jsonb_build_object('inactivity_reason', c.inactivity_reason, 'next_follow_up_date', c.next_follow_up_date) into v_before
  from public.customers c where c.id = p_customer_id and c.org_id = v_org
  for update;
  if not found then
    raise exception 'customer reports: customer not found' using errcode = 'P0002';
  end if;
  update public.customers set inactivity_reason = v_reason, next_follow_up_date = p_next_follow_up where id = p_customer_id;
  perform public._cdf_audit(v_org, 'customers', p_customer_id, v_before,
                            jsonb_build_object('inactivity_reason', v_reason, 'next_follow_up_date', p_next_follow_up));
end;
$$;
revoke all on function public.set_customer_inactivity(uuid, text, date) from public, anon;
grant execute on function public.set_customer_inactivity(uuid, text, date) to authenticated;

create function public.set_rating_dissatisfaction_reason(p_rating_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid := public._report_org();
  v_stars numeric;
  v_old text;
begin
  if not coalesce(public.is_master(), false) then
    raise exception 'customer reports: master only' using errcode = '42501';
  end if;
  if p_reason is not null and p_reason not in ('delayed_service', 'repeat_issue', 'pricing', 'staff_behaviour', 'communication') then
    raise exception 'customer reports: unknown reason' using errcode = '22023';
  end if;
  select r.stars, r.dissatisfaction_reason into v_stars, v_old
  from public.ratings r where r.id = p_rating_id and r.org_id = v_org
  for update;
  if not found then
    raise exception 'customer reports: rating not found' using errcode = 'P0002';
  end if;
  if p_reason is not null and round(v_stars) > 3 then
    raise exception 'customer reports: a reason is only for ratings of 3 stars or fewer' using errcode = '22023';
  end if;
  update public.ratings set dissatisfaction_reason = p_reason where id = p_rating_id;
  perform public._cdf_audit(v_org, 'ratings', p_rating_id, jsonb_build_object('dissatisfaction_reason', v_old),
                            jsonb_build_object('dissatisfaction_reason', p_reason));
end;
$$;
revoke all on function public.set_rating_dissatisfaction_reason(uuid, text) from public, anon;
grant execute on function public.set_rating_dissatisfaction_reason(uuid, text) to authenticated;

create function public.log_customer_report_export(p_report text, p_format text, p_from date, p_to date, p_filters jsonb, p_rows integer)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid := public._report_org();
begin
  if not coalesce(public.is_master(), false) then
    raise exception 'customer reports: master only' using errcode = '42501';
  end if;
  perform public._customer_filters_check(p_filters);
  if p_report is null or p_report !~ '^[A-Za-z0-9_.-]{1,60}$' or p_format is null or p_format not in ('csv', 'print')
     or p_rows is null or p_rows < 0 or p_from is null or p_to is null or p_from > p_to then
    raise exception 'customer reports: invalid export details' using errcode = '22023';
  end if;
  insert into public.audit_log (org_id, actor_id, action, table_name, row_id, before, after)
  values (v_org, auth.uid(), 'EXPORT', 'customer_reports', null, null,
          jsonb_build_object('report', p_report, 'format', p_format, 'from', p_from, 'to', p_to,
                             'filters', coalesce(p_filters, '{}'::jsonb), 'rows', p_rows));
end;
$$;
revoke all on function public.log_customer_report_export(text, text, date, date, jsonb, integer) from public, anon;
grant execute on function public.log_customer_report_export(text, text, date, date, jsonb, integer) to authenticated;

notify pgrst, 'reload schema';
