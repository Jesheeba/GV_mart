-- F5 assignment fixes (2026-12-02 QA audit). build-docs/features/tech-assignment-fixes.md.
-- REQUIRES 20270130100000_test_technicians live first: _auto_assign_ticket_internal is re-issued from that file's body
-- (expected live md5 before this apply: 392db5a61da8061324a9953c3ea81043). _tech_conflict_appt 798ccfdc…, assign_due_amc_visits 643f5e48… from LIVE.
-- Data (un-assigning visits already bound beyond the window) is NOT here: supabase/ops/20270130110000_assignment_fixes.data.sql.

-- 1. capacity range. NOT VALID: existing rows are not re-checked here (the 3 test technicians at 5 are fixed by
--    F6's data step); every insert/update from now on must be 60..1440.
alter table public.technicians drop constraint if exists technicians_daily_capacity_range;
alter table public.technicians add constraint technicians_daily_capacity_range
  check (daily_capacity_minutes between 60 and 1440) not valid;

-- 4. a visit start (online or replayed from the offline queue) marks the appointment in progress
create or replace function public._trg_visit_start_marks_appointment()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  if new.timer_start is not null and new.timer_end is null then
    update public.appointments set status = 'in_progress'
     where ticket_id = new.ticket_id and technician_id = new.technician_id and status = 'scheduled';
  end if;
  return null;
end;
$function$;
revoke execute on function public._trg_visit_start_marks_appointment() from public, anon, authenticated;
drop trigger if exists zz_visit_start_marks_appointment on public.service_visits;
create trigger zz_visit_start_marks_appointment after insert on public.service_visits
  for each row execute function public._trg_visit_start_marks_appointment();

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

  -- F5 late binding: a visit dated beyond the assign window stays unassigned (no alert); the daily
  -- assign_due_amc_visits run binds it once it is inside the window.
  if v_appointment.scheduled_at is not null
     and (v_appointment.scheduled_at at time zone 'Asia/Kolkata')::date
         > (now() at time zone 'Asia/Kolkata')::date
           + coalesce((select s.amc_assign_window_days from public.settings s where s.org_id = p_org_id), 7) then
    return jsonb_build_object('assigned', false, 'reason_key', 'service.assign.notYetDue');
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

CREATE OR REPLACE FUNCTION public._tech_conflict_appt(p_tech uuid, p_scheduled timestamp with time zone, p_minutes integer, p_exclude uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select a.id from public.appointments a
  where a.technician_id = p_tech
    and a.status in ('scheduled', 'in_progress')
    and (p_exclude is null or a.id <> p_exclude)
    -- F5: open visit (on site, possibly overrunning or left open from an earlier day) = busy until at least now+15 min
    and public._appt_range(a.scheduled_at,
          case when exists (select 1 from public.service_visits v
                             where v.ticket_id = a.ticket_id and v.technician_id = p_tech
                               and v.timer_start is not null and v.timer_end is null)
               then greatest(coalesce(a.ends_at, a.scheduled_at + interval '60 minutes'), now() + interval '15 minutes')
               else a.ends_at end)
        && public._appt_range(p_scheduled, case when p_scheduled is null then null else p_scheduled + make_interval(mins => greatest(coalesce(p_minutes, 60), 1)) end)
  order by a.scheduled_at nulls first
  limit 1
$function$;

CREATE OR REPLACE FUNCTION public.assign_due_amc_visits(p_now timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  r            record;
  v_res        jsonb;
  v_tried      integer := 0;
  v_assigned   integer := 0;
  v_unassigned integer := 0;
  v_errors     integer := 0;
begin
  for r in
    select t.id as ticket_id, t.org_id
      from public.service_tickets t
      join public.appointments a on a.ticket_id = t.id
      join public.settings s on s.org_id = t.org_id
     where t.status = 'open'
       -- F5: AMC as before; every other type only for FUTURE days inside the window (today/overdue work is
       -- left to the check-in pull, so this pre-check-in run doesn't alert on it). Deliveries keep assign_due_deliveries.
       and ((t.contract_id is not null and t.type = 'amc')
            or ((a.scheduled_at at time zone 'Asia/Kolkata')::date > (p_now at time zone 'Asia/Kolkata')::date
                and not coalesce(t.includes_delivery, false)))
       and a.status = 'scheduled'
       and a.technician_id is null
       and a.scheduled_at is not null
       and (a.scheduled_at at time zone 'Asia/Kolkata')::date
             <= (p_now at time zone 'Asia/Kolkata')::date + s.amc_assign_window_days
     order by a.scheduled_at, t.created_at, t.id
  loop
    v_tried := v_tried + 1;
    begin
      v_res := public._auto_assign_ticket_internal(r.ticket_id, r.org_id, p_skip_rating_logic => true);
      if coalesce((v_res ->> 'assigned')::boolean, false) then
        v_assigned := v_assigned + 1;
      else
        v_unassigned := v_unassigned + 1;
        -- the engine raises a "needs manual assignment" alert on every attempt; keep only the oldest unread one per ticket
        delete from public.notifications n
         where n.id in (
                 select x.id from public.notifications x
                  where x.type = 'ticket_unassigned' and x.ref_id = r.ticket_id and x.is_read = false
                  order by x.created_at, x.id
                  offset 1);
      end if;
    exception when others then
      v_errors := v_errors + 1;
    end;
  end loop;

  return jsonb_build_object('tried', v_tried, 'assigned', v_assigned, 'still_unassigned', v_unassigned, 'errors', v_errors);
end;
$function$;
