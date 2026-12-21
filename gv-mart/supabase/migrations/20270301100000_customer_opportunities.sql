-- Customer interest, opportunities and Move to Lead (build-docs/features/customer-opportunities.md, Customer Management
-- Phase 3).
--
-- Suggestions are computed live by a rules engine (_customer_suggestions) from the Customer Data form (Phase 2): ticked
-- problems, products owned / needed and the latest water reading. Staff answer each suggestion (Yes / No, mandatory
-- reason, date when Yes). A Yes is a sales opportunity; Move to Lead creates a lead in the existing Leads module and the
-- lead's won / lost status flows back.
-- Additive only: two settings columns, two new tables, new functions, two triggers on leads, one lead source per org.
-- Re-issued (body md5-pinned by the apply script): move_lead_to_customer, which gains one set_config line so the
-- delete trigger can tell "converted to a customer" (opportunity won) from "deleted" (opportunity open again).

-- 1. thresholds (Settings -> Customer profile) --------------------------------------------------------------------------
alter table public.settings
  add column suggest_scale_remover_hardness_ppm integer not null default 1500
    constraint settings_suggest_hardness_chk check (suggest_scale_remover_hardness_ppm between 1 and 10000),
  add column suggest_ro_tds_ppm integer not null default 500
    constraint settings_suggest_tds_chk check (suggest_ro_tds_ppm between 1 and 50000);

-- 2. customer interest (section 5): one answer per customer + category + optional product -----------------------------------
create table public.customer_interests (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  customer_id uuid not null references public.customers (id) on delete cascade,
  product_category_id uuid not null,
  product_id uuid references public.products (id),
  source text not null constraint customer_interests_source_chk check (source in ('problem', 'not_owned', 'water_test', 'manual')),
  reasons jsonb not null default '[]'::jsonb,
  wants boolean not null,
  reason text not null constraint customer_interests_reason_chk check (char_length(btrim(reason)) between 3 and 500),
  budget numeric(12, 2) constraint customer_interests_budget_chk check (budget is null or budget between 0 and 100000000),
  expected_date date,
  answered_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint customer_interests_category_fkey foreign key (product_category_id, org_id) references public.product_categories (id, org_id),
  -- "If Yes, when?" is mandatory for Yes and meaningless for No
  constraint customer_interests_date_iff_wants check (wants = (expected_date is not null))
);
create unique index customer_interests_key
  on public.customer_interests (customer_id, product_category_id, coalesce(product_id, '00000000-0000-0000-0000-000000000000'::uuid));

