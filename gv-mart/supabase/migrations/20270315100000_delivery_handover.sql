-- 20270315100000 delivery-handover (build-docs/features/delivery-handover.md, step F; owner decisions D4/D5/D6 in PLAN.md)
-- 1. delivery_handovers + delivery_handover_units. The office (master / operation_admin) hands the sale's units to the
--    technician assigned to a delivery ticket and signs; the technician accepts with his signature. One open
--    (pending / accepted) hand-over per ticket; a voided one stays as history.
--    create_delivery_handover(ticket, units, staff_sign, source):
--      units = [{warranty_id, serial}] for units with a warranty on the ticket's sale (serial required, set / confirmed
--      with set_warranty_serial's rules: an empty serial is filled; a different one only by master / sales; never one
--      already on another active warranty; audit_log row) and [{product_id, serial?}] for units sold without warranty.
--      Per product, units <= quantity sold on the sale. Source warehouse = nothing moves (create_sale already took it);
--      technician_stock = he must hold the units (minus his other pending hand-overs from his stock).
--    accept_delivery_handover(id, tech_sign): the assigned technician. Sets service_tickets.delivery_picked_up_at/by
--      (admin screens keep reading those). Source technician_stock: his stock -1 per unit, warehouse +1 (movement
--      delivery_from_technician), refused if he no longer holds it (D6: stock moves on accept). Repeat = same answer.
--    cancel_delivery_handover(id): office, pending only (wrong unit / serial).
--    Reassignment (no open appointment of that technician on the ticket) voids the hand-over and clears the pick-up.
--      No stock moves (accepted or not): the units are sold; the office collects them (or he passes them on) and hands
--      over again from the warehouse. _release_unstarted_jobs keeps a delivery whose products he already accepted.
--    Ticket cancelled (sale cancellation cancels it) / converted: voided, no stock moves (a cancelled sale's units come
--      back through Returns -> Cancellations, which restocks; moving them here too would count them twice).
-- 2. tech_mark_delivery_picked_up (old app versions): no longer records a pick-up; returns the recorded time when the
--    hand-over was accepted, else refuses with handover_required.
-- 3. verify_visit_otp + admin_override_visit_completion: refuse to close a visit of a delivery ticket whose products were
--    not accepted (handover_missing), same pattern as bill_missing. A BEFORE UPDATE OF status trigger refuses to
--    complete such a ticket by any path (create_service_invoice completes the ticket before the OTP step). Tickets
--    picked up with the old tap before this migration keep their delivery_picked_up_at and pass.
-- 4. D5: settings.delivery_job_pay (master, default 0 = off). A delivery-only ticket (type delivery) completed by a
--    technician gets ONE pending installation_incentive_credits row of that amount (same table, master approve / void,
--    compute_incentives sums approved credits; product_id null so the per-unit installation rates are not skipped).
-- 5. technician_spare_ledger + my_stock_ledger count the new movement reason delivery_from_technician (balance reconciles).
-- 5b. _release_unstarted_jobs keeps a delivery whose products he accepted (a break must not void the hand-over).
-- 6. delivery_handover_choices(ticket) + deliveries_due() feed the office form and the "Deliveries due today" list.
--
-- Base definitions (guards below abort when they differ):
--   LIVE (pg_get_functiondef md5, copied from _local_only/rehearsal-files/tech-stock/live_*.sql):
--     verify_visit_otp(uuid, uuid, text, boolean, text)          c757f68180c13073856fd7450bfc4d86
--     admin_override_visit_completion(uuid, uuid, text)          6a74fba1bd2164621139e54f965613e8
--     tech_mark_delivery_picked_up(uuid)                         4a7243469894c61d073fab24a33b1a79
--     set_warranty_serial(uuid, text) c1e57756b62b3af7325c903e907a3a3b: read only (its rules are applied inline because
--     it lets only master / sales_admin change serials and operation_admin hands over).
--   Step D (20270313100000, not live yet): my_stock_ledger(date, date) md5 of prosrc (CR stripped)
--     7491294a7bee5414ba83644144ae3a1d; technician_spare_ledger view re-created with the same columns.
--   _release_unstarted_jobs(uuid, text): 20270130130000 body (only definition in migrations), md5 of prosrc (CR stripped)
--     19737c105b93f508e03b4a96efde562e. Re-issued: skips a delivery whose products he accepted.
--   create_service_invoice: not re-issued (step B body stays). D5 hangs off the ticket's completion instead.
-- Builds on 20270310100000 .. 20270314100000 (source_invoice_id, item_type stock rows, return reasons).
-- Deploy order: this migration BEFORE the app. Rollback: app first, then the rollback file.

do $g$
declare
  v_pin record;
begin
  for v_pin in
    select * from (values
      ('verify_visit_otp', 'public.verify_visit_otp(uuid, uuid, text, boolean, text)', 'c757f68180c13073856fd7450bfc4d86'),
      ('admin_override_visit_completion', 'public.admin_override_visit_completion(uuid, uuid, text)', '6a74fba1bd2164621139e54f965613e8'),
      ('tech_mark_delivery_picked_up', 'public.tech_mark_delivery_picked_up(uuid)', '4a7243469894c61d073fab24a33b1a79'),
      ('set_warranty_serial', 'public.set_warranty_serial(uuid, text)', 'c1e57756b62b3af7325c903e907a3a3b')
    ) as x(name, sig, md5)
  loop
    if (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = v_pin.name) <> 1 then
      raise exception 'ABORT: % overload count changed', v_pin.name;
    end if;
    if md5(pg_get_functiondef(v_pin.sig::regprocedure)) <> v_pin.md5 then
      raise exception 'ABORT: % changed since the pin', v_pin.name;
    end if;
  end loop;
  if to_regprocedure('public.my_stock_ledger(date, date)') is null
     or (select md5(replace(p.prosrc, chr(13), '')) from pg_proc p where p.oid = 'public.my_stock_ledger(date, date)'::regprocedure)
        <> '7491294a7bee5414ba83644144ae3a1d' then
    raise exception 'ABORT: my_stock_ledger is not the step D body (apply 20270310100000 .. 20270314100000 first)';
  end if;
  if to_regprocedure('public._release_unstarted_jobs(uuid, text)') is null
     or (select md5(replace(p.prosrc, chr(13), '')) from pg_proc p where p.oid = 'public._release_unstarted_jobs(uuid, text)'::regprocedure)
        <> '19737c105b93f508e03b4a96efde562e' then
    raise exception 'ABORT: _release_unstarted_jobs is not the 20270130130000 body';
  end if;
  if not exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'service_tickets' and column_name = 'source_invoice_id') then
    raise exception 'ABORT: service_tickets.source_invoice_id missing (apply 20270311100000 first)';
  end if;
  if to_regclass('public.delivery_handovers') is not null or to_regclass('public.delivery_handover_units') is not null then
    raise exception 'ABORT: delivery hand-over tables already exist';
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public'
               and p.proname in ('create_delivery_handover', 'accept_delivery_handover', 'cancel_delivery_handover',
                                 'delivery_handover_choices', 'deliveries_due', '_delivery_handover_result',
                                 '_delivery_handover_void', '_delivery_handover_recheck', '_trg_delivery_handover_ticket',
                                 '_trg_delivery_handover_appointment', '_trg_delivery_job_pay', '_trg_delivery_needs_handover')) then
    raise exception 'ABORT: a function this migration creates already exists';
  end if;
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'settings' and column_name = 'delivery_job_pay') then
    raise exception 'ABORT: settings.delivery_job_pay already exists';
  end if;
