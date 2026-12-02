-- F2 "Can't finish today" (pass job), 2026-12-02 owner decisions: reason required, no approval, office notified,
-- job stays with the SAME technician on the NEXT WORKING DAY at the top of his list; his next job is assigned at once.
-- build-docs/features/tech-pass-job.md. Report bodies copied from LIVE (md5 pins in the generator):
--   report_performance ab30ea8c…, report_performance_efficiency 7a1aa12d…, get_technician_public_stats 0970fcd0….

-- a passed visit is closed work, not a finished job (needs_revisit stays rework's flag)
alter table public.service_visits add column if not exists outcome text;
alter table public.service_visits drop constraint if exists service_visits_outcome_check;
alter table public.service_visits add constraint service_visits_outcome_check check (outcome is null or outcome in ('passed'));

create table if not exists public.appointment_passes (
  id uuid primary key,                       -- client-generated: makes an offline retry idempotent
  org_id uuid not null references public.organizations(id) on delete cascade,
  appointment_id uuid not null references public.appointments(id) on delete cascade,
  ticket_id uuid not null references public.service_tickets(id) on delete cascade,
  technician_id uuid not null references public.technicians(id),
  visit_id uuid references public.service_visits(id) on delete set null,
  reason text not null check (reason in ('parts_short', 'more_work', 'customer_unavailable', 'customer_asked_later',
                                          'needs_helper', 'safety', 'emergency', 'end_of_day', 'other')),
  note text check (note is null or length(note) <= 1000),
  from_date date not null,
  to_date date not null,
  auto boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists appointment_passes_ticket_idx on public.appointment_passes (ticket_id, created_at);
create index if not exists appointment_passes_org_created_idx on public.appointment_passes (org_id, created_at desc);
alter table public.appointment_passes enable row level security;
drop policy if exists appointment_passes_select_staff on public.appointment_passes;
create policy appointment_passes_select_staff on public.appointment_passes for select
  using (org_id = public.current_org_id() and public.is_staff());
drop policy if exists appointment_passes_select_own_technician on public.appointment_passes;
create policy appointment_passes_select_own_technician on public.appointment_passes for select
  using (technician_id = public.current_technician_id());
revoke insert, update, delete on public.appointment_passes from anon, authenticated;
grant select on public.appointment_passes to authenticated;

-- Shared by technician_pass_job (F2) and the end-of-day auto-pass (F4). Caller has already established who the technician is.
create or replace function public._pass_job_internal(p_pass_id uuid, p_appointment_id uuid, p_technician_id uuid,
                                                     p_reason text, p_note text, p_auto boolean default false)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_prev public.appointment_passes;
  v_appt public.appointments;
  v_ticket public.service_tickets;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_from date;
  v_to date;
  v_visit_id uuid;
  v_count integer;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_tech_name text;
  v_cust_name text;
  v_next jsonb;
begin
  if p_pass_id is null then
    raise exception 'pass_job: pass id is required';
  end if;
  select * into v_prev from public.appointment_passes where id = p_pass_id;
  if v_prev.id is not null then
    if v_prev.appointment_id <> p_appointment_id or v_prev.technician_id <> p_technician_id then
      raise exception 'pass_job: pass id already used for another job';
    end if;
    return jsonb_build_object('ok', true, 'duplicate', true, 'to_date', v_prev.to_date);
  end if;
  if p_reason is null or p_reason not in ('parts_short', 'more_work', 'customer_unavailable', 'customer_asked_later',
                                          'needs_helper', 'safety', 'emergency', 'end_of_day', 'other') then
    raise exception 'pass_job: invalid reason %', coalesce(p_reason, '(none)');
  end if;
  if p_reason in ('parts_short', 'other') and v_note is null then
    raise exception 'pass_job: a note is required for %', p_reason;
  end if;
  if length(coalesce(v_note, '')) > 1000 then
    raise exception 'pass_job: note is too long';
  end if;

  select * into v_appt from public.appointments where id = p_appointment_id for update;
  if v_appt.id is null then
    raise exception 'pass_job: job not found';
  end if;
  if v_appt.technician_id is distinct from p_technician_id then
    raise exception 'pass_job: this job is not assigned to you';
  end if;
  select * into v_ticket from public.service_tickets where id = v_appt.ticket_id;
  if v_appt.status not in ('scheduled', 'in_progress') or v_ticket.status in ('completed', 'cancelled', 'converted') then
    raise exception 'pass_job: this job is already closed';
  end if;

  v_from := coalesce((v_appt.scheduled_at at time zone 'Asia/Kolkata')::date, v_today);
  v_to := public._visit_working_day(v_appt.org_id, greatest(v_today, v_from) + 1);

  -- stop the timer on the open visit (if he had started); the visit stays as a record of the work done
  update public.service_visits
     set timer_end = now(),
         outcome = 'passed',
         actual_duration_minutes = greatest(0, round(extract(epoch from (now() - timer_start)) / 60))::integer
   where ticket_id = v_appt.ticket_id and technician_id = p_technician_id
     and timer_start is not null and timer_end is null
  returning id into v_visit_id;

  -- same technician, next working day, top of his list. Ticket status is left alone on purpose: moving it back to
  -- 'assigned' would re-send the customer the "technician assigned" WhatsApp.
  update public.appointments
     set scheduled_at = public._visit_start_ts(v_appt.org_id, v_to),
         status = 'scheduled',
         next_day_priority = true,
         rescheduled_from_date = v_from,
         follow_up_flagged_at = null
   where id = v_appt.id;

  insert into public.appointment_passes (id, org_id, appointment_id, ticket_id, technician_id, visit_id, reason, note, from_date, to_date, auto)
  values (p_pass_id, v_appt.org_id, v_appt.id, v_appt.ticket_id, p_technician_id, v_visit_id, p_reason, v_note, v_from, v_to, coalesce(p_auto, false));

  select count(*) into v_count from public.appointment_passes where ticket_id = v_appt.ticket_id;
  select p.full_name into v_tech_name from public.technicians t join public.profiles p on p.id = t.profile_id where t.id = p_technician_id;
  select c.name into v_cust_name from public.customers c where c.id = v_ticket.customer_id;

  insert into public.notifications (org_id, role, type, title, body, ref_id)
  select v_appt.org_id, r, 'job_passed',
         case when v_count >= 3 then format('Job passed %s times — please review', v_count)
              when coalesce(p_auto, false) then 'Job left open — moved to next working day'
              else 'Job passed to next working day' end,
         format('%s: %s for %s moved to %s. Reason: %s%s',
                coalesce(v_tech_name, 'A technician'),
                coalesce(v_ticket.name_of_complaint, 'job'),
                coalesce(v_cust_name, 'customer'),
                to_char(v_to, 'DD Mon'),
                replace(p_reason, '_', ' '),
                case when v_note is not null then '. Note: ' || v_note else '' end),
         v_appt.ticket_id
  from unnest(array['operation_admin', 'master']::public.user_role[]) r;

  if not coalesce(p_auto, false) then
    v_next := public._auto_assign_next_ticket_to_technician(v_appt.org_id, p_technician_id);
  end if;

  return jsonb_build_object('ok', true, 'to_date', v_to, 'visit_id', v_visit_id, 'pass_count', v_count, 'next', v_next);
end;
$function$;
revoke execute on function public._pass_job_internal(uuid, uuid, uuid, text, text, boolean) from public, anon, authenticated;

create or replace function public.technician_pass_job(p_pass_id uuid, p_appointment_id uuid, p_reason text, p_note text default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_tech uuid := public.current_technician_id();
begin
  if v_tech is null then
    raise exception 'pass_job: caller is not an active technician';
  end if;
  if p_reason in ('end_of_day') then
    raise exception 'pass_job: invalid reason %', p_reason;  -- system-only reason
  end if;
  return public._pass_job_internal(p_pass_id, p_appointment_id, v_tech, p_reason, p_note, false);
end;
$function$;
revoke execute on function public.technician_pass_job(uuid, uuid, text, text) from public, anon;
grant execute on function public.technician_pass_job(uuid, uuid, text, text) to authenticated;

CREATE OR REPLACE FUNCTION public.report_performance(p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org uuid := public._report_org();
  v_from timestamptz;
  v_to timestamptz;
  v_result jsonb;
begin
  if p_from is null or p_to is null then
    raise exception 'report_performance: p_from and p_to are required';
  end if;
  v_from := public._report_ist_start(p_from);
  v_to := public._report_ist_start(p_to + 1);

  with vis as (
    select sv.technician_id,
           count(*) filter (where sv.outcome is distinct from 'passed') as jobs, -- F2: a passed visit is not a finished job
           coalesce(sum(sv.service_charge), 0) as revenue,
           count(*) filter (where sv.needs_revisit is not true and sv.outcome is distinct from 'passed') as on_time,
           count(*) filter (where sv.timer_start is not null and sv.timer_end is not null) as timed,
           coalesce(sum(greatest(0, round(extract(epoch from (sv.timer_end - sv.timer_start)) / 60))) filter (where sv.timer_start is not null and sv.timer_end is not null), 0) as minutes
    from public.service_visits sv
    where sv.org_id = v_org and not public._visit_is_test(sv.id) and sv.timer_start >= v_from and sv.timer_start < v_to
    group by sv.technician_id
  ),
  rat as (
    select sv.technician_id, sum(r.stars) as star_sum, count(*) as cnt
    from public.ratings r
    join public.service_visits sv on sv.id = r.visit_id
    where r.org_id = v_org and sv.org_id = v_org and not public._visit_is_test(sv.id) and sv.timer_start >= v_from and sv.timer_start < v_to
    group by sv.technician_id
  ),
  led as (
    select l.owner_id as technician_id, count(*) as total, count(*) filter (where l.status = 'won') as won
    from public.leads l
    where l.org_id = v_org and not l.is_test and l.owner_id is not null and l.created_at >= v_from and l.created_at < v_to
    group by l.owner_id
  ),
  duty as (
    select a.technician_id, sum(extract(epoch from (a.check_out_at - a.check_in_at)) / 3600.0) as hours
    from public.attendance a
    where a.org_id = v_org and a.date >= p_from and a.date <= p_to
      and a.check_in_at is not null and a.check_out_at is not null and a.check_out_at > a.check_in_at
    group by a.technician_id
  ),
  inst as (
    select il.technician_id, sum(il.qty)::bigint as qty
    from public.installations_logged il
    where il.org_id = v_org and not public._visit_is_test(il.visit_id) and il.created_at >= v_from and il.created_at < v_to
    group by il.technician_id
  ),
  who as (
    select technician_id from vis union select technician_id from led
  ),
  rows as (
    select w.technician_id,
           coalesce(p.full_name, '—') as name,
           coalesce(v.jobs, 0) as jobs,
           case when coalesce(v.jobs, 0) > 0 then round(v.on_time * 100.0 / v.jobs, 1) end as on_time_percent,
           coalesce(v.revenue, 0) as revenue,
           case when coalesce(r.cnt, 0) > 0 then round(r.star_sum / r.cnt, 1) end as avg_rating,
           coalesce(r.cnt, 0) as review_count,
           case when coalesce(l.total, 0) > 0 then round(l.won * 100.0 / l.total, 1) end as conversion_percent,
           case when coalesce(v.timed, 0) > 0 then round(v.minutes::numeric / v.timed) end as avg_completion_minutes,
           case when coalesce(d.hours, 0) > 0 then round(coalesce(v.jobs, 0) / d.hours::numeric, 2) end as productivity,
           coalesce(i.qty, 0) as installations
    from who w
    left join vis v on v.technician_id = w.technician_id
    left join rat r on r.technician_id = w.technician_id
    left join led l on l.technician_id = w.technician_id
    left join duty d on d.technician_id = w.technician_id
    left join inst i on i.technician_id = w.technician_id
    left join public.technicians t on t.id = w.technician_id
    left join public.profiles p on p.id = t.profile_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', x.technician_id,
      'name', x.name,
      'role', 'technician',
      'jobs_done', x.jobs,
      'on_time_percent', x.on_time_percent,
      'revenue', x.revenue,
      'avg_rating', x.avg_rating,
      'review_count', x.review_count,
      'conversion_percent', x.conversion_percent,
      'avg_completion_minutes', x.avg_completion_minutes,
      'productivity_jobs_per_hour', x.productivity,
      'installations', x.installations
    ) order by x.revenue desc, x.name, x.technician_id), '[]'::jsonb)
  into v_result
  from rows x;
  return v_result;
end;
$function$;

CREATE OR REPLACE FUNCTION public.report_performance_efficiency(p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org uuid := public._report_org();
  v_from timestamptz;
  v_to timestamptz;
  v_result jsonb;
begin
  if p_from is null or p_to is null then
    raise exception 'report_performance_efficiency: p_from and p_to are required';
  end if;
  v_from := public._report_ist_start(p_from);
  v_to := public._report_ist_start(p_to + 1);

  with vis as (
    select sv.technician_id,
           greatest(0, round(extract(epoch from (sv.timer_end - sv.timer_start)) / 60)) as actual_minutes,
           coalesce(
             ct.standard_minutes,
             case st.type
               when 'paid' then s.default_duration_paid_minutes
               when 'warranty' then s.default_duration_warranty_minutes
               when 'amc' then s.default_duration_amc_minutes
               when 'installation' then s.default_duration_installation_minutes
             end
           ) as standard_minutes
    from public.service_visits sv
    join public.service_tickets st on st.id = sv.ticket_id
    join public.settings s on s.org_id = v_org
    left join public.complaint_types ct on ct.id = st.complaint_type_id
    where sv.org_id = v_org and not public._visit_is_test(sv.id) and sv.timer_start >= v_from and sv.timer_start < v_to
      and sv.timer_start is not null and sv.timer_end is not null
      and sv.outcome is distinct from 'passed' -- F2: no standard minutes exist for unfinished work
  ),
  agg as (
    select technician_id, sum(standard_minutes) as std_sum, sum(actual_minutes) as act_sum, count(*) as n
    from vis
    where standard_minutes is not null
    group by technician_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', a.technician_id,
      'efficiency_percent', case when a.act_sum > 0 then round(a.std_sum * 100.0 / a.act_sum, 1) end,
      'efficiency_sample_count', a.n
    )), '[]'::jsonb)
  into v_result
  from agg a;
  return v_result;
end;
$function$;

CREATE OR REPLACE FUNCTION public.get_technician_public_stats(p_technician_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org_id uuid;
  v_avg_rating numeric;
  v_completed_count integer;
begin
  select org_id into v_org_id from public.technicians where id = p_technician_id;
  if v_org_id is null or v_org_id is distinct from public.current_org_id() then
    raise exception 'get_technician_public_stats: technician % not found', p_technician_id;
  end if;

  select round(avg(r.stars), 1) into v_avg_rating
  from public.ratings r
  join public.service_visits sv on sv.id = r.visit_id
  where sv.technician_id = p_technician_id
    and not public._visit_is_test(sv.id);

  select count(*) into v_completed_count
  from public.service_visits sv
  where sv.technician_id = p_technician_id and sv.timer_end is not null and sv.outcome is distinct from 'passed' -- F2
    and not public._visit_is_test(sv.id);

  return jsonb_build_object('avg_rating', v_avg_rating, 'completed_count', v_completed_count);
end;
$function$;
