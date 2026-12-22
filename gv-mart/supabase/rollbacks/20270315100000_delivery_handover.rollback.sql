-- Rollback for 20270315100000 delivery-handover.
-- ORDER: roll the app back FIRST (Accept products, Hand over form, Deliveries tab, Settings delivery pay), then run this file.
-- Restores (bodies below): verify_visit_otp, admin_override_visit_completion, tech_mark_delivery_picked_up LIVE bodies (from
-- _local_only/rehearsal-files/tech-stock/live_*.sql; afterwards check md5(pg_get_functiondef(...)) =
-- c757f68180c13073856fd7450bfc4d86 / 6a74fba1bd2164621139e54f965613e8 / 4a7243469894c61d073fab24a33b1a79), and the step D
-- technician_spare_ledger view + my_stock_ledger body (20270313100000 sections 2 + 3), and _release_unstarted_jobs
-- (20270130130000 body).
-- Kept on purpose: delivery_picked_up_at/by written by accepts (admin screens read them), warranty serials set at
-- hand-over (audit_log has each change), installation_incentive_credits rows made by the delivery pay (the master already
-- approved or voids them; dropping them would change payroll), inventory_movements rows with reason delivery_from_technician
-- (stock levels already include them). The hand-over records themselves are lost: export delivery_handovers +
-- delivery_handover_units first if they are needed.
-- Aborts while a hand-over is pending (the technician would lose the screen to accept it) - cancel those first.

do $g$
begin
  if exists (select 1 from public.delivery_handovers where status = 'pending') then
    raise exception 'ABORT: pending delivery hand-overs exist; cancel them (cancel_delivery_handover) first';
  end if;
end $g$;

drop trigger service_tickets_delivery_job_pay on public.service_tickets;
drop trigger ab_delivery_needs_handover on public.service_tickets;
drop trigger service_tickets_delivery_handover on public.service_tickets;
drop trigger appointments_delivery_handover on public.appointments;
drop function public._trg_delivery_job_pay();
drop function public._trg_delivery_needs_handover();
drop function public._trg_delivery_handover_ticket();
drop function public._trg_delivery_handover_appointment();
drop function public.create_delivery_handover(uuid, jsonb, text, text);
drop function public.accept_delivery_handover(uuid, text);
drop function public.cancel_delivery_handover(uuid);
drop function public.delivery_handover_choices(uuid);
drop function public.deliveries_due();
drop function public._delivery_handover_recheck(uuid);
drop function public._delivery_handover_void(uuid, text);
drop function public._delivery_handover_result(uuid, boolean);
drop table public.delivery_handover_units;
drop table public.delivery_handovers;
alter table public.settings drop column delivery_job_pay;

-- LIVE body (tech_mark_delivery_picked_up)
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
  -- first press wins; pressing again just returns the recorded time
  update public.service_tickets
     set delivery_picked_up_at = coalesce(delivery_picked_up_at, now()),
         delivery_picked_up_by = coalesce(delivery_picked_up_by, auth.uid())
   where id = p_ticket_id
  returning delivery_picked_up_at into v_at;
  return v_at;
end;
$function$;
revoke all on function public.tech_mark_delivery_picked_up(uuid) from public, anon;
grant execute on function public.tech_mark_delivery_picked_up(uuid) to authenticated;

-- LIVE body (verify_visit_otp)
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

-- LIVE body (admin_override_visit_completion)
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

-- Step D view (20270313100000 section 2)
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
  coalesce(sum(case when m.reason in ('service_use_van', 'service_use_shortfall') then -m.change_qty else 0 end), 0)::integer as qty_used,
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
  and m.reason in ('spare_handover', 'service_use_van', 'service_use_shortfall', 'return', 'return_unused', 'return_damaged')
group by m.org_id, m.technician_id, t.profile_id, p.full_name, m.item_type, m.item_id, pr.name, s.name, g.name, s.sku, tsl.stock_qty;

revoke all on public.technician_spare_ledger from public, anon;
grant select on public.technician_spare_ledger to authenticated, service_role;

-- Step D my_stock_ledger (20270313100000 section 3)
create or replace function public.my_stock_ledger(p_from date default null, p_to date default null)
returns table (
  moved_at timestamptz,
  item_type public.item_type,
  item_id uuid,
  item_name text,
  kind text,     -- handed_over | used | returned | damaged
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
      when 'return_damaged' then 'damaged'
      else 'returned' end,
    case when m.reason in ('spare_handover', 'return', 'return_unused') then -m.change_qty else m.change_qty end,
    m.ref_id
  from public.inventory_movements m
  where m.org_id = v_org and m.technician_id = v_tech_id
    and m.reason in ('spare_handover', 'service_use_van', 'return', 'return_unused', 'return_damaged')
    and (m.created_at at time zone 'Asia/Kolkata')::date between v_from and v_to
  order by m.created_at desc, m.id;
end;
$$;
revoke all on function public.my_stock_ledger(date, date) from public, anon;
grant execute on function public.my_stock_ledger(date, date) to authenticated;

notify pgrst, 'reload schema';

-- 20270130130000 body (_release_unstarted_jobs); afterwards md5(replace(prosrc, chr(13), '')) = 19737c105b93f508e03b4a96efde562e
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
