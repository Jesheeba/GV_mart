-- F4 dispatch (2026-12-04, owner "fix all" / "handle all problems"): build-docs/features/tech-dispatch-tick.md.
-- 1. technician_dispatch_tick() every 5 min: (a) after each org's very-late point (late_cutoff + very_late_threshold) — or at
--    once for approved leave / inactive — an absent technician's today/overdue un-started jobs go to present technicians;
--    (b) long breaks (F3 release_long_breaks, whose own 5-min cron this replaces); (c) a present, free technician holding
--    no job for today pulls one (covers missed check-in / break-end / completion triggers).
-- 2. Check-out (today): an open visit is auto-passed to the next working day (F2) and un-started jobs are released.
-- 3. technician_end_of_day() at 23:30 IST: any visit still open is auto-passed ('end_of_day'); its recorded time is capped at
--    the job's planned minutes (the real stop time is unknown); stale shift-end prompts are reset (that job had no cron).
-- _trg_attendance_checkout_ends_break re-issued from LIVE (md5 cae08f1d…).

create or replace function public._release_absent_technicians()
 returns integer
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  r record;
  v_total integer := 0;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  for r in
    select distinct a.technician_id
      from public.appointments a
      join public.technicians t on t.id = a.technician_id
      join public.settings s on s.org_id = a.org_id
     where a.status = 'scheduled'
       and coalesce((a.scheduled_at at time zone 'Asia/Kolkata')::date, v_today) <= v_today
       and (
         not t.is_active
         or exists (select 1 from public.technician_availability ta
                     where ta.technician_id = t.id and ta.date = v_today and ta.status = 'leave')
         or ((now() at time zone 'Asia/Kolkata')::time >= s.late_cutoff + make_interval(mins => coalesce(s.very_late_threshold_minutes, 0))
             and not exists (select 1 from public.attendance at2
                              where at2.technician_id = t.id and at2.date = v_today and at2.check_in_at is not null))
       )
  loop
    v_total := v_total + public._release_unstarted_jobs(r.technician_id, 'not checked in');
  end loop;
  return v_total;
end;
$function$;
revoke execute on function public._release_absent_technicians() from public, anon, authenticated;

create or replace function public._dispatch_idle_pull()
 returns integer
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  r record;
  v_res jsonb;
  v_n integer := 0;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  for r in
    select t.id, t.org_id
      from public.technicians t
      join public.attendance a on a.technician_id = t.id and a.date = v_today
     where t.is_active
       and a.check_in_at is not null and a.check_out_at is null
       and not public._tech_on_break(t.id)
       and not exists (select 1 from public.appointments x
                        where x.technician_id = t.id and x.status in ('scheduled', 'in_progress')
                          and coalesce((x.scheduled_at at time zone 'Asia/Kolkata')::date, v_today) <= v_today)
  loop
    v_res := public._auto_assign_next_ticket_to_technician(r.org_id, r.id);
    if coalesce((v_res ->> 'assigned')::boolean, false) then v_n := v_n + 1; end if;
  end loop;
  return v_n;
end;
$function$;
revoke execute on function public._dispatch_idle_pull() from public, anon, authenticated;

create or replace function public._dispatch_heartbeat(p_job text, p_error text)
 returns void
 language sql
 security definer
 set search_path to 'public'
as $function$
  insert into public.cron_job_heartbeats (job_key, last_run_at, last_status, last_error)
  values (p_job, clock_timestamp(), case when p_error is null then 'ok' else 'error' end, left(p_error, 500))
  on conflict (job_key) do update
    set last_run_at = excluded.last_run_at, last_status = excluded.last_status, last_error = excluded.last_error,
        last_stale_alert_at = case when excluded.last_status = 'ok' then null else public.cron_job_heartbeats.last_stale_alert_at end
$function$;
revoke execute on function public._dispatch_heartbeat(text, text) from public, anon, authenticated;

create or replace function public.technician_dispatch_tick()
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_absent integer := 0;
  v_breaks integer := 0;
  v_pulled integer := 0;
  v_err text;
