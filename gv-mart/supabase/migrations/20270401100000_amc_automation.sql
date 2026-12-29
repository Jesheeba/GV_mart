-- AMC automation (build-docs/features/amc-automation.md): every night, renewal and service calls are created for the week, shared between
-- the sales persons, moved to today when unfinished, and reported when late. Goes live together with features 4 and 5.

-- ---------- data ----------
-- the last date a person (or the plan) set. Moving an unfinished call to the next day never changes it, so a late call stays late.
alter table public.tasks add column agreed_due_date date;
create unique index tasks_service_visit_uniq on public.tasks (org_id, ref_id) where ref_type = 'service_visit';

alter table public.settings
  add column amc_renewal_task_days integer not null default 7 check (amc_renewal_task_days between 1 and 60),
  add column amc_service_call_days integer not null default 3 check (amc_service_call_days between 0 and 14),
  add column amc_escalate_days integer not null default 2 check (amc_escalate_days between 1 and 30);

-- a test account gets no customer calls. Only the master can change the mark.
alter table public.profiles add column is_test boolean not null default false;
create function public._trg_profile_is_test_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if new.is_test is distinct from old.is_test and current_user in ('authenticated', 'anon') and not coalesce(public.is_master(), false) then
    raise exception 'Only the master can change the test mark.';
  end if;
  return new;
end $$;
create trigger profile_is_test_guard before update of is_test on public.profiles for each row execute function public._trg_profile_is_test_guard();

create table public.amc_call_rotation (
  profile_id       uuid primary key references public.profiles(id) on delete cascade,
  org_id           uuid not null references public.organizations(id) on delete cascade,
  last_assigned_at timestamptz not null
);
create table public.amc_automation_runs (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.organizations(id) on delete cascade,
  started_at  timestamptz not null default clock_timestamp(),
  finished_at timestamptz,
  started_by  uuid,  -- null = the nightly job
  counts      jsonb not null default '{}'::jsonb,
  error       text
);
create index amc_automation_runs_org_idx on public.amc_automation_runs (org_id, started_at desc);
alter table public.amc_call_rotation enable row level security;
alter table public.amc_automation_runs enable row level security;
revoke all on public.amc_call_rotation, public.amc_automation_runs from public, anon, authenticated;
grant select on public.amc_automation_runs to authenticated;
create policy amc_automation_runs_select_ops on public.amc_automation_runs for select to authenticated
  using (org_id = (select public.current_org_id()) and (select public.is_ops_staff()));

-- ---------- changed from 20270328100000: agreed date ----------
drop function public._amc_renewal_task(uuid, date, timestamptz, uuid, text);
create function public._amc_renewal_task(p_contract uuid, p_due date, p_due_at timestamptz, p_assignee uuid, p_reopen_reason text default null, p_keep_agreed boolean default false) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid;
begin
  update public.tasks t
     set due_date = p_due, due_at = p_due_at,
         -- giving the call to someone else does not make a late call look on time
         agreed_due_date = case when p_keep_agreed then t.agreed_due_date else p_due end,
         escalated_at = case when p_keep_agreed then t.escalated_at end, status = 'open',
         status_reason = case when t.status in ('done', 'cancelled') then coalesce(p_reopen_reason, 'Reopened') else t.status_reason end,
         cancelled_at = null, cancelled_by = null,
         assignee_id = coalesce(p_assignee, t.assignee_id),
         assigned_by = case when p_assignee is distinct from t.assignee_id and p_assignee is not null then auth.uid() else t.assigned_by end
   where t.ref_type = 'amc_renewal' and t.ref_id = p_contract
   returning t.id into v_id;
  if v_id is null then
    insert into public.tasks (org_id, assignee_id, assigned_by, title, description, due_date, original_due_date, agreed_due_date, due_at, source, ref_type, ref_id)
    select c.org_id, coalesce(p_assignee, auth.uid()), auth.uid(), left('AMC renewal: ' || cu.name, 300),
           concat_ws(' · ', p.name, pl.name, 'expires ' || to_char(c.expiry_date, 'DD Mon YYYY')), p_due, p_due, p_due, p_due_at, 'system', 'amc_renewal', c.id
      from public.amc_contracts c join public.customers cu on cu.id = c.customer_id
      join public.products p on p.id = c.product_id join public.amc_plans pl on pl.id = c.plan_id
     where c.id = p_contract
    returning id into v_id;
  end if;
  return v_id;
