# Plan: wa-wire-remaining-stages (the last unwired customer WhatsApps)

Status 2026-12-21: APPROVED. Steps 1-3 built: migration 20270301100000 (rehearsal 18/18, NOT applied), 3 jobs in wa-scheduled-tasks, button replies (`_shared/wa-visit-reply.ts`). Nothing deployed. Follows [whatsapp-stage-messages-fix.md](whatsapp-stage-messages-fix.md) (rows 12, 15, 17). Owner: "wire them all except job-completion OTP".
Every send here stays behind the template sender flag (`wa_dispatch_v2_enabled`, still OFF) and test mode (test phone 9092766740 only). No customer gets anything new until that plan's go-live phase.

## 1. Purpose
Send these approved `gvm_*` templates, which nothing calls today, and stop a burst of wrong "complaint registered" messages.

## 2. Findings (read-only checks 2026-12-21)
- **F1 bug (corrected after the rehearsal):** a warranty or rental sale inserts every future visit ticket at once (`create_sale`, `register_product_via_qr`, `create_rental`, `create_service_invoice`).
  - The insert trigger has `WHEN (contract_id IS NULL)` and `_milestone_ticket_notify` (live md5 b4cd676c) fires `booked` for every such ticket. Once v2 is on, each warranty unit sends 4 "your complaint is registered" messages.
  - AMC visits were already excluded by that WHEN clause. Side effect, pre-existing and not changed here: a complaint that carries an AMC `contract_id` also gets no `booked`.
- **F2:** the templates exist and are approved (en_US, Utility):
  - `gvm_amc_visit_confirmation`, `gvm_warranty_visit_confirmation`: customer_name, visit_number, scheduled_date, plus Confirm Date / Change Date buttons.
  - `gvm_paid_service_due_reminder`: customer_name, scheduled_date, same buttons. Its text says "RO water purifier".
  - `gvm_warranty_service_reminder`: customer_name only. Its text says "contact GV MART to book".
- **F3:** the bot has no handler for template button taps. `wasi-webhook` parses only `interactive` button_reply / list_reply.
- **F4:** `gvm_invoice_pdf` and `gvm_login_code` do not exist in Wasi. The login code is still mapped to `lexdraft_otp`, which is gone.
- **F5:** no paid-service interval exists anywhere: `customer_part_schedules` has 0 rows. "Water purifier" = product categories whose name contains "RO" (Domestic RO 23, Commercial RO 6, Under Sink RO, Alkaline RO).

## 3. Owner decisions (2026-12-21)
- **D1 visit confirmation:** sent 2 days before each AMC and warranty visit.
- **D2 visit no.:** order within the contract or warranty, "1 of 6".
- **D3 paid service due:** a completed paid service on an RO product, plus 3 months. Sent 3 days before that date. Skipped when the product has an active AMC or warranty, or had a newer service.
- **D4 warranty service reminder:** only for a missed visit. A warranty visit that was cancelled, or is not done 3 days after its date, while the warranty is still valid. Sent once.

## 4. Design
| # | Message | Fires | Where |
|---|---|---|---|
| A | (stop) `booked` for scheduled warranty/rental visit tickets | ticket insert | the insert trigger's WHEN clause; the function is untouched |
| B | `gvm_amc_visit_confirmation` / `gvm_warranty_visit_confirmation` | open AMC/warranty visit whose `scheduled` appointment is 1–2 days out (IST) | `wa-scheduled-tasks` new job |
| C | Confirm / Change replies | customer taps a button | `wasi-webhook` → bot |
| D | `gvm_warranty_service_reminder` | missed warranty visit (D4) | `wa-scheduled-tasks` |
| E | `gvm_paid_service_due_reminder` | D3 rule | `wa-scheduled-tasks` |
| F | login code → `gvm_login_code` | customer asks for a code | mapping row swap, after the owner creates it |
| G | invoice PDF → `gvm_invoice_pdf` | staff taps Share invoice | no code: invoice-share turns on once the sync sees it approved with a DOCUMENT header |

- **A:** scheduled visits are told apart from customer complaints by the fields our own functions set:
  - AMC: `type='amc'` and `visit_no is not null`.
  - Warranty: `type='warranty'` and `nature_of_complaint='Warranty scheduled service'`.
  - Checked against every live insert into `service_tickets` during the build. `assigned`, `on_the_way` and `completed` still send for these visits.
