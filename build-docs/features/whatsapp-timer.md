# WhatsApp timer

## Purpose
WhatsApp jobs must run every 5 minutes. GitHub's schedule really starts them hours apart (28 Dec 2026: last run 00:16 UTC, still nothing at 06:15), so messages and reminders go out late.

## Architecture
- pg_cron calls `wa_cron_invoke(function)`, which calls the Edge Function through pg_net. Allow-list of three functions.
- `wa-milestone-dispatch` every 5 min; `wa-scheduled-tasks` every 5 min, 2 minutes later; `technician-shift-reset` 00:05 IST.
- One random secret, saved in the vault (`wa_cron_secret`) and as the Edge Function secret `CRON_SECRET`, set by `supabase/ops/set_wa_cron_secret.mjs`. It replaces the old value, so nobody has to know or copy it.
- `wa-timer-deadman` every 15 min reuses `_lead_cron_deadman_check`: the master is alerted when no run finished for 15 minutes.
- The three GitHub workflows are removed: with the new secret they would only fail.

## Impact map
- The three Edge Functions: no code change. Pacing, quiet hours, STOP check and dedupe stay inside them. The daily tasks still run once a day.
- `wa-otp-dispatch` has its own secret; not touched. WhatsApp test mode is not touched.

## Edge cases
- Secret missing: the timer fails with a clear error in `cron.job_run_details`, and the master is alerted.
- Between the secret change and the first tick a GitHub run is refused (401); the next tick does its work.

## Acceptance criteria
- T1 only the database can run the timer function; other addresses are refused.
- T2 correct address, secret and time limit for each function.
- T3 live: three runs in a row, 5 minutes apart, answer 200 and update the heartbeat.
- T4 a stopped timer alerts the master once.
