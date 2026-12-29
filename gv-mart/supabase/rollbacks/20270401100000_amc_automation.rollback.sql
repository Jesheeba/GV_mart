-- Rollback for 20270401100000_amc_automation.sql. Put the app back first. Existing call tasks stay; service tasks become normal tasks.
select cron.unschedule(jobid) from cron.job where jobname in ('amc-daily-tick', 'amc-daily-deadman');
delete from public.cron_job_heartbeats where job_key = 'amc_daily_tick';
drop trigger zz_amc_service_task_sync on public.service_commitments;
drop trigger profile_is_test_guard on public.profiles;
drop function public.run_amc_automation_now();
drop function public.amc_daily_tick();
drop function public._amc_daily_run(uuid, date);
drop function public._trg_amc_service_task_sync();
drop function public._amc_service_task(uuid, date, timestamptz, uuid, date);
drop function public._amc_call_pick(uuid, uuid, date);
drop function public._amc_task_customer(text, uuid);
drop function public._amc_can_take_calls(public.profiles);
drop function public._trg_profile_is_test_guard();
CREATE OR REPLACE FUNCTION public.refresh_amc_statuses(p_org_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_window integer;
begin
  if not public.is_ops_staff() then
    raise exception 'refresh_amc_statuses: only master or operation_admin may run this';
  end if;
  if p_org_id is distinct from public.current_org_id() then
    raise exception 'refresh_amc_statuses: org mismatch';
  end if;

  select amc_book_window_days into v_window from public.settings where org_id = p_org_id;
  v_window := coalesce(v_window, 15);

  update public.amc_contracts
  set status = (case
    when expiry_date < (now() at time zone 'Asia/Kolkata')::date then 'expired'
    when expiry_date <= (now() at time zone 'Asia/Kolkata')::date + (v_window || ' days')::interval then 'due_soon'
    else 'active'
  end)::amc_status
  where org_id = p_org_id and cancelled_at is null and status is distinct from (case
    when expiry_date < (now() at time zone 'Asia/Kolkata')::date then 'expired'
    when expiry_date <= (now() at time zone 'Asia/Kolkata')::date + (v_window || ' days')::interval then 'due_soon'
    else 'active'
  end)::amc_status;
end;
$function$;
drop function public._amc_refresh_statuses(uuid, date);
create or replace function public._trg_guard_amc_renewal_task() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if new.ref_type is distinct from 'amc_renewal' and (tg_op = 'INSERT' or old.ref_type is distinct from 'amc_renewal') then return new; end if;
  if current_user in ('authenticated', 'anon') then
    if tg_op = 'INSERT' or new.ref_type is distinct from old.ref_type or new.ref_id is distinct from old.ref_id then
      raise exception 'tasks: AMC renewal tasks are created by the system';
    end if;
    if new.status is distinct from old.status or new.due_date is distinct from old.due_date or new.due_at is distinct from old.due_at
       or new.is_recurring is distinct from old.is_recurring then
      raise exception 'tasks: save the call result instead, it closes or moves this task';
    end if;
  end if;
  if new.assignee_id is not null and (tg_op = 'INSERT' or new.assignee_id is distinct from old.assignee_id)
     and not exists (select 1 from public.list_renewal_people(new.org_id) p where p.id = new.assignee_id) then
    raise exception 'tasks: a renewal call goes to a sales person, the operations manager or the master';
  end if;
  return new;
end $$;
drop function public._amc_renewal_task(uuid, date, timestamptz, uuid, text, boolean);
create function public._amc_renewal_task(p_contract uuid, p_due date, p_due_at timestamptz, p_assignee uuid, p_reopen_reason text default null) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid;
begin
  update public.tasks t
     set due_date = p_due, due_at = p_due_at, escalated_at = null, status = 'open',
         status_reason = case when t.status in ('done', 'cancelled') then coalesce(p_reopen_reason, 'Reopened') else t.status_reason end,
         cancelled_at = null, cancelled_by = null,
         assignee_id = coalesce(p_assignee, t.assignee_id),
         assigned_by = case when p_assignee is distinct from t.assignee_id and p_assignee is not null then auth.uid() else t.assigned_by end
   where t.ref_type = 'amc_renewal' and t.ref_id = p_contract
   returning t.id into v_id;
  if v_id is null then
    insert into public.tasks (org_id, assignee_id, assigned_by, title, description, due_date, original_due_date, due_at, source, ref_type, ref_id)
    select c.org_id, coalesce(p_assignee, auth.uid()), auth.uid(), left('AMC renewal: ' || cu.name, 300),
           concat_ws(' · ', p.name, pl.name, 'expires ' || to_char(c.expiry_date, 'DD Mon YYYY')), p_due, p_due, p_due_at, 'system', 'amc_renewal', c.id
      from public.amc_contracts c join public.customers cu on cu.id = c.customer_id
      join public.products p on p.id = c.product_id join public.amc_plans pl on pl.id = c.plan_id
     where c.id = p_contract
    returning id into v_id;
  end if;
  return v_id;
end $$;
revoke all on function public._amc_renewal_task(uuid, date, timestamptz, uuid, text) from public, anon, authenticated;
create or replace function public.log_amc_renewal_followup(
  p_contract_id uuid, p_outcome text, p_note text default null, p_next_date date default null, p_next_time time default null,
  p_reason text default null, p_amount numeric default null, p_assignee_id uuid default null
) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c public.amc_contracts; r public.amc_renewals; t public.tasks;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_closes boolean := p_outcome in ('declined', 'do_not_contact');
  v_reason text := case p_outcome when 'declined' then p_reason when 'do_not_contact' then 'do_not_contact' end;
  v_next date; v_at timestamptz; v_assignee uuid; v_task uuid; v_count integer; v_mobile text;
begin
  c := public._amc_renewal_for_action(p_contract_id);
  select * into t from public.tasks where ref_type = 'amc_renewal' and ref_id = c.id;
  if not (public.is_ops_staff() or (public.is_sales_staff() and t.assignee_id = auth.uid())) then
    raise exception 'Only the person this renewal belongs to, the operations manager or the master can save a result.';
  end if;
  insert into public.amc_renewals (contract_id, org_id) values (c.id, c.org_id) on conflict do nothing;
  select * into r from public.amc_renewals where contract_id = c.id for update;

  if p_outcome is null or p_outcome not in ('call_back', 'no_answer', 'promised_payment', 'other_plan', 'give_to', 'move_day',
                                            'wrong_number', 'do_not_contact', 'declined', 'reopen') then
    raise exception 'Choose a call result.';
  end if;
  if r.status = 'declined' and p_outcome <> 'reopen' then raise exception 'This renewal is closed. Reopen it first.'; end if;
  if r.status <> 'declined' and p_outcome = 'reopen' then raise exception 'This renewal is still open.'; end if;
  if length(v_note) > 500 then raise exception 'The note is too long.'; end if;
  if v_note is null and (p_outcome in ('other_plan', 'give_to', 'move_day', 'wrong_number') or (p_outcome = 'declined' and p_reason = 'other')) then
    raise exception 'Write a note.';
  end if;
  if p_outcome = 'declined' and coalesce(p_reason, '') not in ('price_high', 'service_unhappy', 'other_company', 'bought_new', 'not_in_use', 'moved_away', 'other') then
    raise exception 'Choose why the customer said no.';
  end if;
  if p_outcome = 'promised_payment' and coalesce(p_amount, 0) <= 0 then raise exception 'Enter the amount the customer will pay.'; end if;

  v_assignee := t.assignee_id;
  if p_outcome in ('call_back', 'promised_payment', 'other_plan', 'move_day', 'reopen') then
    if p_next_date is null or p_next_date < v_today then raise exception 'Choose today or a later date.'; end if;
    if p_next_date > v_today + 365 then raise exception 'Choose a date within one year.'; end if;
    v_next := p_next_date;
    if p_outcome = 'call_back' then
      if p_next_time is null then raise exception 'Choose a time to call back.'; end if;
      v_at := (p_next_date + p_next_time) at time zone 'Asia/Kolkata';
      if v_at < now() then raise exception 'That time has already passed.'; end if;
    end if;
  elsif p_outcome = 'no_answer' then
    v_next := public.lead_next_working_day(c.org_id, v_today);
  elsif p_outcome = 'wrong_number' then
    v_next := v_today; v_assignee := public._amc_office_person(c.org_id);
  elsif p_outcome = 'give_to' then
    if p_assignee_id is null or p_assignee_id is not distinct from t.assignee_id
       or not exists (select 1 from public.list_renewal_people(c.org_id) p where p.id = p_assignee_id) then
      raise exception 'Choose another person.';
    end if;
    v_assignee := p_assignee_id;
    v_next := greatest(coalesce(t.due_date, v_today), v_today);
    if v_next = t.due_date then v_at := t.due_at; end if;
  end if;

  if p_outcome = 'do_not_contact' then  -- the same record a customer's own STOP makes
    select public._mobile_key(mobile) into v_mobile from public.customers where id = c.customer_id;
    if v_mobile ~ '^[0-9]{10}$' then perform public.wa_record_opt_out(c.org_id, v_mobile, 'stop', 'staff'); end if;
  end if;

  v_count := case when p_outcome = 'no_answer' then r.no_answer_count + 1 when p_outcome in ('give_to', 'move_day') then r.no_answer_count else 0 end;
  update public.amc_renewals
     set status = case when v_closes then 'declined' else 'follow_up' end, next_followup_date = v_next, last_outcome = p_outcome, reason = v_reason,
         remarks = coalesce(v_note, remarks), no_answer_count = v_count,
         promised_amount = case when p_outcome = 'promised_payment' then p_amount when p_outcome in ('give_to', 'move_day') then promised_amount end
   where contract_id = c.id;

  if v_closes and t.id is not null then
    v_task := t.id;
  else
    v_task := public._amc_renewal_task(c.id, coalesce(v_next, v_today), v_at, v_assignee, v_note);
  end if;
  insert into public.task_logs (org_id, task_id, kind, created_by, actor_name, note, next_planned_date, from_value, to_value)
  values (c.org_id, v_task, 'call', auth.uid(), (select full_name from public.profiles where id = auth.uid()), v_note, v_next,
          case p_outcome when 'declined' then p_reason when 'promised_payment' then p_amount::text end, p_outcome);
  if v_closes then update public.tasks set status = 'done' where id = v_task and status in ('open', 'rolled'); end if;

  if p_outcome = 'no_answer' and v_count = 3 then
    insert into public.notifications (org_id, role, type, title, body, ref_id)
    select c.org_id, (select role from public.profiles where id = public._amc_office_person(c.org_id)), 'amc_no_answer', 'Customer not reachable',
           format('%s: 3 renewal calls in a row were not answered.', cu.name), v_task
      from public.customers cu where cu.id = c.customer_id and public._amc_office_person(c.org_id) is not null;
  end if;
end $$;
drop table public.amc_automation_runs;
drop table public.amc_call_rotation;
alter table public.profiles drop column is_test;
alter table public.settings drop column amc_renewal_task_days, drop column amc_service_call_days, drop column amc_escalate_days;
drop index public.tasks_service_visit_uniq;
alter table public.tasks drop column agreed_due_date;
