# Outstanding-sync guard + lead notification dash (2026-12-02, owner: "yes fix them")

## Problems (found 2026-12-01 while building payment-followup)
- Cron `sync-outstanding-tasks` (06:00 IST) failed 30 Nov, 1 Dec, 2 Dec; 0 customer-outstanding tasks ever. `_guard_customer_outstanding_task_ref` requires is_master(); the cron has no signed-in user.
- Lead "assigned to you" notification reads "Name (mobile) � auto-assigned" (U+FFFD in `_trg_lead_auto_assign_after`).
- Correction: create_sale does NOT contain "�" (my terminal mis-rendered "—"); the other session's 20270125160000 dash fix was correct.

## Fix (migration 20270126100000, + rollback)
- Guard applies to client sessions only (current_user authenticated/anon), like guard_task_transitions. Cron + master Refresh pass; a sales/ops user writing directly is still refused.
- Lead trigger fn re-created from its own live definition with U+FFFD → "—"; grants kept.

## Acceptance
1. Cron entry point runs with no user and opens the overdue customer's task (to the master).
2. Non-master direct insert refused; master direct insert allowed.
3. Lead fn: no U+FFFD, nothing else changed, grants kept.

## Status
- BUILT, rehearsal 8/8, rollback restores guard md5 4f9e06b7…, leak clean. NOT applied: the apply was blocked by Claude Code's permission check — waits for owner "go apply". Pins at apply: guard 4f9e06b7028f3e76b1becb97568448f7, lead fn 85f2e95d52a2b12f174c2c959b935cf1.
- After apply the next 06:00 IST run creates 1 task (1 customer qualifies today).