-- 3. opportunities ----------------------------------------------------------------------------------------------------------
-- owner_id / created_by carry no FK (a profile or org purge must not cascade audited updates into this table); lead_id's FK
-- has no action: the leads delete trigger below clears it first.
create table public.customer_opportunities (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  customer_id uuid not null references public.customers (id) on delete cascade,
  type text not null constraint customer_opportunities_type_chk check (type in ('sales', 'service', 'amc')),
  product_category_id uuid not null,
  product_id uuid references public.products (id),
  source text not null constraint customer_opportunities_source_chk check (source in ('problem', 'not_owned', 'water_test', 'manual')),
  gv_price numeric(12, 2) constraint customer_opportunities_price_chk check (gv_price is null or gv_price > 0),
  budget numeric(12, 2) constraint customer_opportunities_budget_chk check (budget is null or budget between 0 and 100000000),
  reason text not null constraint customer_opportunities_reason_chk check (char_length(btrim(reason)) between 3 and 500),
  expected_date date,
  status text not null default 'open' constraint customer_opportunities_status_chk check (status in ('open', 'moved_to_lead', 'won', 'lost')),
  owner_id uuid,
  lead_id uuid references public.leads (id),
  closed_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint customer_opportunities_category_fkey foreign key (product_category_id, org_id) references public.product_categories (id, org_id),
  constraint customer_opportunities_closed_chk check ((status in ('won', 'lost')) = (closed_at is not null))
);
-- only one open opportunity per customer + product + type ("moved to lead" is still open)
create unique index customer_opportunities_one_open
  on public.customer_opportunities (customer_id, type, product_category_id, coalesce(product_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where status in ('open', 'moved_to_lead');
create index customer_opportunities_customer_idx on public.customer_opportunities (customer_id, created_at desc);
create index customer_opportunities_lead_idx on public.customer_opportunities (lead_id) where lead_id is not null;
create index customer_opportunities_org_status_idx on public.customer_opportunities (org_id, status);

-- 4. RLS (staff read; writes only through the RPCs below), updated_at, audit ---------------------------------------------
do $$
declare
  t text;
begin
  foreach t in array array['customer_interests', 'customer_opportunities']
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

-- 5. lead source for leads made here (system row; move_opportunity_to_lead also adds it for an org created later) -----------
insert into public.lead_sources (org_id, key, label, is_system)
select o.id, 'customer_data', 'Customer data', true from public.organizations o
on conflict (org_id, key) do nothing;

-- 6. the suggestion engine -------------------------------------------------------------------------------------------------
-- One row per suggested category with its source (problem > water_test > not_owned) and every reason as data
-- ({k: problem|need|tds|hardness|hardness_unknown, ...}); the screen words them. Rules (spec Part C):
--   1 ticked problem/want -> its linked categories     2 categories the customer owns are dropped
--   3 hardness >= limit -> Scale Remover, never Softener; below -> Softener only; unknown -> both (problem rows only)
--   4 TDS >= limit and no RO-family category owned -> Domestic RO     5 "needs it" in Section 3 -> that category
--   6 one row per category      7 nothing is stored, so staff answers are never overwritten
-- Categories are matched by name, as Phase 2 does for variants and seeds. Latest reading = newest staff test or technician
-- reading (a tie goes to the staff test); with no reading at all, the values stored on the customer.
create function public._customer_suggestions(p_customer_id uuid)
returns table (category_id uuid, source_kind text, reasons jsonb)
language plpgsql
stable
set search_path = public
as $$
#variable_conflict use_column
declare
  v_c public.customers;
  v_lim_hard numeric;
  v_lim_tds numeric;
  v_tds numeric;
  v_hard numeric;
begin
  select * into v_c from public.customers where id = p_customer_id;
  if not found then
    return;
  end if;
  select coalesce(s.suggest_scale_remover_hardness_ppm, 1500), coalesce(s.suggest_ro_tds_ppm, 500)
    into v_lim_hard, v_lim_tds
  from public.settings s where s.org_id = v_c.org_id;
  v_lim_hard := coalesce(v_lim_hard, 1500);
  v_lim_tds := coalesce(v_lim_tds, 500);

  select x.tds, x.hard into v_tds, v_hard
  from (
    (select t.tested_on as d, 0 as pri, t.tds_ppm::numeric as tds, t.total_hardness_ppm::numeric as hard
       from public.customer_water_tests t
      where t.customer_id = v_c.id
      order by t.tested_on desc, t.created_at desc
      limit 1)
    union all
    (select (rc.created_at at time zone 'Asia/Kolkata')::date, 1, coalesce(rc.water_tds_ppm, rc.tds_before)::numeric, rc.water_hardness_ppm::numeric
       from public.ro_checklists rc
       join public.service_visits sv on sv.id = rc.visit_id
       join public.service_tickets st on st.id = sv.ticket_id
      where st.customer_id = v_c.id
        and num_nonnulls(rc.water_tds_ppm, rc.tds_before, rc.water_ph, rc.water_hardness_ppm) > 0
      order by rc.created_at desc
      limit 1)
  ) x
  order by x.d desc, x.pri
  limit 1;
  if not found then
    v_tds := v_c.water_tds_ppm;
    v_hard := v_c.water_hardness_ppm;
  end if;

  return query
  with cats as (
    select pc.id, lower(btrim(pc.name)) as n, pc.is_active
    from public.product_categories pc
    where pc.org_id = v_c.org_id
  ),
  owned as (
    select u.product_category_id as id
    from public.customer_installed_products u
    where u.customer_id = v_c.id and u.status = 'active' and u.product_category_id is not null
    union
    select a.product_category_id
    from public.customer_product_answers a
    where a.customer_id = v_c.id and a.has_it
  ),
  raw as (
    select s.product_category_id as cat, 'problem'::text as src, 1 as pri, jsonb_build_object('k', 'problem', 'name', wp.name) as reason
    from public.customer_water_problems cwp
    join public.water_problems wp on wp.id = cwp.problem_id
    join public.water_problem_solutions s on s.problem_id = wp.id
    join cats on cats.id = s.product_category_id
    where cwp.customer_id = v_c.id
      and not coalesce(cats.n = 'softener' and v_hard >= v_lim_hard, false)
      and not coalesce(cats.n = 'scale remover' and v_hard < v_lim_hard, false)
    union all
    select cats.id, 'water_test', 2, jsonb_build_object('k', 'tds', 'ppm', v_tds, 'limit', v_lim_tds)
    from cats
    where cats.n = 'domestic ro'
      and v_tds >= v_lim_tds
      and not exists (select 1 from owned o join cats c2 on c2.id = o.id where c2.n ~ '(^|\s)ro(\s|$)')
    union all
    select a.product_category_id, 'not_owned', 3, jsonb_build_object('k', 'need')
    from public.customer_product_answers a
    where a.customer_id = v_c.id and a.needs_it and not a.has_it
  )
  select r.cat,
         (array_agg(r.src order by r.pri))[1],
         jsonb_agg(r.reason order by r.pri, r.reason::text)
           || case
                when bool_or(r.src = 'problem') and min(c.n) in ('softener', 'scale remover') then
                  jsonb_build_array(case when v_hard is null then jsonb_build_object('k', 'hardness_unknown')
                                         else jsonb_build_object('k', 'hardness', 'ppm', v_hard, 'limit', v_lim_hard) end)
                else '[]'::jsonb
              end
  from raw r
  join cats c on c.id = r.cat
  where c.is_active
    and not exists (select 1 from owned o where o.id = r.cat)
  group by r.cat;
end;
$$;
revoke all on function public._customer_suggestions(uuid) from public, anon, authenticated;

-- 7. read: section 5 + opportunities --------------------------------------------------------------------------------------
create function public.get_customer_interest(p_customer_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_c public.customers := public._cdf_customer(p_customer_id);
begin
  return jsonb_build_object(
    'suggestions', coalesce((
      select jsonb_agg(jsonb_build_object('category_id', s.category_id, 'source', s.source_kind, 'reasons', s.reasons))
      from public._customer_suggestions(v_c.id) s
    ), '[]'::jsonb),
    'interests', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', i.id, 'category_id', i.product_category_id, 'product_id', i.product_id, 'source', i.source, 'reasons', i.reasons,
        'wants', i.wants, 'reason', i.reason, 'budget', i.budget, 'expected_date', i.expected_date, 'answered_at', i.updated_at,
        'answered_by_name', pr.full_name
      ) order by i.created_at)
      from public.customer_interests i
      left join public.profiles pr on pr.id = i.answered_by
      where i.customer_id = v_c.id
    ), '[]'::jsonb),
    'opportunities', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', o.id, 'type', o.type, 'category_id', o.product_category_id, 'product_id', o.product_id, 'source', o.source,
        'gv_price', o.gv_price, 'budget', o.budget, 'reason', o.reason, 'expected_date', o.expected_date, 'status', o.status,
        'owner_name', pr.full_name, 'created_at', o.created_at, 'closed_at', o.closed_at,
        'lead', case when l.id is null then null else jsonb_build_object('id', l.id, 'status', l.status) end
      ) order by o.created_at desc)
      from public.customer_opportunities o
      left join public.profiles pr on pr.id = o.owner_id
      left join public.leads l on l.id = o.lead_id
      where o.customer_id = v_c.id
    ), '[]'::jsonb),
    -- products that can be picked (active), plus any already used here, with the GV price
    'products', coalesce((
      select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'category_id', p.product_category_id, 'price', p.price, 'is_active', p.is_active)
                       order by p.name)
      from public.products p
      where p.org_id = v_c.org_id
        and p.product_category_id is not null
        and (p.is_active
             or exists (select 1 from public.customer_interests i where i.customer_id = v_c.id and i.product_id = p.id)
             or exists (select 1 from public.customer_opportunities o where o.customer_id = v_c.id and o.product_id = p.id))
    ), '[]'::jsonb),
    'can_move_to_lead', coalesce(public.is_sales_staff(), false)
  );
