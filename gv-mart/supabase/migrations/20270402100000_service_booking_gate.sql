-- Booking approval for AMC and warranty visits (build-docs/features/amc-booking-gate.md, feature 4). After 20270401100000.
--
-- No technician is sent to a promised visit until the office has called the customer and confirmed date and time, or picked a
-- technician by hand (which counts as the approval). Paid, installation, delivery, rental and rework jobs assign as before.

-- 1. booking state, on the visit that is really made (an AMC visit; a warranty visit riding on it follows) ----------------------
alter table public.service_commitments
  add column booking_status text not null default 'waiting' check (booking_status in ('waiting', 'call_ready', 'confirmed')),
  add column booking_requested_at timestamptz,  -- the customer tapped Book now
  add column confirmed_at timestamptz,
  add column confirmed_by uuid references public.profiles(id) on delete set null,
  add column last_outcome text,
  add column last_call_at timestamptz,
  add column no_answer_count integer not null default 0,
  -- a sales person reported it; the operations manager or the master confirms
  add column proposed_outcome text check (proposed_outcome in ('already_serviced', 'not_wanted')),
  add column proposed_date date,
  add column proposed_reason text;

update public.service_commitments s set booking_status = 'confirmed', confirmed_at = now()
 where s.status = 'pending' and s.covered_by_commitment_id is null
   and exists (select 1 from public.appointments a where a.ticket_id = s.ticket_id and a.status in ('scheduled', 'in_progress') and a.technician_id is not null);

create function public._visit_awaits_booking(p_ticket_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.service_commitments
                  where ticket_id = p_ticket_id and status = 'pending' and covered_by_commitment_id is null and booking_status <> 'confirmed')
$$;

-- 2. live functions changed in place: each edit must match exactly once, else nothing is applied -----------------------------------
create function pg_temp.patch(p_fn regprocedure, p_old text, p_new text) returns void language plpgsql as $f$
declare d text := replace(pg_get_functiondef(p_fn), E'\r', '');
begin
  if (length(d) - length(replace(d, p_old, ''))) <> length(p_old) then raise exception 'ABORT: % is not the version this migration expects', p_fn; end if;
  execute replace(d, p_old, p_new);
end $f$;

-- the engine never picks a technician for an unconfirmed visit, whoever calls it (sale, daily job, reschedule, button)
select pg_temp.patch('public._auto_assign_ticket_internal(uuid,uuid,boolean)',
$o$  -- F5 late binding: a visit dated beyond$o$,
$n$  if public._visit_awaits_booking(p_ticket_id) then  -- BOOKING GATE: the office confirms with the customer first
    return jsonb_build_object('assigned', false, 'reason_key', 'service.assign.awaitingConfirmation');
  end if;

  -- F5 late binding: a visit dated beyond$n$);
