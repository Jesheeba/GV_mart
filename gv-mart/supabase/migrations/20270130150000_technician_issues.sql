-- F7 "Problem?" (2026-12-02 owner: "handle all the types of problems technicians face on site or while doing jobs").
-- build-docs/features/tech-onsite-problems.md. One RPC records what happened, tells the office (task and/or alert) and
-- does the job change each situation needs, reusing F2 (_pass_job_internal) and F4 (check-out hand-over).
-- No engine function is re-issued.

-- a customer who cancels on the spot: the job leaves his list (passed, same tech) until the office confirms or rebooks
alter table public.appointment_passes drop constraint if exists appointment_passes_reason_check;
alter table public.appointment_passes add constraint appointment_passes_reason_check
  check (reason in ('parts_short', 'more_work', 'customer_unavailable', 'customer_asked_later', 'needs_helper', 'safety',
                    'emergency', 'end_of_day', 'other', 'customer_cancelled'));

-- "Need more time": extra minutes added to the visit's allowed time (F1 header / overrun)
alter table public.service_visits add column if not exists extra_minutes integer not null default 0;
alter table public.service_visits drop constraint if exists service_visits_extra_minutes_check;
alter table public.service_visits add constraint service_visits_extra_minutes_check check (extra_minutes between 0 and 480);

