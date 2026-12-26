# AMC and warranty WhatsApp messages (feature 6)

## Purpose
Customers get service messages with Book now, and renewal reminders with the awareness video from 7 days before expiry until they renew, and only if they accept messages.

## Problems in the present job (`runAmcReminders`, found 2026-12-26)
- Ignores STOP, as every automatic message does. Fixed first, in [whatsapp-consent-guard](whatsapp-consent-guard.md).
- Still sends for a contract that was cancelled or already renewed.
- Runs in the once-a-day slot, last seen at 01:44 IST, inside the 9 pm - 8 am quiet hours.
- Fixed at 30 / 15 / 7 days.

## Architecture
- Days come from settings (default 7, 3, 1). Job moves to the every-5-minutes group that respects quiet hours; one message per contract per day-mark, ever.
- Before each send, check again: not renewed, not declined, not cancelled, not opted out. Opted out = STOP or STOP ALL for renewals; STOP ALL only for visit reminders (owner rule 2026-10-12), plus `customers.marketing_opt_out`.
- Two messages go out together, reminder and awareness video, each with its own record. A failed or blocked video never stops the reminder.
- STOP blocks the video and renewal reminders. The service date message is a job message and stops only on STOP ALL.
- Video: `settings.amc_renewal_video_url` (https only). Sent with an approved `gvm_service_awareness_video` template, link in the text; same video for service and renewal. No video or template: only the reminder goes.
- Service message: new template `gvm_service_book_now` (date + one button **Book now**), sent the set number of days before the visit. It replaces Confirm Date / Change Date for AMC and warranty; paid-service reminders keep theirs.
- Renewal message: new template `gvm_amc_renew_now` with the renewal link in the text (feature 7). Until feature 7 is live, the present `gvm_amc_renewal_reminder`.
- `runVisitConfirmations` sends the new service message for AMC and warranty, using the setting.
- Skips are counted in the job result; sends are in `whatsapp_outbox` as now.

## Impact map
- Edge function `wa-scheduled-tasks` (redeploy), `whatsapp_event_templates` (new mapping rows), settings. `wasi-webhook` is redeployed for Book now (feature 4).
- Test mode is on and v2 sends only to listed numbers: real customers get nothing until the owner opens that up.

## Edge cases
- Mark missed (job down): only the nearest due mark is sent, not a burst.
- Renewed between check and send: at most the one message already leaving.
- No mobile, template rejected: skipped and recorded; the staff task is not affected.
- Two AMCs expiring on one day: one message each.

## Acceptance criteria
- AC1: sent at each set mark, once. AC2: nothing after renewal, decline or cancel.
- AC3: STOP and STOP ALL respected as above. AC4: nothing between 9 pm and 8 am IST.
- AC5: reminder and video both go when both are ready; the reminder goes alone otherwise. AC6: changed settings take effect without a deploy.
