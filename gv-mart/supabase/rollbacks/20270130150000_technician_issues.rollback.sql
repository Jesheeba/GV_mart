-- Rollback for 20270130150000_technician_issues.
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
drop function if exists public.technician_report_issue(uuid, uuid, text, text, text, integer);
drop function if exists public._issue_task(uuid, uuid, text, text, text);
drop table if exists public.technician_issue_reports;
alter table public.service_visits drop constraint if exists service_visits_extra_minutes_check;
alter table public.service_visits drop column if exists extra_minutes;
alter table public.appointment_passes drop constraint if exists appointment_passes_reason_check;
alter table public.appointment_passes add constraint appointment_passes_reason_check
  check (reason in ('parts_short', 'more_work', 'customer_unavailable', 'customer_asked_later', 'needs_helper', 'safety', 'emergency', 'end_of_day', 'other'));
