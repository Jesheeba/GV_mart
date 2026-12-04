-- F3 "On break" (2026-12-02 owner decisions): no new jobs during a break; an assigned job not yet started waits for
-- him; past settings.lunch_minutes_red_threshold it is released to another present technician and the office is told.
-- vehicle_issue releases at once (he can't travel). build-docs/features/tech-breaks.md.
-- Engine bodies copied from LIVE: _auto_assign_ticket_internal a5670925…, _auto_assign_next_ticket_to_technician 4692f002…,
-- _next_ticket_available_for_technician 3890fec2….

create table if not exists public.technician_breaks (
  id uuid primary key,                       -- client-generated: an offline retry is idempotent
  org_id uuid not null references public.organizations(id) on delete cascade,
  technician_id uuid not null references public.technicians(id) on delete cascade,
  attendance_id uuid references public.attendance(id) on delete set null,
  kind text not null check (kind in ('lunch', 'tea', 'fuel', 'parts_pickup', 'vehicle_issue', 'other')),
  note text check (note is null or length(note) <= 500),
  started_at timestamptz not null,
  ended_at timestamptz check (ended_at is null or ended_at >= started_at),
  released_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists technician_breaks_one_open_idx on public.technician_breaks (technician_id) where ended_at is null;
create index if not exists technician_breaks_org_started_idx on public.technician_breaks (org_id, started_at desc);
alter table public.technician_breaks enable row level security;
drop policy if exists technician_breaks_select_staff on public.technician_breaks;
create policy technician_breaks_select_staff on public.technician_breaks for select
  using (org_id = public.current_org_id() and public.is_staff());
drop policy if exists technician_breaks_select_own on public.technician_breaks;
create policy technician_breaks_select_own on public.technician_breaks for select
  using (technician_id = public.current_technician_id());
revoke insert, update, delete on public.technician_breaks from anon, authenticated;
grant select on public.technician_breaks to authenticated;

-- open break started today (a break left open overnight never blocks the next day)
create or replace function public._tech_on_break(p_tech uuid)
 returns boolean
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select exists (
    select 1 from public.technician_breaks b
    where b.technician_id = p_tech and b.ended_at is null
      and (b.started_at at time zone 'Asia/Kolkata')::date = (now() at time zone 'Asia/Kolkata')::date)
$function$;
revoke execute on function public._tech_on_break(uuid) from public, anon, authenticated;

-- Hands a technician's today/overdue jobs that he has NOT started back to the engine. Rework stays with him (rework rule).
-- Shared with F4 (morning release, check-out). Returns how many were released.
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
revoke execute on function public._release_unstarted_jobs(uuid, text) from public, anon, authenticated;

-- device time is accepted (offline queue) inside the D3 window: up to 12 h back, not more than 10 min ahead, today (IST)
create or replace function public._break_time(p_at timestamptz)
 returns timestamptz
 language plpgsql
 stable
 set search_path to 'public'
as $function$
declare v timestamptz := coalesce(p_at, now());
begin
  if v > now() + interval '10 minutes' or v < now() - interval '12 hours'
     or (v at time zone 'Asia/Kolkata')::date <> (now() at time zone 'Asia/Kolkata')::date then
    raise exception 'break: time out of range';
  end if;
  return v;
end;
$function$;
revoke execute on function public._break_time(timestamptz) from public, anon, authenticated;

create or replace function public.technician_start_break(p_break_id uuid, p_kind text, p_note text default null, p_started_at timestamptz default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_tech uuid := public.current_technician_id();
  v_prev public.technician_breaks;
  v_att public.attendance;
  v_at timestamptz;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_released integer := 0;
begin
  if v_tech is null then
    raise exception 'break: caller is not an active technician';
  end if;
  if p_break_id is null then
    raise exception 'break: id is required';
  end if;
  select * into v_prev from public.technician_breaks where id = p_break_id;
  if v_prev.id is not null then
    if v_prev.technician_id <> v_tech then raise exception 'break: id already used'; end if;
    return jsonb_build_object('ok', true, 'duplicate', true, 'id', v_prev.id);
  end if;
  if p_kind is null or p_kind not in ('lunch', 'tea', 'fuel', 'parts_pickup', 'vehicle_issue', 'other') then
    raise exception 'break: invalid kind %', coalesce(p_kind, '(none)');
  end if;
  if p_kind = 'other' and v_note is null then
    raise exception 'break: a note is required for other';
  end if;
  if length(coalesce(v_note, '')) > 500 then
    raise exception 'break: note is too long';
  end if;
  v_at := public._break_time(p_started_at);

  select * into v_att from public.attendance
   where technician_id = v_tech and date = (now() at time zone 'Asia/Kolkata')::date
     and check_in_at is not null and check_out_at is null
   for update;
  if v_att.id is null then
    raise exception 'break: you are not checked in';
  end if;
  if exists (select 1 from public.service_visits v where v.technician_id = v_tech and v.timer_start is not null and v.timer_end is null) then
    raise exception 'break: finish or pass the current job first';
  end if;
  if exists (select 1 from public.technician_breaks b where b.technician_id = v_tech and b.ended_at is null) then
    raise exception 'break: you are already on a break';
  end if;
  if p_kind = 'lunch' then
    if v_att.lunch_start is not null then
      raise exception 'break: lunch already taken today';
    end if;
    update public.attendance set lunch_start = v_at where id = v_att.id;  -- keeps the admin attendance page + reports working
  end if;

  insert into public.technician_breaks (id, org_id, technician_id, attendance_id, kind, note, started_at)
  values (p_break_id, v_att.org_id, v_tech, v_att.id, p_kind, v_note, v_at);

  if p_kind = 'vehicle_issue' then
    v_released := public._release_unstarted_jobs(v_tech, 'vehicle_issue');
    update public.technician_breaks set released_at = now() where id = p_break_id;
  end if;
  return jsonb_build_object('ok', true, 'id', p_break_id, 'released', v_released);
end;
$function$;
revoke execute on function public.technician_start_break(uuid, text, text, timestamptz) from public, anon;
grant execute on function public.technician_start_break(uuid, text, text, timestamptz) to authenticated;

create or replace function public.technician_end_break(p_break_id uuid, p_ended_at timestamptz default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_tech uuid := public.current_technician_id();
  v_b public.technician_breaks;
  v_at timestamptz;
  v_next jsonb;
begin
  if v_tech is null then
    raise exception 'break: caller is not an active technician';
  end if;
  select * into v_b from public.technician_breaks where id = p_break_id for update;
  if v_b.id is null or v_b.technician_id <> v_tech then
    raise exception 'break: not found';
  end if;
  if v_b.ended_at is not null then
    return jsonb_build_object('ok', true, 'duplicate', true);
  end if;
  v_at := greatest(public._break_time(p_ended_at), v_b.started_at);
  update public.technician_breaks set ended_at = v_at where id = v_b.id;
  if v_b.kind = 'lunch' and v_b.attendance_id is not null then
    update public.attendance set lunch_end = v_at where id = v_b.attendance_id and lunch_end is null;
  end if;
  v_next := public._auto_assign_next_ticket_to_technician(v_b.org_id, v_tech);
  return jsonb_build_object('ok', true, 'next', v_next);
end;
$function$;
revoke execute on function public.technician_end_break(uuid, timestamptz) from public, anon;
grant execute on function public.technician_end_break(uuid, timestamptz) to authenticated;

-- checking out closes any open break (lunch end recorded too)
create or replace function public._trg_attendance_checkout_ends_break()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  if new.check_out_at is not null and old.check_out_at is null then
    update public.technician_breaks set ended_at = greatest(new.check_out_at, started_at)
     where technician_id = new.technician_id and ended_at is null;
    update public.attendance set lunch_end = new.check_out_at
     where id = new.id and lunch_start is not null and lunch_end is null;
  end if;
  return null;
end;
$function$;
revoke execute on function public._trg_attendance_checkout_ends_break() from public, anon, authenticated;
drop trigger if exists zz_attendance_checkout_ends_break on public.attendance;
create trigger zz_attendance_checkout_ends_break after update of check_out_at on public.attendance
  for each row execute function public._trg_attendance_checkout_ends_break();

-- long breaks: past the org's lunch red threshold, un-started jobs go to other technicians (once per break)
create or replace function public.release_long_breaks()
 returns integer
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  r record;
  v_total integer := 0;
begin
  for r in
    select b.id, b.technician_id, b.kind
      from public.technician_breaks b
      join public.settings s on s.org_id = b.org_id
     where b.ended_at is null and b.released_at is null
       and (b.started_at at time zone 'Asia/Kolkata')::date = (now() at time zone 'Asia/Kolkata')::date
       and b.started_at < now() - make_interval(mins => coalesce(s.lunch_minutes_red_threshold, 45))
     for update of b skip locked
  loop
    begin
      v_total := v_total + public._release_unstarted_jobs(r.technician_id, 'long ' || r.kind || ' break');
      update public.technician_breaks set released_at = now() where id = r.id;
    exception when others then
      null;  -- one technician's failure never stops the others; retried next run
    end;
  end loop;
  return v_total;
end;
$function$;
revoke execute on function public.release_long_breaks() from public, anon, authenticated;

select cron.unschedule(jobid) from cron.job where jobname = 'technician-long-break-release';
select cron.schedule('technician-long-break-release', '*/5 * * * *', 'select public.release_long_breaks()');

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
      where t.id = v_prior_tech_id and t.org_id = p_org_id and t.is_active = true and t.is_test = v_is_test and ((v_appointment.scheduled_at is not null and (v_appointment.scheduled_at at time zone 'Asia/Kolkata')::date > (now() at time zone 'Asia/Kolkata')::date) or not public._tech_on_break(t.id))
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
      where t.org_id = p_org_id and t.is_active = true and t.is_test = v_is_test and ((v_appointment.scheduled_at is not null and (v_appointment.scheduled_at at time zone 'Asia/Kolkata')::date > (now() at time zone 'Asia/Kolkata')::date) or not public._tech_on_break(t.id))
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
      and t.is_active = true and t.is_test = v_is_test and ((v_appointment.scheduled_at is not null and (v_appointment.scheduled_at at time zone 'Asia/Kolkata')::date > (now() at time zone 'Asia/Kolkata')::date) or not public._tech_on_break(t.id))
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
    where t.org_id = p_org_id and t.is_active = true and t.is_test = v_is_test and ((v_appointment.scheduled_at is not null and (v_appointment.scheduled_at at time zone 'Asia/Kolkata')::date > (now() at time zone 'Asia/Kolkata')::date) or not public._tech_on_break(t.id))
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

  -- F3: on a break -> no new job until the break ends (technician_end_break pulls the next one)
  if public._tech_on_break(p_technician_id) then
    return jsonb_build_object('assigned', false, 'reason_key', 'service.assign.onBreak');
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
      and not public._tech_on_break(p_technician_id) -- F3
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
