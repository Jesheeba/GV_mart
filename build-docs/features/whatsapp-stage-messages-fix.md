# Plan: whatsapp-stage-messages-fix (customer WhatsApp at every stage)

Status 2026-12-21: plan APPROVED (D1–D5 = recommendations). **Phase 1 built; rehearsal 13/13; migration 20270226100000 APPLIED LIVE.** Merged main e6046a22; 4 functions deployed. Next: v2 on for the test phone + stage tests (owner's go). All findings below are from read-only checks on the live DB, Wasi and the deployed functions.

## 1. What is wrong today (evidence)
- In the real org, **0 customer stage messages have ever been delivered.** Every `whatsapp_outbox` row since 13 Oct has no `wa_message_id` / `wasi_message_id`. The only delivered one is `test.hello` on 12 Oct.
- Rows show status `sent` only because the DB triggers insert them as `sent`. That is a log line, not a delivery.

| # | Blocker | Proof |
|---|---|---|
| B1 | The template sender (dispatcher v2) is **switched off**: `settings.wa_dispatch_v2_enabled = false`. The old sender sends free text only. Rows since 3 Nov carry no text, so they are skipped. Rows before that had text and Meta refused them: `session_window_closed — send a template`. | 30-day rows: 0 with text, 68/69 skipped |
| B2 | The deployed send functions are old. `wa-milestone-dispatch` and `wa-dispatch-now` date from **12 Oct**; `wasi-webhook` and `whatsapp-webhook` from 13 Oct. The Dec work that adds lead, quotation, AMC, payment and installation messages (`MILESTONE_REF_TYPES`, `wa-event-context`) is on main but was never deployed. | `supabase functions list` |
| B3 | **Test mode is ON**: `wa_test_mode_enabled = true`. Only `9092766740` may receive messages. | feedback rows `blocked: test_mode_not_allow_listed` |
| B4 | The send schedule runs on GitHub Actions `*/5`, which really runs every 2–7 h. Messages older than 24 h are dropped by design. The pg_cron + pg_net fix (Oct, migration `20261016200000`, local branch `feat/wa-cron-pgnet`) was never applied. | memory + `cron.job` has no WA job |
| B5 | Some mappings are wrong or broken (see section 2: rows 6, 8, 15, 17). | template list from Wasi |

Already live and ready (no work needed):
- All 4 v2 migrations are applied (`20261016300000..330000`).
- The "pending" normalise trigger is live and covers service, visit, invoice, lead, quotation, AMC, payment and PO.
- 18 `gvm_*` templates are **approved**, and the 18 stage→template mappings exist.
- The fill-in names in each mapping match each template's `{{variables}}` (checked against Wasi).

## 2. Every customer message, by stage
Legend: ✅ wired (trigger + approved template + mapping), ⚠️ needs a decision, ❌ not wired.

| # | Stage | When it fires | Template (approved text, short) | State |
|---|---|---|---|---|
| **Service** |||||
| 1 | Complaint booked | ticket created (non-AMC) | `gvm_complaint_registration`: "complaint registered, Complaint Number {{n}}, team will contact you" | ✅ |
| 2 | Technician assigned | ticket → assigned | `gvm_technician_assigned`: technician name + phone + complaint no. | ✅ |
| 3 | Technician on the way | technician taps On the way | `gvm_technician_on_the_way` | ✅ |
| 4 | Job-completion OTP | technician closes job | not WhatsApp: the customer sees it in the customer app | — (no change) |
| 5 | Service completed | ticket → completed | `gvm_service_completed`. Installation tickets use `gvm_installation_completed` | ✅ |
| 6 | Bill created | any invoice (sale **and service bill**) | `gvm_purchase_confirmation`: "thank you for **purchasing** {{product}}" | ⚠️ wrong wording for service bills |
| 7 | Payment received | a payment on a **service** bill | `gvm_payment_received`: "received Rs {{amount}} against Complaint No. {{n}}" | ✅ (sale payments send nothing, by design) |
| 8 | Rate the service | after completion (5-min job, quiet 9 pm–8 am) | mapped to `gvm_customer_feedback` (generic). `gvm_service_rating` (rating link, 1–5 stars) is approved but unused | ⚠️ |
| **Sales** |||||
| 9 | Enquiry / lead created | new lead | `gvm_product_enquiry`: product + enquiry no. | ✅ |
| 10 | Quotation ready | quotation created | `gvm_quotation_generated`: quotation no. + amount | ✅ |
| 11 | Purchase | sale invoice | `gvm_purchase_confirmation` | ✅ |
| 12 | Invoice PDF | staff taps Share invoice | `gvm_invoice_document` says "invoice is attached", but this template has **no document header**, so no PDF can be attached | ⚠️ |
| **AMC / warranty** |||||
| 13 | AMC registered | AMC sold | `gvm_amc_registration` | ✅ |
| 14 | AMC renewal reminder | 30 / 15 / 7 days before expiry | `gvm_amc_renewal_reminder` | ✅ |
| 15 | AMC / warranty visit date, warranty check due, paid service due | — | `gvm_amc_visit_confirmation`, `gvm_warranty_visit_confirmation`, `gvm_warranty_service_reminder`, `gvm_paid_service_due_reminder` are approved, but no trigger exists | ❌ |
| **Other** |||||
| 16 | Bot replies | customer messages first | free text inside 24 h (no template needed) | works only within 24 h |
| 17 | Customer-app login code | customer asks for a code | mapped to `lexdraft_otp`, which **no longer exists** on your WhatsApp account | ❌ broken |
| 18 | Segment broadcasts | Segment Builder | mapped to `gvm_product_enquiry`, which is missing `enquiry_number`, and is a Utility template used for marketing | leave OFF |

## 3. Plan (each live step waits for the owner's words)
**Phase 1: code and checks, no live change**
- Diff deployed (12 Oct) against main for the 4 send functions; list everything a redeploy ships.
- Tests: for each wired stage (1–3, 5–14), the event context fills every template variable. A missing value must fail the send, never send blanks.
- Apply the owner's choices for D1–D4 as mapping rows / small trigger changes, with tests.

**Phase 2: deploy the send functions from main (v2 still OFF)**
- `wa-milestone-dispatch`, `wa-dispatch-now`, `wasi-webhook`, `whatsapp-webhook`.
- Rollback = redeploy the saved Oct bundles.

**Phase 3: switch the template sender ON for your test phone only**
- `wa_dispatch_v2_enabled = true`, scope stays `numbers = [9092766740]`. Every other customer is unaffected.
- With the test customer, run each stage once: book → assign → on the way → complete → bill → pay → rating; lead → quotation; AMC.
- Pass = each row gets `wa_message_id`, then `delivered` from the webhook, and you see the message on 9092766740.

**Phase 4: fix the schedule**
- Apply the pg_cron + pg_net migration (rebuilt from the Oct branch on current main, rehearsed first), so messages go within ~5 min instead of hours.
- Then remove the GitHub `schedule:` blocks.

**Phase 5: go live for customers**
- Scope → all numbers, `wa_test_mode_enabled = false`.
- Watch Failed Sends and delivery status for a day.

**Rollback at any point:** set `wa_dispatch_v2_enabled = false` and/or `wa_test_mode_enabled = true` (takes effect in ~30 s, no deploy).

## 4. Decisions needed from the owner
- **D1 Bill message (row 6):** for service bills, options are (a) send nothing (payment message row 7 already covers it), (b) submit a new "service bill" template, (c) keep "thank you for purchasing". Recommended: (a) now, (b) later.
- **D2 Rating (row 8):** switch to `gvm_service_rating` (has the 1–5 star link). Recommended: yes.
- **D3 Visit / warranty reminders (row 15):** wire now (new triggers) or later. Recommended: later, as a separate feature.
- **D4 Login code (row 17):** submit a new GV Mart Authentication template, then map it. Meta review takes time.
- **D5 Invoice PDF (row 12):** submit a new template with a document header if the PDF should go on WhatsApp.
- **Cost:** every template message started by the business is charged by Meta (Utility rate) through Wasi. Volume ≈ 5–7 messages per service job.

## 5. Impact map
- **DB:** `settings` (2 flags), `whatsapp_event_templates` (mapping rows), possibly `_milestone_ticket_notify` / invoice trigger for D1; cron migration (Phase 4).
- **Functions:** `wa-milestone-dispatch`, `wa-dispatch-now`, `wasi-webhook`, `whatsapp-webhook` (redeploy ships every change since Oct).
- **Risk:** the first real send to every customer. Wrong wording or blank values reach real people. Mitigated by the test-phone-only Phase 3 and the 24 h age cutoff (no old backlog burst).

## 6. Phase 1 results (2026-12-21)
- **Redeploy scope:** only `wa-milestone-dispatch` and `wa-dispatch-now`, plus `wa-scheduled-tasks` for the AMC fix and `invoice-share` for D5.
  - Live dispatcher bundle = 12 Oct. Main adds the OTP v2 wiring (Oct 29–30), gvm wiring (Nov 13), audit fixes (Dec 1) and ticket/invoice numbers (Dec 21). New file: `bearer.ts`.
  - Webhooks are not redeployed (see MEMORY.md).
- **New bug found:** the AMC renewal reminder lacked `amc_number`, so it would fail on every send. Fixed.
- **D4/D5 templates:** must be made in the Wasi dashboard (the API drops headers, and Authentication bodies are Meta-generated).
  - Specs: `gvm_invoice_pdf`, Utility, en_US, Header Document, body = the gvm_invoice_document text, vars customer_name, invoice_number, invoice_date, amount.
  - Login code: Authentication, en, copy-code button, name e.g. `gvm_login_code`.
