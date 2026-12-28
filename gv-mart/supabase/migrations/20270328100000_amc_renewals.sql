-- AMC renewal (build-docs/features/amc-renewal.md, amc-call-outcomes.md): link between old and new AMC, call results, staff renewal.
-- Creates no tasks by itself; the automatic tasks come with feature 3 (amc-automation).

-- ---------- data ----------
alter table public.amc_contracts add column renewed_from_contract_id uuid references public.amc_contracts(id) on delete set null;
-- one live renewal per AMC; a cancelled renewal frees the old AMC
create unique index amc_contracts_renewed_from_uniq on public.amc_contracts (renewed_from_contract_id) where cancelled_at is null;

create table public.amc_renewals (
  contract_id        uuid primary key references public.amc_contracts(id) on delete cascade,
  org_id             uuid not null references public.organizations(id) on delete cascade,
  status             text not null default 'pending' check (status in ('pending', 'follow_up', 'renewed', 'declined')),
  next_followup_date date,
  last_outcome       text,
  no_answer_count    integer not null default 0,
  promised_amount    numeric(12, 2),
  reason             text check (reason in ('price_high', 'service_unhappy', 'other_company', 'bought_new', 'not_in_use', 'moved_away', 'other',
                                            'do_not_contact', 'renewal_cancelled', 'contract_cancelled')),
  remarks            text check (length(remarks) <= 500),
  renewed_at         timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  check (status <> 'declined' or reason is not null)
);
create index amc_renewals_org_idx on public.amc_renewals (org_id);
create trigger set_updated_at before update on public.amc_renewals for each row execute function public.set_updated_at();
alter table public.amc_renewals enable row level security;
revoke all on public.amc_renewals from public, anon, authenticated;
grant select on public.amc_renewals to authenticated;
create policy amc_renewals_select_staff on public.amc_renewals for select to authenticated
  using (org_id = (select public.current_org_id()) and (select public.is_staff()));

create unique index tasks_amc_renewal_uniq on public.tasks (org_id, ref_id) where ref_type = 'amc_renewal';
alter table public.task_logs drop constraint task_logs_kind_check;
alter table public.task_logs add constraint task_logs_kind_check
  check (kind in ('note', 'reassigned', 'status', 'due_moved', 'started', 'verified', 'call'));

-- ---------- helpers (server only) ----------
-- oldest active operations manager, else master
create function public._amc_office_person(p_org uuid) returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select id from public.profiles where org_id = p_org and is_active and role in ('operation_admin', 'master')
   order by (role = 'master'), created_at limit 1
$$;

-- all renewals of one customer + product wait for each other, so two sales cannot renew the same AMC
create function public._amc_renewal_lock(p_customer uuid, p_product uuid) returns void
language sql security definer set search_path = public, pg_temp as $$
  select pg_advisory_xact_lock(hashtextextended('amc_renewal:' || p_customer || ':' || p_product, 0))
$$;

-- creates or moves the one renewal task; a closed task opens again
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

-- ---------- link old and new AMC, on every sale path ----------
create function public._trg_amc_renewal_link() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  new.renewed_from_contract_id := nullif(current_setting('app.amc_renewal_of', true), '')::uuid;  -- set by renew_amc_contract
  if new.renewed_from_contract_id is not null or new.cancelled_at is not null then return new; end if;
  begin
    perform public._amc_renewal_lock(new.customer_id, new.product_id);
    -- two units of one product: the one still being followed up first, then the oldest
    select c.id into new.renewed_from_contract_id
      from public.amc_contracts c left join public.amc_renewals r on r.contract_id = c.id
     where c.org_id = new.org_id and c.customer_id = new.customer_id and c.product_id = new.product_id
       and c.cancelled_at is null and c.expiry_date <= v_today + 60 and c.expiry_date < new.expiry_date
       and not exists (select 1 from public.amc_contracts n where n.renewed_from_contract_id = c.id and n.cancelled_at is null)
     order by (coalesce(r.status, '') = 'declined'), c.expiry_date, c.id limit 1;
  exception when others then  -- a sale never fails because of the link
    new.renewed_from_contract_id := null;
    perform public._service_ledger_error(new.org_id, 'AMC renewal link', new.id, sqlerrm);
  end;
  return new;
end $$;
create trigger aa_amc_renewal_link before insert on public.amc_contracts for each row execute function public._trg_amc_renewal_link();

-- the app may not write the link itself
create function public._trg_amc_renewal_link_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if current_user in ('authenticated', 'anon') then new.renewed_from_contract_id := old.renewed_from_contract_id; end if;
  return new;
end $$;
create trigger aa_amc_renewal_link_guard before update of renewed_from_contract_id on public.amc_contracts
  for each row execute function public._trg_amc_renewal_link_guard();

