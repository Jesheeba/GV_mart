-- used stock, phase C1 (2026-12-08, owner). build-docs/features/used-stock.md. Needs 20270131100000 (trade_ins) first.
-- 1. settings.refurb_warranty_months (default 3); used_units (one row per physical old unit), used_unit_events (status
--    history), used_unit_parts (spares used in a refurbish / harvested when stripped). Each new table has at most one FK
--    to any other table (no ambiguous PostgREST embeds — 2026-12-02 PGRST201 lesson).
-- 2. A trade-in marked Collected becomes a Received unit (cost = exchange value), once; existing collected ones backfilled.
-- 3. RPCs: add_used_unit, start_used_refurbish, add_used_unit_parts, mark_used_unit_ready (office staff);
--    sell_used_unit, scrap_used_unit, strip_used_unit (master / sales admin). No p_org_id params: org = current_org_id().
--    sell_used_unit makes a normal 'product' bill with no invoice_items (bill line = the unit), GST via _gst_amount;
--    card/cheque checks, cheque clearance and outstanding rules come from the existing invoices triggers; part-paid ->
--    payment follow-up tasks (same rule as create_sale).
-- 4. sale_cancellations -> approved: a cancelled used-unit bill puts the unit back to Ready; a cancelled bill that took a
--    collected trade-in returns the unit (still held) or gives the master a payout task (already sold/scrapped/stripped).
--    The cancellation functions and their refund rule are not changed.
begin;

alter table public.settings add column if not exists refurb_warranty_months integer not null default 3;
alter table public.settings drop constraint if exists settings_refurb_warranty_months_chk;
alter table public.settings add constraint settings_refurb_warranty_months_chk check (refurb_warranty_months between 0 and 60);

-- ── tables ────────────────────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.used_units (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  source text not null check (source in ('exchange', 'manual')),
  trade_in_id uuid references public.trade_ins (id) on delete set null,
  product_id uuid references public.products (id) on delete set null,
  description text not null check (length(description) between 1 and 200),
  serial text check (serial is null or length(serial) <= 60),
  condition text not null check (condition in ('working', 'not_working', 'parts_only')),
  status text not null default 'received'
    check (status in ('received', 'refurbishing', 'ready', 'sold', 'scrapped', 'parts_harvested', 'returned_to_customer')),
  cost_basis numeric(12, 2) not null default 0 check (cost_basis >= 0),
  refurb_cost numeric(12, 2) not null default 0 check (refurb_cost >= 0),
  resale_price numeric(12, 2) check (resale_price is null or resale_price > 0),
  warranty_months integer check (warranty_months is null or warranty_months between 0 and 60),
  warranty_until date,
  sold_invoice_id uuid references public.invoices (id) on delete set null,
  sold_at timestamptz,
  notes text check (notes is null or length(notes) <= 500),
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint used_units_manual_no_trade_in check (source <> 'manual' or trade_in_id is null),
  constraint used_units_sold check ((status = 'sold') = (sold_at is not null)),
  constraint used_units_priced check (status not in ('ready', 'sold') or resale_price is not null)
);
create unique index if not exists used_units_trade_in_uidx on public.used_units (trade_in_id) where trade_in_id is not null;
create index if not exists used_units_org_status_idx on public.used_units (org_id, status);
create index if not exists used_units_sold_invoice_idx on public.used_units (sold_invoice_id) where sold_invoice_id is not null;
drop trigger if exists set_updated_at on public.used_units;
create trigger set_updated_at before update on public.used_units for each row execute function public.set_updated_at();

