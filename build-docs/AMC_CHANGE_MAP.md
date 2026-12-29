# AMC change map (files, database, endpoints, jobs)

Paths under `gv-mart/`. Final migration numbers are set at apply time; live max was 20270322100000 on 2026-12-26.

## Migrations (each with rollback, SQL test, rehearsal)
| Order | Name | Contents |
|---|---|---|
| - | consent guard | none needed |
| 2 | `service_commitments` | ledger, delay log, triggers, backfill, reschedule / job / history RPCs, delete guard |
| 3 | `amc_renewals` | renewal link, table, list / follow-up / renew RPCs |
| 4 | `amc_automation` | `tasks.agreed_due_date`, unique indexes, run log, settings, call rotation, tick, guard, cron |
| 5 | `service_booking_gate` | booking columns, approve / call result / call-ready RPCs, auto-assign re-issue |
| 6 | `amc_renew_links` | link tokens, drop-off marks |
| 7 | `amc_renewal_payments` | orders, webhook function, payment method (after the gateway decision) |

## Endpoints
| RPC | Caller |
|---|---|
| `list_amc_renewals`, `list_service_commitments`, `amc_view_counts` | staff |
| `search_amc_customers` (feature 5; the ledger tables are read directly) | staff |
| `log_amc_renewal_followup`, `renew_amc_contract` | assignee, ops, sales |
| `reschedule_service_visit`, `approve_service_visit`, `log_service_call`, `get_service_visit`, `create_service_visit_job` | per feature doc |
| `run_amc_automation_now` | master |
| `mark_visit_call_ready`, `amc_daily_tick`, `finish_online_renewal` | server only |

## Jobs and webhooks
| Job | Change |
|---|---|
| pg_cron `amc-daily-tick`, 00:10 IST | new: carry-over, weekly batch, catch-up, assign, alert, escalate |
| pg_cron `amc-assign-due-visits`, 06:30 IST | skips unconfirmed AMC / warranty visits |
| Edge `wa-scheduled-tasks`, every 5 min | service + video + renewal messages, drop-off check, consent |
| Edge `wasi-webhook` | Book now tap |
| Edge `wa-milestone-dispatch`, `invoice-share` | redeploy for consent |
| Edge `amc-renew`, `payment-webhook` | new |

## App files
- Changed: `src/app/admin/amc/AmcListPage.tsx` (three tabs), `AmcContractDetailPage.tsx`, `src/services/amc.ts`, `src/hooks/useAmc.ts`, `src/lib/task-rules.ts`, `src/services/workspace.ts`, `src/services/service.ts`, `src/app/admin/service/TicketDetailPage.tsx`, `src/app/admin/tasks/{TaskDetailDialog,TaskListItem,MyDayTab}.tsx`, `src/app/admin/masters/SettingsTab.tsx`, `src/lib/validation/settings.ts`, `src/app/admin/nav.ts`, `src/router.tsx`, `src/lib/i18n/{en,ta}.json`, `src/types/database.ts`
- New in `src/app/admin/amc/`: `AmcRenewalTab`, `ServiceTrackingTab`, `CustomerServiceHistory`, `RenewAmcDialog`, `ApproveVisitDialog`
- New in `src/app/admin/tasks/`: `AmcRenewalTaskPanel`, `ServiceCommitmentTaskPanel`
- New: `src/lib/serviceVariance.ts`, `src/app/public/RenewAmcPage.tsx`, `src/services/publicRenewal.ts`
- Functions: `_shared/whatsapp.ts`, new `_shared/wa-consent.ts`, `_shared/wa-visit-reply.ts`, `_shared/wasi-webhook.handler.ts`, `wa-scheduled-tasks/index.ts`

## Edge-case test plan
Run in SQL (rolled back) unless marked UI, FN (function unit test) or PHONE (test phone).

**Accidental Book now**
- B1 tap: call ready, date and technician unchanged. B2 five taps: one change, one alert, one task
- B3 tap after approval: no change, reply names the date (FN). B4 tap on a completed or cancelled visit: no change
- B5 "Tapped by mistake": back to waiting, note kept. B6 phone that got no message types "Book now": ignored by this path (FN)
- B7 two visits due on one phone: both listed for staff. B8 auto-assign, check-in pull and dispatch tick leave an unconfirmed visit alone
- B9 real tap from the approved template (PHONE)

**Abandoned payment**
- P1 page opened, nothing done: task on top after 30 min, once. P2 payment started then closed: same, "Started, not finished"
- P3 "I have paid" without money: no AMC, no invoice. P4 webhook sent twice: one AMC, one invoice
- P5 bad signature or wrong amount: nothing renewed, alert. P6 staff renew, then payment arrives: review task, no second AMC
- P7 payment arrives after the drop-off alert: renews and closes the task. P8 renewal fails after payment: money recorded, review task

**End-of-day carry-over**
- E1 open Tuesday: on Wednesday's list, original date Tuesday, count 1. E2 run twice: count still 1
- E3 Saturday: Monday. E4 holiday: next working day. E5 job down 3 days: today, 3 days counted, one task
- E6 done, cancelled and future tasks do not move. E7 other task types do not move. E8 still escalates on day N
- E9 no repeat WhatsApp message. E10 visit's promised date unchanged. E11 agreed new date respected
- E12 customer taps at midnight while the job runs: no lost update

**Backdated and existing AMCs**
- X1 AMC sold with a past start: past visits recorded as not scheduled, never red, no messages. X2 backfill twice: same rows
- X3 live AMC with no jobs: visits listed, "No job", can be created. X4 AMC expired long ago: no renewal task, visible in Expired
- X5 expired with pending visits: still listed and serviceable. X6 renewed early: old visits stay, new start = old expiry
- X7 AMC + warranty on one product: one task, both ledgers completed (if D7 is approved). X8 voided warranty: visits cancelled
- X9 plan prices, old invoices and reports identical before and after migration (totals compared)

**Calls and round robin**
- R1 even share; R2 paused or inactive person skipped, open calls shared again; R3 two runs at once never give one call to two people; R4 lead rotation unchanged
- R5 every call result: right date, status and required fields; R6 third no-answer alerts; R7 declined then reopened; R8 AMC + warranty: one job completes both, only one pairs when there are two warranties

**Consent and access**
- C1-C6 = consent guard AC1-AC6. C7 anon, customer and other-organisation access refused on every new table and RPC
- C8 lookup by mobile with +91, spaces and part number (UI). C9 colours and early / late text for all five cases (UI)
