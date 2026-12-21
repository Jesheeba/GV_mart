-- Customer Data form (build-docs/features/customer-data-form.md, Customer Management Phase 2).
--
-- Four sections staff fill on a call or visit: household, water problems, products owned, water tests.
-- Additive only: new enum values, new nullable columns, five new tables, one private storage bucket, new RPCs.
-- Two NOT NULLs on customer_installed_products are relaxed (product_id, installation_date) for the new non-lifecycle
-- units only; a check keeps both required for lifecycle rows, so lifecycle data keeps its old shape.
-- Re-issued (bodies md5-pinned by the apply script): guard_water_profile_edit_roles, _customer_card_facts,
-- apply_updated_schedule_preview, apply_updated_schedule, get_customer_installed_products. The three lifecycle
-- functions gain only "source = 'lifecycle'", so sale/staff units never get part schedules or reminders and never
-- show in the lifecycle lists.
--
-- New enum values are not used anywhere in this file (a value added in a transaction can't be used before commit).

-- 1. enum values ------------------------------------------------------------------------------------------------------
alter type public.address_type add value if not exists 'apartment';
alter type public.water_source_type add value if not exists 'both_mixed';
alter type public.water_source_type add value if not exists 'both_separate';

-- 2. customers + settings columns -------------------------------------------------------------------------------------
alter table public.customers
  add column external_water_source public.water_source_type
    constraint customers_external_water_source_chk check (external_water_source <> 'other'),
  add column water_problems_reviewed_at timestamptz,
  add column google_review_requested_at timestamptz,
  add column google_review_requested_by uuid;  -- no FK: a second customers->profiles FK path breaks PostgREST embeds

comment on column public.customers.external_water_source is 'Water source for washing/outside use (staff-entered); null = not set.';
comment on column public.customers.water_problems_reviewed_at is 'Last time staff saved the water-problems section (also when none were ticked).';

alter table public.settings
  add column customer_required_fields text[] not null
    default array['mobile', 'area', 'family_size', 'property_type', 'ownership', 'drinking_water_source', 'water_problems', 'products']
    constraint settings_customer_required_fields_chk check (
      customer_required_fields <@ array['mobile', 'area', 'location', 'family_size', 'property_type', 'ownership',
        'drinking_water_source', 'external_water_source', 'water_problems', 'products', 'water_test']
      and array_position(customer_required_fields, null) is null
    );

-- 3. water problems master + solutions --------------------------------------------------------------------------------
create table public.water_problems (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  name text not null constraint water_problems_name_chk check (name = btrim(name) and char_length(name) between 1 and 80),
  kind text not null default 'problem' constraint water_problems_kind_chk check (kind in ('problem', 'want')),
  is_active boolean not null default true,
  sort_order integer not null default 100,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint water_problems_id_org_key unique (id, org_id)
);
create unique index water_problems_org_name_key on public.water_problems (org_id, lower(name));

create table public.water_problem_solutions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  problem_id uuid not null,
  product_category_id uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint water_problem_solutions_problem_fkey foreign key (problem_id, org_id) references public.water_problems (id, org_id) on delete cascade,
  constraint water_problem_solutions_category_fkey foreign key (product_category_id, org_id) references public.product_categories (id, org_id) on delete cascade,
  constraint water_problem_solutions_key unique (problem_id, product_category_id)
);

create table public.customer_water_problems (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  customer_id uuid not null references public.customers (id) on delete cascade,
  problem_id uuid not null,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint customer_water_problems_problem_fkey foreign key (problem_id, org_id) references public.water_problems (id, org_id),
  constraint customer_water_problems_key unique (customer_id, problem_id)
);

-- 4. product answers (one per customer per category) ------------------------------------------------------------------
create table public.customer_product_answers (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  customer_id uuid not null references public.customers (id) on delete cascade,
  product_category_id uuid not null,
  has_it boolean not null,
  needs_it boolean,
  budget numeric(12, 2) constraint customer_product_answers_budget_chk check (budget is null or budget between 0 and 100000000),
  expected_date date,
  variant text constraint customer_product_answers_variant_chk check (variant is null or char_length(variant) between 1 and 40),
  notes text constraint customer_product_answers_notes_chk check (notes is null or char_length(btrim(notes)) between 1 and 500),
  answered_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint customer_product_answers_category_fkey foreign key (product_category_id, org_id) references public.product_categories (id, org_id),
  constraint customer_product_answers_key unique (customer_id, product_category_id),
  -- "Do you need it?" and its details only apply when the customer doesn't have it
  constraint customer_product_answers_needs_only_without check (not has_it or (needs_it is null and budget is null and expected_date is null and variant is null)),
  constraint customer_product_answers_details_only_if_needed check (needs_it is true or (budget is null and expected_date is null and variant is null))
);

