-- F6 test technicians (2026-12-02, owner: "Aakash, Subash, Barathan are just in a testing phase").
-- build-docs/features/tech-test-technicians.md. Function bodies copied from LIVE (md5 pins in the generator):
--   _auto_assign_ticket_internal d14e7265…, _auto_assign_next_ticket_to_technician f5f57451…,
--   _next_ticket_available_for_technician 11c3a78a…, assign_ticket_technician 51d06e79…, _visit_is_test 0e30028c….
-- Data (flagging the 3 technicians) is NOT here: supabase/ops/20270128100000_test_technicians.data.sql, applied only on "go apply".

alter table public.technicians add column if not exists is_test boolean not null default false;
comment on column public.technicians.is_test is 'Test technician: real tickets are never auto-assigned to them, test tickets only to them; their visits count as test data. Master-only.';

create or replace function public._trg_technician_is_test_guard()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  if (tg_op = 'INSERT' and new.is_test) or (tg_op = 'UPDATE' and new.is_test is distinct from old.is_test) then
    if auth.uid() is not null and not public.is_master() then
      raise exception 'only the master can flag or unflag a test technician';
    end if;
  end if;
  return new;
end;
$function$;
revoke execute on function public._trg_technician_is_test_guard() from public, anon, authenticated;

drop trigger if exists aa_guard_technician_is_test on public.technicians;
create trigger aa_guard_technician_is_test before insert or update of is_test on public.technicians
  for each row execute function public._trg_technician_is_test_guard();