end $$;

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
    v_task := public._amc_renewal_task(c.id, coalesce(v_next, v_today), v_at, v_assignee, v_note, p_outcome = 'give_to');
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

-- renewal and service calls: closed and moved by the system or a call result only
create or replace function public._trg_guard_amc_renewal_task() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare
  v_client boolean := current_user in ('authenticated', 'anon');
  v_amc constant text[] := array['amc_renewal', 'service_visit'];
begin
  if v_client then new.agreed_due_date := case when tg_op = 'UPDATE' then old.agreed_due_date end; end if;  -- set by the system only
  if not coalesce(new.ref_type = any (v_amc), false) and (tg_op = 'INSERT' or not coalesce(old.ref_type = any (v_amc), false)) then return new; end if;
  if v_client then
    if tg_op = 'INSERT' or new.ref_type is distinct from old.ref_type or new.ref_id is distinct from old.ref_id then
      raise exception 'tasks: AMC call tasks are created by the system';
    end if;
    if new.status is distinct from old.status or new.due_date is distinct from old.due_date or new.due_at is distinct from old.due_at
       or new.is_recurring is distinct from old.is_recurring then
      raise exception 'tasks: save the call result instead, it closes or moves this task';
    end if;
  end if;
  if new.assignee_id is not null and (tg_op = 'INSERT' or new.assignee_id is distinct from old.assignee_id)
     and not exists (select 1 from public.list_renewal_people(new.org_id) p where p.id = new.assignee_id) then
    raise exception 'tasks: an AMC call goes to a sales person, the operations manager or the master';
  end if;
  return new;
end $$;

-- the AMC page and the nightly job share one rule
create function public._amc_refresh_statuses(p_org uuid, p_today date) returns void
language sql security definer set search_path = public, pg_temp as $$
  update public.amc_contracts c set status = x.new_status
    from (select k.id, (case when k.expiry_date < p_today then 'expired'
                             when k.expiry_date <= p_today + coalesce((select amc_book_window_days from public.settings where org_id = p_org), 15) then 'due_soon'
                             else 'active' end)::public.amc_status as new_status
            from public.amc_contracts k where k.org_id = p_org and k.cancelled_at is null) x
   where c.id = x.id and c.status is distinct from x.new_status