-- 5. units: extend customer_installed_products --------------------------------------------------------------------------
alter table public.customer_installed_products
  alter column product_id drop not null,
  alter column installation_date drop not null,
  add column product_category_id uuid,
  add column brand_model text constraint customer_installed_products_brand_model_chk check (brand_model is null or (brand_model = btrim(brand_model) and char_length(brand_model) between 1 and 80)),
  add column variant text constraint customer_installed_products_variant_chk check (variant is null or char_length(variant) between 1 and 40),
  add column purchase_date date,
  add column purchased_from text constraint customer_installed_products_purchased_from_chk check (purchased_from in ('gv_mart', 'other_shop', 'online')),
  add column want_service boolean,
  add column source text not null default 'lifecycle' constraint customer_installed_products_source_chk check (source in ('lifecycle', 'sale', 'staff')),
  add column invoice_item_id uuid references public.invoice_items (id) on delete cascade,
  add column unit_no integer constraint customer_installed_products_unit_no_chk check (unit_no is null or unit_no >= 1),
  add column created_by uuid,
  add constraint customer_installed_products_category_fkey foreign key (product_category_id, org_id) references public.product_categories (id, org_id),
  add constraint customer_installed_products_lifecycle_shape check (source <> 'lifecycle' or (product_id is not null and installation_date is not null)),
  add constraint customer_installed_products_product_or_category check (product_id is not null or product_category_id is not null),
  add constraint customer_installed_products_sale_link check ((source = 'sale') = (invoice_item_id is not null and unit_no is not null));

create unique index customer_installed_products_invoice_item_unit_key
  on public.customer_installed_products (invoice_item_id, unit_no) where invoice_item_id is not null;
create index customer_installed_products_customer_category_idx
  on public.customer_installed_products (customer_id, product_category_id) where status = 'active';

-- 6. water tests -----------------------------------------------------------------------------------------------------
create table public.customer_water_tests (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  customer_id uuid not null references public.customers (id) on delete cascade,
  tested_on date not null constraint customer_water_tests_tested_on_chk check (tested_on >= date '2000-01-01'),
  tds_ppm numeric(8, 1) constraint customer_water_tests_tds_chk check (tds_ppm is null or tds_ppm between 0 and 50000),
  ph numeric(4, 2) constraint customer_water_tests_ph_chk check (ph is null or ph between 0 and 14),
  odour text constraint customer_water_tests_odour_chk check (odour is null or odour in ('none', 'mild', 'strong')),
  turbidity_ntu numeric(8, 2) constraint customer_water_tests_turbidity_chk check (turbidity_ntu is null or turbidity_ntu between 0 and 4000),
  calcium_ppm numeric(8, 1) constraint customer_water_tests_calcium_chk check (calcium_ppm is null or calcium_ppm between 0 and 10000),
  magnesium_ppm numeric(8, 1) constraint customer_water_tests_magnesium_chk check (magnesium_ppm is null or magnesium_ppm between 0 and 10000),
  total_hardness_ppm numeric(8, 1) constraint customer_water_tests_hardness_chk check (total_hardness_ppm is null or total_hardness_ppm between 0 and 10000),
  report_path text constraint customer_water_tests_report_path_chk check (report_path is null or char_length(report_path) between 1 and 300),
  entered_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint customer_water_tests_has_value check (
    num_nonnulls(tds_ppm, ph, odour, turbidity_ntu, calcium_ppm, magnesium_ppm, total_hardness_ppm, report_path) > 0
  )
);
create index customer_water_tests_customer_idx on public.customer_water_tests (customer_id, tested_on desc, created_at desc);

-- 7. RLS (staff read; writes only through the RPCs below), updated_at, audit ---------------------------------------------
do $$
declare
  t text;
begin
  foreach t in array array['water_problems', 'water_problem_solutions', 'customer_water_problems', 'customer_product_answers', 'customer_water_tests']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for select using (org_id = public.current_org_id() and public.is_staff())', t || '_select_staff', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('create trigger set_updated_at before update on public.%I for each row execute function public.set_updated_at()', t);
    execute format('create trigger %I after insert or update or delete on public.%I for each row execute function public.audit_master_change()', 'audit_' || t, t);
  end loop;
end
$$;

create index customer_water_problems_customer_idx on public.customer_water_problems (customer_id);
create index customer_product_answers_customer_idx on public.customer_product_answers (customer_id);

