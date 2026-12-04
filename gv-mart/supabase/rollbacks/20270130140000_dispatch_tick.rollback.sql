-- Rollback for 20270130140000_dispatch_tick: restores F3's check-out trigger fn and break cron, drops the F4 objects.
select cron.unschedule(jobid) from cron.job where jobname in ('technician-dispatch-tick', 'technician-end-of-day');
select cron.schedule('technician-long-break-release', '*/5 * * * *', 'select public.release_long_breaks()');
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
  end if;
  return null;
end;
$function$;
drop function if exists public.technician_end_of_day();
drop function if exists public._auto_pass_open_visit(uuid);
drop function if exists public.technician_dispatch_tick();
drop function if exists public._dispatch_heartbeat(text, text);
drop function if exists public._dispatch_idle_pull();
drop function if exists public._release_absent_technicians();
delete from public.cron_job_heartbeats where job_key in ('technician_dispatch', 'technician_end_of_day');
