# WhatsApp consent guard (feature 0, before everything else)

## Purpose
STOP / STOP ALL are recorded but no automatic message checks them. Must be fixed before test mode is switched off. Today: 0 customers opted out, 0 renewal reminders ever sent.

## Architecture
- One check in `sendMessage` (`_shared/whatsapp.ts`), before the v1 / v2 split, so every sender and retry passes through it.
- Message class by event key, one table in code: `job` (booking, assigned, completed, invoice, visit date), `non_job` (renewal, rating, paid service, video, segments), `always` (replies to a customer's own message, STOP / START confirmation, login codes). An unknown key counts as `non_job`.
- STOP blocks `non_job`; STOP ALL blocks `job` too. Uses the existing `_automation_is_opted_out`; also `customers.marketing_opt_out` for `non_job`.
- Blocked: outbox row `skipped_opted_out`, not retried.
- Check fails (database error): `non_job` waits for the next run, `job` is sent.
- `runAmcReminders`: skip cancelled and already renewed contracts; moved to the 8 am - 9 pm group.

## Impact map
- Functions using `sendMessage`: wa-milestone-dispatch, wa-scheduled-tasks, wasi-webhook, invoice-share, and wa-dispatch-now / wa-otp-dispatch if they bundle it. All redeployed together.
- Outbox status: one new value; check constraint, Failed Sends screen and status counts.
- Supplier messages are not customer messages: never blocked.

## Acceptance criteria
- AC1 STOP: no renewal, rating, paid service or promotion; job messages still go. AC2 STOP ALL: only `always`.
- AC3 START restores both. AC4 retries of an old row are checked too. AC5 login codes always go.
- AC6 cancelled or renewed AMC gets no reminder; nothing between 9 pm and 8 am.
