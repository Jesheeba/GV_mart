-- Rollback for 20270327100000_wa_cron_via_pg_net.sql. Stops the timers.
-- To go back to GitHub: restore the three workflows from git history AND set the GitHub repo secret CRON_SECRET to a new value that
-- also goes to the Edge Function secret (the old value was replaced). pg_net stays (wa_otp_fast_dispatch_invoke uses it).
select cron.unschedule(jobid) from cron.job where jobname in ('wa-milestone-dispatch', 'wa-scheduled-tasks', 'technician-shift-reset', 'wa-timer-deadman');
drop function public.wa_cron_invoke(text);