create table if not exists public.used_unit_events (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  unit_id uuid not null references public.used_units (id) on delete cascade,
  from_status text,
  to_status text not null,
  note text check (note is null or length(note) <= 500),
  actor_id uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists used_unit_events_unit_idx on public.used_unit_events (unit_id, created_at);

create table if not exists public.used_unit_parts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  unit_id uuid not null references public.used_units (id) on delete cascade,
  spare_id uuid not null references public.spares (id),
  direction text not null check (direction in ('used', 'harvested')),
  qty integer not null check (qty > 0),
  unit_cost numeric(12, 2) not null default 0 check (unit_cost >= 0),
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists used_unit_parts_unit_idx on public.used_unit_parts (unit_id);

alter table public.used_units enable row level security;
alter table public.used_unit_events enable row level security;
alter table public.used_unit_parts enable row level security;
revoke all on public.used_units, public.used_unit_events, public.used_unit_parts from public, anon, authenticated;
grant select on public.used_units, public.used_unit_events, public.used_unit_parts to authenticated;
drop policy if exists used_units_select_staff on public.used_units;
create policy used_units_select_staff on public.used_units
  for select to authenticated using (org_id = public.current_org_id() and public.is_staff());
drop policy if exists used_unit_events_select_staff on public.used_unit_events;
create policy used_unit_events_select_staff on public.used_unit_events
  for select to authenticated using (org_id = public.current_org_id() and public.is_staff());
drop policy if exists used_unit_parts_select_staff on public.used_unit_parts;
create policy used_unit_parts_select_staff on public.used_unit_parts
  for select to authenticated using (org_id = public.current_org_id() and public.is_staff());

-- ── helpers (not callable by clients) ─────────────────────────────────────────────────────────────────────────────────
create or replace function public._used_unit_event(p_unit public.used_units, p_to text, p_note text)
returns void language sql security definer set search_path = public as $$
  insert into public.used_unit_events (org_id, unit_id, from_status, to_status, note, actor_id)
  values (p_unit.org_id, p_unit.id, p_unit.status, p_to, nullif(left(btrim(p_note), 500), ''), auth.uid());
$$;
revoke all on function public._used_unit_event(public.used_units, text, text) from public, anon, authenticated;

-- the unit, locked; refuses another org's unit and the listed statuses
create or replace function public._used_unit_lock(p_unit_id uuid, p_fn text, p_allowed text[])
returns public.used_units language plpgsql security definer set search_path = public as $$
declare
  u public.used_units;
begin
  select * into u from public.used_units where id = p_unit_id for update;
  if u.id is null or u.org_id is distinct from public.current_org_id() then
    raise exception '%: used unit not found', p_fn;
  end if;
  if not (u.status = any (p_allowed)) then
    raise exception '%: this unit is %, not %', p_fn, replace(u.status, '_', ' '),
      array_to_string(array(select replace(s, '_', ' ') from unnest(p_allowed) s), ' / ');
  end if;
  return u;
end;
$$;
revoke all on function public._used_unit_lock(uuid, text, text[]) from public, anon, authenticated;

-- master who gets money tasks: accounts owner, else oldest active master (same rule as payment follow-ups)
create or replace function public._used_unit_master(p_org_id uuid)
returns uuid language sql stable security definer set search_path = public as $$
  select coalesce(s.default_accounts_owner_id,
           (select p.id from public.profiles p
             where p.org_id = p_org_id and p.role = 'master' and p.is_active order by p.created_at asc limit 1))
    from public.settings s where s.org_id = p_org_id;
$$;
revoke all on function public._used_unit_master(uuid) from public, anon, authenticated;

-- [{spare_id, qty}] -> validated rows (1..50 lines, qty 1..999, spare in this org)
create or replace function public._used_unit_parts_input(p_org_id uuid, p_parts jsonb, p_fn text)
returns table (spare_id uuid, qty integer, name text, cost numeric)
language plpgsql security definer set search_path = public as $$
declare
  x record;
begin
  if p_org_id is distinct from public.current_org_id() then
    raise exception '%: org mismatch', p_fn;
  end if;
  if p_parts is null or jsonb_typeof(p_parts) <> 'array' or jsonb_array_length(p_parts) > 50 then
    raise exception '%: parts must be a list of up to 50 spares', p_fn;
  end if;
  for x in select * from jsonb_to_recordset(p_parts) as j(spare_id uuid, qty integer) loop
    if x.qty is null or x.qty < 1 or x.qty > 999 then
      raise exception '%: each spare needs a quantity from 1 to 999', p_fn;
    end if;
    spare_id := x.spare_id;
    qty := x.qty;
    select s.name, coalesce(s.cost_price, 0) into name, cost from public.spares s where s.id = x.spare_id and s.org_id = p_org_id;
    if name is null then
      raise exception '%: spare not found', p_fn;
    end if;
    return next;
  end loop;
end;
$$;
revoke all on function public._used_unit_parts_input(uuid, jsonb, text) from public, anon, authenticated;

-- ── in: collected trade-in -> Received unit ───────────────────────────────────────────────────────────────────────────
create or replace function public._trg_trade_in_to_used_unit()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  u public.used_units;
begin
  if new.status = 'collected' and (tg_op = 'INSERT' or old.status is distinct from 'collected') then
    insert into public.used_units (org_id, source, trade_in_id, description, serial, condition, cost_basis, created_by)
    values (new.org_id, 'exchange', new.id, new.description, new.serial, new.condition, new.value, new.collected_by)
    on conflict (trade_in_id) where trade_in_id is not null do nothing
    returning * into u;
    if u.id is not null then
      insert into public.used_unit_events (org_id, unit_id, from_status, to_status, note, actor_id)
      values (u.org_id, u.id, null, 'received', 'Collected from the customer (exchange on bill ' || upper(left(new.invoice_id::text, 8)) || ')', new.collected_by);
    end if;
  end if;
  return null;
end;
$$;
revoke all on function public._trg_trade_in_to_used_unit() from public, anon, authenticated;
drop trigger if exists zz_trade_in_to_used_unit on public.trade_ins;
create trigger zz_trade_in_to_used_unit
  after insert or update of status on public.trade_ins
  for each row execute function public._trg_trade_in_to_used_unit();

-- trade-ins already collected before this migration
with ins as (
  insert into public.used_units (org_id, source, trade_in_id, description, serial, condition, cost_basis, created_by, created_at)
  select t.org_id, 'exchange', t.id, t.description, t.serial, t.condition, t.value, t.collected_by, t.collected_at
    from public.trade_ins t
   where t.status = 'collected' and not exists (select 1 from public.used_units u where u.trade_in_id = t.id)
  returning id, org_id, trade_in_id, created_by, created_at
)
insert into public.used_unit_events (org_id, unit_id, from_status, to_status, note, actor_id, created_at)
select ins.org_id, ins.id, null, 'received', 'Collected from the customer (exchange, recorded before used stock existed)', ins.created_by, ins.created_at
  from ins;

-- ── RPCs ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
-- walk-in buyback / unit that came in some other way
create or replace function public.add_used_unit(
  p_description text, p_condition text, p_cost numeric, p_serial text default null, p_product_id uuid default null, p_notes text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_org uuid := public.current_org_id();
  u public.used_units;
begin
  if not coalesce(public.is_staff(), false) or v_org is null then
    raise exception 'add_used_unit: only office staff can add used stock';
  end if;
  if nullif(btrim(p_description), '') is null or length(btrim(p_description)) > 200 then
    raise exception 'add_used_unit: describe the unit (up to 200 characters)';
  end if;
  if p_condition is null or p_condition not in ('working', 'not_working', 'parts_only') then
    raise exception 'add_used_unit: choose the condition';
  end if;
  if p_cost is null or p_cost < 0 then
    raise exception 'add_used_unit: price paid must be 0 or more';
  end if;
  if length(btrim(p_serial)) > 60 or length(btrim(p_notes)) > 500 then
    raise exception 'add_used_unit: serial (max 60) or notes (max 500) is too long';
  end if;
  if p_product_id is not null and not exists (select 1 from public.products where id = p_product_id and org_id = v_org) then
    raise exception 'add_used_unit: product not found';
  end if;
  insert into public.used_units (org_id, source, product_id, description, serial, condition, cost_basis, notes, created_by)
  values (v_org, 'manual', p_product_id, btrim(p_description), nullif(btrim(p_serial), ''), p_condition, round(p_cost, 2),
          nullif(btrim(p_notes), ''), auth.uid())
  returning * into u;
  insert into public.used_unit_events (org_id, unit_id, from_status, to_status, note, actor_id)
  values (v_org, u.id, null, 'received', 'Added by hand (price paid ' || to_char(u.cost_basis, 'FM999999999990.00') || ')', auth.uid());
  return u.id;
end;
$$;

create or replace function public.start_used_refurbish(p_unit_id uuid, p_note text default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  u public.used_units;
begin
  if not coalesce(public.is_staff(), false) then
    raise exception 'start_used_refurbish: only office staff can do this';
  end if;
  u := public._used_unit_lock(p_unit_id, 'start_used_refurbish', array['received']);
  perform public._used_unit_event(u, 'refurbishing', coalesce(nullif(btrim(p_note), ''), 'Refurbishing started'));
  update public.used_units set status = 'refurbishing' where id = u.id;
end;
$$;

-- spares fitted during the refurbish: out of warehouse stock at their cost price (refused when short)
create or replace function public.add_used_unit_parts(p_unit_id uuid, p_parts jsonb, p_note text default null)
returns numeric language plpgsql security definer set search_path = public as $$
declare
  u public.used_units;
  p record;
  v_left integer;
  v_added numeric(12, 2) := 0;
  v_list text;
begin
  if not coalesce(public.is_staff(), false) then
    raise exception 'add_used_unit_parts: only office staff can do this';
  end if;
  u := public._used_unit_lock(p_unit_id, 'add_used_unit_parts', array['refurbishing']);
  if p_parts is null or jsonb_typeof(p_parts) <> 'array' or jsonb_array_length(p_parts) = 0 then
    raise exception 'add_used_unit_parts: pick at least one spare';
  end if;
  for p in select * from public._used_unit_parts_input(u.org_id, p_parts, 'add_used_unit_parts') loop
    v_left := null;
    update public.inventory set stock_qty = stock_qty - p.qty
     where org_id = u.org_id and item_type = 'spare' and item_id = p.spare_id and location = 'warehouse' and stock_qty >= p.qty
    returning stock_qty into v_left;
    if v_left is null then
      raise exception 'add_used_unit_parts: not enough % in the warehouse (need %, have %)', p.name, p.qty,
        coalesce((select stock_qty from public.inventory where org_id = u.org_id and item_type = 'spare' and item_id = p.spare_id and location = 'warehouse'), 0);
    end if;
    insert into public.inventory_movements (org_id, item_type, item_id, change_qty, reason, ref_id)
    values (u.org_id, 'spare', p.spare_id, -p.qty, 'used_unit_refurb', u.id);
    insert into public.used_unit_parts (org_id, unit_id, spare_id, direction, qty, unit_cost, created_by)
    values (u.org_id, u.id, p.spare_id, 'used', p.qty, p.cost, auth.uid());
    v_added := v_added + round(p.qty * p.cost, 2);
    v_list := concat_ws(', ', v_list, p.qty || ' × ' || p.name);
  end loop;
  update public.used_units set refurb_cost = refurb_cost + v_added where id = u.id;
  insert into public.used_unit_events (org_id, unit_id, from_status, to_status, note, actor_id)
  values (u.org_id, u.id, u.status, u.status,
          left('Spares fitted: ' || v_list || ' (cost ' || to_char(v_added, 'FM999999999990.00') || ')'
               || coalesce(' — ' || nullif(btrim(p_note), ''), ''), 500), auth.uid());
  return v_added;
end;
$$;

-- ready for sale (or re-price a ready unit); warranty defaults to Settings
create or replace function public.mark_used_unit_ready(p_unit_id uuid, p_price numeric, p_warranty_months integer default null, p_note text default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  u public.used_units;
  v_months integer;
begin
  if not coalesce(public.is_staff(), false) then
    raise exception 'mark_used_unit_ready: only office staff can do this';
  end if;
  u := public._used_unit_lock(p_unit_id, 'mark_used_unit_ready', array['received', 'refurbishing', 'ready']);
  if p_price is null or p_price <= 0 then
    raise exception 'mark_used_unit_ready: resale price must be more than 0';
  end if;
  select coalesce(p_warranty_months, s.refurb_warranty_months, 3) into v_months from public.settings s where s.org_id = u.org_id;
  v_months := coalesce(v_months, p_warranty_months, 3);
  if v_months < 0 or v_months > 60 then
    raise exception 'mark_used_unit_ready: warranty must be 0 to 60 months';
  end if;
  perform public._used_unit_event(u, 'ready', left(
    format('Ready for sale at %s, warranty %s months', to_char(round(p_price, 2), 'FM999999999990.00'), v_months)
    || coalesce(' — ' || nullif(btrim(p_note), ''), ''), 500));
  update public.used_units set status = 'ready', resale_price = round(p_price, 2), warranty_months = v_months where id = u.id;
end;
$$;

-- p_sale: {price, gst_inclusive, no_gst, payment_method, txn_id, payment_description, amount_paid, payment_followup_date}
create or replace function public.sell_used_unit(p_unit_id uuid, p_customer_id uuid, p_sale jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  u public.used_units;
  s public.settings;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_price numeric(12, 2);
  v_incl boolean;
  v_gst numeric(12, 2);
  v_total numeric(12, 2);
  v_paid numeric(12, 2);
  v_method public.payment_method;
  v_followup date;
  v_inv public.invoices;
  v_customer text;
  v_master uuid;
  v_title text;
begin
  if not coalesce(public.is_sales_staff(), false) then
    raise exception 'sell_used_unit: only master or sales admin can sell';
  end if;
  u := public._used_unit_lock(p_unit_id, 'sell_used_unit', array['ready']);
  select name into v_customer from public.customers where id = p_customer_id and org_id = u.org_id;
  if v_customer is null then
    raise exception 'sell_used_unit: customer not found';
  end if;
  select * into s from public.settings where org_id = u.org_id;
  v_price := round(coalesce(nullif(p_sale ->> 'price', '')::numeric, u.resale_price), 2);
  if v_price is null or v_price <= 0 then
    raise exception 'sell_used_unit: price must be more than 0';
  end if;
  v_incl := coalesce(nullif(p_sale ->> 'gst_inclusive', '')::boolean, s.prices_include_gst, false);
  v_gst := public._gst_amount(v_price, case when coalesce((p_sale ->> 'no_gst')::boolean, false) then 0 else s.gst_rate end, v_incl);
  v_total := v_price + case when v_incl then 0 else v_gst end;

  v_method := nullif(p_sale ->> 'payment_method', '')::public.payment_method;
  if v_method is null then
    raise exception 'sell_used_unit: payment method is required';
  end if;
  if v_method = 'transfer' and (nullif(btrim(p_sale ->> 'txn_id'), '') is null or nullif(btrim(p_sale ->> 'payment_description'), '') is null) then
    raise exception 'sell_used_unit: bank transfer requires a transaction ID and description';
  end if;
  v_paid := round(coalesce(nullif(p_sale ->> 'amount_paid', '')::numeric, v_total), 2);
  if v_paid < 0 or v_paid > v_total then
    raise exception 'sell_used_unit: amount paid must be 0 to % (the bill total)', v_total;
  end if;
  v_followup := nullif(p_sale ->> 'payment_followup_date', '')::date;
  if v_total - v_paid > 1 then
    if v_followup is null then
      raise exception 'sell_used_unit: a payment follow-up date is required when the bill is not fully paid';
    end if;
    if v_followup < v_today then
      raise exception 'sell_used_unit: payment follow-up date % is in the past', v_followup;
    end if;
  end if;

  insert into public.invoices (org_id, customer_id, type, subtotal, discount, gst, total, gst_inclusive,
    payment_method, txn_id, payment_description, payment_status, amount_paid, sold_by)
  values (u.org_id, p_customer_id, 'product', v_price, 0, v_gst, v_total, v_incl,
    v_method, nullif(btrim(p_sale ->> 'txn_id'), ''), nullif(btrim(p_sale ->> 'payment_description'), ''),
    public._derive_payment_status(v_paid, v_total), v_paid, auth.uid())
  returning * into v_inv;

  if v_total - v_paid > 1 then
    v_title := format('Collect %s from %s — bill %s', to_char(v_total - v_paid, 'FM999999999990.00'), v_customer, upper(left(v_inv.id::text, 8)));
    insert into public.tasks (org_id, assignee_id, assigned_by, title, due_date, source, ref_type, ref_id)
    values (u.org_id, auth.uid(), auth.uid(), v_title, v_followup, 'system', 'invoice_payment_followup', v_inv.id);
    if (select role::text from public.profiles where id = auth.uid()) is distinct from 'master' then
      v_master := public._used_unit_master(u.org_id);
      if v_master is not null and v_master is distinct from auth.uid() then
        insert into public.tasks (org_id, assignee_id, assigned_by, title, due_date, source, ref_type, ref_id)
        values (u.org_id, v_master, auth.uid(), v_title, v_followup, 'system', 'invoice_payment_followup', v_inv.id);
      end if;
    end if;
  end if;

  perform public._used_unit_event(u, 'sold', format('Sold to %s for %s (bill %s)', v_customer, to_char(v_total, 'FM999999999990.00'), upper(left(v_inv.id::text, 8))));
  update public.used_units
     set status = 'sold', resale_price = v_price, sold_invoice_id = v_inv.id, sold_at = now(),
         warranty_until = case when coalesce(warranty_months, 0) > 0 then (v_today + make_interval(months => warranty_months))::date end
   where id = u.id;
  return jsonb_build_object('invoice_id', v_inv.id, 'total', v_total);
end;
$$;

create or replace function public.scrap_used_unit(p_unit_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare
  u public.used_units;
begin
  if not coalesce(public.is_sales_staff(), false) then
    raise exception 'scrap_used_unit: only master or sales admin can scrap a unit';
  end if;
  u := public._used_unit_lock(p_unit_id, 'scrap_used_unit', array['received', 'refurbishing', 'ready']);
  if nullif(btrim(p_reason), '') is null then
    raise exception 'scrap_used_unit: give the reason';
  end if;
  perform public._used_unit_event(u, 'scrapped', 'Scrapped: ' || btrim(p_reason));
  update public.used_units set status = 'scrapped' where id = u.id;
end;
$$;

-- strip for parts: the spares taken out go back to warehouse stock (no cost added)
create or replace function public.strip_used_unit(p_unit_id uuid, p_reason text, p_parts jsonb default '[]'::jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare
  u public.used_units;
  p record;
  v_list text;
begin
  if not coalesce(public.is_sales_staff(), false) then
    raise exception 'strip_used_unit: only master or sales admin can strip a unit';
  end if;
  u := public._used_unit_lock(p_unit_id, 'strip_used_unit', array['received', 'refurbishing', 'ready']);
  if nullif(btrim(p_reason), '') is null then
    raise exception 'strip_used_unit: give the reason';
  end if;
  for p in select * from public._used_unit_parts_input(u.org_id, coalesce(p_parts, '[]'::jsonb), 'strip_used_unit') loop
    insert into public.inventory (org_id, item_type, item_id, stock_qty, location)
    values (u.org_id, 'spare', p.spare_id, p.qty, 'warehouse')
    on conflict (org_id, item_type, item_id, location) do update set stock_qty = public.inventory.stock_qty + excluded.stock_qty;
    insert into public.inventory_movements (org_id, item_type, item_id, change_qty, reason, ref_id)
    values (u.org_id, 'spare', p.spare_id, p.qty, 'used_unit_harvest', u.id);
    insert into public.used_unit_parts (org_id, unit_id, spare_id, direction, qty, unit_cost, created_by)
    values (u.org_id, u.id, p.spare_id, 'harvested', p.qty, 0, auth.uid());
    v_list := concat_ws(', ', v_list, p.qty || ' × ' || p.name);
  end loop;
  perform public._used_unit_event(u, 'parts_harvested',
    left('Stripped for parts: ' || btrim(p_reason) || coalesce(' — back to stock: ' || v_list, ''), 500));
  update public.used_units set status = 'parts_harvested' where id = u.id;
end;
$$;

do $g$
declare f text;
begin
  foreach f in array array[
    'public.add_used_unit(text,text,numeric,text,uuid,text)', 'public.start_used_refurbish(uuid,text)',
    'public.add_used_unit_parts(uuid,jsonb,text)', 'public.mark_used_unit_ready(uuid,numeric,integer,text)',
    'public.sell_used_unit(uuid,uuid,jsonb)', 'public.scrap_used_unit(uuid,text)', 'public.strip_used_unit(uuid,text,jsonb)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $g$;

-- ── sale cancellation approved ────────────────────────────────────────────────────────────────────────────────────────
create or replace function public._trg_sale_cancel_used_units()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  u public.used_units;
  t public.trade_ins;
  v_master uuid;
  v_customer text;
  v_title text;
begin
  if new.status <> 'approved' or old.status is not distinct from 'approved' then
    return null;
  end if;
  -- (a) a refurbished unit's bill was cancelled -> back on the shelf
  for u in select * from public.used_units where sold_invoice_id = any (new.invoice_ids) and status = 'sold' for update loop
    perform public._used_unit_event(u, 'ready', 'Sale cancelled (bill ' || upper(left(u.sold_invoice_id::text, 8)) || ') — back in stock');
    update public.used_units set status = 'ready', sold_invoice_id = null, sold_at = null, warranty_until = null where id = u.id;
  end loop;
  -- (b) the cancelled sale had taken a collected old unit in exchange
  for t in select * from public.trade_ins where invoice_id = any (new.invoice_ids) and status = 'collected' loop
    select * into u from public.used_units where trade_in_id = t.id for update;
    if u.id is null then
      continue;
    end if;
    select name into v_customer from public.customers where id = t.customer_id;
    if u.status in ('received', 'refurbishing', 'ready') then
      perform public._used_unit_event(u, 'returned_to_customer', 'Exchange sale cancelled — unit goes back to the customer');
      update public.used_units set status = 'returned_to_customer' where id = u.id;
      insert into public.notifications (org_id, role, type, title, body, ref_id)
      values (u.org_id, 'master', 'used_unit_return', 'Give the old unit back to the customer',
              format('The sale with the exchange was cancelled. Hand %s back to %s.', u.description, coalesce(v_customer, 'the customer')), u.id);
    elsif u.status in ('sold', 'scrapped', 'parts_harvested')
          and not exists (select 1 from public.tasks where ref_type = 'used_unit_exchange_payout' and ref_id = u.id) then
      v_master := public._used_unit_master(u.org_id);
      v_title := format('Pay %s %s for the exchanged old unit — bill %s', coalesce(v_customer, 'the customer'),
                        to_char(t.value, 'FM999999999990.00'), upper(left(t.invoice_id::text, 8)));
      insert into public.tasks (org_id, assignee_id, assigned_by, title, description, due_date, source, ref_type, ref_id)
      values (u.org_id, v_master, coalesce(auth.uid(), new.decided_by), v_title,
              format('The sale was cancelled but the old unit (%s) is already %s, so it can''t be returned.', u.description, replace(u.status, '_', ' ')),
              (now() at time zone 'Asia/Kolkata')::date, 'system', 'used_unit_exchange_payout', u.id);
    end if;
  end loop;
  return null;
end;
$$;
revoke all on function public._trg_sale_cancel_used_units() from public, anon, authenticated;
drop trigger if exists zz_sale_cancel_used_units on public.sale_cancellations;
create trigger zz_sale_cancel_used_units
  after update of status on public.sale_cancellations
  for each row execute function public._trg_sale_cancel_used_units();

notify pgrst, 'reload schema';

commit;
