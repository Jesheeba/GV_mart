-- WhatsApp timer (build-docs/features/whatsapp-timer.md): pg_cron + pg_net call the three timed Edge Functions.
-- GitHub's "every 5 minutes" schedule really runs hours apart; pg_cron keeps the 5 minutes.
--
-- BEFORE this file, by supabase/ops/set_wa_cron_secret.mjs (never in git): one new random value saved both as the Edge Function
-- secret CRON_SECRET and as the vault secret 'wa_cron_secret'. Without it wa_cron_invoke raises (see cron.job_run_details).

-- pg_net is already installed (20261120100100).
create function public.wa_cron_invoke(p_function text)
returns bigint
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_secret text;
begin
  -- allow-list: this must never become a general HTTP client
  if p_function is null or p_function not in ('wa-milestone-dispatch', 'wa-scheduled-tasks', 'technician-shift-reset') then
    raise exception 'wa_cron_invoke: function % is not allowed', p_function;
  end if;
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'wa_cron_secret';
  if coalesce(v_secret, '') = '' then
    raise exception 'wa_cron_invoke: vault secret wa_cron_secret is missing';
  end if;
  return net.http_post(
    url := 'https://fsunrjithwcjtsutsgea.supabase.co/functions/v1/' || p_function,
    body := '{}'::jsonb,
    headers := jsonb_build_object('Authorization', 'Bearer ' || v_secret, 'Content-Type', 'application/json'),
    timeout_milliseconds := 150000  -- the longest an Edge Function can run
  );
end;
$$;
revoke all on function public.wa_cron_invoke(text) from public, anon, authenticated;

select cron.schedule('wa-milestone-dispatch', '*/5 * * * *', $job$select public.wa_cron_invoke('wa-milestone-dispatch')$job$);
select cron.schedule('wa-scheduled-tasks', '2-59/5 * * * *', $job$select public.wa_cron_invoke('wa-scheduled-tasks')$job$);
select cron.schedule('technician-shift-reset', '35 18 * * *', $job$select public.wa_cron_invoke('technician-shift-reset')$job$);
-- alerts the master in the app when the WhatsApp job has not finished for 15 minutes (at most every 6 hours)
select cron.schedule('wa-timer-deadman', '*/15 * * * *', $job$select public._lead_cron_deadman_check('wa_milestone_dispatch')$job$);