- **B:**
  - visit_number = this ticket's place among the contract's (or warranty's) scheduled visit tickets, by appointment date, "k of n". For AMC, n also counts `visits_skipped`.
  - scheduled_date uses the same date format as the other messages.
  - Sent once per ticket per appointment date, so a reschedule sends a new confirmation 2 days before the new date.
- **C:** the reply is matched to that phone's latest B or E message in the last 7 days.
  - Visit + Confirm: set `appointments.confirmation_called_at`, which takes the visit off the office's "confirmation calls" list. Reply "Thank you, your visit on <date> is confirmed."
  - Visit + Change: task for operation_admin, "Customer asked to change visit date". Reply "Our team will call you to fix a new date."
  - Paid-service + either button: task for operation_admin to book or call. Reply "Our team will call you to book the service."
  - No match: the normal bot menu. Replies sit inside the 24 h window, so they are free text, with no template needed.
  - Built: tasks go to the oldest active operation_admin (else the master), `assigned_by` = master, `ref_type wa_visit_reply`, one open task per ticket.
  - Runs before the kill switch, like STOP. Any error is logged and the message falls through to the bot.
- **B, D, E run on every tick (like the rating request), not in the daily slot.**
  - The daily slot fires whenever the lagging GitHub cron does, which can be 3 am.
  - They obey the scheduled_tasks on/off switch and quiet hours (9 pm–8 am), so customers get them from 8 am.
  - Dedupe per ticket: B 72 h (2 days before, or 1 day before if that day was missed), D and E once ever.
  - If a dedupe check itself fails, the job skips that round and never double-sends.
- Rules live in `_shared/wa-visit-reminders.ts` (pure, unit-tested). "RO" = a category name with the word RO, but not "Non-RO" (UV / Non-RO Filter is excluded).
- **Mappings:** 4 new `whatsapp_event_templates` rows for the real org, one per new event key: `visit_confirm.amc`, `visit_confirm.warranty`, `warranty_missed_visit`, `paid_service_due`.
- **Never send blanks:** if any variable is missing, the row fails with missing_param (existing v2 rule).

## 5. Impact map
- **DB:**
  - `_milestone_ticket_notify`: a function re-issue. Pin the live md5 before applying.
  - `whatsapp_event_templates`: 4 insert rows.
  - Later, for F: the `customer_link_otp` mapping row.
  - No schema change. `appointments.confirmation_called_at` and `tasks` already exist.
- **Functions:**
  - `wa-scheduled-tasks`: 3 jobs.
  - `wa-event-format`: variable builders.
  - `wasi-webhook` + `whatsapp-handle-message`: button handling.
- **Risk: the webhook redeploy.** `wasi-webhook` still runs its 13 Oct build. Redeploying it ships every bot change since then, which is why it was held back on 2026-12-21. Before deploying, I diff the 13 Oct bundle against main and list what ships for the owner's go.
- **Also affected:**
  - The office "confirmation calls" list (My Day), through `confirmation_called_at`.
  - The Failed Sends tab: new event keys show there.
  - Pacing: `wa-scheduled-tasks` still runs on GitHub cron with hours of lag. The jobs look a day ahead and dedupe, so a late run still sends once. A missed day skips that day's date, so each job also picks up rows due yesterday.

## 6. Edge cases
- The visit is rescheduled after the confirmation: B sends again for the new date. A cancelled ticket or appointment never gets B.
- The customer has no mobile, is a test customer, or has opted out: skipped (existing rules).
- A button tap with no recent B/E message, or with two pending visits: the latest one wins. Anything older than 7 days goes to the normal menu.
- Paid service on an unlisted product (no product_id), or a non-RO category: no E.
- The warranty expired, was voided, or another visit happened after the missed one: no D.
- A daily job runs twice in one day: dedupe on (ref, template, date) means one message.

## 7. Acceptance criteria
1. A new AMC or warranty sale makes 0 `milestone.booked` rows for its scheduled visits. A customer complaint ticket still makes 1.
2. A scheduled visit 2 days out gets exactly one B with "k of n" and its date. Visits 1 or 3+ days out get none.
3. Confirm sets `confirmation_called_at` on that appointment. Change creates one task. Both reply once.
4. D fires once for a missed or cancelled warranty visit, never for a completed one or an expired warranty.
5. E fires once, 3 days before (paid completion + 3 months), only for RO products with no active AMC or warranty and no newer service.
6. No row is sent with an empty variable.
7. Test-phone run (v2 on for 9092766740 only): each of B, C, D and E arrives on the phone with a `wa_message_id`.

## 8. Build order
1. A + mappings (one migration, rolled-back rehearsal on live, apply only on the owner's words).
2. B, D, E in `wa-scheduled-tasks` + unit tests → deploy (v2 still OFF, so no customer effect).
3. C button handling + tests → webhook diff for the owner → deploy on the owner's go.
4. F once the owner creates `gvm_login_code`. G needs no code.

## 9. wasi-webhook redeploy: what ships (checked 2026-12-21)
- Live wasi-webhook = v50, deployed 13 Oct 11:08 IST. Its source = commit fa967188:
  - 17 downloaded files match byte-for-byte.
  - The 4 files the download skipped are pinned by the deploy time.
- fa967188 → this branch, webhook import graph: 11 files, +668/-37.
- Customer-visible bot changes, only these two:
  1. 7c0f70ad (13 Oct): START from a number that never opted out gets one "already receiving" reply (English).
  2. This feature: Confirm Date / Change Date replies.
- Bot strings: only `whatsapp.visitReply.*` added (en + ta). No journey, menu or keyword file changed.
- Everything else is the shared send path, the same code already live in wa-milestone-dispatch v18 / wa-dispatch-now v16 (deployed 2026-12-21):
  - ticket/invoice numbers
  - gvm_* wiring
  - lifecycle ref types
  - customer OTP link
- whatsapp-webhook (Meta direct) is not needed for this feature; leave it.

## 10. Go-live order (each step needs the owner's words)
1. Apply 20270301100000 (rehearsed 18/18). It must come before the deploy, or the new jobs' rows have no mapping.
2. Deploy wa-scheduled-tasks + wasi-webhook. With v2 OFF and test mode ON, nothing new reaches customers.
3. Phase 3 of whatsapp-stage-messages-fix: v2 on for 9092766740 only, then run B/C/D/E with a test customer.

