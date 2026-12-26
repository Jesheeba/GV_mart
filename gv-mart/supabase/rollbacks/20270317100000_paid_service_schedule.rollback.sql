-- Rollback for 20270317100000_paid_service_schedule.sql (build-docs/features/paid-service-schedule.md).
-- Restores _customer_card_keys / _customer_card_facts / save_customer_unit to their 20270223100000 / 20270227100000
-- bodies, then drops what the migration added. Dropping the columns loses staff-entered first-due dates and intervals.
begin;
create or replace function public._customer_card_keys()
returns text[]
language sql
immutable
set search_path = public, pg_temp
as $$
  select array['total', 'activeAmc', 'amcRenewalDue', 'inactive', 'appInstalled', 'incompleteProfile',
               'pinned', 'notPinned', 'amcExpired', 'amcEligible', 'googleReview']
$$;
revoke all on function public._customer_card_keys() from public, anon, authenticated;

create or replace function public._customer_card_facts(p_org uuid, p_as_of date)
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
           coalesce((select s.amc_book_window_days from public.settings s where s.org_id = p_org), 15) as win,
           coalesce((select s.customer_required_fields from public.settings s where s.org_id = p_org),
                    array['mobile', 'area', 'family_size', 'property_type', 'ownership', 'drinking_water_source', 'water_problems', 'products']) as req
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
    where ip.org_id = p_org and ip.status = 'active'
      and coalesce(ip.installation_date, ip.purchase_date, (ip.created_at at time zone 'Asia/Kolkata')::date) <= p_as_of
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
  -- required profile fields that are missing (current state; see settings.customer_required_fields)
  req as (
    select b.id,
      array_remove(array[
        case when 'mobile' = any (prm.req) and nullif(btrim(c.mobile), '') is null then 'mobile' end,
        case when 'area' = any (prm.req) and nullif(btrim(pa.area), '') is null then 'area' end,
        case when 'location' = any (prm.req) and pa.lat is null then 'location' end,
        case when 'family_size' = any (prm.req) and c.family_size is null then 'family_size' end,
        case when 'property_type' = any (prm.req) and pa.address_type is null then 'property_type' end,
        case when 'ownership' = any (prm.req) and pa.ownership is null then 'ownership' end,
        case when 'drinking_water_source' = any (prm.req) and c.water_source is null then 'drinking_water_source' end,
        case when 'external_water_source' = any (prm.req) and c.external_water_source is null then 'external_water_source' end,
        case when 'water_problems' = any (prm.req) and c.water_problems_reviewed_at is null then 'water_problems' end,
        case when 'products' = any (prm.req)
              and not exists (select 1 from public.customer_product_answers pa2 where pa2.customer_id = b.id)
              and not exists (select 1 from public.customer_installed_products u where u.customer_id = b.id and u.status = 'active')
             then 'products' end,
        case when 'water_test' = any (prm.req)
              and c.water_tds_ppm is null and c.water_ph is null and c.water_hardness_ppm is null
              and not exists (select 1 from public.customer_water_tests wt where wt.customer_id = b.id)
             then 'water_test' end
      ], null) as missing
    from base b
    cross join prm
    join public.customers c on c.id = b.id
    left join public.addresses pa on pa.customer_id = b.id and pa.is_primary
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
      coalesce(b.needs_review, false) or cardinality(rq.missing) > 0 as incomplete_profile
    from base b
    cross join prm
    join req rq on rq.id = b.id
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

drop function public.save_customer_unit(uuid, uuid, uuid, text, text, date, text, boolean, date);
create function public.save_customer_unit(
  p_customer_id uuid,
  p_unit_id uuid,
  p_category_id uuid,
  p_brand_model text,
  p_variant text,
  p_purchase_date date,
  p_purchased_from text,
  p_want_service boolean
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_c public.customers := public._cdf_customer(p_customer_id);
  v_unit public.customer_installed_products;
  v_brand text := nullif(btrim(p_brand_model), '');
  v_variant text := nullif(btrim(p_variant), '');
  v_id uuid;
begin
  if p_unit_id is not null then
    select * into v_unit from public.customer_installed_products
    where id = p_unit_id and customer_id = v_c.id and org_id = v_c.org_id and status = 'active'
    for update;
    if not found then
      raise exception 'customer data: unit not found' using errcode = 'P0002';
    end if;
    if v_unit.source <> 'staff' then
      update public.customer_installed_products set want_service = p_want_service where id = v_unit.id;
      return v_unit.id;
    end if;
  end if;

  if not public._cdf_category_ok(p_category_id) then
    raise exception 'customer data: unknown product category' using errcode = '22023';
  end if;
  if v_brand is not null and char_length(v_brand) > 80 then
    raise exception 'customer data: brand / model can be at most 80 characters' using errcode = '22023';
  end if;
  if not public._cdf_variant_ok(p_category_id, v_variant) then
    raise exception 'customer data: invalid variant for this category' using errcode = '22023';
  end if;
  if p_purchase_date is not null and (p_purchase_date > public._water_followup_today() or p_purchase_date < date '1990-01-01') then
    raise exception 'customer data: purchase date must be between 1990 and today' using errcode = '22023';
  end if;
  if p_purchased_from is not null and p_purchased_from not in ('gv_mart', 'other_shop', 'online') then
    raise exception 'customer data: invalid purchased-from value' using errcode = '22023';
  end if;

  if v_unit.id is not null then
    update public.customer_installed_products
    set product_category_id = p_category_id, brand_model = v_brand, variant = v_variant, purchase_date = p_purchase_date,
        purchased_from = p_purchased_from, want_service = p_want_service
    where id = v_unit.id;
    v_id := v_unit.id;
  else
    insert into public.customer_installed_products (
      org_id, customer_id, product_category_id, brand_model, variant, purchase_date, purchased_from, want_service, source, created_by
    ) values (
      v_c.org_id, v_c.id, p_category_id, v_brand, v_variant, p_purchase_date, p_purchased_from, p_want_service, 'staff', auth.uid()
    ) returning id into v_id;
  end if;

  insert into public.customer_product_answers (org_id, customer_id, product_category_id, has_it, answered_by)
  values (v_c.org_id, v_c.id, p_category_id, true, auth.uid())
  on conflict (customer_id, product_category_id) do update
  set has_it = true, needs_it = null, budget = null, expected_date = null, variant = null, answered_by = excluded.answered_by
  where customer_product_answers.has_it is distinct from true;
  return v_id;
end;
$$;
revoke all on function public.save_customer_unit(uuid, uuid, uuid, text, text, date, text, boolean) from public, anon;
grant execute on function public.save_customer_unit(uuid, uuid, uuid, text, text, date, text, boolean) to authenticated;

drop function public.get_customer_paid_service(uuid);
drop function public._paid_service_units(uuid, date);
drop trigger zz_unit_paid_service_from on public.customer_installed_products;
drop function public._trg_unit_paid_service_from();
alter table public.customer_installed_products drop column first_service_due, drop column paid_service_from;
alter table public.settings drop column paid_service_due_window_days;
alter table public.product_categories drop column service_interval_months;
delete from supabase_migrations.schema_migrations where version = '20270317100000';
commit;
notify pgrst, 'reload schema';
