-- Customer working cards (build-docs/features/customer-cards.md, Customer Management Phase 1).
-- Adds settings.customer_inactive_months and four functions. Nothing existing is changed or dropped
-- (customer_filter_counts stays; the app stops calling it).
--
-- _customer_card_facts is the ONE rule source for every card (and, from Phase 5, the customer dashboard): one row per
-- real customer (not test, not archived, created by the as-of date) with every flag worked out as of p_as_of, plus
-- `cards`, the card keys the customer belongs to. customer_card_counts and customer_card_list both read `cards`, so a
-- card's count always equals its list total.
-- Location / Google review / app / needs_review are current state (no history is kept for them). AMC and warranty use
-- their own business dates (start / expiry / void / cancel), not the time the row was typed in.

alter table public.settings
  add column customer_inactive_months integer not null default 12
  constraint settings_customer_inactive_months_chk check (customer_inactive_months between 1 and 60);

-- the allow-list of card keys (counts are returned for exactly these; the list refuses any other key)
create function public._customer_card_keys()
returns text[]
language sql
immutable
set search_path = public, pg_temp
as $$
  select array['total', 'activeAmc', 'amcRenewalDue', 'inactive', 'appInstalled', 'incompleteProfile',
               'pinned', 'notPinned', 'amcExpired', 'amcEligible', 'googleReview']
$$;
revoke all on function public._customer_card_keys() from public, anon, authenticated;

create function public._customer_card_facts(p_org uuid, p_as_of date)
returns table (
  customer_id uuid,
  created_at timestamptz,
  last_activity_at timestamptz,
  is_active boolean,
  active_amc boolean,
  amc_renewal_due boolean,
  amc_expired boolean,
  amc_eligible boolean,
  pinned boolean,
  google_review boolean,
  app_installed boolean,
  incomplete_profile boolean,
  cards text[]
)
language sql
stable
set search_path = public, pg_temp
as $$
  with prm as (
    select public._report_ist_start(p_as_of + 1) as as_of_end,  -- 00:00 IST after the as-of day
           coalesce((select s.customer_inactive_months from public.settings s where s.org_id = p_org), 12) as months,
           coalesce((select s.amc_book_window_days from public.settings s where s.org_id = p_org), 15) as win
  ),
  base as (
    select c.id, c.created_at, c.source, c.primary_profile_id, c.needs_review
    from public.customers c cross join prm
    where c.org_id = p_org and not c.is_test and c.archived_at is null and c.created_at < prm.as_of_end
  ),
  -- qualifying activity: any invoice not cancelled by the as-of date, or a completed service ticket
  -- (completed at its latest visit end, else its last update)
  activity as (
    select i.customer_id, i.created_at as at
    from public.invoices i cross join prm
    where i.org_id = p_org and i.created_at < prm.as_of_end
      and (i.cancelled_at is null or i.cancelled_at >= prm.as_of_end)
    union all
    select t.customer_id, coalesce(v.done_at, t.updated_at)
    from public.service_tickets t
    left join lateral (select max(sv.timer_end) as done_at from public.service_visits sv where sv.ticket_id = t.id) v on true
    where t.org_id = p_org and t.status = 'completed'
  ),
  last_act as (
    select a.customer_id, max(a.at) as at
    from activity a cross join prm
    where a.at < prm.as_of_end
    group by a.customer_id
  ),
  amc as (
    select a.customer_id, a.product_id, a.start_date, a.expiry_date
    from public.amc_contracts a cross join prm
    where a.org_id = p_org and (a.cancelled_at is null or a.cancelled_at >= prm.as_of_end)
  ),
  amc_flags as (
    select a.customer_id,
      bool_or(a.start_date <= p_as_of and a.expiry_date >= p_as_of) as active_amc,
      bool_or(a.start_date <= p_as_of and a.expiry_date >= p_as_of and a.expiry_date <= p_as_of + prm.win
              and not exists (select 1 from amc b where b.customer_id = a.customer_id
                                and b.product_id is not distinct from a.product_id and b.expiry_date > a.expiry_date)) as renewal_due,
      bool_or(a.expiry_date < p_as_of
              and not exists (select 1 from amc b where b.customer_id = a.customer_id
                                and b.product_id is not distinct from a.product_id and b.expiry_date >= p_as_of)) as expired
    from amc a cross join prm
    group by a.customer_id
  ),
  -- products the customer owns: a sold product line (not rental, not cancelled), a live warranty, an installed product
  owned as (
    select i.customer_id, ii.item_id as product_id
    from public.invoice_items ii
    join public.invoices i on i.id = ii.invoice_id
    cross join prm
    where i.org_id = p_org and ii.item_type = 'product' and i.type <> 'rent' and i.created_at < prm.as_of_end
      and (i.cancelled_at is null or i.cancelled_at >= prm.as_of_end)
    union
    select w.customer_id, w.product_id
    from public.warranties w cross join prm
    where w.org_id = p_org and w.start_date <= p_as_of and (w.voided_at is null or w.voided_at >= prm.as_of_end)
    union
    select ip.customer_id, ip.product_id
    from public.customer_installed_products ip cross join prm
    where ip.org_id = p_org and ip.status = 'active' and coalesce(ip.installation_date, (ip.created_at at time zone 'Asia/Kolkata')::date) <= p_as_of
  ),
  eligible as (
    select distinct o.customer_id
    from owned o
    where o.product_id is not null
      and not exists (select 1 from amc a where a.customer_id = o.customer_id and a.product_id = o.product_id)
  ),
  pinned as (
    select distinct ad.customer_id from public.addresses ad
    where ad.org_id = p_org and ad.lat is not null and ad.lng is not null
  ),
  reviewed as (
    select distinct m.customer_id from public.customer_members m
    where m.org_id = p_org and m.google_review_stars is not null and m.moved_out_at is null
  ),
  facts as (
    select b.id, b.created_at, la.at as last_activity_at,
      coalesce(la.at >= prm.as_of_end - make_interval(months => prm.months), false) as is_active,
      coalesce(af.active_amc, false) as active_amc,
      coalesce(af.renewal_due, false) as amc_renewal_due,
      coalesce(af.expired, false) as amc_expired,
      e.customer_id is not null as amc_eligible,
      p.customer_id is not null as pinned,
      r.customer_id is not null as google_review,
      coalesce(b.source = 'customer_app', false) or b.primary_profile_id is not null as app_installed,
      coalesce(b.needs_review, false) as incomplete_profile
    from base b
    cross join prm
    left join last_act la on la.customer_id = b.id
    left join amc_flags af on af.customer_id = b.id
    left join eligible e on e.customer_id = b.id
    left join pinned p on p.customer_id = b.id
    left join reviewed r on r.customer_id = b.id
  )
  select f.id, f.created_at, f.last_activity_at, f.is_active, f.active_amc, f.amc_renewal_due, f.amc_expired,
    f.amc_eligible, f.pinned, f.google_review, f.app_installed, f.incomplete_profile,
    array_remove(array[
      'total',
      case when f.active_amc then 'activeAmc' end,
      case when f.amc_renewal_due then 'amcRenewalDue' end,
      case when not f.is_active then 'inactive' end,
      case when f.app_installed then 'appInstalled' end,
      case when f.incomplete_profile then 'incompleteProfile' end,
      case when f.pinned then 'pinned' else 'notPinned' end,
      case when f.amc_expired then 'amcExpired' end,
      case when f.amc_eligible then 'amcEligible' end,
      case when f.google_review then 'googleReview' end
    ], null)
  from facts f
