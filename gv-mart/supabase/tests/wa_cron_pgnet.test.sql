-- DB tests for 20270327100000_wa_cron_via_pg_net. Needs the rehearsal prelude (res/chk). Ends in RAISE: pg_net sends only committed
-- rows, so nothing leaves the database.
do $t$
declare v_id bigint; e text; n int; r record; f text; v_org uuid;
begin
  perform pg_temp.chk('anon and signed-in users cannot run the timer function',
    not has_function_privilege('anon', 'public.wa_cron_invoke(text)', 'execute') and not has_function_privilege('authenticated', 'public.wa_cron_invoke(text)', 'execute'));
  begin perform public.wa_cron_invoke('wa-send'); e := 'no error'; exception when others then e := sqlerrm; end;
  perform pg_temp.chk('any other function name is refused', e like '%not allowed%', e);
  begin perform public.wa_cron_invoke(null); e := 'no error'; exception when others then e := sqlerrm; end;
  perform pg_temp.chk('an empty name is refused', e like '%not allowed%', e);
  delete from vault.secrets where name = 'wa_cron_secret';
  begin perform public.wa_cron_invoke('wa-milestone-dispatch'); e := 'no error'; exception when others then e := sqlerrm; end;
  perform pg_temp.chk('a missing secret fails loudly', e like '%is missing%', e);
  perform vault.create_secret('TEST-ONLY', 'wa_cron_secret', 'test');
  foreach f in array array['wa-milestone-dispatch', 'wa-scheduled-tasks', 'technician-shift-reset'] loop
    v_id := public.wa_cron_invoke(f);
    select * into r from net.http_request_queue where id = v_id;
    perform pg_temp.chk('queued: right address, secret and 150 s limit for ' || f,
      r.url = 'https://fsunrjithwcjtsutsgea.supabase.co/functions/v1/' || f and r.headers ->> 'Authorization' = 'Bearer TEST-ONLY' and r.timeout_milliseconds = 150000);
  end loop;
  perform pg_temp.chk('four timers, right times',
    (select string_agg(jobname || ' ' || schedule, ', ' order by jobname) from cron.job where active and jobname in ('wa-milestone-dispatch', 'wa-scheduled-tasks', 'technician-shift-reset', 'wa-timer-deadman'))
    = 'technician-shift-reset 35 18 * * *, wa-milestone-dispatch */5 * * * *, wa-scheduled-tasks 2-59/5 * * * *, wa-timer-deadman */15 * * * *');
  perform pg_temp.chk('the lead follow-up timer is untouched', exists (select 1 from cron.job where jobname = 'lead-followup-notifications' and schedule = '*/5 * * * *'));
  insert into organizations (name) values ('__TEST_timer') returning id into v_org;
  insert into cron_job_heartbeats (job_key, last_run_at, last_status, last_stale_alert_at) values ('wa_milestone_dispatch', now() - interval '1 hour', 'ok', null)
    on conflict (job_key) do update set last_run_at = excluded.last_run_at, last_status = 'ok', last_stale_alert_at = null;
  select command into f from cron.job where jobname = 'wa-timer-deadman'; execute f; execute f;
  select count(*) into n from notifications where org_id = v_org and type = 'cron_job_stale';
  perform pg_temp.chk('timer stopped for an hour: the master is told once', n = 1, n::text);
  raise exception 'RESULTS%', E'\n' || (select string_agg(r2.line, E'\n' order by r2.n) from pg_temp.res r2);
end $t$;