CREATE OR REPLACE FUNCTION public._auto_assign_ticket_internal(p_ticket_id uuid, p_org_id uuid, p_skip_rating_logic boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_ticket service_tickets;
  v_appointment appointments;
  v_addr addresses;
  v_tech_id uuid;
  v_tech_count integer;
  v_prior_ticket_id uuid;
  v_prior_tech_id uuid;
  v_prior_stars numeric(2,1);
  v_settings settings;
  v_sla_hours numeric;
  v_tech_name text;
  v_channel_suffix text;
  v_is_test boolean;
begin
  select * into v_ticket from public.service_tickets where id = p_ticket_id;
  if v_ticket.id is null then
    raise exception '_auto_assign_ticket_internal: ticket % not found', p_ticket_id;
  end if;

  -- Only WhatsApp gets a marker, matching TicketBadges.tsx's ChannelBadge
  -- convention (only WhatsApp visually stands out; the other 4 channel
  -- values are treated as equivalent "not WhatsApp" origins).
  -- F6: test tickets go only to test technicians, real tickets only to real ones
  v_is_test := public._ticket_is_test(p_ticket_id);

  v_channel_suffix := case when v_ticket.channel = 'whatsapp' then ' (via WhatsApp)' else '' end;

  select * into v_appointment from public.appointments
  where ticket_id = p_ticket_id and status in ('scheduled', 'in_progress')
  order by created_at desc limit 1;
  if v_appointment.id is null then
    raise exception '_auto_assign_ticket_internal: ticket % has no open appointment to assign', p_ticket_id;
  end if;
  if v_appointment.technician_id is not null then
    return jsonb_build_object('assigned', false, 'reason_key', 'service.assign.alreadyAssigned');
  end if;

  if v_ticket.product_id is null and v_ticket.unlisted_product_name is null then
    -- 2026-08-31 fix: this used to return here with ZERO notification —
    -- a booking could complete and then sit invisible to staff forever if
    -- it somehow reached this state. Reuses the same 'ticket_unassigned'
    -- type as the "no technician available" case below (same staff
    -- action needed: go look at this ticket), not a new type value.
    insert into public.notifications (org_id, role, type, title, body, ref_id)
    values (p_org_id, 'operation_admin', 'ticket_unassigned', 'Ticket needs manual assignment' || v_channel_suffix,
      format('Ticket %s has no product on file and cannot be auto-assigned — add a product to proceed.', p_ticket_id), p_ticket_id);
    return jsonb_build_object('assigned', false, 'reason_key', 'service.assign.productRequired');
  end if;

  if v_ticket.address_id is not null then
    select * into v_addr from public.addresses where id = v_ticket.address_id;
  end if;

  if not p_skip_rating_logic then
    select st2.id into v_prior_ticket_id
    from public.service_tickets st2
    where st2.customer_id = v_ticket.customer_id and st2.id <> p_ticket_id and st2.status = 'completed'
    order by st2.updated_at desc limit 1;

    if v_prior_ticket_id is not null then
      select sv.technician_id, r.stars into v_prior_tech_id, v_prior_stars
      from public.service_visits sv
      left join public.ratings r on r.visit_id = sv.id
      where sv.ticket_id = v_prior_ticket_id
      order by sv.timer_start desc limit 1;
    end if;

    if v_prior_stars >= 4 and v_prior_tech_id is not null then
      select t.id into v_tech_id
      from public.technicians t
      where t.id = v_prior_tech_id and t.org_id = p_org_id and t.is_active = true and t.is_test = v_is_test
        and exists (
          select 1 from public.attendance a
          where a.technician_id = t.id and a.org_id = p_org_id and a.date = (now() at time zone 'Asia/Kolkata')::date
            and a.check_in_at is not null and a.check_out_at is null
        )
        and not public._tech_busy_at(t.id, v_appointment.scheduled_at, public._ticket_minutes(v_ticket.id), v_appointment.id)
      for update of t skip locked;
    elsif v_prior_stars is not null and v_prior_stars <= 3 then
      select t.id into v_tech_id
      from public.technicians t
      where t.org_id = p_org_id and t.is_active = true and t.is_test = v_is_test
        and exists (
          select 1 from public.attendance a
          where a.technician_id = t.id and a.org_id = p_org_id and a.date = (now() at time zone 'Asia/Kolkata')::date
            and a.check_in_at is not null and a.check_out_at is null
        )
        and not public._tech_busy_at(t.id, v_appointment.scheduled_at, public._ticket_minutes(v_ticket.id), v_appointment.id)
      order by (
        select avg(r2.stars) from public.ratings r2
        join public.service_visits sv2 on sv2.id = r2.visit_id
        where sv2.technician_id = t.id
      ) desc nulls last
      for update of t skip locked
      limit 1;
    end if;
  end if;

  if v_tech_id is null then
    select t.id into v_tech_id
    from public.technicians t
    left join lateral (
      select tl.lat, tl.lng from public.technician_locations tl
      where tl.technician_id = t.id order by tl.recorded_at desc limit 1
    ) loc on true
    where t.org_id = p_org_id
      and t.is_active = true and t.is_test = v_is_test
      and (
        (v_appointment.scheduled_at is not null and (v_appointment.scheduled_at at time zone 'Asia/Kolkata')::date > (now() at time zone 'Asia/Kolkata')::date)
        or exists (
          select 1 from public.attendance a
          where a.technician_id = t.id and a.org_id = p_org_id and a.date = (now() at time zone 'Asia/Kolkata')::date
            and a.check_in_at is not null and a.check_out_at is null
        )
      )
      and (
        v_appointment.scheduled_at is null
        or (v_appointment.scheduled_at at time zone 'Asia/Kolkata')::date <= (now() at time zone 'Asia/Kolkata')::date
        or not exists (
          select 1 from public.technician_availability ta
          where ta.technician_id = t.id
            and ta.date = (v_appointment.scheduled_at at time zone 'Asia/Kolkata')::date
            and ta.status = 'leave'
        )
      )
      -- busy only at an OVERLAPPING time (was: any open appointment of any date)
      and not public._tech_busy_at(t.id, v_appointment.scheduled_at, public._ticket_minutes(v_ticket.id), v_appointment.id)
      and coalesce((
        select sum(public._ticket_minutes(st2.id))
        from public.appointments a2
        join public.service_tickets st2 on st2.id = a2.ticket_id
        where a2.technician_id = t.id
          and a2.status in ('scheduled', 'in_progress')
          and (a2.scheduled_at at time zone 'Asia/Kolkata')::date = coalesce((v_appointment.scheduled_at at time zone 'Asia/Kolkata')::date, (now() at time zone 'Asia/Kolkata')::date)
      ), 0) + public._ticket_minutes(v_ticket.id) <= t.daily_capacity_minutes
    order by
      case when loc.lat is not null and v_addr.lat is not null and v_addr.lng is not null
        then point(loc.lng, loc.lat) <-> point(v_addr.lng, v_addr.lat)
        else null
      end asc nulls last,
      (
        select count(*) from public.appointments a2
        where a2.technician_id = t.id and (a2.scheduled_at at time zone 'Asia/Kolkata')::date = coalesce((v_appointment.scheduled_at at time zone 'Asia/Kolkata')::date, (now() at time zone 'Asia/Kolkata')::date)
      ) asc,
      t.created_at asc
    for update of t skip locked
    limit 1;
  end if;

  if v_tech_id is null then
    select count(*) into v_tech_count
    from public.technicians t
    where t.org_id = p_org_id and t.is_active = true and t.is_test = v_is_test
      and exists (
        select 1 from public.attendance a
        where a.technician_id = t.id and a.org_id = p_org_id and a.date = (now() at time zone 'Asia/Kolkata')::date
          and a.check_in_at is not null and a.check_out_at is null
      );
    insert into public.notifications (org_id, role, type, title, body, ref_id)
    values (p_org_id, 'operation_admin', 'ticket_unassigned', 'Ticket needs manual assignment' || v_channel_suffix,
      format('No free technician is available for ticket %s (%s checked in today).', p_ticket_id, v_tech_count), p_ticket_id);
    return jsonb_build_object('assigned', false, 'reason_key', 'service.assign.noneAvailable');
  end if;

  update public.appointments set technician_id = v_tech_id, follow_up_flagged_at = null where id = v_appointment.id;
  update public.service_tickets set status = 'assigned' where id = p_ticket_id;

  select * into v_settings from public.settings where org_id = p_org_id;
  v_sla_hours := case v_ticket.priority
    when 'very_urgent' then v_settings.sla_hours_very_urgent
    when 'urgent' then v_settings.sla_hours_urgent
    else v_settings.sla_hours_normal
  end;
  update public.service_tickets
  set assigned_at = now(), sla_due_at = greatest(now(), coalesce(v_appointment.scheduled_at, now())) + v_sla_hours * interval '1 hour'
  where id = p_ticket_id;

  select p.full_name into v_tech_name
  from public.technicians t join public.profiles p on p.id = t.profile_id
  where t.id = v_tech_id;

  insert into public.notifications (org_id, user_id, type, title, body, ref_id)
  select p_org_id, p.id, 'appointment_assigned', 'New job assigned',
         format('Ticket %s assigned to you.', p_ticket_id), v_appointment.id
  from public.technicians t join public.profiles p on p.id = t.profile_id
  where t.id = v_tech_id;

  insert into public.notifications (org_id, role, type, title, body, ref_id)
  values (p_org_id, 'operation_admin', 'ticket_auto_assigned', 'Ticket auto-assigned' || v_channel_suffix,
    format('%s auto-assigned to %s.', coalesce(v_ticket.name_of_complaint, 'Ticket ' || p_ticket_id), coalesce(v_tech_name, 'a technician')),
    p_ticket_id);

  return jsonb_build_object('assigned', true, 'technician_id', v_tech_id, 'appointment_id', v_appointment.id);
end;
$function$;

CREATE OR REPLACE FUNCTION public._auto_assign_next_ticket_to_technician(p_org_id uuid, p_technician_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_tech technicians;
  v_appointment_id uuid;
  v_ticket_id uuid;
  v_ticket service_tickets;
  v_settings settings;
  v_sla_hours numeric;
  v_tech_name text;
begin
  select * into v_tech from public.technicians where id = p_technician_id and org_id = p_org_id;
  if v_tech.id is null or not v_tech.is_active then
    return jsonb_build_object('assigned', false, 'reason_key', 'service.assign.technicianInactive');
  end if;

  -- free for the next job unless something overlaps right now (was: any open appointment of any date)
  if public._tech_busy_at(p_technician_id, now(), 1, null) then
    return jsonb_build_object('assigned', false, 'reason_key', 'service.assign.alreadyBusy');
  end if;

  if not exists (
    select 1 from public.attendance a
    where a.technician_id = p_technician_id and a.org_id = p_org_id and a.date = (now() at time zone 'Asia/Kolkata')::date
      and a.check_in_at is not null and a.check_out_at is null
  ) then
    return jsonb_build_object('assigned', false, 'reason_key', 'service.assign.notPresent');
  end if;

  select a.id, a.ticket_id into v_appointment_id, v_ticket_id
  from public.appointments a
  join public.service_tickets st on st.id = a.ticket_id
  left join public.addresses addr on addr.id = st.address_id
  left join lateral (
    select tl.lat, tl.lng from public.technician_locations tl
    where tl.technician_id = p_technician_id order by tl.recorded_at desc limit 1
  ) loc on true
  where a.org_id = p_org_id
    and a.technician_id is null
    and a.status in ('scheduled', 'in_progress')
    and st.status = 'open'
    and st.type::text is distinct from 'rework' -- REWORK: stays with its technician unless ops reassign
    and public._ticket_is_test(st.id) = v_tech.is_test -- F6 test/real split
    and (st.product_id is not null or st.unlisted_product_name is not null)
    and not public._tech_busy_at(p_technician_id, coalesce(a.scheduled_at, now()), public._ticket_minutes(st.id), a.id)
    and (a.scheduled_at is null or (a.scheduled_at at time zone 'Asia/Kolkata')::date <= (now() at time zone 'Asia/Kolkata')::date)
    and coalesce((
      select sum(public._ticket_minutes(st2.id))
      from public.appointments a2
      join public.service_tickets st2 on st2.id = a2.ticket_id
      where a2.technician_id = p_technician_id
        and a2.status in ('scheduled', 'in_progress')
        and (a2.scheduled_at at time zone 'Asia/Kolkata')::date = coalesce((a.scheduled_at at time zone 'Asia/Kolkata')::date, (now() at time zone 'Asia/Kolkata')::date)
    ), 0) + public._ticket_minutes(st.id) <= v_tech.daily_capacity_minutes
  order by
    case st.priority when 'very_urgent' then 0 when 'urgent' then 1 else 2 end asc,
    case when loc.lat is not null and addr.lat is not null and addr.lng is not null
      then point(loc.lng, loc.lat) <-> point(addr.lng, addr.lat)
      else null
    end asc nulls last,
    coalesce(a.scheduled_at, st.created_at) asc
  for update of a skip locked
  limit 1;

  if v_appointment_id is null then
    return jsonb_build_object('assigned', false, 'reason_key', 'service.assign.noneWaiting');
  end if;

  update public.appointments set technician_id = p_technician_id, follow_up_flagged_at = null where id = v_appointment_id;
  update public.service_tickets set status = 'assigned' where id = v_ticket_id;

  select * into v_ticket from public.service_tickets where id = v_ticket_id;
  select * into v_settings from public.settings where org_id = p_org_id;
  v_sla_hours := case v_ticket.priority
    when 'very_urgent' then v_settings.sla_hours_very_urgent
    when 'urgent' then v_settings.sla_hours_urgent
    else v_settings.sla_hours_normal
  end;
  update public.service_tickets
  set assigned_at = now(),
      sla_due_at = (select greatest(now(), coalesce(a9.scheduled_at, now())) from public.appointments a9 where a9.id = v_appointment_id)
                   + v_sla_hours * interval '1 hour'
  where id = v_ticket_id;

  select p.full_name into v_tech_name
  from public.technicians t join public.profiles p on p.id = t.profile_id
  where t.id = p_technician_id;

  insert into public.notifications (org_id, user_id, type, title, body, ref_id)
  select p_org_id, p.id, 'appointment_assigned', 'New job assigned',
         format('Ticket %s assigned to you.', v_ticket_id), v_appointment_id
  from public.technicians t join public.profiles p on p.id = t.profile_id
  where t.id = p_technician_id;

  insert into public.notifications (org_id, role, type, title, body, ref_id)
  values (p_org_id, 'operation_admin', 'ticket_auto_assigned', 'Ticket auto-assigned',
    format('%s auto-assigned to %s.', coalesce(v_ticket.name_of_complaint, 'Ticket ' || v_ticket_id), coalesce(v_tech_name, 'a technician')),
    v_ticket_id);

  return jsonb_build_object('assigned', true, 'technician_id', p_technician_id, 'appointment_id', v_appointment_id, 'ticket_id', v_ticket_id);
end;
$function$;

CREATE OR REPLACE FUNCTION public._next_ticket_available_for_technician(p_org_id uuid, p_technician_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1
    from public.appointments a
    join public.service_tickets st on st.id = a.ticket_id
    join public.technicians t on t.id = p_technician_id
    where a.org_id = p_org_id
      and a.technician_id is null
      and a.status in ('scheduled', 'in_progress')
      and st.status = 'open'
      and st.type::text is distinct from 'rework' -- REWORK
      and public._ticket_is_test(st.id) = t.is_test -- F6 test/real split
      and (st.product_id is not null or st.unlisted_product_name is not null)
      and not public._tech_busy_at(p_technician_id, now(), 1, null)
      and not public._tech_busy_at(p_technician_id, coalesce(a.scheduled_at, now()), public._ticket_minutes(st.id), a.id)
      and (a.scheduled_at is null or (a.scheduled_at at time zone 'Asia/Kolkata')::date <= (now() at time zone 'Asia/Kolkata')::date)
      and coalesce((
        select sum(public._ticket_minutes(st2.id))
        from public.appointments a2
        join public.service_tickets st2 on st2.id = a2.ticket_id
        where a2.technician_id = p_technician_id
          and a2.status in ('scheduled', 'in_progress')
          and (a2.scheduled_at at time zone 'Asia/Kolkata')::date = coalesce((a.scheduled_at at time zone 'Asia/Kolkata')::date, (now() at time zone 'Asia/Kolkata')::date)
      ), 0) + public._ticket_minutes(st.id) <= t.daily_capacity_minutes
  );
$function$;

CREATE OR REPLACE FUNCTION public.assign_ticket_technician(p_appointment_id uuid, p_technician_id uuid, p_force boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org_id uuid;
  v_appointment appointments;
  v_ticket service_tickets;
  v_conflict_appt_id uuid;
  v_customer_conflict_id uuid;
  v_settings settings;
  v_sla_hours numeric;
begin
  if not public.is_ops_staff() then
    raise exception 'assign_ticket_technician: only master or operation_admin may assign';
  end if;

  select * into v_appointment from public.appointments where id = p_appointment_id;
  if v_appointment.id is null then
    raise exception 'assign_ticket_technician: appointment % not found', p_appointment_id;
  end if;
  v_org_id := v_appointment.org_id;
  if v_org_id is distinct from public.current_org_id() then
    raise exception 'assign_ticket_technician: org mismatch';
  end if;
  if not exists (select 1 from public.technicians where id = p_technician_id and org_id = v_org_id) then
    raise exception 'assign_ticket_technician: technician % not found', p_technician_id;
  end if;

  select * into v_ticket from public.service_tickets where id = v_appointment.ticket_id;

  -- F6: test technician on a real customer's job (or the reverse) needs an explicit force
  if not p_force and (select t.is_test from public.technicians t where t.id = p_technician_id)
       is distinct from public._ticket_is_test(v_ticket.id) then
    return jsonb_build_object('assigned', false, 'reason_key', 'service.assign.testMismatch');
  end if;

  if v_ticket.product_id is null and v_ticket.unlisted_product_name is null then
    return jsonb_build_object('assigned', false, 'reason_key', 'service.assign.productRequired');
  end if;

  if v_appointment.scheduled_at is not null and v_appointment.available_from is not null and v_appointment.available_to is not null then
    if exists (
      select 1
      from jsonb_array_elements(
        public._customer_exemption_blocks(v_org_id, v_ticket.customer_id, (v_appointment.scheduled_at at time zone 'Asia/Kolkata')::date)
      ) as blk
      where (blk ->> 'start')::time < v_appointment.available_to
        and (blk ->> 'end')::time > v_appointment.available_from
    ) then
      return jsonb_build_object('assigned', false, 'reason_key', 'service.assign.exemptionWindowConflict');
    end if;
  end if;

  -- conflict = another open appointment of this technician at an OVERLAPPING time (was: any open appointment)
  v_conflict_appt_id := public._tech_conflict_appt(p_technician_id, v_appointment.scheduled_at, public._ticket_minutes(v_ticket.id), p_appointment_id);

  if v_conflict_appt_id is not null and not p_force then
    return jsonb_build_object(
      'assigned', false, 'reason_key', 'service.assign.technicianBusy', 'conflict_appointment_id', v_conflict_appt_id
    );
  end if;

  -- Urgent fix (2026-11-02): conflict = another open appointment of this
  -- CUSTOMER at an OVERLAPPING time (was: any open appointment, any day --
  -- the same blunt pattern the technician check above was already fixed
  -- for, mirrored here via the same _appt_range/&&/_ticket_minutes logic).
  v_customer_conflict_id := public._customer_conflict_appt(v_ticket.customer_id, v_appointment.scheduled_at, public._ticket_minutes(v_ticket.id), p_appointment_id);

  if v_customer_conflict_id is not null and not p_force then
    return jsonb_build_object(
      'assigned', false, 'reason_key', 'service.assign.customerBusy', 'conflict_appointment_id', v_customer_conflict_id
    );
  end if;

  if p_force and v_conflict_appt_id is not null then
    update public.appointments set technician_id = null where id = v_conflict_appt_id;
    update public.service_tickets st set status = 'open'
      from public.appointments a where a.id = v_conflict_appt_id and st.id = a.ticket_id;
  end if;

  update public.appointments set technician_id = p_technician_id, follow_up_flagged_at = null where id = p_appointment_id;
  update public.service_tickets set status = 'assigned' where id = v_appointment.ticket_id and status = 'open';

  insert into public.notifications (org_id, user_id, type, title, body, ref_id)
  select v_org_id, p.id, 'appointment_assigned', 'Job assigned', format('Ticket %s assigned to you.', v_appointment.ticket_id), p_appointment_id
  from public.technicians t join public.profiles p on p.id = t.profile_id
  where t.id = p_technician_id;

  select * into v_settings from public.settings where org_id = v_org_id;
  v_sla_hours := case v_ticket.priority
    when 'very_urgent' then v_settings.sla_hours_very_urgent
    when 'urgent' then v_settings.sla_hours_urgent
    else v_settings.sla_hours_normal
  end;
  update public.service_tickets
  set assigned_at = now(), sla_due_at = greatest(now(), coalesce(v_appointment.scheduled_at, now())) + v_sla_hours * interval '1 hour'
  where id = v_appointment.ticket_id;

  return jsonb_build_object('assigned', true, 'technician_id', p_technician_id);
end;
$function$;

CREATE OR REPLACE FUNCTION public._visit_is_test(p_visit_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from public.service_visits v
    join public.service_tickets t on t.id = v.ticket_id
    join public.customers c on c.id = t.customer_id
    left join public.technicians tech on tech.id = v.technician_id
    where v.id = p_visit_id and (c.is_test or coalesce(tech.is_test, false)))
$function$;
