# PLAN — 2026-12-01: Payment follow-up task on part-paid sales

Feature doc: `build-docs/features/payment-followup.md`.

## Goal and scope
- Part-paid New Sale → required follow-up date → task(s) for the bill creator (+ master), closing themselves when the bill is paid.
- Out of scope: on-site visit (no part-payment exists there), customer reminders/WhatsApp, changing the daily outstanding task beyond the skip rule.

## Memory respected
- Check-before-build: reuses tasks + the existing outstanding sync rules (master fallback); doesn't duplicate the daily task.
- No DB write until "go apply"; md5-pin create_sale (126851e2…) and _sync_outstanding_tasks_for_org (3c5698c0…); rehearsal ends in RAISE; worktree only.

## Build order
1. P1 DB: migration + rollback + rolled-back test. → owner "go apply".
2. P2 App: payment-step date field + payload; Tasks label/link; tests.
Commit each; main only on owner's word.