$$;
revoke all on function public._customer_card_facts(uuid, date) from public, anon, authenticated;

-- every card's count as of today (IST), for the caller's org; staff only (_report_org raises otherwise)
create function public.customer_card_counts()
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_object_agg(k.card, coalesce(c.n, 0))
  from unnest(public._customer_card_keys()) as k(card)
  left join (
    select x.card, count(*) as n
    from public._customer_card_facts(public._report_org(), (now() at time zone 'Asia/Kolkata')::date) f
    cross join lateral unnest(f.cards) as x(card)
    group by x.card
  ) c on c.card = k.card
$$;
revoke all on function public.customer_card_counts() from public, anon;
grant execute on function public.customer_card_counts() to authenticated;

-- one page of a card's customers (newest first) + the exact total, with the Customers page filters applied
create function public.customer_card_list(
  p_card text,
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
  v_org uuid := public._report_org();
  v_f jsonb := coalesce(p_filters, '{}'::jsonb);
  v_bad text;
  v_q text;
  v_type text;
  v_area text;
  v_pin text;
  v_warranty boolean;
  v_res jsonb;
begin
  if p_card is null or not (p_card = any(public._customer_card_keys())) then
    raise exception 'customer_card_list: unknown card %', coalesce(p_card, 'null');
  end if;
  if jsonb_typeof(v_f) <> 'object' then
    raise exception 'customer_card_list: filters must be an object';
  end if;
  select string_agg(k, ', ') into v_bad
  from jsonb_object_keys(v_f) as k
  where k not in ('search', 'addressType', 'area', 'pincode', 'hasWarranty');
  if v_bad is not null then
    raise exception 'customer_card_list: unknown filter %', v_bad;
  end if;
  if p_limit is null or p_limit < 1 or p_limit > 1000 then
    raise exception 'customer_card_list: limit must be 1 to 1000';
  end if;
  if p_offset is null or p_offset < 0 then
    raise exception 'customer_card_list: offset must be 0 or more';
  end if;

  v_q := nullif(btrim(v_f->>'search'), '');
  if v_q is not null then
    v_q := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  end if;
  v_type := nullif(v_f->>'addressType', '');
  v_area := nullif(v_f->>'area', '');
  v_pin := nullif(v_f->>'pincode', '');
  v_warranty := coalesce((v_f->>'hasWarranty')::boolean, false);

  with m as (
    select c.id, c.created_at
    from public._customer_card_facts(v_org, (now() at time zone 'Asia/Kolkata')::date) f
    join public.customers c on c.id = f.customer_id
    where p_card = any(f.cards)
      and (v_q is null
           or c.name ilike v_q or c.mobile ilike v_q or c.email ilike v_q
           or exists (select 1 from public.addresses ad
                      where ad.customer_id = c.id and (ad.area ilike v_q or ad.pincode ilike v_q)))
      and ((v_type is null and v_area is null and v_pin is null)
           or exists (select 1 from public.addresses ad
                      where ad.customer_id = c.id
                        and (v_type is null or ad.address_type::text = v_type)
                        and (v_area is null or ad.area = v_area)
                        and (v_pin is null or ad.pincode = v_pin)))
      and (not v_warranty
           or exists (select 1 from public.warranties w where w.customer_id = c.id and w.voided_at is null))
  )
  select jsonb_build_object(
    'total', (select count(*) from m),
    'ids', coalesce((
      select jsonb_agg(pg.id order by pg.created_at desc, pg.id desc)
      from (select m.id, m.created_at from m order by m.created_at desc, m.id desc limit p_limit offset p_offset) pg
    ), '[]'::jsonb)
  ) into v_res;
  return v_res;
end;
$$;
revoke all on function public.customer_card_list(text, jsonb, integer, integer) from public, anon;
grant execute on function public.customer_card_list(text, jsonb, integer, integer) to authenticated;
