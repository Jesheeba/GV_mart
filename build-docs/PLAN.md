# PLAN — 2026-12-02: Technician day flow (pass job, breaks, dispatch tick, timer, assignment fixes)

Source: QA audit of live assignment on 2026-12-02 (read-only) + owner request "fix all the issues in the technician side". Status: **awaiting owner approval**. No code yet.

## Goal and scope
- A technician can pass a job he can't finish (with a reason), take breaks without being given jobs, and see an on-site timer that drops as checklist items are ticked. Assignment stops leaving jobs with absent, on-break or on-site technicians.
- Out of scope: customer WhatsApp "rescheduled" message (no template), auto spare requests from "parts short", route optimisation, admin bulk re-plan screen, returns/sale cancellation (separate plan, owner questions pending).

## Memory respected
- G1: skill never gates assignment. Every engine re-issue is copied from the LIVE body (md5 pinned: `_auto_assign_ticket_internal` d14e7265…, `_auto_assign_next_ticket_to_technician` f5f57451…, `_next_ticket_available_for_technician`, `_tech_conflict_appt`, `create_service_invoice` not touched).
- No DB write until the owner says "go apply". SQL tests run in a rolled-back rehearsal and end in RAISE. Worktree only.
- Check-before-build: reuses `next_day_priority`/`rescheduled_from_date`, `_visit_working_day`/`_visit_start_ts`, attendance lunch columns, the outbox, notifications, cron heartbeats + deadman.

## Owner decisions (2026-12-02)
1. Timer: big "work left" (drops when items are ticked) + small "time spent".
2. Passed job: same technician, next working day, top priority. The office can override.
3. Break: hold the un-started job. Past the lunch red threshold, release it to another present technician.
4. Pass needs no approval. The office is notified with the reason.

## Features (build order = dependency order)
1. **F1 [tech-onsite-timer](features/tech-onsite-timer.md)**: client only. Fixes the reported timer bug. Ship first.
2. **F5 [tech-assignment-fixes](features/tech-assignment-fixes.md)**: capacity, busy-while-on-site, late-binding of far-future visits, Today list/Map date filter, offline in_progress.
3. **F2 [tech-pass-job](features/tech-pass-job.md)**: pass RPC + log + UI (needs F5's busy rule so the next job isn't given while on site).
4. **F3 [tech-breaks](features/tech-breaks.md)**: break table/RPCs + engine checks + UI.
5. **F4 [tech-dispatch-tick](features/tech-dispatch-tick.md)**: 10-min tick (morning release, long-break release, idle pull), check-out release, 23:30 end-of-day auto-pass (uses F2 + F3).

Each feature: migration(s) + rollback + SQL rehearsal tests + vitest, its own commit. DB applies wait for "go apply" (F5's data fixes are listed separately in its doc).

## Data changes needing "go apply"
- Capacity 5 → 480 for Aakash, V.A.Subash, P.Barathan.
- Un-assign not-started visits dated beyond the 7-day window (warranty/rental, currently 10 rows for Karthik/ranjan).
- First 23:30 run auto-passes Aakash's open visit from 1 Dec (dc7fdf74) to the next working day.

---

# PLAN — 2026-12-02: Payment modes (Cash/Transfer/Card/Cheque) + cheque clearance; Google review already given

Feature doc: `build-docs/features/payment-modes.md`.

## Scope
- Payment modes + cheque clearance as in the feature doc.
- Small add-on (owner asked 2026-12-02 "does the system handle if they already submitted a review?" — it doesn't): New Sale Review step skips the Google review question when anyone in the family has a review logged (shows "Already reviewed ★n").
- Out of scope: card/cheque in the customer app, payment gateway, refunds.

## Memory respected
- Check-before-build: reuses txn_id/payment_description, payments table, payment follow-up tasks; no new screen.
- No DB write until "go apply"; md5 pins (record_additional_payment 9890129780ea4fd0acacb9cff3fe5775; the 6 save functions unchanged); worktree; tests end in RAISE.

## Build order
1. DB: enum file, then main migration (validation triggers, cheque table + triggers + tasks, RPCs, record_additional_payment). Rehearsal → "go apply".
2. App: lib/paymentModes + 6 screens + invoice display + task dialog actions + review skip. Ship app with the DB order checked (app must not send card/cheque before the enum exists).
