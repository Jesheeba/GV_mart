# WhatsApp consent guard (feature 0, before everything else)

## Purpose
STOP / STOP ALL are recorded but no automatic message checks them. Must be fixed before test mode is switched off. Today: 0 customers opted out, 0 renewal reminders ever sent.

## Architecture
- One check in `sendMessage` (`_shared/whatsapp.ts`), before the v1 / v2 split, so every sender and retry passes through it.
- Message class by event key (`_shared/wa-consent.ts`): `job` (booking, assigned, completed, invoice, visit date, missed warranty visit), `non_job` (renewal, rating, paid service, video, segments), `always` (replies to a customer's own message, STOP / START confirmation, login codes, supplier messages). An unknown key counts as `non_job`.
- STOP blocks `non_job`; STOP ALL blocks `job` too. Uses the existing `_automation_is_opted_out`. Segments already check `customers.marketing_opt_out` when they are built.
- Blocked: outbox row `failed` with `blocked: customer_opted_out` and `retried_at` set, the same way test mode records a blocked message. Shown in Failed Sends, never retried. No migration needed.
- Check fails (database error): `non_job` is not sent and not recorded, so the next run tries again; `job` is sent.
- `runAmcReminders`: skip cancelled and already renewed contracts; moved to the 8 am - 9 pm group.

## Impact map
- Functions using `sendMessage`: wa-milestone-dispatch, wa-scheduled-tasks, wasi-webhook, whatsapp-webhook, invoice-share, wa-dispatch-now, wa-otp-dispatch. Redeploy wa-milestone-dispatch, wa-dispatch-now, wa-scheduled-tasks and invoice-share; the others send only messages that are always allowed.
- Outbox: no new status, no schema change.
- Supplier messages are not customer messages: never blocked.

## Acceptance criteria
- AC1 STOP: no renewal, rating, paid service or promotion; job messages still go. AC2 STOP ALL: only `always`.
- AC3 START restores both. AC4 retries of an old row are checked too. AC5 login codes always go.
- AC6 cancelled or renewed AMC gets no reminder; nothing between 9 pm and 8 am.