create function public._trg_amc_renewal_sold() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into public.amc_renewals as r (contract_id, org_id, status, renewed_at, last_outcome)
  values (new.renewed_from_contract_id, new.org_id, 'renewed', now(), 'renewed')
  on conflict (contract_id) do update
    set status = 'renewed', renewed_at = now(), last_outcome = 'renewed', next_followup_date = null, reason = null, no_answer_count = 0, promised_amount = null;
  update public.tasks set status = 'done' where ref_type = 'amc_renewal' and ref_id = new.renewed_from_contract_id and status in ('open', 'rolled');
  return null;
exception when others then
  perform public._service_ledger_error(new.org_id, 'AMC renewal', new.id, sqlerrm);
  return null;
end $$;
create trigger zz_amc_renewal_sold after insert on public.amc_contracts
  for each row when (new.renewed_from_contract_id is not null) execute function public._trg_amc_renewal_sold();

create function public._trg_amc_renewal_cancelled() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_old public.amc_contracts; v_today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  -- this AMC's own renewal call is no longer needed
  update public.tasks set status = 'cancelled', status_reason = 'The AMC was cancelled'
   where ref_type = 'amc_renewal' and ref_id = new.id and status in ('open', 'rolled');
  update public.amc_renewals set status = 'declined', reason = 'contract_cancelled', next_followup_date = null
   where contract_id = new.id and status in ('pending', 'follow_up');

  -- it was itself a renewal: the old AMC is not renewed any more
  select * into v_old from public.amc_contracts where id = new.renewed_from_contract_id and cancelled_at is null;
  if v_old.id is not null then
    if v_today <= v_old.expiry_date + 30 then
      update public.amc_renewals set status = 'follow_up', renewed_at = null, last_outcome = null, next_followup_date = v_today where contract_id = v_old.id;
      perform public._amc_renewal_task(v_old.id, v_today, null,
        (select coalesce(t.assignee_id, public._amc_office_person(v_old.org_id)) from (select 1) x
           left join public.tasks t on t.ref_type = 'amc_renewal' and t.ref_id = v_old.id), 'The renewed AMC was cancelled');
    else
      update public.amc_renewals set status = 'declined', reason = 'renewal_cancelled', renewed_at = null where contract_id = v_old.id;
    end if;
  end if;
  return null;
exception when others then
  perform public._service_ledger_error(new.org_id, 'AMC renewal cancel', new.id, sqlerrm);
  return null;
end $$;
create trigger zz_amc_renewal_cancelled after update of cancelled_at on public.amc_contracts
  for each row when (old.cancelled_at is null and new.cancelled_at is not null) execute function public._trg_amc_renewal_cancelled();

-- ---------- a renewal task closes and moves only through a call result ----------
create function public._trg_guard_amc_renewal_task() returns trigger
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
-- definer: a sales person may not be able to read every profile
create function public.list_renewal_people(p_org uuid) returns table (id uuid, full_name text)
language sql stable security definer set search_path = public, pg_temp as $$
  select p.id, p.full_name from public.profiles p
   where p.org_id = p_org and p.is_active and p.role in ('master', 'operation_admin', 'sales_admin')
     and (auth.uid() is null or p_org = public.current_org_id()) order by p.full_name
$$;
create trigger aab_guard_amc_renewal_task before insert or update on public.tasks for each row execute function public._trg_guard_amc_renewal_task();

-- ---------- actions ----------
-- the AMC, locked, if it can still be renewed
create function public._amc_renewal_for_action(p_contract_id uuid) returns public.amc_contracts
language plpgsql security definer set search_path = public, pg_temp as $$
declare c public.amc_contracts;
begin
  if auth.uid() is null then raise exception 'Please sign in.'; end if;
  select * into c from public.amc_contracts where id = p_contract_id and org_id = public.current_org_id();
  if c.id is null then raise exception 'AMC not found.'; end if;
  perform public._amc_renewal_lock(c.customer_id, c.product_id);
  select * into c from public.amc_contracts where id = p_contract_id for update;
  if c.cancelled_at is not null then raise exception 'This AMC is cancelled.'; end if;
  if exists (select 1 from public.amc_contracts n where n.renewed_from_contract_id = c.id and n.cancelled_at is null) then
    raise exception 'This AMC is already renewed.';
  end if;
  return c;
end $$;