-- 8. report storage (private, org folder first: <org_id>/<customer_id>/<file>) ---------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('water-test-reports', 'water-test-reports', false, 10485760, array['application/pdf', 'image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

create policy water_test_reports_storage_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'water-test-reports' and (storage.foldername(name))[1] = public.current_org_id()::text and public.is_staff());
create policy water_test_reports_storage_select on storage.objects for select to authenticated
  using (bucket_id = 'water-test-reports' and (storage.foldername(name))[1] = public.current_org_id()::text and public.is_staff());

-- 9. one open water-test request per customer ---------------------------------------------------------------------------
create unique index tasks_water_test_request_one_open_idx
  on public.tasks (org_id, ref_id)
  where ref_type = 'customer_water_test_request' and status = 'open';

-- 10. seed problems (per org, linked to the categories that org has) -----------------------------------------------------
create function public._seed_water_problems(p_org_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.water_problems (org_id, name, kind, sort_order)
  values
    (p_org_id, 'Dust / sand / sediment', 'problem', 10),
    (p_org_id, 'Bad smell / odour', 'problem', 20),
    (p_org_id, 'Yellow / brown colour', 'problem', 30),
    (p_org_id, 'Hard water', 'problem', 40),
    (p_org_id, 'Wants alkaline water', 'want', 50),
    (p_org_id, 'Wants ionized water', 'want', 60)
  on conflict (org_id, lower(name)) do nothing;

  insert into public.water_problem_solutions (org_id, problem_id, product_category_id)
  select p_org_id, wp.id, pc.id
  from (values
    ('Dust / sand / sediment', '20-inch Jumbo Filter'), ('Dust / sand / sediment', 'Multi Grade Filter'),
    ('Bad smell / odour', '20-inch Jumbo Filter'), ('Bad smell / odour', 'Multi Grade Filter'),
    ('Yellow / brown colour', '20-inch Jumbo Filter'), ('Yellow / brown colour', 'Multi Grade Filter'),
    ('Hard water', 'Softener'), ('Hard water', 'Scale Remover'),
    ('Wants alkaline water', 'Alkaline RO'),
    ('Wants ionized water', 'Water Ionizer')
  ) m (problem, category)
  join public.water_problems wp on wp.org_id = p_org_id and lower(wp.name) = lower(m.problem)
  join public.product_categories pc on pc.org_id = p_org_id and lower(pc.name) = lower(m.category)
  on conflict (problem_id, product_category_id) do nothing;
end;
$$;
revoke all on function public._seed_water_problems(uuid) from public, anon, authenticated;

select public._seed_water_problems(id) from public.organizations;

create function public._trg_seed_water_problems()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public._seed_water_problems(new.id);
  return new;
end;
$$;
revoke all on function public._trg_seed_water_problems() from public, anon, authenticated;
-- name sorts after seed_product_categories_on_org, so the categories exist when the links are made
create trigger seed_water_problems_on_org after insert on public.organizations
  for each row execute function public._trg_seed_water_problems();

-- old free-text problems that exactly match a seeded name become ticks (the text itself stays, shown as earlier notes)
insert into public.customer_water_problems (org_id, customer_id, problem_id)
select c.org_id, c.id, wp.id
from public.customers c
join public.water_problems wp on wp.org_id = c.org_id
where exists (select 1 from unnest(c.household_problems) h where lower(btrim(h)) = lower(wp.name))
on conflict (customer_id, problem_id) do nothing;

-- 11. GV Mart sales fill units automatically -----------------------------------------------------------------------------
-- One unit per qty for every product line of a non-rental, non-cancelled invoice. No part schedules (lifecycle untouched).
create function public._sale_units_from_invoice_item()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_inv record;
begin
  if new.item_type <> 'product' then
    return new;
  end if;
  select i.customer_id, i.type, i.created_at, i.cancelled_at into v_inv from public.invoices i where i.id = new.invoice_id;
  if not found or v_inv.customer_id is null or v_inv.type = 'rent' or v_inv.cancelled_at is not null then
    return new;
  end if;

  insert into public.customer_installed_products (
    org_id, customer_id, product_id, product_category_id, purchase_date, purchased_from, source, invoice_item_id, unit_no
  )
  select new.org_id, v_inv.customer_id, new.item_id, p.product_category_id,
         (v_inv.created_at at time zone 'Asia/Kolkata')::date, 'gv_mart', 'sale', new.id, g
  from generate_series(1, new.qty) g
  left join public.products p on p.id = new.item_id
  on conflict (invoice_item_id, unit_no) where invoice_item_id is not null do nothing;
  return new;
end;
$$;
revoke all on function public._sale_units_from_invoice_item() from public, anon, authenticated;
create trigger zz_invoice_item_sale_units after insert on public.invoice_items
  for each row execute function public._sale_units_from_invoice_item();

create function public._sale_units_on_invoice_cancel()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.customer_installed_products cip
  set status = 'removed'
  from public.invoice_items ii
  where ii.invoice_id = new.id and cip.invoice_item_id = ii.id and cip.status = 'active';
  return new;
end;
$$;
revoke all on function public._sale_units_on_invoice_cancel() from public, anon, authenticated;
create trigger zz_invoice_cancel_removes_units after update of cancelled_at on public.invoices
  for each row when (old.cancelled_at is null and new.cancelled_at is not null)
  execute function public._sale_units_on_invoice_cancel();

-- backfill the sales already made
insert into public.customer_installed_products (
  org_id, customer_id, product_id, product_category_id, purchase_date, purchased_from, source, invoice_item_id, unit_no
)
select ii.org_id, i.customer_id, ii.item_id, p.product_category_id,
       (i.created_at at time zone 'Asia/Kolkata')::date, 'gv_mart', 'sale', ii.id, g
from public.invoice_items ii
join public.invoices i on i.id = ii.invoice_id
left join public.products p on p.id = ii.item_id
cross join lateral generate_series(1, ii.qty) g
where ii.item_type = 'product' and i.type <> 'rent' and i.cancelled_at is null and i.customer_id is not null
on conflict (invoice_item_id, unit_no) where invoice_item_id is not null do nothing;

-- 12. lifecycle functions see lifecycle rows only (bodies otherwise identical to live) -------------------------------------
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
    and cip.source = 'lifecycle'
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
    where product_id = p_product_id and status = 'active' and org_id = public.current_org_id() and source = 'lifecycle'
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
    where customer_id = p_customer_id and status = 'active' and source = 'lifecycle'
    order by installation_date desc;
end;
$function$;

-- 13. water-profile edit guard: the new staff-only columns; operation_admin may also set family size ----------------------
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
  -- only master / operation_admin / sales_admin may change these
  v_water_cols constant text[] := array['water_source', 'water_source_other', 'water_tds_ppm', 'water_ph', 'water_hardness_ppm',
    'household_problems', 'water_recommended_solution', 'external_water_source', 'water_problems_reviewed_at',
    'google_review_requested_at', 'google_review_requested_by'];
  -- operation_admin may change these as well as the water columns (nobody else is limited by this list)
  v_ops_extra constant text[] := array['family_size'];
begin
  if auth.uid() is null then
    return new;
  end if;

  v_role := public.current_role();

  select coalesce(bool_or((to_jsonb(new) -> c) is distinct from (to_jsonb(old) -> c)), false)
  into v_water_changed
  from unnest(v_water_cols) c;

  v_other_changed := (
    (to_jsonb(new) - (v_water_cols || v_ops_extra || array['updated_at']))
    is distinct from
    (to_jsonb(old) - (v_water_cols || v_ops_extra || array['updated_at']))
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

-- 14. card facts: Incomplete Profile = needs_review OR a required field (settings) missing --------------------------------
-- Body identical to 20270223100000 except: prm.req, the `req` CTE + its join, incomplete_profile, and owned's date
-- fallback (installation date, else purchase date, else the day the row was added).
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

-- 15. helpers for the RPCs ------------------------------------------------------------------------------------------------
-- The caller may edit customer data (master / operation_admin / sales_admin) and the customer is in the caller's org.
create function public._cdf_customer(p_customer_id uuid)
returns public.customers
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v public.customers;
begin
  if auth.uid() is null or not coalesce(public._water_followup_caller_ok(), false) then
    raise exception 'customer data: not allowed' using errcode = '42501';
  end if;
  select * into v from public.customers where id = p_customer_id and org_id = public.current_org_id();
  if not found then
    raise exception 'customer data: customer not found' using errcode = 'P0002';
  end if;
  return v;
end;
$$;
revoke all on function public._cdf_customer(uuid) from public, anon, authenticated;

-- customers and addresses have no audit trigger: the RPCs write the audit row themselves
create function public._cdf_audit(p_org uuid, p_table text, p_row uuid, p_before jsonb, p_after jsonb)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.audit_log (org_id, actor_id, action, table_name, row_id, before, after)
  select p_org, auth.uid(), 'UPDATE', p_table, p_row, p_before, p_after
  where p_before is distinct from p_after
$$;
revoke all on function public._cdf_audit(uuid, text, uuid, jsonb, jsonb) from public, anon, authenticated;

-- variants offered per category (by name); any other category takes no variant
create function public._cdf_variant_ok(p_category_id uuid, p_variant text)
returns boolean
language sql
stable
set search_path = public
as $$
  select p_variant is null or coalesce(
    case (select lower(pc.name) from public.product_categories pc where pc.id = p_category_id)
      when 'commercial ro' then p_variant in ('25 LPH', '50 LPH', '100 LPH', '250 LPH')
      when 'multi grade filter' then p_variant in ('Manual', 'Automatic')
    end, false)
$$;
revoke all on function public._cdf_variant_ok(uuid, text) from public, anon, authenticated;

create function public._cdf_category_ok(p_category_id uuid)
returns boolean
language sql
stable
set search_path = public
as $$
  select exists (select 1 from public.product_categories where id = p_category_id and org_id = public.current_org_id())
$$;
revoke all on function public._cdf_category_ok(uuid) from public, anon, authenticated;

-- 16. read: everything the Customer Data tab shows ---------------------------------------------------------------------------
create function public.get_customer_data(p_customer_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_c public.customers := public._cdf_customer(p_customer_id);
  v_addr public.addresses;
begin
  select * into v_addr from public.addresses where customer_id = v_c.id and is_primary;

  return jsonb_build_object(
    'household', jsonb_build_object(
      'family_size', v_c.family_size,
      'water_source', v_c.water_source,
      'water_source_other', v_c.water_source_other,
      'external_water_source', v_c.external_water_source,
      'address_id', v_addr.id,
      'address_type', v_addr.address_type,
      'ownership', v_addr.ownership
    ),
    'problems', jsonb_build_object(
      'reviewed_at', v_c.water_problems_reviewed_at,
      'selected', coalesce((select jsonb_agg(cwp.problem_id) from public.customer_water_problems cwp where cwp.customer_id = v_c.id), '[]'::jsonb),
      'earlier_notes', to_jsonb(v_c.household_problems)
    ),
    'problem_master', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', wp.id, 'name', wp.name, 'kind', wp.kind, 'is_active', wp.is_active,
        'category_ids', coalesce((select jsonb_agg(s.product_category_id) from public.water_problem_solutions s where s.problem_id = wp.id), '[]'::jsonb)
      ) order by wp.sort_order, wp.name)
      from public.water_problems wp
      where wp.org_id = v_c.org_id
        and (wp.is_active or exists (select 1 from public.customer_water_problems x where x.customer_id = v_c.id and x.problem_id = wp.id))
    ), '[]'::jsonb),
    'categories', coalesce((
      select jsonb_agg(jsonb_build_object('id', pc.id, 'name', pc.name, 'is_active', pc.is_active) order by pc.name)
      from public.product_categories pc
      where pc.org_id = v_c.org_id
        and (pc.is_active
             or exists (select 1 from public.customer_product_answers a where a.customer_id = v_c.id and a.product_category_id = pc.id)
             or exists (select 1 from public.customer_installed_products u where u.customer_id = v_c.id and u.product_category_id = pc.id and u.status = 'active'))
    ), '[]'::jsonb),
    'answers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'category_id', a.product_category_id, 'has_it', a.has_it, 'needs_it', a.needs_it, 'budget', a.budget,
        'expected_date', a.expected_date, 'variant', a.variant, 'notes', a.notes, 'answered_at', a.updated_at))
      from public.customer_product_answers a where a.customer_id = v_c.id
    ), '[]'::jsonb),
    'units', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', u.id, 'category_id', u.product_category_id, 'product_id', u.product_id, 'product_name', p.name,
        'brand_model', u.brand_model, 'variant', u.variant,
        'purchase_date', coalesce(u.purchase_date, u.installation_date), 'purchased_from', u.purchased_from,
        'want_service', u.want_service, 'source', u.source, 'unit_no', u.unit_no, 'invoice_no', i.invoice_no
      ) order by coalesce(u.purchase_date, u.installation_date) desc nulls last, u.created_at desc)
      from public.customer_installed_products u
      left join public.products p on p.id = u.product_id
      left join public.invoice_items ii on ii.id = u.invoice_item_id
      left join public.invoices i on i.id = ii.invoice_id
      where u.customer_id = v_c.id and u.status = 'active'
    ), '[]'::jsonb),
    'tests', coalesce((
      select jsonb_agg(to_jsonb(t) - 'org_id' - 'customer_id' - 'updated_at' || jsonb_build_object('entered_by_name', pr.full_name)
                       order by t.tested_on desc, t.created_at desc)
      from (select * from public.customer_water_tests where customer_id = v_c.id order by tested_on desc, created_at desc limit 20) t
      left join public.profiles pr on pr.id = t.entered_by
    ), '[]'::jsonb),
    'tech_reading', (
      select jsonb_build_object('tested_on', (rc.created_at at time zone 'Asia/Kolkata')::date,
        'tds_ppm', coalesce(rc.water_tds_ppm, rc.tds_before), 'ph', rc.water_ph, 'total_hardness_ppm', rc.water_hardness_ppm)
      from public.ro_checklists rc
      join public.service_visits sv on sv.id = rc.visit_id
      join public.service_tickets st on st.id = sv.ticket_id
      where st.customer_id = v_c.id
        and num_nonnulls(rc.water_tds_ppm, rc.tds_before, rc.water_ph, rc.water_hardness_ppm) > 0
      order by rc.created_at desc
      limit 1
    ),
    'test_request', (
      select jsonb_build_object('task_id', t.id, 'due_date', t.due_date)
      from public.tasks t
      where t.org_id = v_c.org_id and t.ref_type = 'customer_water_test_request' and t.ref_id = v_c.id and t.status = 'open'
    ),
    'google_review', jsonb_build_object(
      'requested_at', v_c.google_review_requested_at,
      'requested_by_name', (select full_name from public.profiles where id = v_c.google_review_requested_by)
    ),
    'can_create_problem', coalesce(public.current_role() in ('master', 'sales_admin'), false),
    'can_create_category', coalesce(public.is_master(), false)
  );
