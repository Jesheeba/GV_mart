-- ROLLBACK for 20270128100000_sale_cancellation. Restores the 5 Outstanding readers to their 2026-12-02 live bodies
-- and drops everything the migration added. Cancelled bills become normal bills again (their credit notes are lost):
-- only run before any real cancellation exists, or export sale_cancellations first.
begin;
drop trigger if exists zz_sale_return_tasks on public.tasks;
drop trigger if exists aa_returns_cancellation_guard on public.returns;
drop trigger if exists aa_payment_cancelled_bill on public.payments;
drop trigger if exists aa_invoice_cancel_guard on public.invoices;
drop function if exists public._trg_sale_return_tasks();
drop function if exists public.decide_returned_stock(uuid, text, uuid, date);
drop function if exists public.mark_return_collected(uuid);
drop function if exists public.reject_sale_cancellation(uuid, text);
drop function if exists public.approve_sale_cancellation(uuid, jsonb, public.payment_method, text, boolean, boolean, uuid, date, uuid);
drop function if exists public.request_sale_cancellation(uuid, text, jsonb, boolean, uuid, date, uuid);
drop function if exists public._sale_return_unstock(uuid);
drop function if exists public._sale_return_restock(uuid);
drop function if exists public.credit_note_no(integer);
drop function if exists public._sale_cancel_notify_master(uuid, text, text, text, uuid);
drop function if exists public._sale_cancel_check_pickup(uuid, uuid, uuid, date, uuid);
drop function if exists public._sale_cancel_address_text(uuid);
drop function if exists public._sale_cancel_bills(uuid, uuid);
drop function if exists public._sale_cancel_deduction_total(jsonb);
drop function if exists public._trg_returns_cancellation_guard();
drop function if exists public._trg_payment_cancelled_bill();
drop function if exists public._trg_invoice_cancel_guard();
CREATE OR REPLACE FUNCTION public._sync_outstanding_tasks_for_org(p_org_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_owner uuid;
  v_min_balance numeric;
  v_min_days integer;
  v_customer record;
  v_title text;
  v_existing_task_id uuid;
  v_existing_title text;
  v_created_or_updated int := 0;
  v_closed int := 0;
begin
  select coalesce(
           s.default_accounts_owner_id,
           (select p.id from public.profiles p
             where p.org_id = p_org_id and p.role = 'master' and p.is_active
             order by p.created_at asc limit 1)
         ),
         s.min_outstanding_balance,
         s.min_outstanding_days
    into v_owner, v_min_balance, v_min_days
  from public.settings s
  where s.org_id = p_org_id;

  if v_owner is null then
    -- no settings row, or no active master to fall back to -- nothing
    -- safe to assign a task to; skip this org for this run rather than
    -- raising and aborting every other org's sync.
    return 0;
  end if;

  for v_customer in
    select i.customer_id,
           sum(i.total - i.amount_paid) as outstanding,
           count(*) as invoice_count,
           min(i.created_at)::date as oldest_date,
           c.name as customer_name
    from public.invoices i
    join public.customers c on c.id = i.customer_id
    where i.org_id = p_org_id
      and i.payment_status <> 'paid'
      and i.total - i.amount_paid > 0
      and not public.is_test_customer(i.customer_id)
    group by i.customer_id, c.name
  loop
    select t.id, t.title into v_existing_task_id, v_existing_title
    from public.tasks t
    where t.org_id = p_org_id
      and t.ref_type = 'customer_outstanding'
      and t.ref_id = v_customer.customer_id
      and t.status = 'open';

    -- payment-followup (2026-12-01): no NEW customer task while a per-bill follow-up for this customer is open
    if v_customer.outstanding >= v_min_balance
       and (current_date - v_customer.oldest_date) >= v_min_days
       and (v_existing_task_id is not null or not exists (
             select 1 from public.tasks ft join public.invoices fi on fi.id = ft.ref_id
              where ft.org_id = p_org_id and ft.ref_type = 'invoice_payment_followup' and ft.status in ('open', 'rolled')
                and fi.customer_id = v_customer.customer_id)) then
      v_title := format('Follow up: %s outstanding (%s invoice%s) — %s',
                         to_char(v_customer.outstanding, 'FM999999999990.00'),
                         v_customer.invoice_count,
                         case when v_customer.invoice_count = 1 then '' else 's' end,
                         v_customer.customer_name);

      if v_existing_task_id is null then
        insert into public.tasks (org_id, assignee_id, assigned_by, title, due_date, source, ref_type, ref_id)
        values (p_org_id, v_owner, v_owner, v_title, current_date, 'system', 'customer_outstanding', v_customer.customer_id);
        v_created_or_updated := v_created_or_updated + 1;
      elsif v_existing_title is distinct from v_title then
        update public.tasks set title = v_title, updated_at = now() where id = v_existing_task_id;
        v_created_or_updated := v_created_or_updated + 1;
      end if;
    end if;
    -- below-threshold-but-not-zero customers with an existing open task are
    -- deliberately left alone here -- only a real zero balance (below)
    -- closes a task, so a partial payment doesn't flip it open/closed
    -- every run.
  end loop;

  -- close every open customer_outstanding task whose customer now has zero
  -- qualifying outstanding (payment landed, credit note, etc).
  update public.tasks t
    set status = 'done', updated_at = now()
  where t.org_id = p_org_id
    and t.ref_type = 'customer_outstanding'
    and t.status = 'open'
    and not exists (
      select 1 from public.invoices i
      where i.org_id = p_org_id and i.customer_id = t.ref_id
        and i.payment_status <> 'paid' and i.total - i.amount_paid > 0
    );
  get diagnostics v_closed = row_count;

  return v_created_or_updated + v_closed;
end;
$function$;

CREATE OR REPLACE FUNCTION public.report_customer_outstanding(p_cursor uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 50)
 RETURNS TABLE(customer_id uuid, customer_name text, outstanding_amount numeric, oldest_invoice_date date, open_reminder_count integer, next_reminder_at timestamp with time zone, open_task_count integer, task_assignee_name text, task_status text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org uuid := public.current_org_id();
begin
  if v_org is null or not coalesce(public.is_master(), false) then
    raise exception 'report_customer_outstanding: master only';
  end if;

  return query
  with outstanding as (
    select
      i.customer_id as cid,
      sum(i.total - i.amount_paid) as outstanding_amount,
      min((i.created_at at time zone 'Asia/Kolkata')::date) as oldest_invoice_date
    from public.invoices i
    where i.org_id = v_org
      and i.payment_status <> 'paid'
      and i.total - i.amount_paid > 0
      and not public.is_test_customer(i.customer_id)
    group by i.customer_id
  ),
  reminders as (
    select r.customer_id as cid, count(*)::int as open_count, min(r.due_at) as next_due_at
    from public.customer_outstanding_reminders r
    where r.org_id = v_org and r.status = 'open'
    group by r.customer_id
  ),
  tasks_agg as (
    select
      l.customer_id as cid,
      count(*)::int as open_count,
      -- single representative row (assignee/status of the most-recently-created open task) for the list tile
      (array_agg(p.full_name order by t.created_at desc))[1] as assignee_name,
      (array_agg(t.status::text order by t.created_at desc))[1] as status
    from public.customer_outstanding_links l
    join public.tasks t on t.id = l.task_id
    left join public.profiles p on p.id = t.assignee_id
    where l.org_id = v_org and t.status = 'open'
    group by l.customer_id
  )
  select
    o.cid,
    c.name,
    o.outstanding_amount,
    o.oldest_invoice_date,
    coalesce(rem.open_count, 0),
    rem.next_due_at,
    coalesce(ta.open_count, 0),
    ta.assignee_name,
    ta.status
  from outstanding o
  join public.customers c on c.id = o.cid
  left join reminders rem on rem.cid = o.cid
  left join tasks_agg ta on ta.cid = o.cid
  where p_cursor is null or o.cid > p_cursor
  order by o.cid
  limit greatest(1, least(p_limit, 200));
end;
$function$;

CREATE OR REPLACE FUNCTION public.report_customer_outstanding_detail(p_customer uuid)
 RETURNS TABLE(customer_id uuid, customer_name text, outstanding_amount numeric, oldest_invoice_date date, open_reminder_count integer, next_reminder_at timestamp with time zone, open_task_count integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org uuid := public.current_org_id();
begin
  if v_org is null or not coalesce(public.is_master(), false) then
    raise exception 'report_customer_outstanding_detail: master only';
  end if;

  return query
  select
    c.id,
    c.name,
    coalesce((
      select sum(i.total - i.amount_paid) from public.invoices i
      where i.org_id = v_org and i.customer_id = p_customer and i.payment_status <> 'paid' and i.total - i.amount_paid > 0
        and not public.is_test_customer(i.customer_id)
    ), 0),
    (select min((i.created_at at time zone 'Asia/Kolkata')::date) from public.invoices i
      where i.org_id = v_org and i.customer_id = p_customer and i.payment_status <> 'paid' and i.total - i.amount_paid > 0
        and not public.is_test_customer(i.customer_id)),
    (select count(*)::int from public.customer_outstanding_reminders r
      where r.org_id = v_org and r.customer_id = p_customer and r.status = 'open'),
    (select min(r.due_at) from public.customer_outstanding_reminders r
      where r.org_id = v_org and r.customer_id = p_customer and r.status = 'open'),
    (select count(*)::int from public.customer_outstanding_links l
      join public.tasks t on t.id = l.task_id
      where l.org_id = v_org and l.customer_id = p_customer and t.status = 'open')
  from public.customers c
  where c.id = p_customer and c.org_id = v_org;
end;
$function$;

CREATE OR REPLACE FUNCTION public.close_outstanding_reminders_if_zero(p_customer uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org uuid := public.current_org_id();
  v_outstanding numeric;
  v_closed int;
begin
  if v_org is null or not coalesce(public.is_master(), false) then
    raise exception 'close_outstanding_reminders_if_zero: master only';
  end if;

  select coalesce(sum(i.total - i.amount_paid), 0) into v_outstanding
  from public.invoices i
  where i.org_id = v_org and i.customer_id = p_customer and i.payment_status <> 'paid' and i.total - i.amount_paid > 0;

  if v_outstanding > 0 then
    return 0;
  end if;

  with closed as (
    update public.customer_outstanding_reminders
      set status = 'done', source = 'system', closed_by = null, closed_at = now(),
          close_reason = 'outstanding reached zero'
      where org_id = v_org and customer_id = p_customer and status = 'open'
      returning 1
  )
  select count(*) into v_closed from closed;

  return v_closed;
end;
$function$;

CREATE OR REPLACE FUNCTION public.close_outstanding_reminders_if_zero_bulk()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org uuid := public.current_org_id();
  v_total_closed int := 0;
  v_customer record;
  v_outstanding numeric;
  v_closed int;
begin
  if v_org is null or not coalesce(public.is_master(), false) then
    raise exception 'close_outstanding_reminders_if_zero_bulk: master only';
  end if;

  for v_customer in
    select distinct customer_id
    from public.customer_outstanding_reminders
    where org_id = v_org and status = 'open'
  loop
    select coalesce(sum(i.total - i.amount_paid), 0) into v_outstanding
    from public.invoices i
    where i.org_id = v_org
      and i.customer_id = v_customer.customer_id
      and i.payment_status <> 'paid'
      and i.total - i.amount_paid > 0;

    if v_outstanding <= 0 then
      with closed as (
        update public.customer_outstanding_reminders
          set status = 'done', source = 'system', closed_by = null, closed_at = now(),
              close_reason = 'outstanding reached zero'
          where org_id = v_org and customer_id = v_customer.customer_id and status = 'open'
          returning 1
      )
      select count(*) into v_closed from closed;
      v_total_closed := v_total_closed + v_closed;
    end if;
  end loop;

  return v_total_closed;
end;
$function$;

delete from public.returns where cancellation_id is not null;
alter table public.returns drop column if exists decided_at, drop column if exists decided_by, drop column if exists restocked_at,
  drop column if exists collected_at, drop column if exists service_task_id, drop column if exists stock_action,
  drop column if exists invoice_item_id, drop column if exists cancellation_id;
alter table public.warranties drop column if exists void_reason, drop column if exists voided_at;
alter table public.invoices drop column if exists cancellation_id, drop column if exists cancelled_at;
drop table if exists public.sale_cancellations;
notify pgrst, 'reload schema';
commit;