end $g$;

-- ── 1. Tables ────────────────────────────────────────────────────────────────────────────────────────────────────────
create table public.delivery_handovers (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  ticket_id uuid not null references public.service_tickets (id) on delete cascade,
  technician_id uuid not null references public.technicians (id) on delete cascade,
  source text not null check (source in ('warehouse', 'technician_stock')),
  status text not null default 'pending' check (status in ('pending', 'accepted', 'voided')),
  given_by uuid default auth.uid() references public.profiles (id) on delete set null,
  given_at timestamptz not null default now(),
  staff_sign_url text not null check (staff_sign_url like 'data:image/%'),
  tech_sign_url text check (tech_sign_url is null or tech_sign_url like 'data:image/%'),
  accepted_at timestamptz,
  voided_at timestamptz,
  voided_by uuid references public.profiles (id) on delete set null,
  void_reason text check (void_reason is null or void_reason in ('reassigned', 'ticket_cancelled', 'office_cancelled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint delivery_handovers_accepted check (status <> 'accepted' or (accepted_at is not null and tech_sign_url is not null)),
  constraint delivery_handovers_voided check ((status = 'voided') = (voided_at is not null and void_reason is not null))
);
create unique index delivery_handovers_open_ticket_uidx on public.delivery_handovers (ticket_id) where status in ('pending', 'accepted');
create index delivery_handovers_tech_idx on public.delivery_handovers (technician_id, status);
create trigger set_updated_at before update on public.delivery_handovers
  for each row execute function public.set_updated_at();

create table public.delivery_handover_units (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  handover_id uuid not null references public.delivery_handovers (id) on delete cascade,
  warranty_id uuid references public.warranties (id) on delete set null,
  product_id uuid not null references public.products (id),
  serial text,
  created_at timestamptz not null default now()
);
create index delivery_handover_units_handover_idx on public.delivery_handover_units (handover_id);
create index delivery_handover_units_warranty_idx on public.delivery_handover_units (warranty_id) where warranty_id is not null;

alter table public.delivery_handovers enable row level security;
alter table public.delivery_handover_units enable row level security;
-- Written only by the definer RPCs / triggers below.
revoke all on public.delivery_handovers, public.delivery_handover_units from public, anon, authenticated;
grant select on public.delivery_handovers, public.delivery_handover_units to authenticated;
grant all on public.delivery_handovers, public.delivery_handover_units to service_role;
create policy delivery_handovers_select on public.delivery_handovers for select to authenticated
  using (org_id = public.current_org_id() and (public.is_staff() or technician_id = public.current_technician_id()));
create policy delivery_handover_units_select on public.delivery_handover_units for select to authenticated
  using (exists (select 1 from public.delivery_handovers h where h.id = handover_id));

-- Open delivery tickets made before 20270311100000 still carry the sale in invoice_id (billing overwrites it only on
-- completion); give them the stable link the hand-over reads.
update public.service_tickets set source_invoice_id = invoice_id
where includes_delivery and source_invoice_id is null and invoice_id is not null
  and status::text not in ('completed', 'cancelled');

-- ── 2. D5 setting ────────────────────────────────────────────────────────────────────────────────────────────────────
alter table public.settings add column delivery_job_pay numeric(12, 2) not null default 0
  check (delivery_job_pay >= 0 and delivery_job_pay <= 100000);
comment on column public.settings.delivery_job_pay is
  'Owner D5 2026-12-22: Rs paid per delivery-only job a technician completes (pending installation_incentive_credits row, master approves). 0 = off. Master edits (settings_write_master).';

-- ── 3. Helpers ───────────────────────────────────────────────────────────────────────────────────────────────────────
create function public._delivery_handover_result(p_id uuid, p_already boolean)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'handover_id', h.id, 'ticket_id', h.ticket_id, 'technician_id', h.technician_id, 'status', h.status,
    'source', h.source, 'accepted_at', h.accepted_at, 'already', p_already,
    'picked_up_at', (select t.delivery_picked_up_at from public.service_tickets t where t.id = h.ticket_id),
    'units', coalesce((select jsonb_agg(jsonb_build_object('warranty_id', u.warranty_id, 'product_id', u.product_id, 'serial', u.serial)
                                        order by u.created_at, u.id)
                       from public.delivery_handover_units u where u.handover_id = h.id), '[]'::jsonb))
  from public.delivery_handovers h where h.id = p_id;
$$;
revoke all on function public._delivery_handover_result(uuid, boolean) from public, anon, authenticated;

-- Voids an open hand-over and clears the pick-up. No stock moves (fix round 2026-12-22): the units are the customer's
-- (the sale took them off the warehouse; an accept from his stock already put one back), so the office collects them
-- from him, or he passes them to the new technician, and hands them over again from the warehouse.
-- A stock move here would make the warehouse count a sold unit when it comes back. Caller holds the row lock.
create function public._delivery_handover_void(p_id uuid, p_reason text)
returns void
language plpgsql
set search_path = public
as $$
declare
  v_h public.delivery_handovers;
  v_tech_name text;
  v_ticket_ref text;
  v_units text;
begin
  select * into v_h from public.delivery_handovers where id = p_id for update;
  if v_h.id is null or v_h.status = 'voided' then
    return;
  end if;
  update public.delivery_handovers
  set status = 'voided', voided_at = now(), voided_by = auth.uid(), void_reason = p_reason
  where id = v_h.id;
  update public.service_tickets set delivery_picked_up_at = null, delivery_picked_up_by = null
  where id = v_h.ticket_id and status::text <> 'completed' and delivery_picked_up_at is not null;

  if v_h.status <> 'accepted' and p_reason <> 'reassigned' then
    return; -- pending, nothing left the office, nothing to tell
  end if;

  select p.full_name into v_tech_name from public.technicians t join public.profiles p on p.id = t.profile_id where t.id = v_h.technician_id;
  select coalesce('#' || t.ticket_no::text, upper(left(t.id::text, 8))) into v_ticket_ref from public.service_tickets t where t.id = v_h.ticket_id;
  select string_agg(coalesce(pr.name, 'a product') || coalesce(' (' || u.serial || ')', ''), ', ' order by pr.name, u.serial)
    into v_units
  from public.delivery_handover_units u left join public.products pr on pr.id = u.product_id
  where u.handover_id = v_h.id;

  insert into public.notifications (org_id, role, type, title, body, ref_id)
  select v_h.org_id, r.role, 'delivery_handover_voided', 'Delivery hand-over cancelled',
    case
      when v_h.status = 'accepted' and p_reason = 'reassigned' then
        format('Delivery %s was reassigned after %s accepted the products (%s). Collect them from him (or let him pass them to the new technician), then hand them over again from the warehouse. Stock counts are not changed.',
          v_ticket_ref, coalesce(v_tech_name, 'the technician'), coalesce(v_units, '-'))
      when v_h.status = 'accepted' then
        format('Delivery %s was cancelled after %s accepted the products (%s). Bring them back to the office; for a cancelled sale record them under Returns → Cancellations.',
          v_ticket_ref, coalesce(v_tech_name, 'the technician'), coalesce(v_units, '-'))
      else
        format('Delivery %s was reassigned before %s accepted the products. Hand them over again to the new technician.',
          v_ticket_ref, coalesce(v_tech_name, 'the technician'))
    end,
    v_h.ticket_id
  from unnest(array['operation_admin', 'master']::public.user_role[]) as r(role);
end;
$$;
revoke all on function public._delivery_handover_void(uuid, text) from public, anon, authenticated;

-- An open hand-over stays only while its technician still has the job.
create function public._delivery_handover_recheck(p_ticket_id uuid)
returns void
language plpgsql
set search_path = public
as $$
declare
  v_h public.delivery_handovers;
  v_status text;
begin
  select * into v_h from public.delivery_handovers
  where ticket_id = p_ticket_id and status in ('pending', 'accepted') for update;
  if v_h.id is null then
    return;
  end if;
  select status::text into v_status from public.service_tickets where id = p_ticket_id;
  if v_status = 'completed' then
    return;
  end if;
  if v_status in ('cancelled', 'converted') then
    perform public._delivery_handover_void(v_h.id, 'ticket_cancelled');
  elsif not exists (select 1 from public.appointments a
                    where a.ticket_id = p_ticket_id and a.technician_id = v_h.technician_id
                      and a.status::text in ('scheduled', 'in_progress', 'completed')) then
    perform public._delivery_handover_void(v_h.id, 'reassigned');
  end if;
end;
$$;
revoke all on function public._delivery_handover_recheck(uuid) from public, anon, authenticated;

create function public._trg_delivery_handover_ticket()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public._delivery_handover_recheck(new.id);
  return null;
end;
$$;
revoke all on function public._trg_delivery_handover_ticket() from public, anon, authenticated;
create trigger service_tickets_delivery_handover after update of status on public.service_tickets
  for each row when (new.includes_delivery and new.status is distinct from old.status)
  execute function public._trg_delivery_handover_ticket();

create function public._trg_delivery_handover_appointment()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public._delivery_handover_recheck(new.ticket_id);
  return null;
end;
$$;
revoke all on function public._trg_delivery_handover_appointment() from public, anon, authenticated;
create trigger appointments_delivery_handover after update of technician_id, status on public.appointments
  for each row when (new.technician_id is distinct from old.technician_id or new.status is distinct from old.status)
  execute function public._trg_delivery_handover_appointment();

-- ── 4. Office: choices, due list, create, cancel ────────────────────────────────────────────────────────────────────
-- One row per unit of the ticket's sale: each active warranty, then one row per unit sold without one.
create function public.delivery_handover_choices(p_ticket_id uuid)
returns table (warranty_id uuid, product_id uuid, product_name text, serial_no text, held_by_technician integer)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_t public.service_tickets;
  v_sale uuid;
  v_tech uuid;
begin
  if not public.is_ops_staff() then
    raise exception 'delivery_handover_choices: only master or operation admin can hand over a delivery';
  end if;
  select * into v_t from public.service_tickets where id = p_ticket_id and org_id = public.current_org_id();
  if v_t.id is null or not v_t.includes_delivery then
    raise exception 'delivery_handover_choices: delivery job not found';
  end if;
  v_sale := coalesce(v_t.source_invoice_id, v_t.invoice_id);
  select a.technician_id into v_tech from public.appointments a
  where a.ticket_id = v_t.id and a.technician_id is not null and a.status::text in ('scheduled', 'in_progress')
  order by a.created_at desc limit 1;

  return query
  with sold as (
    select ii.item_id as pid, sum(ii.qty)::integer as qty
    from public.invoice_items ii where ii.invoice_id = v_sale and ii.item_type = 'product' group by ii.item_id
  ), w as (
    select w.id, w.product_id, w.serial_no, w.created_at from public.warranties w
    where w.invoice_id = v_sale and w.org_id = v_t.org_id and w.voided_at is null
  ), units as (
    select w.id as wid, w.product_id as pid, w.serial_no as sn, 0 as k, w.created_at as created from w
    union all
    select null, s.pid, null, g, null
    from sold s cross join lateral generate_series(1, greatest(0, s.qty - (select count(*) from w where w.product_id = s.pid))::integer) g
  )
  select u.wid, u.pid, coalesce(pr.name, '—'), u.sn,
    coalesce((select tsl.stock_qty from public.technician_stock_levels tsl
              where tsl.technician_id = v_tech and tsl.item_type = 'product' and tsl.item_id = u.pid), 0)::integer
  from units u left join public.products pr on pr.id = u.pid
  order by pr.name, u.wid is null, u.created, u.wid, u.k;
end;
$$;
revoke all on function public.delivery_handover_choices(uuid) from public, anon;
grant execute on function public.delivery_handover_choices(uuid) to authenticated;

-- Open delivery jobs due up to today (IST) whose products have not been accepted yet.
create function public.deliveries_due()
returns table (ticket_id uuid, ticket_no integer, customer_name text, scheduled_at timestamptz, technician_id uuid,
               technician_name text, handover_id uuid, handover_status text)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.is_ops_staff() then
    raise exception 'deliveries_due: only master or operation admin can see this';
  end if;
  return query
  select t.id, t.ticket_no, c.name, a.scheduled_at, a.technician_id, p.full_name, h.id, h.status
  from public.service_tickets t
  join lateral (select a.* from public.appointments a where a.ticket_id = t.id and a.status::text in ('scheduled', 'in_progress')
                order by a.created_at desc limit 1) a on true
  left join public.customers c on c.id = t.customer_id
  left join public.technicians tc on tc.id = a.technician_id
  left join public.profiles p on p.id = tc.profile_id
  left join public.delivery_handovers h on h.ticket_id = t.id and h.status in ('pending', 'accepted')
  where t.org_id = public.current_org_id() and t.includes_delivery and t.delivery_picked_up_at is null
    and t.status::text in ('open', 'assigned', 'in_progress')
    and (a.scheduled_at at time zone 'Asia/Kolkata')::date <= (now() at time zone 'Asia/Kolkata')::date
  order by a.scheduled_at, t.id;
end;
$$;
revoke all on function public.deliveries_due() from public, anon;
grant execute on function public.deliveries_due() to authenticated;

create function public.create_delivery_handover(
  p_ticket_id uuid,
  p_units jsonb,          -- [{warranty_id, serial}] | [{product_id, serial?}]
  p_staff_sign_url text,
  p_source text           -- warehouse | technician_stock
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org uuid := public.current_org_id();
  v_t public.service_tickets;
  v_sale uuid;
  v_tech uuid;
  v_h uuid;
  v_u record;
  v_w public.warranties;
  v_sn text;
  v_pid uuid;
  v_line record;
  v_have integer;
  v_pending integer;
  v_name text;
begin
  if not public.is_ops_staff() then
    raise exception 'create_delivery_handover: only master or operation admin can hand over a delivery';
  end if;
  if p_source is null or p_source not in ('warehouse', 'technician_stock') then
    raise exception 'create_delivery_handover: choose where the products come from (warehouse or the technician''s stock)';
  end if;
  if nullif(btrim(coalesce(p_staff_sign_url, '')), '') is null then
    raise exception 'create_delivery_handover: your signature is required';
  end if;
  if p_staff_sign_url not like 'data:image/%' or length(p_staff_sign_url) > 1000000 then
    raise exception 'create_delivery_handover: signature must be drawn in the app';
  end if;
  if p_units is null or jsonb_typeof(p_units) <> 'array' or jsonb_array_length(p_units) = 0 then
    raise exception 'create_delivery_handover: pick at least one unit';
  end if;
  if jsonb_array_length(p_units) > 200 then
    raise exception 'create_delivery_handover: too many units in one hand-over';
  end if;

  select * into v_t from public.service_tickets where id = p_ticket_id and org_id = v_org for update;
  if v_t.id is null or not v_t.includes_delivery then
    raise exception 'create_delivery_handover: delivery job not found';
  end if;
  if v_t.status::text not in ('open', 'assigned', 'in_progress') then
    raise exception 'create_delivery_handover: this delivery job is already %', v_t.status;
  end if;
  if exists (select 1 from public.delivery_handovers where ticket_id = v_t.id and status in ('pending', 'accepted')) then
    raise exception 'create_delivery_handover: already handed over — cancel the pending hand-over first';
  end if;
  select a.technician_id into v_tech from public.appointments a
  where a.ticket_id = v_t.id and a.technician_id is not null and a.status::text in ('scheduled', 'in_progress')
  order by a.created_at desc limit 1;
  if v_tech is null then
    raise exception 'create_delivery_handover: assign a technician to this delivery first';
  end if;
  v_sale := coalesce(v_t.source_invoice_id, v_t.invoice_id);
  if v_sale is null or exists (select 1 from public.invoices i where i.id = v_sale and i.cancelled_at is not null) then
    raise exception 'create_delivery_handover: the sale for this delivery is missing or cancelled';
  end if;

  insert into public.delivery_handovers (org_id, ticket_id, technician_id, source, staff_sign_url)
  values (v_org, v_t.id, v_tech, p_source, p_staff_sign_url)
  returning id into v_h;

  for v_u in select * from jsonb_to_recordset(p_units) as x(warranty_id uuid, product_id uuid, serial text) loop
    if v_u.warranty_id is not null then
      select * into v_w from public.warranties where id = v_u.warranty_id for update;
      if v_w.id is null or v_w.org_id <> v_org or v_w.invoice_id is distinct from v_sale then
        raise exception 'create_delivery_handover: a unit is not on this delivery''s sale';
      end if;
      if v_w.voided_at is not null then
        raise exception 'create_delivery_handover: a unit''s warranty was cancelled with its sale';
      end if;
      if exists (select 1 from public.delivery_handover_units where handover_id = v_h and warranty_id = v_w.id) then
        raise exception 'create_delivery_handover: a unit is listed twice';
      end if;
      v_name := coalesce(public._stock_item_name(v_org, 'product', v_w.product_id, false), 'a product');
      -- set_warranty_serial rules (20270208100000), applied here because operation_admin hands over.
      v_sn := public._normalize_serial(v_u.serial);
      if v_sn is null then
        raise exception 'create_delivery_handover: enter the serial number of every %', v_name;
      end if;
      if v_w.serial_no is null or upper(v_w.serial_no) <> upper(v_sn) then
        if v_w.serial_no is not null and not coalesce(public.is_sales_staff(), false) then
          raise exception 'create_delivery_handover: serial number already set (%) - ask the master or sales to change it', v_w.serial_no;
        end if;
        if exists (select 1 from public.warranties w
                   where w.org_id = v_org and w.id <> v_w.id and upper(w.serial_no) = upper(v_sn) and w.voided_at is null) then
          raise exception 'create_delivery_handover: serial number % is already on another warranty', v_sn;
        end if;
        update public.warranties set serial_no = v_sn, updated_at = now() where id = v_w.id;
        insert into public.audit_log (org_id, actor_id, action, table_name, row_id, before, after)
        values (v_org, auth.uid(), 'warranty_serial_set', 'warranties', v_w.id,
                jsonb_build_object('serial_no', v_w.serial_no), jsonb_build_object('serial_no', v_sn));
      else
        v_sn := v_w.serial_no;
      end if;
      insert into public.delivery_handover_units (org_id, handover_id, warranty_id, product_id, serial)
      values (v_org, v_h, v_w.id, v_w.product_id, v_sn);
    else
      if v_u.product_id is null then
        raise exception 'create_delivery_handover: a unit has no product';
      end if;
      insert into public.delivery_handover_units (org_id, handover_id, product_id, serial)
      values (v_org, v_h, v_u.product_id, public._normalize_serial(v_u.serial));
    end if;
  end loop;

  -- Per product: no more units than sold on the sale; from his stock only what he holds.
  for v_line in
    select u.product_id, count(*)::integer as n,
      coalesce((select sum(ii.qty) from public.invoice_items ii
                where ii.invoice_id = v_sale and ii.item_type = 'product' and ii.item_id = u.product_id), 0)::integer as sold
    from public.delivery_handover_units u where u.handover_id = v_h group by u.product_id order by u.product_id
  loop
    v_name := coalesce(public._stock_item_name(v_org, 'product', v_line.product_id, false), 'a product');
    if v_line.n > v_line.sold then
      raise exception 'create_delivery_handover: % unit(s) of % picked, but the sale has %', v_line.n, v_name, v_line.sold;
    end if;
    if p_source = 'technician_stock' then
      select coalesce(sum(tsl.stock_qty), 0)::integer into v_have from public.technician_stock_levels tsl
      where tsl.org_id = v_org and tsl.technician_id = v_tech and tsl.item_type = 'product' and tsl.item_id = v_line.product_id;
      select count(*)::integer into v_pending from public.delivery_handover_units u join public.delivery_handovers h on h.id = u.handover_id
      where h.technician_id = v_tech and h.status = 'pending' and h.source = 'technician_stock' and h.id <> v_h and u.product_id = v_line.product_id;
      if v_have - v_pending < v_line.n then
        raise exception 'create_delivery_handover: the technician holds only % of % (% already promised to other deliveries) - hand it over from the warehouse',
          v_have, v_name, v_pending;
      end if;
    end if;
  end loop;

  return public._delivery_handover_result(v_h, false);
end;
$$;
revoke all on function public.create_delivery_handover(uuid, jsonb, text, text) from public, anon;
grant execute on function public.create_delivery_handover(uuid, jsonb, text, text) to authenticated;

create function public.cancel_delivery_handover(p_handover_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_h public.delivery_handovers;
begin
  if not public.is_ops_staff() then
    raise exception 'cancel_delivery_handover: only master or operation admin can cancel a hand-over';
  end if;
  select * into v_h from public.delivery_handovers where id = p_handover_id and org_id = public.current_org_id() for update;
  if v_h.id is null then
    raise exception 'cancel_delivery_handover: hand-over not found';
  end if;
  if v_h.status = 'voided' then
    return public._delivery_handover_result(v_h.id, true);
  end if;
  if v_h.status = 'accepted' then
    raise exception 'cancel_delivery_handover: the technician already accepted these products';
  end if;
  perform public._delivery_handover_void(v_h.id, 'office_cancelled');
  return public._delivery_handover_result(v_h.id, false);
end;
$$;
revoke all on function public.cancel_delivery_handover(uuid) from public, anon;
grant execute on function public.cancel_delivery_handover(uuid) to authenticated;

-- ── 5. Technician: accept ────────────────────────────────────────────────────────────────────────────────────────────
create function public.accept_delivery_handover(p_handover_id uuid, p_tech_sign_url text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tech uuid := public.current_technician_id();
  v_h public.delivery_handovers;
  v_line record;
  v_have integer;
  v_name text;
begin
  if v_tech is null then
    raise exception 'accept_delivery_handover: only an active technician can do this';
  end if;
  select * into v_h from public.delivery_handovers where id = p_handover_id and technician_id = v_tech for update;
  if v_h.id is null then
    raise exception 'accept_delivery_handover: hand-over not found for this technician';
  end if;
  if v_h.status = 'accepted' then
    return public._delivery_handover_result(v_h.id, true); -- offline replay: nothing moves again
  end if;
  if v_h.status = 'voided' then
    raise exception 'accept_delivery_handover: this hand-over was cancelled by the office';
  end if;
  if nullif(btrim(coalesce(p_tech_sign_url, '')), '') is null then
    raise exception 'accept_delivery_handover: your signature is required';
  end if;
  if p_tech_sign_url not like 'data:image/%' or length(p_tech_sign_url) > 1000000 then
    raise exception 'accept_delivery_handover: signature must be drawn in the app';
  end if;
  if not exists (select 1 from public.service_tickets t join public.appointments a on a.ticket_id = t.id
                 where t.id = v_h.ticket_id and t.status::text in ('open', 'assigned', 'in_progress')
                   and a.technician_id = v_tech and a.status::text in ('scheduled', 'in_progress')) then
    raise exception 'accept_delivery_handover: this delivery is no longer assigned to you';
  end if;

  if v_h.source = 'technician_stock' then
    for v_line in
      select u.product_id, count(*)::integer as n from public.delivery_handover_units u
      where u.handover_id = v_h.id group by u.product_id order by u.product_id
    loop
      update public.technician_stock_levels set stock_qty = stock_qty - v_line.n, updated_at = now()
      where org_id = v_h.org_id and technician_id = v_tech and item_type = 'product' and item_id = v_line.product_id
        and stock_qty >= v_line.n;
      if not found then
        select stock_qty into v_have from public.technician_stock_levels
        where org_id = v_h.org_id and technician_id = v_tech and item_type = 'product' and item_id = v_line.product_id;
        v_name := coalesce(public._stock_item_name(v_h.org_id, 'product', v_line.product_id, false), 'a product');
        raise exception 'accept_delivery_handover: you hold only % of % - ask the office to hand it over from the warehouse',
          coalesce(v_have, 0), v_name;
      end if;
      -- The sale took one from the warehouse; the unit he delivers is his own, so the warehouse keeps its one.
      insert into public.inventory (org_id, item_type, item_id, stock_qty, location)
      values (v_h.org_id, 'product', v_line.product_id, v_line.n, 'warehouse')
      on conflict (org_id, item_type, item_id, location)
      do update set stock_qty = inventory.stock_qty + excluded.stock_qty, updated_at = now();
      insert into public.inventory_movements (org_id, item_type, item_id, change_qty, reason, ref_id, technician_id)
      values (v_h.org_id, 'product', v_line.product_id, v_line.n, 'delivery_from_technician', v_h.id, v_tech);
    end loop;
  end if;

  update public.delivery_handovers set status = 'accepted', tech_sign_url = p_tech_sign_url, accepted_at = now()
  where id = v_h.id;
  update public.service_tickets set delivery_picked_up_at = now(), delivery_picked_up_by = auth.uid()
  where id = v_h.ticket_id;
  return public._delivery_handover_result(v_h.id, false);
end;
$$;
revoke all on function public.accept_delivery_handover(uuid, text) from public, anon;
grant execute on function public.accept_delivery_handover(uuid, text) to authenticated;

-- ── 6. tech_mark_delivery_picked_up: old app versions ──────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.tech_mark_delivery_picked_up(p_ticket_id uuid)
 RETURNS timestamp with time zone
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_tech uuid := public.current_technician_id();
  v_at   timestamptz;
begin
  if v_tech is null then
    raise exception 'tech_mark_delivery_picked_up: only an active technician can do this';
  end if;
  if not exists (
    select 1 from public.service_tickets t
      join public.appointments a on a.ticket_id = t.id
     where t.id = p_ticket_id and t.includes_delivery and t.status in ('assigned', 'in_progress')
       and a.technician_id = v_tech and a.status in ('scheduled', 'in_progress')) then
    raise exception 'tech_mark_delivery_picked_up: this delivery is not assigned to you';
  end if;
  -- 20270315100000: the pick-up is recorded only by accept_delivery_handover. A repeat after it returns that time.
  select delivery_picked_up_at into v_at from public.service_tickets where id = p_ticket_id;
  if v_at is not null then
    return v_at;
  end if;
  raise exception 'tech_mark_delivery_picked_up: handover_required — the office hands over the products and you accept them with your signature (Accept products). Update the app if you do not see that button.';
end;
$function$;
revoke all on function public.tech_mark_delivery_picked_up(uuid) from public, anon;
grant execute on function public.tech_mark_delivery_picked_up(uuid) to authenticated;

-- ── 7. Visit close gates ─────────────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.verify_visit_otp(p_org_id uuid, p_visit_id uuid, p_code text, p_enquiry_generated boolean, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_tech_id uuid;
  v_visit service_visits;
  v_otp service_visit_otps;
  v_payment_method payment_method;
  v_payment_status payment_status;
  v_now timestamptz := now();
  v_remaining integer;
  v_ticket service_tickets;
  v_actual_minutes integer;
  v_trimmed_code text;
  v_otp_verified boolean;
begin
  v_tech_id := public.current_technician_id();
  if v_tech_id is null then
    raise exception 'verify_visit_otp: caller is not a technician';
  end if;
  if p_org_id is distinct from public.current_org_id() then
    raise exception 'verify_visit_otp: org mismatch';
  end if;
  if p_enquiry_generated is null then
    raise exception 'verify_visit_otp: enquiry_confirmation_required — whether a new enquiry was generated must be answered before completing visit %', p_visit_id;
  end if;

  select * into v_visit from public.service_visits where id = p_visit_id and org_id = p_org_id;
  if v_visit.id is null then
    raise exception 'verify_visit_otp: visit % not found', p_visit_id;
  end if;
  if v_visit.technician_id is distinct from v_tech_id then
    raise exception 'verify_visit_otp: visit % does not belong to the calling technician', p_visit_id;
  end if;
  if v_visit.timer_end is not null then
    raise exception 'verify_visit_otp: visit % is already closed', p_visit_id;
  end if;

  -- 20270220100000: the bill must have reached the server before the visit can close. It is queued offline on the
  -- phone; without this check a refused bill left the visit closed and the ticket open with no invoice.
  if not exists (select 1 from public.service_tickets t where t.id = v_visit.ticket_id and t.invoice_id is not null) then
    raise exception 'verify_visit_otp: bill_missing — the bill for visit % has not reached the server yet', p_visit_id;
  end if;

  -- 20270315100000: a delivery job closes only after the technician accepted the products from the office.
  if exists (select 1 from public.service_tickets t
             where t.id = v_visit.ticket_id and t.includes_delivery and t.delivery_picked_up_at is null) then
    raise exception 'verify_visit_otp: handover_missing — the products for visit % were not handed over and accepted', p_visit_id;
  end if;

  select i.payment_method, i.payment_status into v_payment_method, v_payment_status
  from public.service_tickets t join public.invoices i on i.id = t.invoice_id
  where t.id = v_visit.ticket_id;

  if v_payment_method = 'upi' and v_payment_status is distinct from 'paid' then
    raise exception 'verify_visit_otp: payment_pending — UPI payment has not been confirmed for visit %', p_visit_id;
  end if;

  v_trimmed_code := btrim(p_code);
  select * into v_otp from public.service_visit_otps where visit_id = p_visit_id;

  if v_trimmed_code is null or v_trimmed_code = '' then
    -- No code entered — completion proceeds without customer confirmation.
    v_otp_verified := false;
  else
    if v_otp.id is null then
      raise exception 'verify_visit_otp: otp_missing — no code has been generated for visit %', p_visit_id;
    end if;
    if v_otp.bypassed_at is not null then
      raise exception 'verify_visit_otp: otp_bypassed — visit % was already completed via admin override', p_visit_id;
    end if;
    if v_otp.expires_at <= v_now then
      raise exception 'verify_visit_otp: otp_expired — the code for visit % has expired', p_visit_id;
    end if;
    if v_otp.attempts >= v_otp.max_attempts then
      raise exception 'verify_visit_otp: otp_locked — too many incorrect attempts for visit %', p_visit_id;
    end if;

    if v_otp.code is null or v_trimmed_code is distinct from v_otp.code then
      update public.service_visit_otps set attempts = attempts + 1, last_attempt_at = v_now where id = v_otp.id
      returning (max_attempts - attempts) into v_remaining;
      return jsonb_build_object('ok', false, 'reason', 'incorrect', 'remaining_attempts', greatest(v_remaining, 0));
    end if;

    update public.service_visit_otps set verified_at = v_now where id = v_otp.id;
    v_otp_verified := true;
  end if;

  update public.service_visits
    set timer_end = v_now, notes = coalesce(nullif(btrim(p_notes), ''), notes), otp_verified = v_otp_verified, enquiry_generated = p_enquiry_generated
    where id = p_visit_id;

  select * into v_ticket from public.service_tickets where id = v_visit.ticket_id;
  if v_visit.timer_start is not null then
    v_actual_minutes := ceil(extract(epoch from (v_now - v_visit.timer_start)) / 60);
    update public.service_visits
      set actual_duration_minutes = v_actual_minutes,
          completed_late = case when v_ticket.estimated_duration_minutes is not null
                                 then v_actual_minutes > v_ticket.estimated_duration_minutes
                                 else null end
      where id = p_visit_id;

    if v_ticket.estimated_duration_minutes is not null and v_actual_minutes > v_ticket.estimated_duration_minutes then
      insert into public.notifications (org_id, role, type, title, body, ref_id)
      values (
        p_org_id, 'operation_admin', 'service_delay', 'Job ran over estimated time',
        format('Ticket %s took %s min (estimated %s min).', v_visit.ticket_id, v_actual_minutes, v_ticket.estimated_duration_minutes),
        v_visit.ticket_id
      );
    end if;
  end if;

  return jsonb_build_object('ok', true, 'visit_id', p_visit_id, 'timer_end', v_now);
end;
$function$;
revoke all on function public.verify_visit_otp(uuid, uuid, text, boolean, text) from public, anon;
grant execute on function public.verify_visit_otp(uuid, uuid, text, boolean, text) to authenticated;

CREATE OR REPLACE FUNCTION public.admin_override_visit_completion(p_org_id uuid, p_visit_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_visit service_visits;
  v_now timestamptz := now();
  v_reason text := nullif(btrim(p_reason), '');
  v_ticket service_tickets;
  v_actual_minutes integer;
begin
  if not public.is_ops_staff() then
    raise exception 'admin_override_visit_completion: only master or operation_admin may bypass OTP completion';
  end if;
  if p_org_id is distinct from public.current_org_id() then
    raise exception 'admin_override_visit_completion: org mismatch';
  end if;
  if v_reason is null then
    raise exception 'admin_override_visit_completion: a reason is required';
  end if;

  select * into v_visit from public.service_visits where id = p_visit_id and org_id = p_org_id;
  if v_visit.id is null then
    raise exception 'admin_override_visit_completion: visit % not found', p_visit_id;
  end if;
  if v_visit.timer_end is not null then
    raise exception 'admin_override_visit_completion: visit % is already closed', p_visit_id;
  end if;

  -- 20270228100000: same rule as verify_visit_otp (20270220100000). The bill is queued offline on the
  -- technician's phone; closing the visit before it lands leaves a closed visit on a job with no bill.
  if not exists (select 1 from public.service_tickets t where t.id = v_visit.ticket_id and t.invoice_id is not null) then
    raise exception 'admin_override_visit_completion: bill_missing — the bill for visit % has not reached the server yet', p_visit_id;
  end if;

  -- 20270315100000: same rule as verify_visit_otp — a delivery job closes only after the products were accepted.
  if exists (select 1 from public.service_tickets t
             where t.id = v_visit.ticket_id and t.includes_delivery and t.delivery_picked_up_at is null) then
    raise exception 'admin_override_visit_completion: handover_missing — the products for visit % were not handed over and accepted', p_visit_id;
  end if;

  insert into public.service_visit_otps (org_id, visit_id, code, generated_at, expires_at, attempts, bypassed_by, bypassed_reason, bypassed_at)
  values (p_org_id, p_visit_id, null, v_now, v_now, 0, auth.uid(), v_reason, v_now)
  on conflict (visit_id) do update set
    bypassed_by = excluded.bypassed_by,
    bypassed_reason = excluded.bypassed_reason,
    bypassed_at = excluded.bypassed_at;

  update public.service_visits set timer_end = v_now where id = p_visit_id;

  select * into v_ticket from public.service_tickets where id = v_visit.ticket_id;
  if v_visit.timer_start is not null then
    v_actual_minutes := ceil(extract(epoch from (v_now - v_visit.timer_start)) / 60);
    update public.service_visits
      set actual_duration_minutes = v_actual_minutes,
          completed_late = case when v_ticket.estimated_duration_minutes is not null
                                 then v_actual_minutes > v_ticket.estimated_duration_minutes
                                 else null end
      where id = p_visit_id;

    if v_ticket.estimated_duration_minutes is not null and v_actual_minutes > v_ticket.estimated_duration_minutes then
      insert into public.notifications (org_id, role, type, title, body, ref_id)
      values (
        p_org_id, 'operation_admin', 'service_delay', 'Job ran over estimated time (admin override)',
        format('Ticket %s took %s min (estimated %s min), completed via OTP override.', v_visit.ticket_id, v_actual_minutes, v_ticket.estimated_duration_minutes),
        v_visit.ticket_id
      );
    end if;
  end if;

  return jsonb_build_object('ok', true, 'visit_id', p_visit_id, 'timer_end', v_now, 'bypassed', true);
end;
$function$;
revoke all on function public.admin_override_visit_completion(uuid, uuid, text) from public, anon;
grant execute on function public.admin_override_visit_completion(uuid, uuid, text) to authenticated;

-- Every other way a delivery ticket is completed (create_service_invoice completes it before the OTP step, office
-- screens) gets the same rule, as the old-unit trade-in check does (aa_delivery_needs_old_unit_decision).
create function public._trg_delivery_needs_handover()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.status::text = 'completed' and old.status is distinct from new.status
     and new.includes_delivery and new.delivery_picked_up_at is null then
    raise exception 'service_tickets: handover_missing — the office must hand over the products and the technician accept them before this delivery is finished';
  end if;
  return new;
end;
$$;
revoke all on function public._trg_delivery_needs_handover() from public, anon, authenticated;
create trigger ab_delivery_needs_handover
  before update of status on public.service_tickets
  for each row execute function public._trg_delivery_needs_handover();

-- ── 8. D5: delivery-only job pay through installation_incentive_credits ─────────────────────────────────────────────
-- create_service_invoice completes the ticket (status -> completed); this adds the pending credit in the same
-- transaction. One per ticket + technician (the table's unique key), so a replay or a second completion adds nothing.
create function public._trg_delivery_job_pay()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pay numeric(12, 2);
  v_visit public.service_visits;
begin
  select delivery_job_pay into v_pay from public.settings where org_id = new.org_id;
  if coalesce(v_pay, 0) <= 0 then
    return null;
  end if;
  select * into v_visit from public.service_visits
  where ticket_id = new.id and technician_id is not null
  order by created_at desc, id desc limit 1;
  if v_visit.id is null then
    return null; -- closed without a technician's visit: nothing earned
  end if;
  insert into public.installation_incentive_credits (org_id, ticket_id, visit_id, technician_id, product_id, qty, unit_amount, amount, status)
  values (new.org_id, new.id, v_visit.id, v_visit.technician_id, null, 1, v_pay, v_pay, 'pending')
  on conflict (ticket_id, technician_id) do nothing;
  if found then
    insert into public.notifications (org_id, role, type, title, body, ref_id)
    select new.org_id, r.role, 'installation_credit_pending', 'Delivery pay to approve',
      format('Delivery job completed: pay of %s is waiting for the master''s approval.', v_pay), new.id
    from unnest(array['operation_admin', 'master']::public.user_role[]) as r(role);
  end if;
  return null;
end;
$$;
revoke all on function public._trg_delivery_job_pay() from public, anon, authenticated;
create trigger service_tickets_delivery_job_pay after update of status on public.service_tickets
  for each row when (new.type::text = 'delivery' and new.status::text = 'completed' and old.status is distinct from new.status)
  execute function public._trg_delivery_job_pay();

-- ── 9b. _release_unstarted_jobs (20270130130000 body, prosrc md5 pinned above): a break / check-out / not-checked-in
-- release would set the appointment's technician to null and void a hand-over he accepted while the products are in his van.
create or replace function public._release_unstarted_jobs(p_tech uuid, p_reason text)
 returns integer
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  r record;
  v_n integer := 0;
  v_org uuid;
  v_name text;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  for r in
    select a.id, a.ticket_id, a.org_id
      from public.appointments a
      join public.service_tickets st on st.id = a.ticket_id
     where a.technician_id = p_tech
       and a.status = 'scheduled'
       and coalesce((a.scheduled_at at time zone 'Asia/Kolkata')::date, v_today) <= v_today
       and st.status not in ('completed', 'cancelled', 'converted')
       and st.type::text is distinct from 'rework'
       -- 20270315100000: a delivery whose products he already accepted stays with him (he is carrying them).
       and not (st.includes_delivery and st.delivery_picked_up_at is not null)
       and not exists (select 1 from public.service_visits v
                        where v.ticket_id = a.ticket_id and v.timer_start is not null and v.timer_end is null)
     order by a.scheduled_at nulls first
     for update of a
  loop
    update public.appointments set technician_id = null where id = r.id;
    update public.service_tickets set status = 'open', assigned_at = null where id = r.ticket_id and status = 'assigned';
    begin
      perform public._auto_assign_ticket_internal(r.ticket_id, r.org_id, true);
    exception when others then
      null;  -- stays unassigned; the engine's own "needs manual assignment" path / later pulls pick it up
    end;
    v_org := r.org_id;
    v_n := v_n + 1;
  end loop;

  if v_n > 0 then
    select p.full_name into v_name from public.technicians t join public.profiles p on p.id = t.profile_id where t.id = p_tech;
    insert into public.notifications (org_id, role, type, title, body)
    select v_org, rl, 'jobs_released', 'Jobs handed to other technicians',
           format('%s job(s) of %s were released (%s) and sent to other technicians.', v_n, coalesce(v_name, 'a technician'), replace(p_reason, '_', ' '))
      from unnest(array['operation_admin', 'master']::public.user_role[]) rl;
    insert into public.notifications (org_id, user_id, type, title, body)
    select v_org, t.profile_id, 'jobs_released', 'Jobs moved to other technicians',
           format('%s job(s) you had not started were given to other technicians (%s).', v_n, replace(p_reason, '_', ' '))
      from public.technicians t where t.id = p_tech;
  end if;
  return v_n;
end;
$function$;
revoke all on function public._release_unstarted_jobs(uuid, text) from public, anon, authenticated;

-- ── 9. Ledgers count the delivery movements ─────────────────────────────────────────────────────────────────────────
-- delivery_from_technician: +n warehouse, his stock -n (used for a delivery).
create or replace view public.technician_spare_ledger
with (security_invoker = on) as
select
  m.org_id,
  m.technician_id,
  t.profile_id,
  p.full_name as technician_name,
  m.item_id as spare_id,
  coalesce(pr.name, s.name, g.name) as spare_name,
  s.sku as spare_sku,
  coalesce(sum(case when m.reason = 'spare_handover' then -m.change_qty else 0 end), 0)::integer as qty_handed_over,
  coalesce(sum(case when m.reason in ('service_use_van', 'service_use_shortfall') then -m.change_qty
                    when m.reason = 'delivery_from_technician' then m.change_qty else 0 end), 0)::integer as qty_used,
  coalesce(sum(case when m.reason in ('return', 'return_unused') then m.change_qty
                    when m.reason = 'return_damaged' then -m.change_qty else 0 end), 0)::integer as qty_returned,
  coalesce(tsl.stock_qty, 0) as balance,
  m.item_type,
  coalesce(sum(case when m.reason = 'return_damaged' then -m.change_qty else 0 end), 0)::integer as qty_damaged
from public.inventory_movements m
join public.technicians t on t.id = m.technician_id
join public.profiles p on p.id = t.profile_id
left join public.products pr on m.item_type = 'product' and pr.id = m.item_id
left join public.spares s on m.item_type = 'spare' and s.id = m.item_id
left join public.gifts g on m.item_type = 'gift' and g.id = m.item_id
left join public.technician_stock_levels tsl
  on tsl.org_id = m.org_id and tsl.technician_id = m.technician_id
 and tsl.item_type = m.item_type and tsl.item_id = m.item_id
where m.technician_id is not null
  and m.reason in ('spare_handover', 'service_use_van', 'service_use_shortfall', 'return', 'return_unused', 'return_damaged',
                   'delivery_from_technician')
group by m.org_id, m.technician_id, t.profile_id, p.full_name, m.item_type, m.item_id, pr.name, s.name, g.name, s.sku, tsl.stock_qty;

revoke all on public.technician_spare_ledger from public, anon;
grant select on public.technician_spare_ledger to authenticated, service_role;

create or replace function public.my_stock_ledger(p_from date default null, p_to date default null)
returns table (
  moved_at timestamptz,
  item_type public.item_type,
  item_id uuid,
  item_name text,
  kind text,     -- handed_over | used | returned | damaged | delivered
  qty integer,   -- change to HIS stock: + in, - out
  ref_id uuid
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tech_id uuid := public.current_technician_id();
  v_org uuid := public.current_org_id();
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_to date := coalesce(p_to, v_today);
  v_from date := coalesce(p_from, coalesce(p_to, v_today) - 29);
begin
  if v_tech_id is null then
    raise exception 'my_stock_ledger: caller is not a technician';
  end if;
  if v_from > v_to then
    raise exception 'my_stock_ledger: from date is after to date';
  end if;
  if v_to - v_from > 365 then -- at most 366 calendar days, both ends included (a leap year)
    raise exception 'my_stock_ledger: pick at most one year';
  end if;

  return query
  select m.created_at,
    m.item_type,
    m.item_id,
    coalesce(public._stock_item_name(m.org_id, m.item_type, m.item_id, false), 'an item'),
    case m.reason
      when 'spare_handover' then 'handed_over'
      when 'service_use_van' then 'used'
      when 'delivery_from_technician' then 'delivered'
      when 'return_damaged' then 'damaged'
      else 'returned' end,
    case when m.reason in ('spare_handover', 'return', 'return_unused', 'delivery_from_technician')
         then -m.change_qty else m.change_qty end,
    m.ref_id
  from public.inventory_movements m
  where m.org_id = v_org and m.technician_id = v_tech_id
    and m.reason in ('spare_handover', 'service_use_van', 'return', 'return_unused', 'return_damaged',
                     'delivery_from_technician')
    and (m.created_at at time zone 'Asia/Kolkata')::date between v_from and v_to
  order by m.created_at desc, m.id;
end;
$$;
revoke all on function public.my_stock_ledger(date, date) from public, anon;
grant execute on function public.my_stock_ledger(date, date) to authenticated;

notify pgrst, 'reload schema';
