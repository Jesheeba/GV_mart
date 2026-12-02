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
