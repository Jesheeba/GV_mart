# AMC WhatsApp reminders (feature 5)

## Purpose
Customers get renewal reminders with the awareness video from 7 days before expiry until they renew, and only if they accept messages.

## Problems in the present job (`runAmcReminders`, found 2026-12-26)
- Ignores STOP: opt-outs are recorded, but this job never checks them.
- Still sends for a contract that was cancelled or already renewed.
- Runs in the once-a-day slot, last seen at 01:44 IST, inside the 9 pm - 8 am quiet hours.
- Fixed at 30 / 15 / 7 days.

## Architecture
- Days come from settings (default 7, 3, 1). Job moves to the every-5-minutes group that respects quiet hours; one message per contract per day-mark, ever.
- Before each send, check again: not renewed, not declined, not cancelled, not opted out. Opted out = STOP or STOP ALL for renewals; STOP ALL only for visit reminders (owner rule 2026-10-12), plus `customers.marketing_opt_out`.
- Consent check is one service-role function around the existing `_automation_is_opted_out`, called by both jobs.
- Video: `settings.amc_renewal_video_url` (https only). With a video and an approved `gvm_amc_renewal_video` template, that is sent, link in the text; otherwise the present `gvm_amc_renewal_reminder`.
- Visit reminder: AMC part of `runVisitConfirmations` uses the service-reminder setting; warranty stays at 2 days.
- Skips are counted in the job result; sends are in `whatsapp_outbox` as now.

## Impact map
- Edge function `wa-scheduled-tasks` (redeploy), `whatsapp_event_templates` (new mapping rows), settings. Webhooks not redeployed.
- Test mode is on and v2 sends only to listed numbers: real customers get nothing until the owner opens that up.

## Edge cases
- Mark missed (job down): only the nearest due mark is sent, not a burst.
- Renewed between check and send: at most the one message already leaving.
- No mobile, template rejected: skipped and recorded; the staff task is not affected.
- Two AMCs expiring on one day: one message each.

## Acceptance criteria
- AC1: sent at each set mark, once. AC2: nothing after renewal, decline or cancel.
- AC3: STOP and STOP ALL respected as above. AC4: nothing between 9 pm and 8 am IST.
- AC5: video version when both parts exist, plain reminder otherwise. AC6: changed settings take effect without a deploy.