$$;
create or replace function public.refresh_amc_statuses(p_org_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_ops_staff() then
    raise exception 'refresh_amc_statuses: only master or operation_admin may run this';
  end if;
  if p_org_id is distinct from public.current_org_id() then
    raise exception 'refresh_amc_statuses: org mismatch';
  end if;
  perform public._amc_refresh_statuses(p_org_id, (now() at time zone 'Asia/Kolkata')::date);
end;
$$;

-- ---------- who gets the call ----------
create function public._amc_can_take_calls(p public.profiles) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select p.is_active and (p.role <> 'sales_admin' or (p.receives_new_leads and not p.is_test))
$$;

create function public._amc_task_customer(p_ref_type text, p_ref_id uuid) returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select customer_id from public.amc_contracts where p_ref_type = 'amc_renewal' and id = p_ref_id
  union all
  select coalesce(c.customer_id, w.customer_id) from public.service_commitments s
    left join public.amc_contracts c on c.id = s.contract_id left join public.warranties w on w.id = s.warranty_id
   where p_ref_type = 'service_visit' and s.id = p_ref_id
$$;

-- the person already calling this customer that week, else whoever got a call longest ago, else the master
create function public._amc_call_pick(p_org uuid, p_customer uuid, p_due date) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v uuid;
begin
  select t.assignee_id into v from public.tasks t join public.profiles p on p.id = t.assignee_id
   where t.org_id = p_org and t.ref_type in ('amc_renewal', 'service_visit') and t.status = 'open'
     and date_trunc('week', t.due_date) = date_trunc('week', p_due) and public._amc_can_take_calls(p)
     and p.role in ('sales_admin', 'operation_admin', 'master')
     and public._amc_task_customer(t.ref_type, t.ref_id) = p_customer
   order by (p.role = 'sales_admin') desc, t.created_at limit 1;
  if v is not null then return v; end if;
  select p.id into v from public.profiles p left join public.amc_call_rotation r on r.profile_id = p.id
   where p.org_id = p_org and p.role = 'sales_admin' and public._amc_can_take_calls(p)
   order by r.last_assigned_at nulls first, p.created_at, p.id limit 1;
  if v is not null then
    insert into public.amc_call_rotation (profile_id, org_id, last_assigned_at) values (v, p_org, clock_timestamp())
    on conflict (profile_id) do update set last_assigned_at = excluded.last_assigned_at;
    return v;
  end if;
  select id into v from public.profiles where org_id = p_org and role = 'master' and is_active order by created_at limit 1;
  return v;
end $$;

-- makes the call of a visit, or moves the one it has. p_agreed null = the agreed date stays (the call only changes hands).
create function public._amc_service_task(p_commitment uuid, p_due date, p_due_at timestamptz, p_assignee uuid, p_agreed date) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid;
begin
  update public.tasks t
     set due_date = p_due, due_at = p_due_at, agreed_due_date = coalesce(p_agreed, t.agreed_due_date),
         escalated_at = case when p_agreed is null then t.escalated_at end, status = 'open',
         status_reason = case when t.status in ('done', 'cancelled') then 'The visit is open again' else t.status_reason end,
         cancelled_at = null, cancelled_by = null, assignee_id = coalesce(p_assignee, t.assignee_id),
         assigned_by = case when p_assignee is not null and p_assignee is distinct from t.assignee_id then auth.uid() else t.assigned_by end
   where t.ref_type = 'service_visit' and t.ref_id = p_commitment
   returning t.id into v_id;
  if v_id is null then
    insert into public.tasks (org_id, assignee_id, assigned_by, title, description, due_date, original_due_date, agreed_due_date, due_at, source, ref_type, ref_id)
    select v.org_id, p_assignee, auth.uid(),
           left(case when v.warranty_id is not null then 'Warranty'
                     when exists (select 1 from public.service_commitments z where z.covered_by_commitment_id = v.id and z.status = 'pending') then 'AMC + Warranty'
                     else 'AMC' end || ' service: ' || cu.name, 300),
           concat_ws(' · ', p.name, 'visit ' || v.visit_no, 'due ' || to_char(v.current_due_date, 'DD Mon YYYY')),
           p_due, v.current_due_date, coalesce(p_agreed, p_due), p_due_at, 'system', 'service_visit', v.id
      from public.service_commitments v
      left join public.amc_contracts c on c.id = v.contract_id left join public.warranties w on w.id = v.warranty_id
      join public.customers cu on cu.id = coalesce(c.customer_id, w.customer_id) join public.products p on p.id = coalesce(c.product_id, w.product_id)
     where v.id = p_commitment
    returning id into v_id;
  end if;
  return v_id;
end $$;

-- ---------- service call task follows its visit ----------
create function public._trg_amc_service_task_sync() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  if new.status = 'completed' then
    update public.tasks set status = 'done' where ref_type = 'service_visit' and ref_id = new.id and status = 'open';
  elsif new.status <> 'pending' or new.covered_by_commitment_id is not null then
    update public.tasks set status = 'cancelled',
           status_reason = left(case when new.covered_by_commitment_id is not null then 'Done together with the AMC service' else coalesce(nullif(btrim(new.cancel_reason), ''), 'The visit was cancelled') end, 500)
     where ref_type = 'service_visit' and ref_id = new.id and status = 'open';
  else
    update public.tasks t
       set status = 'open', cancelled_at = null, cancelled_by = null,
           status_reason = case when t.status = 'open' then t.status_reason else 'The visit is open again' end,
           due_date = greatest(new.current_due_date, v_today), due_at = null, agreed_due_date = new.current_due_date, escalated_at = null
     where t.ref_type = 'service_visit' and t.ref_id = new.id
       and (t.status <> 'open' or new.current_due_date is distinct from old.current_due_date);
  end if;
  return null;
exception when others then
  perform public._service_ledger_error(new.org_id, 'Service call task', new.id, sqlerrm);
  return null;
end $$;
create trigger zz_amc_service_task_sync after update of status, current_due_date, covered_by_commitment_id on public.service_commitments
  for each row when (new.status is distinct from old.status or new.current_due_date is distinct from old.current_due_date
                     or new.covered_by_commitment_id is distinct from old.covered_by_commitment_id)
  execute function public._trg_amc_service_task_sync();

-- ---------- the nightly run of one organisation ----------
-- Safe to repeat: the unique indexes allow one renewal task per AMC and one service task per visit.
create function public._amc_daily_run(p_org uuid, p_today date) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  s record; r record; v_run uuid; v_err text; v_who uuid; v_id uuid; v_due date;
  v_start date := public._visit_working_day(p_org, p_today);      -- today, or Monday on a Sunday
  v_sunday date := date_trunc('week', p_today)::date + 6;
  v_new uuid[] := '{}'; v_got uuid[] := '{}';
  n_carried integer := 0; n_renewal integer := 0; n_service integer := 0; n_shared integer := 0; n_late integer := 0; n_master integer := 0;
begin
  perform pg_advisory_xact_lock(hashtextextended('amc_automation:' || p_org, 0));  -- two runs at once wait for each other
  select amc_renewal_task_days, amc_service_call_days, amc_escalate_days into s from public.settings where org_id = p_org;
  if not found then return '{}'::jsonb; end if;
  insert into public.amc_automation_runs (org_id, started_by) values (p_org, auth.uid()) returning id into v_run;

  begin  -- 1. unfinished calls move to today (Saturday to Monday). The visit itself keeps its date.
    update public.tasks t
       set due_date = v_start, due_at = null, original_due_date = coalesce(t.original_due_date, t.due_date), agreed_due_date = coalesce(t.agreed_due_date, t.due_date),
           rolled_count = t.rolled_count + greatest(1, (select count(*) from generate_series(t.due_date + 1, v_start, interval '1 day') d where public._lead_is_working_day(p_org, d::date)))
     where t.org_id = p_org and t.ref_type in ('amc_renewal', 'service_visit') and t.status = 'open' and t.due_date < p_today;
    get diagnostics n_carried = row_count;
  exception when others then v_err := concat_ws('; ', v_err, 'carry over: ' || left(sqlerrm, 150)); end;

  begin  -- 2. active / due soon / expired
    perform public._amc_refresh_statuses(p_org, p_today);
  exception when others then v_err := concat_ws('; ', v_err, 'status: ' || left(sqlerrm, 150)); end;

  -- 3. renewal calls due by Sunday. On Monday that is the whole week; a missed Monday or a new sale is caught the next night.
  for r in
    select c.id, c.customer_id, greatest(public._visit_working_day(p_org, c.expiry_date - s.amc_renewal_task_days), v_start) as due
      from public.amc_contracts c left join public.amc_renewals x on x.contract_id = c.id
     where c.org_id = p_org and c.cancelled_at is null and coalesce(x.status, 'pending') in ('pending', 'follow_up')
       and c.expiry_date - s.amc_renewal_task_days <= v_sunday and c.expiry_date >= p_today - 30  -- long expired: no call
       and not exists (select 1 from public.amc_contracts n where n.renewed_from_contract_id = c.id and n.cancelled_at is null)
       and not exists (select 1 from public.tasks t where t.ref_type = 'amc_renewal' and t.ref_id = c.id)
       and not public.is_test_customer(c.customer_id)
     order by due, c.expiry_date, c.id
  loop
    begin
      v_who := public._amc_call_pick(p_org, r.customer_id, r.due);
      v_id := public._amc_renewal_task(r.id, r.due, null, v_who);
      insert into public.amc_renewals (contract_id, org_id, next_followup_date) values (r.id, p_org, r.due)
        on conflict (contract_id) do update set next_followup_date = excluded.next_followup_date;
      v_new := v_new || v_id; v_got := v_got || v_who; n_renewal := n_renewal + 1;
    exception when others then v_err := concat_ws('; ', v_err, 'renewal ' || r.id || ': ' || left(sqlerrm, 100)); end;
  end loop;

  -- 4. service calls: AMC and warranty visits of this week, of the next days (Settings), and late ones without a call
  for r in
    select v.id, v.current_due_date, cu.id as customer_id, greatest(v.current_due_date, v_start) as due
      from public.service_commitments v
      left join public.amc_contracts c on c.id = v.contract_id left join public.warranties w on w.id = v.warranty_id
      join public.customers cu on cu.id = coalesce(c.customer_id, w.customer_id)
     where v.org_id = p_org and v.status = 'pending' and v.covered_by_commitment_id is null
       and v.current_due_date <= greatest(v_sunday, p_today + s.amc_service_call_days)
       and c.cancelled_at is null and w.voided_at is null and not cu.is_test
       and not exists (select 1 from public.tasks t where t.ref_type = 'service_visit' and t.ref_id = v.id)
     order by due, v.current_due_date, v.id
  loop
    begin
      v_who := public._amc_call_pick(p_org, r.customer_id, r.due);
      v_id := public._amc_service_task(r.id, r.due, null, v_who, r.current_due_date);
      v_new := v_new || v_id; v_got := v_got || v_who; n_service := n_service + 1;
    exception when others then v_err := concat_ws('; ', v_err, 'visit ' || r.id || ': ' || left(sqlerrm, 100)); end;
  end loop;

  -- 5. calls without a person, or whose person is paused, inactive or a test account, are shared out again
  for r in
    select t.id, t.assignee_id, t.due_date, public._amc_task_customer(t.ref_type, t.ref_id) as customer_id
      from public.tasks t left join public.profiles p on p.id = t.assignee_id
     where t.org_id = p_org and t.ref_type in ('amc_renewal', 'service_visit') and t.status = 'open' and (p.id is null or not public._amc_can_take_calls(p))
     order by t.due_date, t.id
  loop
    begin
      v_who := public._amc_call_pick(p_org, r.customer_id, r.due_date);
      if v_who is not null then
        update public.tasks set assignee_id = v_who, assigned_by = null where id = r.id;
        v_new := v_new || r.id; v_got := v_got || v_who; n_shared := n_shared + 1;
      end if;
    exception when others then v_err := concat_ws('; ', v_err, 'share ' || r.id || ': ' || left(sqlerrm, 100)); end;
  end loop;

  begin  -- 6. one alert per person, not one per call
    delete from public.notifications where org_id = p_org and type = 'task_assigned' and ref_id = any (v_new) and created_at = now();
    insert into public.notifications (org_id, user_id, type, title, body)
    select p_org, u, 'amc_calls_assigned', 'New AMC calls for you', format('%s new renewal or service calls are in your tasks.', count(*)) from unnest(v_got) u where u is not null group by u;
    select count(*) into n_master from unnest(v_got) u left join public.profiles p on p.id = u where u is null or p.role = 'master';
    if n_master > 0 and not exists (select 1 from public.notifications where org_id = p_org and type = 'amc_calls_no_sales' and not is_read) then
      insert into public.notifications (org_id, role, type, title, body)
      values (p_org, 'operation_admin', 'amc_calls_no_sales', 'No sales person for AMC calls', format('%s calls went to the master, because no sales person can take calls.', n_master));
    end if;
  exception when others then v_err := concat_ws('; ', v_err, 'alerts: ' || left(sqlerrm, 150)); end;

  begin  -- 7. late by the set number of days: the operations manager is told once
    with late as (
      update public.tasks t set escalated_at = now()
       where t.org_id = p_org and t.ref_type in ('amc_renewal', 'service_visit') and t.status = 'open' and t.escalated_at is null
         and coalesce(t.agreed_due_date, t.due_date) <= p_today - s.amc_escalate_days
      returning t.id, t.title, t.assignee_id, p_today - coalesce(t.agreed_due_date, t.due_date) as days)
    insert into public.notifications (org_id, role, type, title, body, ref_id)
    select p_org, coalesce((select role from public.profiles where id = public._amc_office_person(p_org)), 'master'), 'amc_call_late', 'AMC call is late',
           format('%s: %s days late, with %s.', l.title, l.days, coalesce(p.full_name, 'nobody')), l.id
      from late l left join public.profiles p on p.id = l.assignee_id;
    get diagnostics n_late = row_count;
  exception when others then v_err := concat_ws('; ', v_err, 'late: ' || left(sqlerrm, 150)); end;

  update public.amc_automation_runs
     set finished_at = clock_timestamp(), error = v_err,
         counts = jsonb_build_object('carried', n_carried, 'renewal', n_renewal, 'service', n_service, 'shared_again', n_shared, 'to_master', n_master, 'late', n_late)
   where id = v_run;
  return (select counts || jsonb_build_object('error', error) from public.amc_automation_runs where id = v_run);
end $$;

create function public.amc_daily_tick() returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare o record; v_err text; v_one text;
begin
  for o in select id from public.organizations loop
    begin
      v_one := public._amc_daily_run(o.id, (now() at time zone 'Asia/Kolkata')::date) ->> 'error';
    exception when others then v_one := sqlerrm; end;
    v_err := concat_ws('; ', v_err, left(v_one, 200));
  end loop;
  perform public._dispatch_heartbeat('amc_daily_tick', nullif(v_err, ''));
end $$;

create function public.run_amc_automation_now() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not coalesce(public.is_master(), false) then raise exception 'Only the master can run this.'; end if;
  return public._amc_daily_run(public.current_org_id(), (now() at time zone 'Asia/Kolkata')::date);
end $$;

revoke all on function public._trg_profile_is_test_guard(), public._amc_renewal_task(uuid, date, timestamptz, uuid, text, boolean), public._amc_refresh_statuses(uuid, date),
  public._amc_can_take_calls(public.profiles), public._amc_task_customer(text, uuid), public._amc_call_pick(uuid, uuid, date), public._amc_service_task(uuid, date, timestamptz, uuid, date), public._trg_amc_service_task_sync(),
  public._amc_daily_run(uuid, date), public.amc_daily_tick() from public, anon, authenticated;
revoke all on function public.run_amc_automation_now() from public, anon;
grant execute on function public.run_amc_automation_now() to authenticated;

-- existing renewal calls: the date they have now is the agreed one
update public.tasks set agreed_due_date = due_date where ref_type = 'amc_renewal' and agreed_due_date is null;

-- 00:10 IST, after the technicians' end-of-day job; the 06:30 check alerts the master when it did not run or failed
insert into public.cron_job_heartbeats (job_key, last_run_at, last_status) values ('amc_daily_tick', now(), 'ok') on conflict (job_key) do nothing;
select cron.schedule('amc-daily-tick', '40 18 * * *', $job$select public.amc_daily_tick()$job$);
select cron.schedule('amc-daily-deadman', '0 1 * * *', $job$select public._amc_assign_deadman_check('amc_daily_tick')$job$);