create function public.log_amc_renewal_followup(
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

-- sells the new AMC with the normal sale function: same price, bill, visits and gift
create function public.renew_amc_contract(
  p_contract_id uuid, p_plan_id uuid, p_payment_method public.payment_method default null, p_txn_id text default null,
  p_payment_description text default null, p_gst_inclusive boolean default null, p_no_gst boolean default null
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare c public.amc_contracts; r jsonb;
begin
  if not (public.is_ops_staff() or public.is_sales_staff()) then
    raise exception 'Only a sales person, the operations manager or the master can renew an AMC.';
  end if;
  c := public._amc_renewal_for_action(p_contract_id);
  perform set_config('app.amc_renewal_of', c.id::text, true);
  r := public.sell_amc_plan(c.org_id, c.customer_id, c.product_id, p_plan_id,
         greatest(c.expiry_date, (now() at time zone 'Asia/Kolkata')::date), null, null, false,
         p_payment_method, p_txn_id, p_payment_description, p_gst_inclusive, p_no_gst);
  perform set_config('app.amc_renewal_of', '', true);
  return r;
end $$;

-- ---------- list ----------
create function public.list_amc_renewals(p_view text default 'all', p_from date default null, p_to date default null, p_search text default null, p_contract_id uuid default null)
returns table (
  contract_id uuid, customer_id uuid, customer_name text, customer_mobile text, product_name text, plan_id uuid, plan_name text, start_date date, expiry_date date,
  renewal_amount numeric, last_followup_at timestamptz, last_outcome text, next_followup_date date, no_answer_count integer, promised_amount numeric,
  task_id uuid, assignee_id uuid, assignee_name text, renewal_status text, reason text, remarks text, renewed_at timestamptz, renewed_contract_id uuid
)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_month date := date_trunc('month', v_today)::date;
  v_search text := lower(btrim(coalesce(p_search, '')));
begin
  if not coalesce(public.is_staff(), false) then raise exception 'Only office staff can see renewals.'; end if;
  if p_view is null or p_view not in ('all', 'expiring_today', 'expiring_week', 'expiring_month', 'expired_not_renewed', 'renewed') then
    raise exception 'list_amc_renewals: unknown view %', p_view;
  end if;
  return query
  select c.id, cu.id, cu.name, cu.mobile, p.name, pl.id, pl.name, c.start_date, c.expiry_date,
         round(coalesce(pl.price_per_year * pl.years, pl.price), 2),
         (select max(l.created_at) from public.task_logs l where l.task_id = t.id and l.kind = 'call'),
         r.last_outcome, r.next_followup_date, coalesce(r.no_answer_count, 0), r.promised_amount,
         t.id, t.assignee_id, a.full_name, case when n.id is not null then 'renewed' else coalesce(r.status, 'pending') end,
         r.reason, r.remarks, coalesce(r.renewed_at, n.created_at), n.id
    from public.amc_contracts c
    join public.customers cu on cu.id = c.customer_id
    join public.products p on p.id = c.product_id
    join public.amc_plans pl on pl.id = c.plan_id
    left join public.amc_renewals r on r.contract_id = c.id
    left join public.amc_contracts n on n.renewed_from_contract_id = c.id and n.cancelled_at is null
    left join public.tasks t on t.ref_type = 'amc_renewal' and t.ref_id = c.id and t.org_id = c.org_id
    left join public.profiles a on a.id = t.assignee_id
   where c.org_id = public.current_org_id() and c.cancelled_at is null
     and (p_contract_id is null or c.id = p_contract_id)
     and (v_search = '' or strpos(lower(cu.name), v_search) > 0 or strpos(cu.mobile, v_search) > 0)
     and case p_view
           when 'renewed' then n.id is not null
                and (coalesce(r.renewed_at, n.created_at) at time zone 'Asia/Kolkata')::date
                    between coalesce(p_from, v_month) and coalesce(p_to, (v_month + interval '1 month')::date - 1)
           else (p_from is null or c.expiry_date >= p_from) and (p_to is null or c.expiry_date <= p_to)
                and (p_view = 'all' or n.id is null and case p_view
                  when 'expiring_today' then c.expiry_date = v_today
                  when 'expiring_week'  then c.expiry_date between v_today and date_trunc('week', v_today)::date + 6
                  when 'expiring_month' then c.expiry_date between v_today and (v_month + interval '1 month')::date - 1
                  else c.expiry_date < v_today end)
         end
   order by c.expiry_date, cu.name, c.id;
end $$;

-- ---------- who may call what ----------
revoke all on function public._amc_office_person(uuid), public._amc_renewal_lock(uuid, uuid), public._amc_renewal_task(uuid, date, timestamptz, uuid, text),
  public._trg_amc_renewal_link(), public._trg_amc_renewal_link_guard(), public._trg_amc_renewal_sold(), public._trg_amc_renewal_cancelled(),
  public._trg_guard_amc_renewal_task(), public._amc_renewal_for_action(uuid) from public, anon, authenticated;
revoke all on function public.list_renewal_people(uuid), public.log_amc_renewal_followup(uuid, text, text, date, time, text, numeric, uuid),
  public.renew_amc_contract(uuid, uuid, public.payment_method, text, text, boolean, boolean), public.list_amc_renewals(text, date, date, text, uuid) from public, anon;
grant execute on function public.list_renewal_people(uuid), public.log_amc_renewal_followup(uuid, text, text, date, time, text, numeric, uuid),
  public.renew_amc_contract(uuid, uuid, public.payment_method, text, text, boolean, boolean), public.list_amc_renewals(text, date, date, text, uuid) to authenticated;
