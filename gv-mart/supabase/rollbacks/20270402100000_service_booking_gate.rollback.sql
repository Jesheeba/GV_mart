-- Rollback for 20270402100000_service_booking_gate.sql. Put the app back first. Visits already booked keep their technician;
-- call tasks of booked visits go back to the operations manager.
drop trigger yz_visit_technician on public.appointments;
drop trigger zz_visit_technician_task on public.appointments;
drop trigger ab_booking_reset on public.service_commitments;
drop trigger zzz_booking_task on public.service_commitments;
drop trigger zz_visit_first_call on public.service_commitments;
update public.tasks t set assignee_id = public._amc_office_person(t.org_id)
 where t.ref_type = 'service_visit' and t.status = 'open' and exists (select 1 from public.profiles p where p.id = t.assignee_id and p.role = 'technician');
set constraints all immediate;

create function pg_temp.patch(p_fn regprocedure, p_old text, p_new text) returns void language plpgsql as $f$
declare d text := replace(pg_get_functiondef(p_fn), E'\r', '');
begin
  if (length(d) - length(replace(d, p_old, ''))) <> length(p_old) then raise exception 'ABORT: % is not the version this migration expects', p_fn; end if;
  execute replace(d, p_old, p_new);
end $f$;

select pg_temp.patch('public._trg_guard_amc_renewal_task()',
$n$  if v_client and new.ref_type = 'service_visit' and new.assignee_id is distinct from old.assignee_id
     and exists (select 1 from public.service_commitments s where s.id = new.ref_id and s.booking_status = 'confirmed') then
    raise exception 'tasks: this visit is booked, change the technician on the job instead';
  end if;
  if (v_client or new.ref_type = 'amc_renewal') and new.assignee_id is not null and (tg_op = 'INSERT'$n$,
$o$  if new.assignee_id is not null and (tg_op = 'INSERT'$o$);
select pg_temp.patch('public._amc_daily_run(uuid,date)',
$n$and (p.id is null or not public._amc_can_take_calls(p))
       and not exists (select 1 from public.service_commitments b where t.ref_type = 'service_visit' and b.id = t.ref_id and b.booking_status = 'confirmed')
$n$,
$o$and (p.id is null or not public._amc_can_take_calls(p))
$o$);
select pg_temp.patch('public._amc_daily_run(uuid,date)',
$n$v.status = 'pending' and v.covered_by_commitment_id is null and v.booking_status <> 'confirmed'
$n$,
$o$v.status = 'pending' and v.covered_by_commitment_id is null
$o$);
select pg_temp.patch('public.resolve_stale_bookings(uuid)',
$n$      and st.status = 'open'
      and not public._visit_awaits_booking(st.id) -- BOOKING GATE
$n$,
$o$      and st.status = 'open'
$o$);
select pg_temp.patch('public._auto_assign_next_ticket_to_technician(uuid,uuid)',
$n$    and public._ticket_is_test(st.id) = v_tech.is_test -- F6 test/real split
    and not public._visit_awaits_booking(st.id) -- BOOKING GATE
$n$,
$o$    and public._ticket_is_test(st.id) = v_tech.is_test -- F6 test/real split
$o$);
select pg_temp.patch('public._auto_assign_ticket_internal(uuid,uuid,boolean)',
$n$  if public._visit_awaits_booking(p_ticket_id) then  -- BOOKING GATE: the office confirms with the customer first
    return jsonb_build_object('assigned', false, 'reason_key', 'service.assign.awaitingConfirmation');
  end if;

  -- F5 late binding: a visit dated beyond$n$,
$o$  -- F5 late binding: a visit dated beyond$o$);
do $do$
declare d text := replace(pg_get_functiondef('public._assign_ticket_technician_internal(uuid,uuid,boolean)'::regprocedure), E'\r', '');
  v_at text := E'begin\n  select * into v_appointment';
begin
  if strpos(d, v_at) = 0 then raise exception 'ABORT: _assign_ticket_technician_internal was changed'; end if;
  execute replace(replace(d, 'FUNCTION public._assign_ticket_technician_internal(', 'FUNCTION public.assign_ticket_technician('), v_at,
$o$begin
  if not public.is_ops_staff() then
    raise exception 'assign_ticket_technician: only master or operation_admin may assign';
  end if;

  select * into v_appointment$o$);
end $do$;

create or replace function public.reschedule_service_visit(p_commitment_id uuid, p_new_date date, p_reason text)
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

create or replace function public.create_service_visit_job(p_commitment_id uuid)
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

drop function public.approve_service_visit(uuid, date, time, time, uuid, text);
drop function public.log_service_call(uuid, text, text, date, time, uuid);
drop function public.mark_visit_call_ready(uuid);
drop function public.get_service_visit(uuid);
drop function public._close_service_visit(public.service_commitments, text, date, text);
drop function public._log_visit_call(uuid, text, text, date);
drop function public._service_visit_for_call(uuid);
drop function public._create_service_visit_job(uuid);
drop function public._move_service_visit(public.service_commitments, date, text);
drop function public._trg_visit_first_call();
drop function public._trg_visit_booking_task();
drop function public._trg_visit_booking_reset();
drop function public._trg_visit_technician_task();
drop function public._trg_visit_technician();
drop function public._visit_task_person(uuid);
drop function public._assign_ticket_technician_internal(uuid, uuid, boolean);
drop function public._visit_awaits_booking(uuid);
alter table public.service_commitments
  drop column booking_status, drop column booking_requested_at, drop column confirmed_at, drop column confirmed_by, drop column last_outcome, drop column last_call_at,
  drop column no_answer_count, drop column proposed_outcome, drop column proposed_date, drop column proposed_reason;
