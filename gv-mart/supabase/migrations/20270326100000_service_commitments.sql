-- Service ledger, AMC and warranty (build-docs/features/amc-service-ledger.md, feature 1).
--
-- One row per visit promised on an AMC contract or a warranty, kept whatever happens to its job card: original date (never
-- changes), current date, actual date, and every move with its reason. The sale functions are NOT re-issued: triggers on
-- appointments / service_tickets / amc_contracts / warranties feed the ledger. A ledger error never blocks a sale or a
-- completion; it raises a notification to the master.

-- 1. tables ----------------------------------------------------------------------------------------------------------------
create table public.service_commitments (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  contract_id uuid references public.amc_contracts(id) on delete cascade,
  warranty_id uuid references public.warranties(id) on delete cascade,
  visit_no integer not null check (visit_no > 0),
  original_due_date date not null,
  current_due_date date not null,
  ticket_id uuid references public.service_tickets(id) on delete set null,
  status text not null default 'pending' check (status in ('pending', 'completed', 'cancelled', 'not_scheduled')),
  actual_service_date date,
  completed_at timestamptz,
  cancelled_at timestamptz,
  cancel_reason text,
  -- a warranty visit done on the same trip as an AMC visit of the same product: one job, one trip ("AMC + Warranty")
  covered_by_commitment_id uuid unique references public.service_commitments(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint service_commitments_one_parent check (num_nonnulls(contract_id, warranty_id) = 1),
  constraint service_commitments_covered_is_warranty check (covered_by_commitment_id is null or warranty_id is not null),
  constraint service_commitments_actual_when_done check ((status = 'completed') = (actual_service_date is not null)),
  unique (contract_id, visit_no),
  unique (warranty_id, visit_no)
);
create index service_commitments_due_idx on public.service_commitments (org_id, status, current_due_date);
create index service_commitments_ticket_idx on public.service_commitments (ticket_id);

create table public.service_commitment_delays (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  commitment_id uuid not null references public.service_commitments(id) on delete cascade,
  from_date date not null,
  to_date date not null,
  reason text not null,
  source text not null check (source in ('staff', 'technician', 'customer', 'carry_over', 'system')),
  actor_id uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default clock_timestamp()
);
create index service_commitment_delays_commitment_idx on public.service_commitment_delays (commitment_id, created_at);

alter table public.service_commitments enable row level security;
alter table public.service_commitment_delays enable row level security;
create policy service_commitments_select_staff on public.service_commitments for select to authenticated
  using (org_id = (select public.current_org_id()) and (select public.is_staff()));
create policy service_commitment_delays_select_staff on public.service_commitment_delays for select to authenticated
  using (org_id = (select public.current_org_id()) and (select public.is_staff()));
revoke all on public.service_commitments, public.service_commitment_delays from anon, authenticated;
grant select on public.service_commitments, public.service_commitment_delays to authenticated;

create trigger set_updated_at before update on public.service_commitments
  for each row execute function public.set_updated_at();

-- 2. the promise cannot be rewritten, the move log cannot be edited ----------------------------------------------------------
create function public._trg_service_commitment_immutable()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  raise exception 'service_commitments: the original date and the visit it belongs to can never be changed';
end $$;
create trigger aa_immutable before update on public.service_commitments
  for each row when (
    new.original_due_date is distinct from old.original_due_date or new.visit_no is distinct from old.visit_no
    or new.contract_id is distinct from old.contract_id or new.warranty_id is distinct from old.warranty_id
    or new.org_id is distinct from old.org_id)
  execute function public._trg_service_commitment_immutable();

create function public._trg_service_commitment_delay_append_only()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  -- depth > 1: a foreign key acting (the customer or organisation is deleted, or the staff member who made the move)
  if tg_op = 'DELETE' and pg_trigger_depth() > 1 then return old; end if;
  if tg_op = 'UPDATE' and pg_trigger_depth() > 1 and new.actor_id is null
     and (to_jsonb(new) - 'actor_id') = (to_jsonb(old) - 'actor_id') then return new; end if;
  raise exception 'service_commitment_delays is append-only (% refused)', tg_op;
end $$;
create trigger append_only before update or delete on public.service_commitment_delays
  for each row execute function public._trg_service_commitment_delay_append_only();
create trigger append_only_truncate before truncate on public.service_commitment_delays
  for each statement execute function public._trg_service_commitment_delay_append_only();

-- 3. helpers -----------------------------------------------------------------------------------------------------------------
create function public._service_ledger_error(p_org uuid, p_where text, p_ref uuid, p_error text)
returns void language sql security definer set search_path = public, pg_temp as $$
  insert into public.notifications (org_id, role, type, title, body, ref_id)
  values (p_org, 'master', 'service_ledger_error', 'Service history was not updated',
          format('%s: %s. Please check this visit in the service history.', p_where, left(p_error, 200)), p_ref)
$$;

-- the job's outcome -> the promise(s) it serves
create function public._service_commitment_apply_status(p_ticket public.service_tickets)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if p_ticket.status = 'completed' then
    update public.service_commitments
       set status = 'completed', completed_at = now(), cancelled_at = null, cancel_reason = null,
           actual_service_date = (coalesce((select max(v.timer_end) from public.service_visits v where v.ticket_id = p_ticket.id), now())
                                  at time zone 'Asia/Kolkata')::date
     where ticket_id = p_ticket.id and status <> 'completed';
  elsif p_ticket.status = 'cancelled' then
    update public.service_commitments
       set status = 'cancelled', cancelled_at = now(), cancel_reason = p_ticket.cancellation_reason,
           completed_at = null, actual_service_date = null
     where ticket_id = p_ticket.id and status <> 'cancelled';
  else -- open again (reopened or corrected). 'converted' to a sale: the visit was not done, so it stays owed
    update public.service_commitments
       set status = 'pending', completed_at = null, actual_service_date = null, cancelled_at = null, cancel_reason = null
     where ticket_id = p_ticket.id and status in ('completed', 'cancelled');
  end if;
end $$;

-- a job's date -> the promise: moves it, links a new job to a waiting promise, or records a new promise
create function public._service_commitment_sync(p_ticket_id uuid, p_at timestamptz)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t public.service_tickets;
  v_date date := (p_at at time zone 'Asia/Kolkata')::date;
  v_no integer;
  v_contract uuid;
  v_warranty uuid;
begin
  if v_date is null then return; end if;
  update public.service_commitments set current_due_date = v_date
   where ticket_id = p_ticket_id and status = 'pending' and current_due_date <> v_date;
  if exists (select 1 from public.service_commitments where ticket_id = p_ticket_id) then return; end if;

  select * into t from public.service_tickets where id = p_ticket_id;
  v_contract := case when t.type::text = 'amc' then t.contract_id end;
  v_warranty := case when t.type::text = 'warranty' then t.warranty_id end;
  if v_contract is null and v_warranty is null then return; end if;

  -- warranty sales and app renewals do not fill visit_no; their number is in the title ("... service 2 of 4")
  v_no := coalesce(t.visit_no, substring(t.name_of_complaint from ' scheduled service (\d{1,4}) of ')::integer);
  if v_no is not null then
    update public.service_commitments set ticket_id = p_ticket_id, current_due_date = v_date
     where (contract_id = v_contract or warranty_id = v_warranty) and visit_no = v_no and status = 'pending' and ticket_id is null;
    if found or exists (select 1 from public.service_commitments
                         where (contract_id = v_contract or warranty_id = v_warranty) and visit_no = v_no) then
      return;
    end if;
  else
    select coalesce(max(visit_no), 0) + 1 into v_no from public.service_commitments
     where contract_id = v_contract or warranty_id = v_warranty;
  end if;
  insert into public.service_commitments (org_id, contract_id, warranty_id, visit_no, original_due_date, current_due_date, ticket_id)
  values (t.org_id, v_contract, v_warranty, v_no, v_date, v_date, p_ticket_id);
end $$;

-- promised visits that have no row yet (back-dated sale, or no job was ever made), by the same date rules as the sale
create function public._service_commitment_fill(p_contract_id uuid, p_warranty_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  p record;
  v_months integer;
  v_total integer;
  v_date date;
  v_sold date;
begin
  if p_contract_id is not null then
    select c.org_id, c.start_date, c.expiry_date, c.created_at, coalesce(pl.visits_per_year, 0) as per_year into p
      from public.amc_contracts c join public.amc_plans pl on pl.id = c.plan_id where c.id = p_contract_id;
  else
    select w.org_id, w.start_date, w.expiry_date, w.created_at, 4 as per_year into p
      from public.warranties w where w.id = p_warranty_id;
  end if;
  if p.org_id is null or p.expiry_date is null then return; end if;

  v_months := extract(year from age(p.expiry_date, p.start_date)) * 12 + extract(month from age(p.expiry_date, p.start_date));
  v_total := case when p_contract_id is not null then round(v_months * p.per_year / 12.0) else floor(v_months / 3.0) end;
  v_sold := (p.created_at at time zone 'Asia/Kolkata')::date;

  for k in 1..v_total loop
    v_date := case when p_contract_id is not null then public._amc_visit_date(p.start_date, p.per_year, k)
                   else (p.start_date + make_interval(months => 3 * k))::date end;
    exit when v_date > p.expiry_date;
    v_date := public._visit_working_day(p.org_id, v_date);
    -- sold after closing time: the first visit is the next working day
    if v_date = v_sold and (p.created_at at time zone 'Asia/Kolkata')::time >= public._visit_window_to(p.org_id) then
      v_date := public.lead_next_working_day(p.org_id, v_date);
    end if;
    insert into public.service_commitments (org_id, contract_id, warranty_id, visit_no, original_due_date, current_due_date, status)
    values (p.org_id, p_contract_id, p_warranty_id, k, v_date, v_date, case when v_date < v_sold then 'not_scheduled' else 'pending' end)
    on conflict do nothing;
  end loop;
end $$;

-- owner decision D7: an AMC visit and a warranty visit of the same product within 15 days are one trip. The AMC pairs with ONE
-- warranty (two warranties = two units): the one sold with it, else one no other AMC already covers.
create function public._service_commitment_pair(p_contract_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c public.amc_contracts;
  v_warranty uuid;
  a record;
  w record;
begin
  select * into c from public.amc_contracts where id = p_contract_id;
  if c.id is null or c.cancelled_at is not null then return; end if;
  select x.id into v_warranty from public.warranties x
   where x.org_id = c.org_id and x.customer_id = c.customer_id and x.product_id = c.product_id and x.voided_at is null
     and x.created_at <= c.created_at and x.expiry_date >= c.start_date
   order by (x.created_at = c.created_at) desc,
            exists (select 1 from public.service_commitments s where s.warranty_id = x.id
                     and s.covered_by_commitment_id is not null and s.original_due_date >= c.start_date),
            x.start_date desc, x.id
   limit 1;
  if v_warranty is null then return; end if;

  for a in select * from public.service_commitments where contract_id = c.id and status = 'pending' order by visit_no for update loop
    select s.id, s.ticket_id into w
      from public.service_commitments s left join public.service_tickets t on t.id = s.ticket_id
     where s.warranty_id = v_warranty and s.status = 'pending' and s.covered_by_commitment_id is null
       and abs(s.original_due_date - a.original_due_date) <= 15
       and (t.id is null or t.status in ('open', 'assigned'))
     order by abs(s.original_due_date - a.original_due_date), s.visit_no
     limit 1 for update of s;
    continue when w.id is null;
    update public.service_commitments
       set covered_by_commitment_id = a.id, ticket_id = a.ticket_id, current_due_date = a.current_due_date
     where id = w.id;
    if w.ticket_id is not null then -- the second job card for the same trip
      update public.service_tickets
         set status = 'cancelled', cancellation_reason = 'Done together with the AMC service', cancelled_at = now(), cancelled_by = auth.uid()
       where id = w.ticket_id;
      update public.appointments set status = 'cancelled', technician_id = null
       where ticket_id = w.ticket_id and status in ('scheduled', 'in_progress');
      update public.notifications set is_read = true
       where type = 'ticket_unassigned' and ref_id = w.ticket_id and is_read = false;
    end if;
  end loop;
end $$;

-- 4. triggers that feed the ledger ---------------------------------------------------------------------------------------------
create function public._trg_service_commitment_appointment()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public._service_commitment_sync(new.ticket_id, new.scheduled_at);
  return null;
exception when others then
  perform public._service_ledger_error(new.org_id, 'Visit date', new.ticket_id, sqlerrm);
  return null;
end $$;
-- "yy": before zz_amc_visit_rescheduled re-assigns the visit
create trigger yy_service_commitment_insert after insert on public.appointments
  for each row when (new.scheduled_at is not null) execute function public._trg_service_commitment_appointment();
create trigger yy_service_commitment_move after update of scheduled_at on public.appointments
  for each row when (new.scheduled_at is distinct from old.scheduled_at) execute function public._trg_service_commitment_appointment();

create function public._trg_service_commitment_ticket()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public._service_commitment_apply_status(new);
  return null;
exception when others then
  perform public._service_ledger_error(new.org_id, 'Visit status', new.id, sqlerrm);
  return null;
end $$;
create trigger yy_service_commitment_status after update of status on public.service_tickets
  for each row when (new.status is distinct from old.status) execute function public._trg_service_commitment_ticket();

create function public._trg_service_commitment_contract_cancelled()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_freed integer;
begin
  -- warranty visits that were riding on this AMC are still owed: they come back without a job
  update public.service_commitments s
     set covered_by_commitment_id = null, ticket_id = null, status = 'pending', cancelled_at = null, cancel_reason = null
   where s.covered_by_commitment_id in (select id from public.service_commitments where contract_id = new.id)
     and (s.status = 'pending' or (s.status = 'cancelled' and s.cancelled_at = now())) -- cancelled by this same action
     and exists (select 1 from public.warranties w where w.id = s.warranty_id and w.voided_at is null);
  get diagnostics v_freed = row_count;
  update public.service_commitments
     set status = 'cancelled', cancelled_at = now(), cancel_reason = 'AMC contract cancelled: ' || coalesce(new.cancel_reason, '')
   where contract_id = new.id and status = 'pending';
  if v_freed > 0 then
    insert into public.notifications (org_id, role, type, title, body, ref_id)
    values (new.org_id, 'operation_admin', 'service_visit_no_job', 'Warranty visits need a job',
            format('An AMC was cancelled. %s warranty visit(s) were to be done with it and now have no job.', v_freed), new.id);
  end if;
  return null;
exception when others then
  perform public._service_ledger_error(new.org_id, 'AMC cancellation', new.id, sqlerrm);
  return null;
end $$;
create trigger yy_service_commitment_cancel after update of cancelled_at on public.amc_contracts
  for each row when (old.cancelled_at is null and new.cancelled_at is not null)
  execute function public._trg_service_commitment_contract_cancelled();

create function public._trg_service_commitment_warranty_voided()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.service_commitments
     set status = 'cancelled', cancelled_at = now(), cancel_reason = 'Warranty cancelled: ' || coalesce(new.void_reason, ''),
         ticket_id = case when covered_by_commitment_id is null then ticket_id end, covered_by_commitment_id = null
   where warranty_id = new.id and status = 'pending';
  return null;
exception when others then
  perform public._service_ledger_error(new.org_id, 'Warranty cancellation', new.id, sqlerrm);
  return null;
end $$;
create trigger yy_service_commitment_void after update of voided_at on public.warranties
  for each row when (old.voided_at is null and new.voided_at is not null)
  execute function public._trg_service_commitment_warranty_voided();

-- at the end of the sale (deferred, so every job already exists): missing promises, then the AMC + warranty pairing
create function public._trg_service_commitment_sold()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_table_name = 'amc_contracts' then
    perform public._service_commitment_fill(new.id, null);
    perform public._service_commitment_pair(new.id);
  else
    perform public._service_commitment_fill(null, new.id);
  end if;
  return null;
exception when others then
  perform public._service_ledger_error(new.org_id, 'New sale', new.id, sqlerrm);
  return null;
end $$;
create constraint trigger zz_service_commitment_sold after insert on public.amc_contracts
  deferrable initially deferred for each row execute function public._trg_service_commitment_sold();
create constraint trigger zz_service_commitment_sold after insert on public.warranties
  deferrable initially deferred for each row execute function public._trg_service_commitment_sold();

-- 5. every move is logged with its reason, whoever moved it -----------------------------------------------------------------------
-- Deferred: a passed job writes its reason just after it moves the date. The reason is looked up in the same transaction.
create function public._trg_service_commitment_log_move()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_reason text := nullif(current_setting('app.visit_move_reason', true), '');
  v_source text;
  v_role text := public.current_role()::text;
begin
  if new.covered_by_commitment_id is distinct from old.covered_by_commitment_id then
    v_reason := 'Done together with the AMC service';
    v_source := 'system';
  elsif v_reason is not null then
    v_source := case when v_role = 'technician' then 'technician' else 'staff' end;
  else
    select replace(p.reason, '_', ' ') || coalesce(': ' || p.note, ''),
           case when p.auto then 'carry_over'
                when p.reason in ('customer_unavailable', 'customer_asked_later', 'customer_cancelled') then 'customer'
                else 'technician' end
      into v_reason, v_source
      from public.appointment_passes p where p.ticket_id = new.ticket_id and p.created_at = now() limit 1;
    if v_reason is null then
      select replace(c.reason, '_', ' ') || coalesce(': ' || c.note, ''),
             case c.reason when 'customer_followup' then 'customer' else 'technician' end
        into v_reason, v_source
        from public.appointment_availability_calls c join public.appointments a on a.id = c.appointment_id
       where a.ticket_id = new.ticket_id and c.created_at = now() limit 1;
    end if;
  end if;
  insert into public.service_commitment_delays (org_id, commitment_id, from_date, to_date, reason, source, actor_id)
  select new.org_id, new.id, old.current_due_date, new.current_due_date, coalesce(v_reason, 'No reason recorded'),
         coalesce(v_source, case when v_role = 'customer' then 'customer' when v_role = 'technician' then 'technician'
                                 when v_role is not null then 'staff' else 'system' end),
         (select id from public.profiles where id = auth.uid())
   where exists (select 1 from public.service_commitments where id = new.id);
  return null;
exception when others then
  perform public._service_ledger_error(new.org_id, 'Visit move', new.ticket_id, sqlerrm);
  return null;
end $$;
create constraint trigger service_commitment_log_move after update of current_due_date on public.service_commitments
  deferrable initially deferred for each row when (new.current_due_date is distinct from old.current_due_date)
  execute function public._trg_service_commitment_log_move();

-- a signed-in user cannot move a promised visit behind the ledger's back (functions run as their owner and are not affected)
create function public._trg_guard_visit_date()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if current_user in ('authenticated', 'anon') and pg_trigger_depth() = 1
     and exists (select 1 from public.service_commitments where ticket_id = new.ticket_id) then
    raise exception 'This is a promised AMC or warranty visit. Change its date with a reason.';
  end if;
  return new;
end $$;
create trigger ab_guard_visit_date before update of scheduled_at on public.appointments
  for each row when (new.scheduled_at is distinct from old.scheduled_at) execute function public._trg_guard_visit_date();

-- 6. actions -------------------------------------------------------------------------------------------------------------------
-- the visit an action works on: a warranty visit done with an AMC visit follows the AMC one. Locks it.
create function public._service_commitment_for_action(p_commitment_id uuid)
returns public.service_commitments language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.service_commitments;
begin
  select s.* into r from public.service_commitments s
   where s.id = (select coalesce(x.covered_by_commitment_id, x.id) from public.service_commitments x
                  where x.id = p_commitment_id and x.org_id = public.current_org_id())
   for update;
  if r.id is null then raise exception 'This visit was not found.'; end if;
  if exists (select 1 from public.amc_contracts where id = r.contract_id and cancelled_at is not null)
     or exists (select 1 from public.warranties where id = r.warranty_id and voided_at is not null) then
    raise exception 'This AMC or warranty was cancelled.';
  end if;
  if r.status = 'completed' then raise exception 'This visit is already done.'; end if;
  return r;
end $$;

-- also brings back a cancelled or never-scheduled visit: give it a date, then create its job
create function public.reschedule_service_visit(p_commitment_id uuid, p_new_date date, p_reason text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r public.service_commitments;
  v_status text;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if auth.uid() is null then raise exception 'reschedule_service_visit: please sign in'; end if;
  r := public._service_commitment_for_action(p_commitment_id);
  if not (public.is_ops_staff() or exists (
       select 1 from public.appointments a where a.ticket_id = r.ticket_id and a.status = 'scheduled'
          and a.technician_id = public.current_technician_id())) then
    raise exception 'Only the office or the assigned technician can move this visit.';
  end if;
  if v_reason is null then raise exception 'Give a reason for changing the date.'; end if;
  if length(v_reason) > 500 then raise exception 'The reason is too long.'; end if;
  if p_new_date is null or p_new_date < (now() at time zone 'Asia/Kolkata')::date then
    raise exception 'Choose today or a later date.';
  end if;
  if public._visit_working_day(r.org_id, p_new_date) <> p_new_date then
    raise exception 'That is not a working day. Choose another day.';
  end if;
  select t.status::text into v_status from public.service_tickets t where t.id = r.ticket_id;
  if v_status = 'in_progress' then raise exception 'The technician has already started this job.'; end if;

  perform set_config('app.visit_move_reason', v_reason, true);
  if r.status = 'pending' and v_status in ('open', 'assigned') then
    update public.appointments
       set scheduled_at = (p_new_date + coalesce((scheduled_at at time zone 'Asia/Kolkata')::time, public._visit_window_from(r.org_id)))
                          at time zone 'Asia/Kolkata',
           rescheduled_from_date = r.current_due_date, confirmation_called_at = null
     where ticket_id = r.ticket_id and status = 'scheduled' and p_new_date <> r.current_due_date;
  else
    update public.service_commitments
       set status = 'pending', current_due_date = p_new_date, cancelled_at = null, cancel_reason = null, ticket_id = null
     where (id = r.id or covered_by_commitment_id = r.id) and status <> 'completed';
  end if;
end $$;

create function public.create_service_visit_job(p_commitment_id uuid)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r public.service_commitments;
  p record;
  v_ticket uuid;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_total integer;
begin
  if not public.is_ops_staff() then raise exception 'Only the master or operations can create a job for a visit.'; end if;
  r := public._service_commitment_for_action(p_commitment_id);
  if r.status <> 'pending' then raise exception 'Give this visit a date first.'; end if;
  if r.current_due_date < v_today then raise exception 'This visit is overdue. Give it a new date first.'; end if;
  if exists (select 1 from public.service_tickets where id = r.ticket_id and status in ('open', 'assigned', 'in_progress')) then
    raise exception 'This visit already has a job.';
  end if;

  select x.customer_id, x.product_id, x.label, x.nature into p from (
    select c.customer_id, c.product_id, 'AMC' as label, pl.name as nature
      from public.amc_contracts c left join public.amc_plans pl on pl.id = c.plan_id where c.id = r.contract_id
    union all
    select w.customer_id, w.product_id, 'Warranty', 'Warranty scheduled service' from public.warranties w where w.id = r.warranty_id) x;
  select max(visit_no) into v_total from public.service_commitments where contract_id = r.contract_id or warranty_id = r.warranty_id;

  update public.service_commitments set ticket_id = null where id = r.id or covered_by_commitment_id = r.id;
  -- one job per contract and visit number: the closed job gives its number up (its title still says which visit it was)
  update public.service_tickets set visit_no = null
   where contract_id = r.contract_id and visit_no = r.visit_no and status in ('completed', 'cancelled', 'converted');
  insert into public.service_tickets (org_id, customer_id, address_id, product_id, name_of_complaint, nature_of_complaint,
                                      type, priority, status, channel, contract_id, warranty_id, visit_no)
  values (r.org_id, p.customer_id, (select id from public.addresses where customer_id = p.customer_id and is_primary limit 1), p.product_id,
          format('%s scheduled service %s of %s', p.label, r.visit_no, v_total), p.nature,
          lower(p.label)::public.ticket_type, 'normal', 'open', 'walk_in', r.contract_id, r.warranty_id, r.visit_no)
  returning id into v_ticket;
  -- the trigger links the new job to this visit
  insert into public.appointments (org_id, ticket_id, mode, scheduled_at, available_from, available_to, status)
  values (r.org_id, v_ticket, 'datetime', greatest(public._visit_start_ts(r.org_id, r.current_due_date), now()),
          public._visit_window_from(r.org_id), public._visit_window_to(r.org_id), 'scheduled');
  update public.service_commitments set ticket_id = v_ticket where covered_by_commitment_id = r.id and status = 'pending';
  if not exists (select 1 from public.service_commitments where id = r.id and ticket_id = v_ticket) then
    raise exception 'The job could not be linked to the visit. Nothing was saved.';
  end if;

  -- same as at sale: inside the window the engine assigns now, later visits wait for the daily job
  if r.current_due_date <= v_today + coalesce((select amc_assign_window_days from public.settings where org_id = r.org_id), 7) then
    begin
      perform public._auto_assign_ticket_internal(v_ticket, r.org_id, p_skip_rating_logic => true);
    exception when others then
      insert into public.notifications (org_id, role, type, title, body, ref_id)
      values (r.org_id, 'operation_admin', 'ticket_unassigned', 'Ticket needs manual assignment',
              format('%s visit %s could not be auto-assigned (%s). Please assign it.', p.label, r.visit_no, left(sqlerrm, 120)), v_ticket);
    end;
  end if;
  return v_ticket;
end $$;

-- 7. a promised visit's open job is cancelled with a reason, not deleted (body otherwise as live 2026-12-26)
do $$ begin
  if not exists (select 1 from pg_proc where oid = 'public.delete_service_ticket(uuid)'::regprocedure
                  and prosrc ~ 'ticket has a service visit with a recorded charge' and prosrc !~ 'service_commitments') then
    raise exception 'ABORT: delete_service_ticket is not the version this migration expects';
  end if;
end $$;
create or replace function public.delete_service_ticket(p_ticket_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ticket service_tickets;
  v_charged_visit_id uuid;
begin
  if not public.is_ops_staff() then
    raise exception 'delete_service_ticket: only master or operation_admin may delete a ticket';
  end if;

  select * into v_ticket from public.service_tickets where id = p_ticket_id;
  if v_ticket.id is null then
    raise exception 'delete_service_ticket: ticket % not found', p_ticket_id;
  end if;
  if v_ticket.org_id is distinct from public.current_org_id() then
    raise exception 'delete_service_ticket: org mismatch';
  end if;

  if v_ticket.invoice_id is not null then
    raise exception 'delete_service_ticket: ticket has invoice % attached and cannot be hard-deleted — cancel it instead', v_ticket.invoice_id;
  end if;

  select id into v_charged_visit_id
  from public.service_visits
  where ticket_id = p_ticket_id and service_charge > 0
  limit 1;
  if v_charged_visit_id is not null then
    raise exception 'delete_service_ticket: ticket has a service visit with a recorded charge and cannot be hard-deleted — cancel it instead';
  end if;

  if exists (select 1 from public.service_commitments where ticket_id = p_ticket_id and status = 'pending') then
    raise exception 'delete_service_ticket: this job is a promised AMC or warranty visit and cannot be deleted — cancel it with a reason instead';
  end if;

  -- appointments / service_visits (and their sop_steps / spares_used /
  -- ro_checklists / ratings children) all reference service_tickets with
  -- `on delete cascade` (20260701090600_service.sql) — a plain delete here
  -- is enough.
  delete from public.service_tickets where id = p_ticket_id;
end;
$$;

-- 8. grants: only the two actions are callable by signed-in users
do $$
declare f regprocedure;
begin
  for f in select oid::regprocedure from pg_proc where pronamespace = 'public'::regnamespace
            and (proname like '\_service\_commitment\_%' or proname like '\_trg\_service\_commitment\_%'
                 or proname in ('_service_ledger_error', '_trg_guard_visit_date', 'reschedule_service_visit', 'create_service_visit_job')) loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
end $$;
grant execute on function public.reschedule_service_visit(uuid, date, text) to authenticated;
grant execute on function public.create_service_visit_job(uuid) to authenticated;

-- 9. backfill: existing visit jobs first, then promised visits with no job, then the pairing. No job card is created.
-- Kept as a function-free block that can be re-run: it adds nothing the second time.
do $$
declare x record;
begin
  for x in select distinct on (a.ticket_id) a.ticket_id, a.scheduled_at from public.appointments a
             join public.service_tickets t on t.id = a.ticket_id
            where a.scheduled_at is not null and (t.contract_id is not null or t.warranty_id is not null)
            order by a.ticket_id, a.created_at desc loop
    perform public._service_commitment_sync(x.ticket_id, x.scheduled_at);
    perform public._service_commitment_apply_status(t) from public.service_tickets t where t.id = x.ticket_id;
  end loop;
  for x in select id from public.warranties where voided_at is null order by created_at loop
    perform public._service_commitment_fill(null, x.id);
  end loop;
  for x in select id from public.amc_contracts where cancelled_at is null order by created_at loop
    perform public._service_commitment_fill(x.id, null);
    perform public._service_commitment_pair(x.id);
  end loop;
end $$;
set constraints all immediate;