-- nor does the "next job" pull at check-in, after a job or on the 5-minute tick
select pg_temp.patch('public._auto_assign_next_ticket_to_technician(uuid,uuid)',
$o$    and public._ticket_is_test(st.id) = v_tech.is_test -- F6 test/real split
$o$,
$n$    and public._ticket_is_test(st.id) = v_tech.is_test -- F6 test/real split
    and not public._visit_awaits_booking(st.id) -- BOOKING GATE
$n$);
-- the call task already asks for this customer: no second "needs manual follow-up" alert
select pg_temp.patch('public.resolve_stale_bookings(uuid)',
$o$      and st.status = 'open'
$o$,
$n$      and st.status = 'open'
      and not public._visit_awaits_booking(st.id) -- BOOKING GATE
$n$);
-- a confirmed visit needs no call, and its task stays with whoever does the job
select pg_temp.patch('public._amc_daily_run(uuid,date)',
$o$v.status = 'pending' and v.covered_by_commitment_id is null
$o$,
$n$v.status = 'pending' and v.covered_by_commitment_id is null and v.booking_status <> 'confirmed'
$n$);
select pg_temp.patch('public._amc_daily_run(uuid,date)',
$o$and (p.id is null or not public._amc_can_take_calls(p))
$o$,
$n$and (p.id is null or not public._amc_can_take_calls(p))
       and not exists (select 1 from public.service_commitments b where t.ref_type = 'service_visit' and b.id = t.ref_id and b.booking_status = 'confirmed')
$n$);
-- the task of a confirmed visit goes to the technician; by hand it cannot be given to one
select pg_temp.patch('public._trg_guard_amc_renewal_task()',
$o$  if new.assignee_id is not null and (tg_op = 'INSERT'$o$,
$n$  if v_client and new.ref_type = 'service_visit' and new.assignee_id is distinct from old.assignee_id
     and exists (select 1 from public.service_commitments s where s.id = new.ref_id and s.booking_status = 'confirmed') then
    raise exception 'tasks: this visit is booked, change the technician on the job instead';
  end if;
  if (v_client or new.ref_type = 'amc_renewal') and new.assignee_id is not null and (tg_op = 'INSERT'$n$);

-- the checks of a manual assignment (busy, exemption, test/real), shared with the approval
do $do$
declare d text := replace(pg_get_functiondef('public.assign_ticket_technician(uuid,uuid,boolean)'::regprocedure), E'\r', '');
  v_check text := $o$  if not public.is_ops_staff() then
    raise exception 'assign_ticket_technician: only master or operation_admin may assign';
  end if;

$o$;
begin
  if strpos(d, v_check) = 0 or strpos(d, 'FUNCTION public.assign_ticket_technician(') = 0 then raise exception 'ABORT: assign_ticket_technician is not the version this migration expects'; end if;
  execute replace(replace(d, v_check, ''), 'FUNCTION public.assign_ticket_technician(', 'FUNCTION public._assign_ticket_technician_internal(');
end $do$;
create or replace function public.assign_ticket_technician(p_appointment_id uuid, p_technician_id uuid, p_force boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not public.is_ops_staff() then
    raise exception 'assign_ticket_technician: only master or operation_admin may assign';
  end if;
  return public._assign_ticket_technician_internal(p_appointment_id, p_technician_id, p_force);
end $$;

-- 3. the task follows the booking ---------------------------------------------------------------------------------------------------
-- confirmed: the technician of the job, else the operations manager. Not confirmed: a person who makes calls.
create function public._visit_task_person(p_commitment uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare s public.service_commitments; t public.tasks; v uuid; v_by uuid;
begin
  select * into s from public.service_commitments where id = p_commitment;
  select * into t from public.tasks where ref_type = 'service_visit' and ref_id = p_commitment and status = 'open';
  if t.id is null or s.status <> 'pending' then return; end if;
  if s.booking_status = 'confirmed' then
    select k.profile_id into v from public.appointments a join public.technicians k on k.id = a.technician_id
     where a.ticket_id = s.ticket_id and a.status in ('scheduled', 'in_progress') order by a.created_at desc limit 1;
    v := coalesce(v, public._amc_office_person(s.org_id));
  elsif t.assignee_id is null or exists (select 1 from public.profiles p where p.id = t.assignee_id and p.role = 'technician') then
    v := public._amc_call_pick(s.org_id, public._amc_task_customer('service_visit', s.id), t.due_date);
  end if;
  if v is null or v = t.assignee_id then return; end if;
  update public.tasks set assignee_id = v, assigned_by = auth.uid() where id = t.id;
  -- the technician already gets "New job assigned" for the same visit
  if s.booking_status = 'confirmed' then
    delete from public.notifications where org_id = s.org_id and user_id = v and type = 'task_assigned' and ref_id = t.id and created_at = now()
       and exists (select 1 from public.profiles p where p.id = v and p.role = 'technician');
  end if;
end $$;

-- a technician on the job = confirmed. The engine cannot get here for an unconfirmed visit, so this is an approval or a manual choice.
create function public._trg_visit_technician() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid;
begin
  select id into v_id from public.service_commitments where ticket_id = new.ticket_id and status = 'pending' and covered_by_commitment_id is null;
  if v_id is null or new.status not in ('scheduled', 'in_progress') then return null; end if;
  if new.technician_id is not null then
    update public.service_commitments
       set booking_status = 'confirmed', confirmed_at = now(), confirmed_by = (select id from public.profiles where id = auth.uid()),
           proposed_outcome = null, proposed_date = null, proposed_reason = null
     where id = v_id and booking_status <> 'confirmed';
  end if;
  return null;
exception when others then
  perform public._service_ledger_error(new.org_id, 'Visit booking', new.ticket_id, sqlerrm);
  return null;
end $$;
create trigger yz_visit_technician after update of technician_id on public.appointments
  for each row when (new.technician_id is distinct from old.technician_id) execute function public._trg_visit_technician();

-- the task changes hands once, at the end (deferred): an approval or a hand-over passes through steps nobody has to hear about
create function public._trg_visit_technician_task() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public._visit_task_person(id) from public.service_commitments where ticket_id = new.ticket_id and status = 'pending' and covered_by_commitment_id is null;
  return null;
exception when others then
  perform public._service_ledger_error(new.org_id, 'Visit booking', new.ticket_id, sqlerrm);
  return null;
end $$;
create constraint trigger zz_visit_technician_task after update of technician_id on public.appointments
  deferrable initially deferred for each row when (new.technician_id is distinct from old.technician_id) execute function public._trg_visit_technician_task();

-- moved, brought back or given a new job while no technician has it: the customer has to confirm again
create function public._trg_visit_booking_reset() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from public.appointments a where a.ticket_id = new.ticket_id and a.status in ('scheduled', 'in_progress') and a.technician_id is not null) then
    new.booking_status := 'waiting'; new.confirmed_at := null; new.confirmed_by := null;
  end if;
  return new;
end $$;
create trigger ab_booking_reset before update on public.service_commitments
  for each row when (old.booking_status = 'confirmed' and new.booking_status = 'confirmed' and new.status = 'pending'
                     and (new.current_due_date is distinct from old.current_due_date or new.status is distinct from old.status or new.ticket_id is distinct from old.ticket_id))
  execute function public._trg_visit_booking_reset();

create function public._trg_visit_booking_task() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public._visit_task_person(new.id);
  return null;
exception when others then
  perform public._service_ledger_error(new.org_id, 'Visit booking', new.id, sqlerrm);
  return null;
end $$;
create constraint trigger zzz_booking_task after update of booking_status on public.service_commitments
  deferrable initially deferred for each row when (new.booking_status is distinct from old.booking_status) execute function public._trg_visit_booking_task();

-- a visit due within the next days gets its call at once, not only after midnight (an AMC starts with a visit on the first day)
create function public._trg_visit_first_call() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare s public.service_commitments; v_today date := (now() at time zone 'Asia/Kolkata')::date; v_customer uuid;
begin
  select * into s from public.service_commitments where id = new.id;
  if s.id is null or s.status <> 'pending' or s.covered_by_commitment_id is not null or s.booking_status = 'confirmed'
     or s.current_due_date > v_today + coalesce((select amc_service_call_days from public.settings where org_id = s.org_id), 3)
     or exists (select 1 from public.tasks where ref_type = 'service_visit' and ref_id = s.id) then return null; end if;
  v_customer := public._amc_task_customer('service_visit', s.id);
  if public.is_test_customer(v_customer) then return null; end if;
  perform public._amc_service_task(s.id, greatest(s.current_due_date, v_today), null, public._amc_call_pick(s.org_id, v_customer, s.current_due_date), s.current_due_date);
  return null;
exception when others then
  perform public._service_ledger_error(new.org_id, 'Service call task', new.id, sqlerrm);
  return null;
end $$;
create constraint trigger zz_visit_first_call after insert on public.service_commitments
  deferrable initially deferred for each row execute function public._trg_visit_first_call();

-- 4. moving a visit and making its job, without the role check (the callers check) ------------------------------------------------------
create function public._move_service_visit(r public.service_commitments, p_new_date date, p_reason text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_status text; v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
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

create or replace function public.reschedule_service_visit(p_commitment_id uuid, p_new_date date, p_reason text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.service_commitments;
begin
  if auth.uid() is null then raise exception 'reschedule_service_visit: please sign in'; end if;
  r := public._service_commitment_for_action(p_commitment_id);
  if not (public.is_ops_staff() or exists (
       select 1 from public.appointments a where a.ticket_id = r.ticket_id and a.status = 'scheduled'
          and a.technician_id = public.current_technician_id())) then
    raise exception 'Only the office or the assigned technician can move this visit.';
  end if;
  perform public._move_service_visit(r, p_new_date, p_reason);
end $$;

-- the job is made without a technician: the approval, or a person on the Service page, gives it one
create function public._create_service_visit_job(p_commitment_id uuid)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r public.service_commitments;
  p record;
  v_ticket uuid;
  v_total integer;
begin
  r := public._service_commitment_for_action(p_commitment_id);
  if r.status <> 'pending' then raise exception 'Give this visit a date first.'; end if;
  if r.current_due_date < (now() at time zone 'Asia/Kolkata')::date then raise exception 'This visit is overdue. Give it a new date first.'; end if;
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
  return v_ticket;
end $$;
create or replace function public.create_service_visit_job(p_commitment_id uuid)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_ops_staff() then raise exception 'Only the master or operations can create a job for a visit.'; end if;
  return public._create_service_visit_job(p_commitment_id);
end $$;

-- 5. actions ----------------------------------------------------------------------------------------------------------------------------
-- the visit, locked, for the person who has its call, the operations manager or the master
create function public._service_visit_for_call(p_commitment_id uuid) returns public.service_commitments
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.service_commitments;
begin
  if auth.uid() is null then raise exception 'Please sign in.'; end if;
  r := public._service_commitment_for_action(p_commitment_id);
  if not (public.is_ops_staff() or (public.is_sales_staff()
          and exists (select 1 from public.tasks t where t.ref_type = 'service_visit' and t.ref_id = r.id and t.status = 'open' and t.assignee_id = auth.uid()))) then
    raise exception 'Only the person this call belongs to, the operations manager or the master can save a result.';
  end if;
  if r.status <> 'pending' then raise exception 'This visit is not open. Give it a new date first.'; end if;
  if exists (select 1 from public.service_tickets where id = r.ticket_id and status = 'in_progress') then
    raise exception 'The technician has already started this job.';
  end if;
  return r;
end $$;

create function public._log_visit_call(p_commitment uuid, p_outcome text, p_note text, p_next date) returns void
language sql security definer set search_path = public, pg_temp as $$
  insert into public.task_logs (org_id, task_id, kind, created_by, actor_name, note, next_planned_date, to_value)
  select t.org_id, t.id, 'call', auth.uid(), (select full_name from public.profiles where id = auth.uid()), p_note, p_next, p_outcome
    from public.tasks t where t.ref_type = 'service_visit' and t.ref_id = p_commitment
$$;

-- date, time and technician together, or nothing. p_technician_id null = Automatic: the engine picks (7 days before when it is further away).
create function public.approve_service_visit(p_commitment_id uuid, p_date date, p_from time, p_to time, p_technician_id uuid default null, p_reason text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r public.service_commitments; v_appt uuid; v_ticket uuid; v_res jsonb; v_who text; v_key text;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  r := public._service_visit_for_call(p_commitment_id);
  if r.booking_status = 'confirmed' and exists (select 1 from public.appointments a where a.ticket_id = r.ticket_id and a.status = 'scheduled' and a.technician_id is not null) then
    select full_name into v_who from public.profiles where id = r.confirmed_by;
    raise exception 'This visit is already booked for % (%).', to_char(r.current_due_date, 'DD Mon YYYY'), coalesce(v_who, 'office');
  end if;
  if p_date is null or p_date < v_today then raise exception 'Choose today or a later date.'; end if;
  if p_date > v_today + 365 then raise exception 'Choose a date within one year.'; end if;
  if public._visit_working_day(r.org_id, p_date) <> p_date then raise exception 'That is not a working day. Choose another day.'; end if;
  if p_from is null or p_to is null or p_from >= p_to then raise exception 'Choose a start time before the end time.'; end if;
  if (p_date + p_to) at time zone 'Asia/Kolkata' <= now() then raise exception 'That time has already passed.'; end if;
  if p_technician_id is not null and exists (select 1 from public.technicians t where t.id = p_technician_id and t.org_id = r.org_id and not t.is_active) then
    raise exception 'This technician is not active.';
  end if;

  begin  -- everything in here is undone when the technician cannot take it
    -- booked without a technician before: open it again, so moving the time does not make the engine pick one
    update public.service_commitments set booking_status = 'waiting' where id = r.id and booking_status = 'confirmed';
    if p_date <> r.current_due_date then perform public._move_service_visit(r, p_date, p_reason); end if;
    if not exists (select 1 from public.service_tickets t join public.appointments a on a.ticket_id = t.id and a.status = 'scheduled'
                    where t.id = r.ticket_id and t.status in ('open', 'assigned')) then
      v_ticket := public._create_service_visit_job(r.id);
    else
      v_ticket := r.ticket_id;
    end if;
    update public.appointments
       set scheduled_at = greatest((p_date + p_from) at time zone 'Asia/Kolkata', now()), available_from = p_from, available_to = p_to,
           confirmation_called_at = now(), follow_up_flagged_at = null
     where ticket_id = v_ticket and status = 'scheduled' returning id into v_appt;
    if public._amc_service_task(r.id, p_date, null, null, p_date) is null then raise exception 'The task could not be saved.'; end if;
    update public.service_commitments
       set booking_status = 'confirmed', confirmed_at = now(), confirmed_by = auth.uid(), last_outcome = 'confirmed', last_call_at = now(), no_answer_count = 0,
           proposed_outcome = null, proposed_date = null, proposed_reason = null
     where id = r.id;
    if p_technician_id is not null then
      if exists (select 1 from public.technician_availability where technician_id = p_technician_id and date = p_date and status = 'leave') then
        raise exception 'service.assign.onLeave' using errcode = 'GVBK1';
      end if;
      v_res := public._assign_ticket_technician_internal(v_appt, p_technician_id);
      if not (v_res ->> 'assigned')::boolean then raise exception '%', v_res ->> 'reason_key' using errcode = 'GVBK1'; end if;
    else
      v_res := public._auto_assign_ticket_internal(v_ticket, r.org_id, p_skip_rating_logic => true);
    end if;
    perform public._log_visit_call(r.id, 'confirmed', nullif(btrim(coalesce(p_reason, '')), ''), p_date);
  exception when sqlstate 'GVBK1' then
    get stacked diagnostics v_key = message_text;
    return jsonb_build_object('approved', false, 'reason_key', v_key);
  end;
  return jsonb_build_object('approved', true, 'assigned', (v_res ->> 'assigned')::boolean, 'reason_key', v_res ->> 'reason_key', 'ticket_id', v_ticket,
    'technician_name', (select p.full_name from public.appointments a join public.technicians t on t.id = a.technician_id join public.profiles p on p.id = t.profile_id where a.id = v_appt));
end $$;

-- closes a visit that was done already, or that the customer does not want. Its open job is cancelled; other visits stay.
create function public._close_service_visit(r public.service_commitments, p_outcome text, p_date date, p_reason text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.service_commitments set ticket_id = case when p_outcome = 'not_wanted' then ticket_id end where id = r.id or covered_by_commitment_id = r.id;
  if exists (select 1 from public.service_tickets where id = r.ticket_id and status in ('open', 'assigned')) then
    perform public.cancel_service_ticket(r.ticket_id, left(case p_outcome when 'not_wanted' then 'Customer does not want this visit: ' else 'Already serviced on ' || to_char(p_date, 'DD Mon YYYY') || ': ' end || p_reason, 500));
  end if;
  if p_outcome = 'not_wanted' then
    update public.service_commitments set status = 'cancelled', cancelled_at = now(), cancel_reason = 'Customer does not want this visit: ' || p_reason
     where (id = r.id or covered_by_commitment_id = r.id) and status = 'pending';
  else
    update public.service_commitments set status = 'completed', completed_at = now(), actual_service_date = p_date
     where (id = r.id or covered_by_commitment_id = r.id) and status = 'pending';
  end if;
end $$;

create function public.log_service_call(
  p_commitment_id uuid, p_outcome text, p_note text default null, p_date date default null, p_time time default null, p_assignee_id uuid default null
) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r public.service_commitments; t public.tasks; v_office uuid; v_at timestamptz; v_next date; v_who uuid; v_count integer;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_ops boolean := public.is_ops_staff();
begin
  r := public._service_visit_for_call(p_commitment_id);
  select * into t from public.tasks where ref_type = 'service_visit' and ref_id = r.id;
  v_office := public._amc_office_person(r.org_id);
  if p_outcome is null or p_outcome not in ('call_back', 'no_answer', 'another_day', 'not_in_town', 'give_to', 'wrong_number', 'already_serviced', 'not_wanted',
                                            'tap_mistake', 'accept', 'refuse') then
    raise exception 'Choose a call result.';
  end if;
  if r.booking_status = 'confirmed' and p_outcome not in ('another_day', 'not_in_town', 'already_serviced', 'not_wanted') then
    raise exception 'This visit is already booked.';
  end if;
  if p_outcome in ('accept', 'refuse') and (r.proposed_outcome is null or not v_ops) then raise exception 'There is nothing to confirm on this visit.'; end if;
  if p_outcome = 'tap_mistake' and r.booking_status <> 'call_ready' then raise exception 'The customer did not ask to book this visit.'; end if;
  if length(v_note) > 500 then raise exception 'The note is too long.'; end if;
  if v_note is null and p_outcome in ('another_day', 'give_to', 'wrong_number', 'already_serviced', 'not_wanted', 'tap_mistake', 'refuse') then
    raise exception 'Write a note.';
  end if;
  if p_outcome in ('call_back', 'another_day', 'not_in_town') then
    if p_date is null or p_date < v_today then raise exception 'Choose today or a later date.'; end if;
    if p_date > v_today + 365 then raise exception 'Choose a date within one year.'; end if;
    if p_outcome <> 'call_back' and p_date = r.current_due_date then raise exception 'Choose a different day.'; end if;
  end if;
  if p_outcome = 'already_serviced' and (p_date is null or p_date > v_today or p_date < v_today - 365) then
    raise exception 'Choose the day the service was done.';
  end if;

  v_count := case p_outcome when 'no_answer' then r.no_answer_count + 1 when 'give_to' then r.no_answer_count else 0 end;
  update public.service_commitments
     set last_outcome = p_outcome, last_call_at = now(), no_answer_count = v_count,
         booking_status = case when booking_status = 'call_ready' and p_outcome in ('another_day', 'not_in_town', 'tap_mistake') then 'waiting' else booking_status end,
         proposed_outcome = case when p_outcome in ('already_serviced', 'not_wanted') and not v_ops then p_outcome when p_outcome in ('give_to', 'no_answer', 'call_back') then proposed_outcome end,
         proposed_date = case when p_outcome = 'already_serviced' and not v_ops then p_date when p_outcome in ('give_to', 'no_answer', 'call_back') then proposed_date end,
         proposed_reason = case when p_outcome in ('already_serviced', 'not_wanted') and not v_ops then v_note when p_outcome in ('give_to', 'no_answer', 'call_back') then proposed_reason end
   where id = r.id;

  if p_outcome in ('another_day', 'not_in_town') then
    v_next := p_date;
    perform public._move_service_visit(r, p_date, coalesce(v_note, 'Customer is not in town'));  -- the task follows the visit
    if t.id is null then perform public._amc_service_task(r.id, p_date, null, public._amc_call_pick(r.org_id, public._amc_task_customer('service_visit', r.id), p_date), p_date); end if;
  elsif p_outcome in ('already_serviced', 'not_wanted', 'accept') and v_ops then
    if p_outcome = 'accept' then
      perform public._close_service_visit(r, r.proposed_outcome, r.proposed_date, r.proposed_reason);
    else
      perform public._close_service_visit(r, p_outcome, p_date, v_note);
    end if;
  else
    if p_outcome = 'call_back' then
      if p_time is null then raise exception 'Choose a time to call back.'; end if;
      v_next := p_date; v_at := (p_date + p_time) at time zone 'Asia/Kolkata';
      if v_at < now() then raise exception 'That time has already passed.'; end if;
    elsif p_outcome = 'no_answer' then
      v_next := public.lead_next_working_day(r.org_id, v_today);
    elsif p_outcome = 'give_to' then
      if p_assignee_id is null or p_assignee_id is not distinct from t.assignee_id
         or not exists (select 1 from public.list_renewal_people(r.org_id) p where p.id = p_assignee_id) then
        raise exception 'Choose another person.';
      end if;
      v_who := p_assignee_id; v_next := greatest(coalesce(t.due_date, v_today), v_today);
      if v_next = t.due_date then v_at := t.due_at; end if;
    elsif p_outcome = 'tap_mistake' then
      v_next := greatest(r.current_due_date, v_today);
    elsif p_outcome = 'refuse' then
      v_next := v_today;  -- back to the person who reported it
      select l.created_by into v_who from public.task_logs l join public.profiles p on p.id = l.created_by
       where l.task_id = t.id and l.kind = 'call' and l.to_value = r.proposed_outcome and public._amc_can_take_calls(p) order by l.created_at desc limit 1;
      v_who := coalesce(v_who, public._amc_call_pick(r.org_id, public._amc_task_customer('service_visit', r.id), v_today));
    else  -- wrong number, or a report the operations manager has to confirm
      v_next := v_today; v_who := v_office;
    end if;
    perform public._amc_service_task(r.id, v_next, v_at, coalesce(v_who, t.assignee_id, auth.uid()), case when p_outcome <> 'give_to' then v_next end);
  end if;
  perform public._log_visit_call(r.id, p_outcome, v_note, v_next);

  if p_outcome = 'no_answer' and v_count = 3 and v_office is not null then
    insert into public.notifications (org_id, role, type, title, body, ref_id)
    select r.org_id, (select role from public.profiles where id = v_office), 'amc_no_answer', 'Customer not reachable',
           format('%s: 3 service calls in a row were not answered.', cu.name), (select id from public.tasks where ref_type = 'service_visit' and ref_id = r.id)
      from public.customers cu where cu.id = public._amc_task_customer('service_visit', r.id);
  end if;
end $$;

-- the customer tapped Book now (webhook, feature 6): the call comes to today. No date is changed and no technician is sent.
create function public.mark_visit_call_ready(p_commitment_id uuid) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.service_commitments; t public.tasks; v_id uuid; v_today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  select s.* into r from public.service_commitments s
   where s.id = (select coalesce(x.covered_by_commitment_id, x.id) from public.service_commitments x where x.id = p_commitment_id) for update;
  if r.id is null or r.status <> 'pending' then return 'closed'; end if;
  if r.booking_status <> 'waiting' then return r.booking_status; end if;
  update public.service_commitments set booking_status = 'call_ready', booking_requested_at = now() where id = r.id;
  select * into t from public.tasks where ref_type = 'service_visit' and ref_id = r.id;
  v_id := public._amc_service_task(r.id, v_today, null, coalesce(t.assignee_id, public._amc_call_pick(r.org_id, public._amc_task_customer('service_visit', r.id), v_today)),
                                   least(t.agreed_due_date, v_today));
  update public.tasks set priority = 'urgent' where id = v_id and priority = 'normal';
  insert into public.notifications (org_id, user_id, type, title, body, ref_id)
  select org_id, assignee_id, 'service_book_now', 'Customer asked to book', title || ': call to confirm date and time.', id from public.tasks where id = v_id;
  return 'marked';
end $$;

-- what the task window shows. Staff, or the technician who has the job.
create function public.get_service_visit(p_commitment_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v jsonb; r public.service_commitments; v_customer uuid;
begin
  select s.* into r from public.service_commitments s
   where s.id = (select coalesce(x.covered_by_commitment_id, x.id) from public.service_commitments x where x.id = p_commitment_id and x.org_id = public.current_org_id());
  if r.id is null or not (public.is_staff() or exists (select 1 from public.appointments a where a.ticket_id = r.ticket_id and a.technician_id = public.current_technician_id())) then
    return null;
  end if;
  v_customer := public._amc_task_customer('service_visit', r.id);
  select jsonb_build_object(
      'commitment_id', r.id, 'status', r.status, 'booking_status', r.booking_status, 'ticket_id', r.ticket_id, 'visit_no', r.visit_no,
      'visit_total', (select max(z.visit_no) from public.service_commitments z where z.contract_id = r.contract_id or z.warranty_id = r.warranty_id),
      'kind', case when r.warranty_id is not null then 'warranty'
                   when exists (select 1 from public.service_commitments z where z.covered_by_commitment_id = r.id) then 'both' else 'amc' end,
      'original_due_date', r.original_due_date, 'current_due_date', r.current_due_date, 'requested_at', r.booking_requested_at,
      'confirmed_at', r.confirmed_at, 'confirmed_by', (select full_name from public.profiles where id = r.confirmed_by),
      'last_outcome', r.last_outcome, 'last_call_at', r.last_call_at, 'no_answer_count', r.no_answer_count,
      'proposed_outcome', r.proposed_outcome, 'proposed_date', r.proposed_date, 'proposed_reason', r.proposed_reason,
      'customer_name', cu.name, 'customer_mobile', cu.mobile, 'product_name', p.name,
      'customer_confirmed_at', a.confirmation_called_at, 'window_from', left(a.available_from::text, 5), 'window_to', left(a.available_to::text, 5),
      'job_started', coalesce(tk.status = 'in_progress', false),
      'technician_name', (select q.full_name from public.technicians k join public.profiles q on q.id = k.profile_id where k.id = a.technician_id),
      'other_visits', coalesce((select jsonb_agg(jsonb_build_object('product_name', p2.name, 'due_date', o.current_due_date) order by o.current_due_date)
          from public.service_commitments o left join public.amc_contracts c2 on c2.id = o.contract_id left join public.warranties w2 on w2.id = o.warranty_id
          join public.products p2 on p2.id = coalesce(c2.product_id, w2.product_id)
         where coalesce(c2.customer_id, w2.customer_id) = v_customer and o.id <> r.id and o.status = 'pending' and o.covered_by_commitment_id is null
           and o.current_due_date <= (now() at time zone 'Asia/Kolkata')::date + 30), '[]'::jsonb))
    into v
    from public.customers cu
    join public.products p on p.id = coalesce((select product_id from public.amc_contracts where id = r.contract_id), (select product_id from public.warranties where id = r.warranty_id))
    left join public.service_tickets tk on tk.id = r.ticket_id
    left join lateral (select * from public.appointments x where x.ticket_id = r.ticket_id and x.status in ('scheduled', 'in_progress') order by x.created_at desc limit 1) a on true
   where cu.id = v_customer;
  return v;
end $$;

-- 6. grants
do $$
declare f regprocedure;
begin
  for f in select oid::regprocedure from pg_proc where pronamespace = 'public'::regnamespace
            and proname in ('_visit_awaits_booking', '_assign_ticket_technician_internal', '_visit_task_person', '_trg_visit_technician', '_trg_visit_technician_task', '_trg_visit_booking_reset', '_trg_visit_booking_task',
                            '_trg_visit_first_call', '_move_service_visit', '_create_service_visit_job', '_service_visit_for_call', '_log_visit_call', '_close_service_visit',
                            'approve_service_visit', 'log_service_call', 'mark_visit_call_ready', 'get_service_visit') loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
end $$;
grant execute on function public.approve_service_visit(uuid, date, time, time, uuid, text), public.log_service_call(uuid, text, text, date, time, uuid),
  public.get_service_visit(uuid) to authenticated;
grant execute on function public.mark_visit_call_ready(uuid) to service_role;