end;
$$;
revoke all on function public.get_customer_data(uuid) from public, anon;
grant execute on function public.get_customer_data(uuid) to authenticated;

-- 17. section 1: household (property type / ownership live on the primary address) --------------------------------------
create function public.save_customer_household(
  p_customer_id uuid,
  p_family_size smallint,
  p_water_source public.water_source_type,
  p_water_source_other text,
  p_external_water_source public.water_source_type,
  p_address_type public.address_type,
  p_ownership public.ownership_type
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_c public.customers := public._cdf_customer(p_customer_id);
  v_after public.customers;
  v_addr public.addresses;
  v_addr_after public.addresses;
  v_other text := nullif(btrim(p_water_source_other), '');
begin
  if p_family_size is not null and p_family_size not between 1 and 30 then
    raise exception 'customer data: family size must be between 1 and 30' using errcode = '22023';
  end if;
  if p_external_water_source = 'other' then
    raise exception 'customer data: choose bore, corporation or both for the external source' using errcode = '22023';
  end if;
  if p_water_source is distinct from 'other' then
    v_other := null;
  end if;

  select * into v_addr from public.addresses where customer_id = v_c.id and is_primary for update;
  if not found and (p_address_type is not null or p_ownership is not null) then
    raise exception 'customer data: add an address first to set the property type and ownership' using errcode = '22023';
  end if;

  update public.customers
  set family_size = p_family_size, water_source = p_water_source, water_source_other = v_other,
      external_water_source = p_external_water_source
  where id = v_c.id
  returning * into v_after;
  perform public._cdf_audit(v_c.org_id, 'customers', v_c.id,
    jsonb_build_object('family_size', v_c.family_size, 'water_source', v_c.water_source, 'water_source_other', v_c.water_source_other, 'external_water_source', v_c.external_water_source),
    jsonb_build_object('family_size', v_after.family_size, 'water_source', v_after.water_source, 'water_source_other', v_after.water_source_other, 'external_water_source', v_after.external_water_source));

  if v_addr.id is not null then
    update public.addresses set address_type = p_address_type, ownership = p_ownership
    where id = v_addr.id
    returning * into v_addr_after;
    perform public._cdf_audit(v_c.org_id, 'addresses', v_addr.id,
      jsonb_build_object('address_type', v_addr.address_type, 'ownership', v_addr.ownership),
      jsonb_build_object('address_type', v_addr_after.address_type, 'ownership', v_addr_after.ownership));
  end if;
end;
$$;
revoke all on function public.save_customer_household(uuid, smallint, public.water_source_type, text, public.water_source_type, public.address_type, public.ownership_type) from public, anon;
grant execute on function public.save_customer_household(uuid, smallint, public.water_source_type, text, public.water_source_type, public.address_type, public.ownership_type) to authenticated;

-- 18. section 2: water problems ---------------------------------------------------------------------------------------------
-- Replaces the customer's ticks with exactly p_problem_ids (empty = "no problems") and marks the section reviewed.
create function public.set_customer_water_problems(p_customer_id uuid, p_problem_ids uuid[])
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_c public.customers := public._cdf_customer(p_customer_id);
  v_ids uuid[] := coalesce(p_problem_ids, '{}');
begin
  if array_position(v_ids, null) is not null or cardinality(v_ids) > 50 then
    raise exception 'customer data: invalid problem list' using errcode = '22023';
  end if;
  -- every id must be one of this org's problems; an inactive one is allowed only if already ticked
  if exists (
    select 1 from unnest(v_ids) x(id)
    where not exists (
      select 1 from public.water_problems wp
      where wp.id = x.id and wp.org_id = v_c.org_id
        and (wp.is_active or exists (select 1 from public.customer_water_problems c where c.customer_id = v_c.id and c.problem_id = wp.id))
    )
  ) then
    raise exception 'customer data: unknown or inactive problem' using errcode = '22023';
  end if;

  delete from public.customer_water_problems where customer_id = v_c.id and problem_id <> all (v_ids);
  insert into public.customer_water_problems (org_id, customer_id, problem_id, created_by)
  select v_c.org_id, v_c.id, x.id, auth.uid() from (select distinct unnest(v_ids) as id) x
  on conflict (customer_id, problem_id) do nothing;

  update public.customers set water_problems_reviewed_at = now() where id = v_c.id;
  perform public._cdf_audit(v_c.org_id, 'customers', v_c.id,
    jsonb_build_object('water_problems_reviewed_at', v_c.water_problems_reviewed_at),
    jsonb_build_object('water_problems_reviewed_at', now()));
end;
$$;
revoke all on function public.set_customer_water_problems(uuid, uuid[]) from public, anon;
grant execute on function public.set_customer_water_problems(uuid, uuid[]) to authenticated;

-- Create Problem: master or sales_admin; linked to at least one of the org's categories.
create function public.create_water_problem(p_name text, p_kind text, p_category_ids uuid[])
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org uuid := public.current_org_id();
  v_name text := btrim(p_name);
  v_ids uuid[] := coalesce(p_category_ids, '{}');
  v_id uuid;
begin
  if auth.uid() is null or not coalesce(public.current_role() in ('master', 'sales_admin'), false) then
    raise exception 'customer data: only master or sales admin can add a problem' using errcode = '42501';
  end if;
  if v_name is null or char_length(v_name) not between 1 and 80 then
    raise exception 'customer data: problem name must be 1 to 80 characters' using errcode = '22023';
  end if;
  if p_kind is null or p_kind not in ('problem', 'want') then
    raise exception 'customer data: invalid problem kind' using errcode = '22023';
  end if;
  if cardinality(v_ids) = 0 or array_position(v_ids, null) is not null
     or exists (select 1 from unnest(v_ids) x(id) where not exists (
       select 1 from public.product_categories pc where pc.id = x.id and pc.org_id = v_org and pc.is_active)) then
    raise exception 'customer data: choose at least one product category as the solution' using errcode = '22023';
  end if;

  begin
    insert into public.water_problems (org_id, name, kind, sort_order, created_by)
    values (v_org, v_name, p_kind,
            coalesce((select max(sort_order) from public.water_problems where org_id = v_org), 0) + 10, auth.uid())
    returning id into v_id;
  exception when unique_violation then
    raise exception 'customer data: a problem with this name already exists' using errcode = '23505';
  end;

  insert into public.water_problem_solutions (org_id, problem_id, product_category_id)
  select v_org, v_id, x.id from (select distinct unnest(v_ids) as id) x;
  return v_id;
end;
$$;
revoke all on function public.create_water_problem(text, text, uuid[]) from public, anon;
grant execute on function public.create_water_problem(text, text, uuid[]) to authenticated;

-- 19. section 3: products owned -----------------------------------------------------------------------------------------
create function public.save_customer_product_answer(
  p_customer_id uuid,
  p_category_id uuid,
  p_has_it boolean,
  p_needs_it boolean,
  p_budget numeric,
  p_expected_date date,
  p_variant text,
  p_notes text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_c public.customers := public._cdf_customer(p_customer_id);
  v_old public.customer_product_answers;
  v_notes text := nullif(btrim(p_notes), '');
  v_variant text := nullif(btrim(p_variant), '');
begin
  if not public._cdf_category_ok(p_category_id) then
    raise exception 'customer data: unknown product category' using errcode = '22023';
  end if;
  if p_has_it is null then
    raise exception 'customer data: answer yes or no' using errcode = '22023';
  end if;
  if not p_has_it and exists (select 1 from public.customer_installed_products u
                              where u.customer_id = v_c.id and u.product_category_id = p_category_id and u.status = 'active') then
    raise exception 'customer data: remove the units first, or keep the answer as Yes' using errcode = '22023';
  end if;
  if p_has_it or p_needs_it is not true then
    if p_budget is not null or p_expected_date is not null or v_variant is not null or (p_has_it and p_needs_it is not null) then
      raise exception 'customer data: budget, date and variant only apply when the customer needs it' using errcode = '22023';
    end if;
  end if;
  if p_budget is not null and p_budget not between 0 and 100000000 then
    raise exception 'customer data: invalid budget' using errcode = '22023';
  end if;
  if not public._cdf_variant_ok(p_category_id, v_variant) then
    raise exception 'customer data: invalid variant for this category' using errcode = '22023';
  end if;
  if v_notes is not null and char_length(v_notes) > 500 then
    raise exception 'customer data: notes can be at most 500 characters' using errcode = '22023';
  end if;

  select * into v_old from public.customer_product_answers where customer_id = v_c.id and product_category_id = p_category_id;
  -- a date already saved may stay as it is even once it has passed; a new date can't be in the past
  if p_expected_date is not null and p_expected_date is distinct from v_old.expected_date and p_expected_date < public._water_followup_today() then
    raise exception 'customer data: the expected date cannot be in the past' using errcode = '22023';
  end if;

  insert into public.customer_product_answers (org_id, customer_id, product_category_id, has_it, needs_it, budget, expected_date, variant, notes, answered_by)
  values (v_c.org_id, v_c.id, p_category_id, p_has_it, case when p_has_it then null else p_needs_it end, p_budget, p_expected_date, v_variant, v_notes, auth.uid())
  on conflict (customer_id, product_category_id) do update
  set has_it = excluded.has_it, needs_it = excluded.needs_it, budget = excluded.budget, expected_date = excluded.expected_date,
      variant = excluded.variant, notes = excluded.notes, answered_by = excluded.answered_by;
end;
$$;
revoke all on function public.save_customer_product_answer(uuid, uuid, boolean, boolean, numeric, date, text, text) from public, anon;
grant execute on function public.save_customer_product_answer(uuid, uuid, boolean, boolean, numeric, date, text, text) to authenticated;

-- Add (p_unit_id null) or edit a unit. Sale and lifecycle units come from other modules: only "want service" changes there.
-- Adding a unit records the category answer as "Yes".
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

-- Only staff-entered units can be removed here (sale units leave when the sale is cancelled).
create function public.remove_customer_unit(p_unit_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_unit public.customer_installed_products;
begin
  select * into v_unit from public.customer_installed_products where id = p_unit_id and org_id = public.current_org_id();
  if not found then
    raise exception 'customer data: unit not found' using errcode = 'P0002';
  end if;
  perform public._cdf_customer(v_unit.customer_id);
  if v_unit.source <> 'staff' then
    raise exception 'customer data: this unit comes from a sale or installation and cannot be removed here' using errcode = '22023';
  end if;
  delete from public.customer_installed_products where id = v_unit.id;
end;
$$;
revoke all on function public.remove_customer_unit(uuid) from public, anon;
grant execute on function public.remove_customer_unit(uuid) to authenticated;

-- 20. section 4: water tests ----------------------------------------------------------------------------------------------
-- Upload the report first (bucket water-test-reports, path <org_id>/<customer_id>/<file>), then call this.
-- The newest test is copied to the customer's TDS / pH / hardness so technician screens see it. An open test request closes.
create function public.add_customer_water_test(
  p_customer_id uuid,
  p_tested_on date,
  p_tds_ppm numeric,
  p_ph numeric,
  p_odour text,
  p_turbidity_ntu numeric,
  p_calcium_ppm numeric,
  p_magnesium_ppm numeric,
  p_total_hardness_ppm numeric,
  p_report_path text
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_c public.customers := public._cdf_customer(p_customer_id);
  v_after public.customers;
  v_path text := nullif(btrim(p_report_path), '');
  v_id uuid;
  v_task_id uuid;
  v_actor text;
begin
  if p_tested_on is null or p_tested_on > public._water_followup_today() or p_tested_on < date '2000-01-01' then
    raise exception 'customer data: test date must be between 2000 and today' using errcode = '22023';
  end if;
  if p_odour is not null and p_odour not in ('none', 'mild', 'strong') then
    raise exception 'customer data: invalid odour value' using errcode = '22023';
  end if;
  if (p_tds_ppm is not null and p_tds_ppm not between 0 and 50000)
     or (p_ph is not null and p_ph not between 0 and 14)
     or (p_turbidity_ntu is not null and p_turbidity_ntu not between 0 and 4000)
     or (p_calcium_ppm is not null and p_calcium_ppm not between 0 and 10000)
     or (p_magnesium_ppm is not null and p_magnesium_ppm not between 0 and 10000)
     or (p_total_hardness_ppm is not null and p_total_hardness_ppm not between 0 and 10000) then
    raise exception 'customer data: a reading is outside the possible range' using errcode = '22023';
  end if;
  if num_nonnulls(p_tds_ppm, p_ph, p_odour, p_turbidity_ntu, p_calcium_ppm, p_magnesium_ppm, p_total_hardness_ppm, v_path) = 0 then
    raise exception 'customer data: enter at least one reading or attach the report' using errcode = '22023';
  end if;
  if v_path is not null and (
       v_path not like v_c.org_id::text || '/' || v_c.id::text || '/%'
       or not exists (select 1 from storage.objects o where o.bucket_id = 'water-test-reports' and o.name = v_path)) then
    raise exception 'customer data: report file not found' using errcode = '22023';
  end if;

  insert into public.customer_water_tests (org_id, customer_id, tested_on, tds_ppm, ph, odour, turbidity_ntu, calcium_ppm, magnesium_ppm, total_hardness_ppm, report_path, entered_by)
  values (v_c.org_id, v_c.id, p_tested_on, p_tds_ppm, p_ph, p_odour, p_turbidity_ntu, p_calcium_ppm, p_magnesium_ppm, p_total_hardness_ppm, v_path, auth.uid())
  returning id into v_id;

  if not exists (select 1 from public.customer_water_tests t where t.customer_id = v_c.id and t.id <> v_id and t.tested_on > p_tested_on)
     and num_nonnulls(p_tds_ppm, p_ph, p_total_hardness_ppm) > 0 then
    update public.customers
    set water_tds_ppm = coalesce(p_tds_ppm, water_tds_ppm),
        water_ph = coalesce(p_ph, water_ph),
        water_hardness_ppm = coalesce(p_total_hardness_ppm, water_hardness_ppm)
    where id = v_c.id
    returning * into v_after;
    perform public._cdf_audit(v_c.org_id, 'customers', v_c.id,
      jsonb_build_object('water_tds_ppm', v_c.water_tds_ppm, 'water_ph', v_c.water_ph, 'water_hardness_ppm', v_c.water_hardness_ppm),
      jsonb_build_object('water_tds_ppm', v_after.water_tds_ppm, 'water_ph', v_after.water_ph, 'water_hardness_ppm', v_after.water_hardness_ppm));
  end if;

  select id into v_task_id from public.tasks
  where org_id = v_c.org_id and ref_type = 'customer_water_test_request' and ref_id = v_c.id and status = 'open'
  for update;
  if v_task_id is not null then
    select full_name into v_actor from public.profiles where id = auth.uid();
    update public.tasks set status = 'done', completed_at = now(), updated_at = now() where id = v_task_id;
    insert into public.task_logs (org_id, task_id, kind, created_by, actor_name, note)
    values (v_c.org_id, v_task_id, 'note', auth.uid(), v_actor, 'Water test result added on the customer profile');
  end if;
  return v_id;
end;
$$;
revoke all on function public.add_customer_water_test(uuid, date, numeric, numeric, text, numeric, numeric, numeric, numeric, text) from public, anon;
grant execute on function public.add_customer_water_test(uuid, date, numeric, numeric, text, numeric, numeric, numeric, numeric, text) to authenticated;

-- "No result yet, want a test?" -> one open task for the master (same assignee rule as water follow-ups). Idempotent.
create function public.request_customer_water_test(p_customer_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_c public.customers := public._cdf_customer(p_customer_id);
  v_assignee uuid;
  v_task_id uuid;
begin
  select id into v_task_id from public.tasks
  where org_id = v_c.org_id and ref_type = 'customer_water_test_request' and ref_id = v_c.id and status = 'open';
  if v_task_id is not null then
    return v_task_id;
  end if;

  select id into v_assignee from public.profiles
  where org_id = v_c.org_id and role = 'master' and is_active
  order by created_at asc
  limit 1;

  insert into public.tasks (org_id, assignee_id, assigned_by, title, description, due_date, source, ref_type, ref_id)
  values (v_c.org_id, coalesce(v_assignee, auth.uid()), auth.uid(),
          format('Water test: %s', v_c.name),
          'Customer wants a water test. Add the result on the customer''s Customer Data tab; this task then closes itself.',
          public._water_followup_today(), 'system', 'customer_water_test_request', v_c.id)
  on conflict (org_id, ref_id) where ref_type = 'customer_water_test_request' and status = 'open' do nothing
  returning id into v_task_id;

  if v_task_id is null then  -- a parallel request won the race
    select id into v_task_id from public.tasks
    where org_id = v_c.org_id and ref_type = 'customer_water_test_request' and ref_id = v_c.id and status = 'open';
  end if;
  return v_task_id;
end;
$$;
revoke all on function public.request_customer_water_test(uuid) from public, anon;
grant execute on function public.request_customer_water_test(uuid) to authenticated;

-- 21. Google review requested (true = now, by the caller; false = clear) ------------------------------------------------
create function public.set_google_review_requested(p_customer_id uuid, p_requested boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_c public.customers := public._cdf_customer(p_customer_id);
  v_after public.customers;
begin
  if p_requested is null then
    raise exception 'customer data: requested must be true or false' using errcode = '22023';
  end if;
  update public.customers
  set google_review_requested_at = case when p_requested then now() end,
      google_review_requested_by = case when p_requested then auth.uid() end
  where id = v_c.id
  returning * into v_after;
  perform public._cdf_audit(v_c.org_id, 'customers', v_c.id,
    jsonb_build_object('google_review_requested_at', v_c.google_review_requested_at, 'google_review_requested_by', v_c.google_review_requested_by),
    jsonb_build_object('google_review_requested_at', v_after.google_review_requested_at, 'google_review_requested_by', v_after.google_review_requested_by));
end;
$$;
revoke all on function public.set_google_review_requested(uuid, boolean) from public, anon;
grant execute on function public.set_google_review_requested(uuid, boolean) to authenticated;

notify pgrst, 'reload schema';