begin
  if not pg_try_advisory_xact_lock(hashtext('technician_dispatch_tick')) then
    return jsonb_build_object('skipped', 'another run in progress');
  end if;
  begin v_absent := public._release_absent_technicians(); exception when others then v_err := concat_ws('; ', v_err, 'absent: ' || sqlerrm); end;
  begin v_breaks := public.release_long_breaks();         exception when others then v_err := concat_ws('; ', v_err, 'breaks: ' || sqlerrm); end;
  begin v_pulled := public._dispatch_idle_pull();          exception when others then v_err := concat_ws('; ', v_err, 'pull: ' || sqlerrm); end;
  perform public._dispatch_heartbeat('technician_dispatch', v_err);
  return jsonb_build_object('released_absent', v_absent, 'released_breaks', v_breaks, 'pulled', v_pulled, 'error', v_err);
end;
$function$;
revoke execute on function public.technician_dispatch_tick() from public, anon, authenticated;

-- auto-pass one open visit (shared by check-out and end of day); returns the visit id or null
create or replace function public._auto_pass_open_visit(p_visit_id uuid)
 returns uuid
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v public.service_visits;
  v_appt uuid;
  v_minutes integer;
begin
  select * into v from public.service_visits where id = p_visit_id and timer_start is not null and timer_end is null;
  if v.id is null then return null; end if;
  select a.id into v_appt from public.appointments a
   where a.ticket_id = v.ticket_id and a.technician_id = v.technician_id and a.status in ('scheduled', 'in_progress')
   order by a.created_at desc limit 1;
  if v_appt is null then return null; end if;
  perform public._pass_job_internal(gen_random_uuid(), v_appt, v.technician_id, 'end_of_day', null, true);
  -- the real stop time is unknown: never record more than the job's planned minutes
  v_minutes := public._ticket_minutes(v.ticket_id);
  update public.service_visits
     set timer_end = least(timer_end, timer_start + make_interval(mins => v_minutes)),
         actual_duration_minutes = least(coalesce(actual_duration_minutes, v_minutes), v_minutes)
   where id = v.id;
  return v.id;
end;
$function$;
revoke execute on function public._auto_pass_open_visit(uuid) from public, anon, authenticated;

create or replace function public.technician_end_of_day()
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  r record;
  v_passed integer := 0;
  v_reset integer := 0;
  v_err text;
begin
  for r in select id from public.service_visits where timer_start is not null and timer_end is null order by timer_start loop
    begin
      if public._auto_pass_open_visit(r.id) is not null then v_passed := v_passed + 1; end if;
    exception when others then
      v_err := concat_ws('; ', v_err, left(sqlerrm, 120));
    end;
  end loop;
  begin v_reset := public.reset_stale_shift_end_prompts(); exception when others then v_err := concat_ws('; ', v_err, 'reset: ' || sqlerrm); end;
  perform public._dispatch_heartbeat('technician_end_of_day', v_err);
  return jsonb_build_object('passed', v_passed, 'prompts_reset', v_reset, 'error', v_err);
end;
$function$;
revoke execute on function public.technician_end_of_day() from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public._trg_attendance_checkout_ends_break()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if new.check_out_at is not null and old.check_out_at is null then
    update public.technician_breaks set ended_at = greatest(new.check_out_at, started_at)
     where technician_id = new.technician_id and ended_at is null;
    update public.attendance set lunch_end = new.check_out_at
     where id = new.id and lunch_start is not null and lunch_end is null;
    -- F4: checking out TODAY hands work on (a past day's row being closed by reset_stale_shift_end_prompts does not).
    -- Never blocks the check-out itself.
    if new.date = (now() at time zone 'Asia/Kolkata')::date then
      begin
        perform public._auto_pass_open_visit(v.id)
           from public.service_visits v
          where v.technician_id = new.technician_id and v.timer_start is not null and v.timer_end is null;
        perform public._release_unstarted_jobs(new.technician_id, 'checked out');
      exception when others then
        null;
      end;
    end if;
  end if;
  return null;
end;
$function$;

-- the tick now runs the long-break release, so F3's own job goes
select cron.unschedule(jobid) from cron.job where jobname in ('technician-long-break-release', 'technician-dispatch-tick', 'technician-end-of-day');
select cron.schedule('technician-dispatch-tick', '*/5 * * * *', 'select public.technician_dispatch_tick()');
select cron.schedule('technician-end-of-day', '0 18 * * *', 'select public.technician_end_of_day()');  -- 23:30 IST