end;
$$;
revoke all on function public.get_customer_interest(uuid) from public, anon;
grant execute on function public.get_customer_interest(uuid) to authenticated;

-- 8. save an answer; Yes keeps one open sales opportunity up to date, Yes -> No closes an open one as lost --------------------
create function public.save_customer_interest(
  p_customer_id uuid,
  p_category_id uuid,
  p_product_id uuid,
  p_wants boolean,
  p_reason text,
  p_budget numeric,
  p_expected_date date
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_c public.customers := public._cdf_customer(p_customer_id);
  v_nil constant uuid := '00000000-0000-0000-0000-000000000000';
  v_reason text := btrim(coalesce(p_reason, ''));
  v_price numeric;
  v_product_active boolean;
  v_src text;
  v_reasons jsonb;
  v_old public.customer_interests;
  v_i public.customer_interests;
  v_o public.customer_opportunities;
begin
  if not public._cdf_category_ok(p_category_id) then
    raise exception 'customer data: unknown product category' using errcode = '22023';
  end if;
  if p_wants is null then
    raise exception 'customer data: answer yes or no' using errcode = '22023';
  end if;
  if char_length(v_reason) < 3 then
    raise exception 'customer data: the customer''s reason is required (at least 3 characters)' using errcode = '22023';
  end if;
  if char_length(v_reason) > 500 then
    raise exception 'customer data: the reason can be at most 500 characters' using errcode = '22023';
  end if;
  if p_wants and p_expected_date is null then
    raise exception 'customer data: choose when the customer wants it' using errcode = '22023';
  end if;
  if not p_wants and p_expected_date is not null then
    raise exception 'customer data: a date only applies when the customer wants it' using errcode = '22023';
  end if;
  if p_budget is not null and p_budget not between 0 and 100000000 then
    raise exception 'customer data: invalid budget' using errcode = '22023';
  end if;
  if p_product_id is not null then
    select p.price, p.is_active into v_price, v_product_active
    from public.products p
    where p.id = p_product_id and p.org_id = v_c.org_id and p.product_category_id = p_category_id;
    if not found then
      raise exception 'customer data: that product is not in this category' using errcode = '22023';
    end if;
  end if;

  -- two saves of the same answer at once run one after the other
  perform pg_advisory_xact_lock(hashtextextended('customer_interest:' || v_c.id::text || ':' || p_category_id::text || ':' || coalesce(p_product_id, v_nil)::text, 0));

  select * into v_old from public.customer_interests i
  where i.customer_id = v_c.id and i.product_category_id = p_category_id and coalesce(i.product_id, v_nil) = coalesce(p_product_id, v_nil);
  if v_old.id is null and p_product_id is not null and not v_product_active then
    raise exception 'customer data: that product is no longer active' using errcode = '22023';
  end if;
  -- a date already saved may stay as it is once it has passed; a new date can't be in the past
  if p_expected_date is not null and p_expected_date is distinct from v_old.expected_date and p_expected_date < public._water_followup_today() then
    raise exception 'customer data: the date cannot be in the past' using errcode = '22023';
  end if;

  if v_old.id is null then
    -- the "why" is kept as it was when first answered
    select s.source_kind, s.reasons into v_src, v_reasons from public._customer_suggestions(v_c.id) s where s.category_id = p_category_id;
    insert into public.customer_interests (org_id, customer_id, product_category_id, product_id, source, reasons, wants, reason, budget, expected_date, answered_by)
    values (v_c.org_id, v_c.id, p_category_id, p_product_id, coalesce(v_src, 'manual'), coalesce(v_reasons, '[]'::jsonb), p_wants, v_reason, p_budget, p_expected_date, auth.uid())
    returning * into v_i;
  else
    update public.customer_interests
    set wants = p_wants, reason = v_reason, budget = p_budget, expected_date = p_expected_date, answered_by = auth.uid()
    where id = v_old.id
    returning * into v_i;
  end if;

  select * into v_o from public.customer_opportunities o
  where o.customer_id = v_c.id and o.type = 'sales' and o.product_category_id = p_category_id
    and coalesce(o.product_id, v_nil) = coalesce(p_product_id, v_nil) and o.status in ('open', 'moved_to_lead')
  for update;

  if p_wants then
    if v_o.id is null then
      insert into public.customer_opportunities (org_id, customer_id, type, product_category_id, product_id, source, gv_price, budget, reason, expected_date, owner_id, created_by)
      values (v_c.org_id, v_c.id, 'sales', p_category_id, p_product_id, v_i.source, case when v_price > 0 then v_price end, p_budget, v_reason, p_expected_date, auth.uid(), auth.uid())
      returning * into v_o;
    else
      update public.customer_opportunities
      set gv_price = case when v_price > 0 then v_price end, budget = p_budget, reason = v_reason, expected_date = p_expected_date
      where id = v_o.id
      returning * into v_o;
    end if;
  elsif v_o.status = 'open' then
    update public.customer_opportunities set status = 'lost', reason = v_reason, closed_at = now() where id = v_o.id
    returning * into v_o;
  end if;
  -- a "moved to lead" opportunity is left to its lead (closed in Leads)

  return jsonb_build_object('interest_id', v_i.id, 'opportunity_id', v_o.id, 'opportunity_status', v_o.status);
end;
$$;
revoke all on function public.save_customer_interest(uuid, uuid, uuid, boolean, text, numeric, date) from public, anon;
grant execute on function public.save_customer_interest(uuid, uuid, uuid, boolean, text, numeric, date) to authenticated;

-- 9. Move to Lead: master / sales_admin (the existing lead-insert rule). Pressing it twice returns the same lead; an open
-- lead for the same customer + product (no product: same category) is linked instead of creating another. The lead is a
-- normal insert, so the Leads module's own triggers (auto-assign, first follow-up, test flag, automation) all run.
create function public.move_opportunity_to_lead(p_opportunity_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_nil constant uuid := '00000000-0000-0000-0000-000000000000';
  v_o public.customer_opportunities;
  v_c public.customers;
  v_prod public.products;
  v_cat text;
  v_reasons jsonb;
  v_why text;
  v_lead uuid;
  v_existing boolean := false;
begin
  if auth.uid() is null or not coalesce(public.is_sales_staff(), false) then
    raise exception 'customer data: only the master or a sales admin can move an opportunity to a lead' using errcode = '42501';
  end if;

  select * into v_o from public.customer_opportunities where id = p_opportunity_id and org_id = public.current_org_id() for update;
  if not found then
    raise exception 'customer data: opportunity not found' using errcode = 'P0002';
  end if;
  if v_o.type <> 'sales' then
    raise exception 'customer data: only a sales opportunity can be moved to a lead' using errcode = '22023';
  end if;
  if v_o.status = 'moved_to_lead' and v_o.lead_id is not null then
    return jsonb_build_object('lead_id', v_o.lead_id, 'existing', true);
  end if;
  if v_o.status <> 'open' then
    raise exception 'customer data: this opportunity is already closed' using errcode = '22023';
  end if;

  select * into v_c from public.customers where id = v_o.customer_id;
  select name into v_cat from public.product_categories where id = v_o.product_category_id;
  if v_o.product_id is not null then
    select * into v_prod from public.products where id = v_o.product_id;
  end if;

  select l.id into v_lead
  from public.leads l
  where l.org_id = v_o.org_id
    and l.customer_id = v_o.customer_id
    and l.status not in ('won', 'lost')
    and (
      (v_o.product_id is not null and (l.product_id = v_o.product_id
        or exists (select 1 from public.lead_items li where li.lead_id = l.id and li.product_id = v_o.product_id)))
      or (v_o.product_id is null and (
        exists (select 1 from public.products p where p.id = l.product_id and p.product_category_id = v_o.product_category_id)
        or exists (select 1 from public.lead_items li join public.products p on p.id = li.product_id
                   where li.lead_id = l.id and p.product_category_id = v_o.product_category_id)))
      or exists (select 1 from public.customer_opportunities o2
                 where o2.lead_id = l.id and o2.product_category_id = v_o.product_category_id
                   and coalesce(o2.product_id, v_nil) = coalesce(v_o.product_id, v_nil))
    )
  order by l.created_at desc
  limit 1;

  if v_lead is not null then
    v_existing := true;
  else
    insert into public.lead_sources (org_id, key, label, is_system)
    values (v_o.org_id, 'customer_data', 'Customer data', true)
    on conflict (org_id, key) do nothing;

    select i.reasons into v_reasons from public.customer_interests i
    where i.customer_id = v_o.customer_id and i.product_category_id = v_o.product_category_id
      and coalesce(i.product_id, v_nil) = coalesce(v_o.product_id, v_nil);
    select string_agg(case e->>'k'
                        when 'problem' then 'problem: ' || (e->>'name')
                        when 'need' then 'customer said they need it'
                        when 'tds' then 'TDS ' || (e->>'ppm') || ' ppm'
                        when 'hardness' then 'hardness ' || (e->>'ppm') || ' ppm'
                        when 'hardness_unknown' then 'hardness not tested'
                      end, '; ')
      into v_why
    from jsonb_array_elements(coalesce(v_reasons, '[]'::jsonb)) e;

    insert into public.leads (org_id, customer_id, name, mobile, address_id, source, kind_key, product_id, product_category,
                              budget, when_needed, customer_requirement, notes)
    values (
      v_o.org_id, v_c.id, v_c.name, v_c.mobile,
      (select a.id from public.addresses a where a.customer_id = v_c.id and a.is_primary limit 1),
      'customer_data', 'product', v_o.product_id, v_prod.category,
      v_o.budget, to_char(v_o.expected_date, 'DD Mon YYYY'),
      v_cat || coalesce(' - ' || v_prod.name, ''),
      concat_ws(E'\n', 'Customer''s reason: ' || v_o.reason, 'Suggested because: ' || v_why, 'From Customer Data (sales opportunity)')
    )
    returning id into v_lead;
  end if;

  update public.customer_opportunities set status = 'moved_to_lead', lead_id = v_lead where id = v_o.id;
  return jsonb_build_object('lead_id', v_lead, 'existing', v_existing);
end;
$$;
revoke all on function public.move_opportunity_to_lead(uuid) from public, anon;
grant execute on function public.move_opportunity_to_lead(uuid) to authenticated;

-- 10. lead status flows back: won / lost close the opportunity; a reopened lead re-opens it (unless a newer one is open) ----
create function public._trg_lead_opportunity_sync()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status in ('won', 'lost') then
    update public.customer_opportunities
    set status = new.status::text, closed_at = now()
    where lead_id = new.id and status = 'moved_to_lead';
  elsif old.status in ('won', 'lost') then
    update public.customer_opportunities o
    set status = 'moved_to_lead', closed_at = null
    where o.lead_id = new.id and o.status = old.status::text
      and not exists (
        select 1 from public.customer_opportunities x
        where x.customer_id = o.customer_id and x.type = o.type and x.product_category_id = o.product_category_id
          and coalesce(x.product_id, '00000000-0000-0000-0000-000000000000'::uuid) = coalesce(o.product_id, '00000000-0000-0000-0000-000000000000'::uuid)
          and x.status in ('open', 'moved_to_lead'));
  end if;
  return null;
end;
$$;
revoke all on function public._trg_lead_opportunity_sync() from public, anon, authenticated;
create trigger zz_lead_opportunity_sync
after update of status on public.leads
for each row when (old.status is distinct from new.status)
execute function public._trg_lead_opportunity_sync();

-- a lead converted by move_lead_to_customer -> won; any other delete -> the opportunity is open again. The link is cleared
-- here (lead_id's FK has no action). Skipped when the organisation itself is being deleted.
create function public._trg_lead_opportunity_on_delete()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_converted boolean := coalesce(current_setting('app.lead_moved_to_customer', true), '') = old.id::text;
begin
  if not exists (select 1 from public.organizations where id = old.org_id) then
    return old;
  end if;
  update public.customer_opportunities
  set status = case when status <> 'moved_to_lead' then status when v_converted then 'won' else 'open' end,
      closed_at = case when status = 'moved_to_lead' and v_converted then now() else closed_at end,
      lead_id = null
  where lead_id = old.id;
  return old;
end;
$$;
revoke all on function public._trg_lead_opportunity_on_delete() from public, anon, authenticated;
create trigger zz_lead_opportunity_on_delete
before delete on public.leads
for each row execute function public._trg_lead_opportunity_on_delete();

-- 11. move_lead_to_customer: body identical to live except the set_config line before the delete --------------------------
create or replace function public.move_lead_to_customer(p_lead_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_org_id uuid := public.current_org_id();
  v_lead public.leads;
  v_customer_id uuid;
  v_normalized_mobile text;
begin
  if not public.is_sales_staff() then
    raise exception 'move_lead_to_customer: caller is not sales staff';
  end if;

  select * into v_lead from public.leads where id = p_lead_id and org_id = v_org_id;
  if not found then
    raise exception 'move_lead_to_customer: lead % not found', p_lead_id;
  end if;

  v_customer_id := v_lead.customer_id;

  if v_customer_id is null then
    if v_lead.mobile is null or trim(v_lead.mobile) = '' then
      raise exception 'move_lead_to_customer: this lead has no mobile number, so a customer cannot be created from it';
    end if;

    v_normalized_mobile := public.normalize_mobile(v_lead.mobile);

    perform pg_advisory_xact_lock(hashtext(v_org_id::text || v_normalized_mobile));

    select id into v_customer_id from public.customers where org_id = v_org_id and mobile = v_normalized_mobile limit 1;
    if v_customer_id is null then
      insert into public.customers (org_id, name, mobile, source, needs_setup)
      values (v_org_id, v_lead.name, v_normalized_mobile, v_lead.source, true)
      returning id into v_customer_id;
    end if;
  end if;

  update public.quotations set customer_id = v_customer_id
    where lead_id = v_lead.id and customer_id is null;

  perform public._carry_over_lead_referral(v_org_id, v_lead.id, v_customer_id, v_lead.mobile, v_lead.referred_by_user_id);

  insert into public.audit_log (org_id, actor_id, action, table_name, row_id, before, after)
  values (v_org_id, auth.uid(), 'DELETE', 'leads', v_lead.id, to_jsonb(v_lead),
          jsonb_build_object('moved_to_customer_id', v_customer_id));

  -- the leads delete trigger marks a linked customer opportunity won (converted), not re-opened
  perform set_config('app.lead_moved_to_customer', v_lead.id::text, true);

  delete from public.leads where id = v_lead.id;

  return v_customer_id;
end;
$function$;

notify pgrst, 'reload schema';
