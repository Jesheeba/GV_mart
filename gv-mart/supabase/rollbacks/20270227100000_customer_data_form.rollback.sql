-- Rollback for 20270227100000_customer_data_form (Customer Management Phase 2).
-- Restores the five re-issued functions to their pre-migration bodies and removes everything the migration added.
-- DATA LOSS by design: problems, answers, staff/sale units, water tests, the new customer columns.
-- Enum values ('apartment', 'both_mixed', 'both_separate') cannot be dropped in Postgres; rows using them are reset to
-- null so nothing references them, and the unused labels stay.
begin;

-- 1. functions back to their old bodies (lifecycle: identical minus the source filter)
CREATE OR REPLACE FUNCTION public.apply_updated_schedule_preview(p_product_id uuid)
 RETURNS TABLE(installed_product_id uuid, customer_id uuid, parts_to_add integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not public.is_master() then
    raise exception 'apply_updated_schedule_preview: master only';
  end if;
  if not exists (select 1 from public.products p where p.id = p_product_id and p.org_id = public.current_org_id()) then
    raise exception 'apply_updated_schedule_preview: not authorized for this product';
  end if;

  return query
  select cip.id, cip.customer_id, count(pss.id)::integer
  from public.customer_installed_products cip
  join public.product_spare_schedules pss
    on pss.product_id = p_product_id and pss.is_active
  where cip.product_id = p_product_id
    and cip.org_id = public.current_org_id()
    and cip.status = 'active'
    and not exists (
      select 1 from public.customer_part_schedules cps
      where cps.installed_product_id = cip.id and cps.product_spare_schedule_id = pss.id
    )
  group by cip.id, cip.customer_id
  having count(pss.id) > 0;
end;
$function$;

CREATE OR REPLACE FUNCTION public.apply_updated_schedule(p_product_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_cip record;
  v_pss record;
  v_applied integer := 0;
begin
  if not public.is_master() then
    raise exception 'apply_updated_schedule: master only';
  end if;
  if not exists (select 1 from public.products p where p.id = p_product_id and p.org_id = public.current_org_id()) then
    raise exception 'apply_updated_schedule: not authorized for this product';
  end if;

  for v_cip in
    select id, org_id, installation_date from public.customer_installed_products
    where product_id = p_product_id and status = 'active' and org_id = public.current_org_id()
  loop
    for v_pss in
      select * from public.product_spare_schedules where product_id = p_product_id and is_active
    loop
      insert into public.customer_part_schedules (
        org_id, installed_product_id, product_spare_schedule_id, label,
        interval_value, interval_unit, next_due_date
      ) values (
        v_cip.org_id, v_cip.id, v_pss.id, v_pss.label, v_pss.interval_value, v_pss.interval_unit,
        public._lifecycle_add_interval(v_cip.installation_date, v_pss.interval_value, v_pss.interval_unit)
      )
      on conflict (installed_product_id, product_spare_schedule_id) do nothing;
      if found then
        v_applied := v_applied + 1;
      end if;
    end loop;
  end loop;

  insert into public.audit_log (org_id, actor_id, action, table_name, row_id, before, after)
  select public.current_org_id(), auth.uid(), 'APPLY_UPDATED_SCHEDULE', 'product_spare_schedules', p_product_id,
         null, jsonb_build_object('product_id', p_product_id, 'parts_added', v_applied);

  return v_applied;
end;
$function$;

CREATE OR REPLACE FUNCTION public.get_customer_installed_products(p_customer_id uuid)
 RETURNS SETOF customer_installed_products
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_customer_org uuid;
begin
  select org_id into v_customer_org from public.customers where id = p_customer_id;
  if v_customer_org is null then
    return;
  end if;
  if auth.uid() is not null then
    if not coalesce(
      (public.current_org_id() = v_customer_org and public.is_staff())
      or public.current_customer_id() = p_customer_id
      or public.is_technician_customer(p_customer_id),
      false
    ) then
      raise exception 'get_customer_installed_products: not authorized for this customer';
    end if;
  end if;
  return query
    select * from public.customer_installed_products
    where customer_id = p_customer_id and status = 'active'
    order by installation_date desc;
end;
$function$;

create or replace function public.guard_water_profile_edit_roles()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_role public.user_role;
  v_water_changed boolean;
  v_other_changed boolean;
  v_water_cols constant text[] := array['water_source', 'water_source_other', 'water_tds_ppm', 'water_ph', 'water_hardness_ppm', 'household_problems', 'water_recommended_solution'];
begin
  if auth.uid() is null then
    return new;
  end if;

  v_role := public.current_role();

  v_water_changed := (
    new.water_source is distinct from old.water_source
    or new.water_source_other is distinct from old.water_source_other
    or new.water_tds_ppm is distinct from old.water_tds_ppm
    or new.water_ph is distinct from old.water_ph
    or new.water_hardness_ppm is distinct from old.water_hardness_ppm
    or new.household_problems is distinct from old.household_problems
    or new.water_recommended_solution is distinct from old.water_recommended_solution
  );

  v_other_changed := (
    (to_jsonb(new) - (v_water_cols || array['updated_at']))
    is distinct from
    (to_jsonb(old) - (v_water_cols || array['updated_at']))
  );

  if v_role = 'operation_admin' and v_other_changed then
    raise exception 'customers: operation_admin may only edit the water profile fields';
  end if;

  if v_role is distinct from 'master' and v_role is distinct from 'operation_admin' and v_role is distinct from 'sales_admin' and v_water_changed then
    raise exception 'customers: only master, operation_admin or sales_admin may edit the water profile fields';
  end if;

  return new;
end;
$$;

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

-- 2. drop the new RPCs, helpers and triggers
drop function if exists public.get_customer_data(uuid);
drop function if exists public.save_customer_household(uuid, smallint, public.water_source_type, text, public.water_source_type, public.address_type, public.ownership_type);
drop function if exists public.set_customer_water_problems(uuid, uuid[]);
drop function if exists public.create_water_problem(text, text, uuid[]);
drop function if exists public.save_customer_product_answer(uuid, uuid, boolean, boolean, numeric, date, text, text);
drop function if exists public.save_customer_unit(uuid, uuid, uuid, text, text, date, text, boolean);
drop function if exists public.remove_customer_unit(uuid);
drop function if exists public.add_customer_water_test(uuid, date, numeric, numeric, text, numeric, numeric, numeric, numeric, text);
drop function if exists public.request_customer_water_test(uuid);
drop function if exists public.set_google_review_requested(uuid, boolean);
drop function if exists public._cdf_customer(uuid);
drop function if exists public._cdf_audit(uuid, text, uuid, jsonb, jsonb);
drop function if exists public._cdf_variant_ok(uuid, text);
drop function if exists public._cdf_category_ok(uuid);
drop trigger if exists zz_invoice_item_sale_units on public.invoice_items;
drop trigger if exists zz_invoice_cancel_removes_units on public.invoices;
drop trigger if exists seed_water_problems_on_org on public.organizations;
drop function if exists public._sale_units_from_invoice_item();
drop function if exists public._sale_units_on_invoice_cancel();
drop function if exists public._trg_seed_water_problems();
drop function if exists public._seed_water_problems(uuid);

-- 3. tasks index (open request tasks stay as ordinary tasks)
drop index if exists public.tasks_water_test_request_one_open_idx;

-- 4. storage policies. Storage refuses SQL deletes (storage.protect_delete): with the policies gone no app user can
--    reach the bucket; delete the bucket 'water-test-reports' and its files in the Supabase Storage UI if wanted.
drop policy if exists water_test_reports_storage_insert on storage.objects;
drop policy if exists water_test_reports_storage_select on storage.objects;

-- 5. tables
drop table if exists public.customer_water_tests;
drop table if exists public.customer_product_answers;
drop table if exists public.customer_water_problems;
drop table if exists public.water_problem_solutions;
drop table if exists public.water_problems;

-- 6. installed products: non-lifecycle units go, then the old shape returns
delete from public.customer_installed_products where source <> 'lifecycle';
drop index if exists public.customer_installed_products_invoice_item_unit_key;
drop index if exists public.customer_installed_products_customer_category_idx;
alter table public.customer_installed_products
  drop constraint if exists customer_installed_products_category_fkey,
  drop constraint if exists customer_installed_products_lifecycle_shape,
  drop constraint if exists customer_installed_products_product_or_category,
  drop constraint if exists customer_installed_products_sale_link,
  drop column if exists product_category_id,
  drop column if exists brand_model,
  drop column if exists variant,
  drop column if exists purchase_date,
  drop column if exists purchased_from,
  drop column if exists want_service,
  drop column if exists source,
  drop column if exists invoice_item_id,
  drop column if exists unit_no,
  drop column if exists created_by,
  alter column product_id set not null,
  alter column installation_date set not null;

-- 7. customers / settings columns and enum usage
alter table public.settings drop column if exists customer_required_fields;
alter table public.customers
  drop column if exists external_water_source,
  drop column if exists water_problems_reviewed_at,
  drop column if exists google_review_requested_at,
  drop column if exists google_review_requested_by;
update public.customers set water_source = null where water_source::text in ('both_mixed', 'both_separate');
update public.addresses set address_type = null where address_type::text = 'apartment';

delete from supabase_migrations.schema_migrations where version = '20270227100000';
commit;
notify pgrst, 'reload schema';