create table if not exists public.technician_issue_reports (
  id uuid primary key,                       -- client-generated: an offline retry is idempotent
  org_id uuid not null references public.organizations(id) on delete cascade,
  technician_id uuid not null references public.technicians(id) on delete cascade,
  appointment_id uuid references public.appointments(id) on delete set null,
  ticket_id uuid references public.service_tickets(id) on delete set null,
  visit_id uuid references public.service_visits(id) on delete set null,
  kind text not null check (kind in ('running_late', 'customer_unavailable', 'parts_short', 'more_time', 'needs_helper',
                                     'customer_cancelled', 'safety', 'emergency', 'wrong_details', 'extra_job')),
  note text check (note is null or length(note) <= 1000),
  photo_url text check (photo_url is null or length(photo_url) <= 3000000),
  minutes integer check (minutes is null or minutes between 1 and 480),
  call_attempts integer,
  task_id uuid references public.tasks(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists technician_issue_reports_ticket_idx on public.technician_issue_reports (ticket_id, created_at);
create index if not exists technician_issue_reports_org_created_idx on public.technician_issue_reports (org_id, created_at desc);
alter table public.technician_issue_reports enable row level security;
drop policy if exists technician_issue_reports_select_staff on public.technician_issue_reports;
create policy technician_issue_reports_select_staff on public.technician_issue_reports for select
  using (org_id = public.current_org_id() and public.is_staff());
drop policy if exists technician_issue_reports_select_own on public.technician_issue_reports;
create policy technician_issue_reports_select_own on public.technician_issue_reports for select
  using (technician_id = public.current_technician_id());
revoke insert, update, delete on public.technician_issue_reports from anon, authenticated;
grant select on public.technician_issue_reports to authenticated;

-- office task for a report (oldest active operation_admin, else master — same rule as arrival-mismatch alerts)
create or replace function public._issue_task(p_org uuid, p_report uuid, p_title text, p_description text, p_priority text)
 returns uuid
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_assignee uuid;
  v_task uuid;
begin
  select id into v_assignee from public.profiles
   where org_id = p_org and role = 'operation_admin' and is_active order by created_at limit 1;
  if v_assignee is null then
    select id into v_assignee from public.profiles
     where org_id = p_org and role = 'master' and is_active order by created_at limit 1;
  end if;
  if v_assignee is null then
    return null;
  end if;
  insert into public.tasks (org_id, assignee_id, title, description, source, ref_type, ref_id, priority, due_date)
  values (p_org, v_assignee, left(p_title, 300), p_description, 'system', 'technician_issue', p_report,
          p_priority::public.priority_level, (now() at time zone 'Asia/Kolkata')::date)
  returning id into v_task;
  return v_task;
end;
$function$;
revoke execute on function public._issue_task(uuid, uuid, text, text, text) from public, anon, authenticated;

create or replace function public.technician_report_issue(p_report_id uuid, p_appointment_id uuid, p_kind text,
                                                          p_note text default null, p_photo_url text default null,
                                                          p_minutes integer default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_tech uuid := public.current_technician_id();
  v_org uuid;
  v_prev public.technician_issue_reports;
  v_appt public.appointments;
  v_ticket public.service_tickets;
  v_visit uuid;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_tech_name text;
  v_cust text;
  v_job text;
  v_calls integer := 0;
  v_call_span interval;
  v_task uuid;
  v_pass jsonb;
  v_extra integer;
  v_desc text;
begin
  if v_tech is null then
    raise exception 'issue: caller is not an active technician';
  end if;
  if p_report_id is null then
    raise exception 'issue: id is required';
  end if;
  select * into v_prev from public.technician_issue_reports where id = p_report_id;
  if v_prev.id is not null then
    if v_prev.technician_id <> v_tech then raise exception 'issue: id already used'; end if;
    return jsonb_build_object('ok', true, 'duplicate', true, 'kind', v_prev.kind);
  end if;
  if p_kind is null or p_kind not in ('running_late', 'customer_unavailable', 'parts_short', 'more_time', 'needs_helper',
                                      'customer_cancelled', 'safety', 'emergency', 'wrong_details', 'extra_job') then
    raise exception 'issue: invalid kind %', coalesce(p_kind, '(none)');
  end if;
  if length(coalesce(v_note, '')) > 1000 then raise exception 'issue: note is too long'; end if;
  if p_photo_url is not null and length(p_photo_url) > 3000000 then raise exception 'issue: photo is too large'; end if;
  if p_kind in ('parts_short', 'more_time', 'needs_helper', 'customer_cancelled', 'wrong_details', 'extra_job') and v_note is null then
    raise exception 'issue: a note is required';
  end if;

  select t.org_id, p.full_name into v_org, v_tech_name from public.technicians t join public.profiles p on p.id = t.profile_id where t.id = v_tech;

  if p_appointment_id is null then
    if p_kind <> 'emergency' then raise exception 'issue: job is required'; end if;
  else
    select * into v_appt from public.appointments where id = p_appointment_id;
    if v_appt.id is null or v_appt.technician_id is distinct from v_tech then
      raise exception 'issue: this job is not assigned to you';
    end if;
    select * into v_ticket from public.service_tickets where id = v_appt.ticket_id;
    if v_appt.status not in ('scheduled', 'in_progress') or v_ticket.status in ('completed', 'cancelled', 'converted') then
      raise exception 'issue: this job is already closed';
    end if;
    select v.id into v_visit from public.service_visits v
     where v.ticket_id = v_ticket.id and v.technician_id = v_tech and v.timer_start is not null and v.timer_end is null;
    select c.name into v_cust from public.customers c where c.id = v_ticket.customer_id;
    v_job := format('%s for %s', coalesce(v_ticket.name_of_complaint, 'job'), coalesce(v_cust, 'customer'));
  end if;

  if p_kind = 'running_late' and (p_minutes is null or p_minutes not between 5 and 240) then
    raise exception 'issue: minutes late must be 5 to 240';
  end if;
  if p_kind = 'more_time' then
    if v_visit is null then raise exception 'issue: more time needs a visit in progress'; end if;
    if p_minutes is null or p_minutes not in (15, 30, 45, 60) then raise exception 'issue: extra time must be 15, 30, 45 or 60 minutes'; end if;
  end if;
  if p_kind = 'customer_unavailable' then
    -- proof: at least 2 logged calls to this customer by him in the last hour, at least 2 minutes apart — or a note why not
    select count(*), max(called_at) - min(called_at) into v_calls, v_call_span
      from public.call_logs
     where technician_id = v_tech and customer_id = v_ticket.customer_id and called_at > now() - interval '60 minutes';
    if (v_calls < 2 or v_call_span < interval '2 minutes') and v_note is null then
      raise exception 'issue: call the customer twice (2+ minutes apart) or add a note';
    end if;
  end if;

  insert into public.technician_issue_reports (id, org_id, technician_id, appointment_id, ticket_id, visit_id, kind, note, photo_url, minutes, call_attempts)
  values (p_report_id, v_org, v_tech, v_appt.id, v_ticket.id, v_visit, p_kind, v_note, p_photo_url,
          case when p_kind in ('running_late', 'more_time') then p_minutes end,
          case when p_kind = 'customer_unavailable' then v_calls end);

  v_desc := concat_ws(E'\n', 'Technician: ' || coalesce(v_tech_name, '-'), 'Job: ' || coalesce(v_job, '-'), 'Note: ' || coalesce(v_note, '-'));

  case p_kind
    when 'running_late' then
      insert into public.notifications (org_id, role, type, title, body, ref_id)
      values (v_org, 'operation_admin', 'technician_running_late', 'Technician running late',
              format('%s is about %s min late for %s.', coalesce(v_tech_name, 'A technician'), p_minutes, v_job), v_ticket.id);
    when 'more_time' then
      update public.service_visits set extra_minutes = least(480, extra_minutes + p_minutes) where id = v_visit returning extra_minutes into v_extra;
      if v_extra > 30 then
        insert into public.notifications (org_id, role, type, title, body, ref_id)
        values (v_org, 'operation_admin', 'technician_more_time', 'Job needs more time',
                format('%s added %s min to %s (now +%s min). Reason: %s', coalesce(v_tech_name, 'A technician'), p_minutes, v_job, v_extra, v_note), v_ticket.id);
      end if;
    when 'customer_unavailable' then
      v_task := public._issue_task(v_org, p_report_id, 'Customer not available: ' || v_job,
                                   v_desc || E'\nCalls logged in the last hour: ' || v_calls, 'normal');
      v_pass := public._pass_job_internal(gen_random_uuid(), v_appt.id, v_tech, 'customer_unavailable', v_note, false);
    when 'parts_short' then
      v_task := public._issue_task(v_org, p_report_id, 'Arrange parts: ' || v_job, v_desc, 'urgent');
      v_pass := public._pass_job_internal(gen_random_uuid(), v_appt.id, v_tech, 'parts_short', v_note, false);
    when 'needs_helper' then
      v_task := public._issue_task(v_org, p_report_id, 'Second technician needed: ' || v_job, v_desc, 'urgent');
    when 'customer_cancelled' then
      v_task := public._issue_task(v_org, p_report_id, 'Customer cancelled on site — cancel the ticket or rebook: ' || v_job, v_desc, 'urgent');
      v_pass := public._pass_job_internal(gen_random_uuid(), v_appt.id, v_tech, 'customer_cancelled', v_note, false);
    when 'safety' then
      v_task := public._issue_task(v_org, p_report_id, 'SAFETY: technician left the site — ' || v_job, v_desc, 'very_urgent');
      v_pass := public._pass_job_internal(gen_random_uuid(), v_appt.id, v_tech, 'safety', v_note, false);
      insert into public.notifications (org_id, role, type, title, body, ref_id)
      values (v_org, 'master', 'technician_safety', 'Technician safety issue', v_desc, v_ticket.id);
    when 'emergency' then
      v_task := public._issue_task(v_org, p_report_id, 'EMERGENCY: ' || coalesce(v_tech_name, 'technician') || ' left work', v_desc, 'very_urgent');
      if v_appt.id is not null then
        v_pass := public._pass_job_internal(gen_random_uuid(), v_appt.id, v_tech, 'emergency', v_note, true);
      end if;
      insert into public.notifications (org_id, role, type, title, body, ref_id)
      values (v_org, 'master', 'technician_emergency', 'Technician emergency', v_desc, v_ticket.id);
      -- check him out: the F4 check-out trigger passes any other open visit and hands today's un-started jobs on
      update public.attendance set check_out_at = now()
       where technician_id = v_tech and date = (now() at time zone 'Asia/Kolkata')::date and check_in_at is not null and check_out_at is null;
    when 'wrong_details' then
      v_task := public._issue_task(v_org, p_report_id, 'Fix job details: ' || v_job, v_desc, 'normal');
    when 'extra_job' then
      v_task := public._issue_task(v_org, p_report_id, 'Customer wants another job: ' || coalesce(v_cust, 'customer'), v_desc, 'normal');
  end case;

  update public.technician_issue_reports set task_id = v_task where id = p_report_id;
  return jsonb_build_object('ok', true, 'kind', p_kind, 'task_id', v_task, 'pass', v_pass, 'extra_minutes', v_extra,
                            'leaves_job', p_kind in ('customer_unavailable', 'parts_short', 'customer_cancelled', 'safety', 'emergency'));
end;
$function$;
revoke execute on function public.technician_report_issue(uuid, uuid, text, text, text, integer) from public, anon;
grant execute on function public.technician_report_issue(uuid, uuid, text, text, text, integer) to authenticated;

-- _pass_job_internal re-issued from LIVE (md5 21222b9a…, the free-slot version) with 'customer_cancelled' added to its own
-- reason list (F7 "Customer cancelled on site" keeps the job off his list until the office decides). Nothing else changed.
CREATE OR REPLACE FUNCTION public._pass_job_internal(p_pass_id uuid, p_appointment_id uuid, p_technician_id uuid, p_reason text, p_note text, p_auto boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
  v_start timestamptz;
  v_minutes integer;
  v_work_end time;
  v_clash uuid;
  v_i integer;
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
                                          'needs_helper', 'safety', 'emergency', 'end_of_day', 'other', 'customer_cancelled') then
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

  -- first free slot for him that day (the per-technician no-overlap constraint would refuse a clash); a full day moves
  -- the job to the following working day. Bounded so a pathological calendar can never loop forever.
  v_minutes := public._ticket_minutes(v_appt.ticket_id);
  select coalesce(s.work_end, time '19:00') into v_work_end from public.settings s where s.org_id = v_appt.org_id;
  v_work_end := coalesce(v_work_end, time '19:00');
  v_start := public._visit_start_ts(v_appt.org_id, v_to);
  for v_i in 1..60 loop
    if ((v_start + make_interval(mins => v_minutes)) at time zone 'Asia/Kolkata')::time > v_work_end
       or (v_start at time zone 'Asia/Kolkata')::date <> v_to then
      v_to := public._visit_working_day(v_appt.org_id, v_to + 1);
      v_start := public._visit_start_ts(v_appt.org_id, v_to);
    end if;
    v_clash := public._tech_conflict_appt(p_technician_id, v_start, v_minutes, v_appt.id);
    exit when v_clash is null;
    select coalesce(a.ends_at, a.scheduled_at + interval '60 minutes') into v_start from public.appointments a where a.id = v_clash;
  end loop;
  if v_clash is not null then
    raise exception 'pass_job: no free slot found for this technician in the coming days';
  end if;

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
     set scheduled_at = v_start,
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
