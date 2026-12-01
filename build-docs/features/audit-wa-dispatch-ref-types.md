# Audit item 2: WhatsApp rows that were queued but never sent (High)

## Purpose
Lead created, quotation generated, AMC registered, payment received (triggers from 20261204220000), Segment Builder sends (`audience_segment_match`) and staff-queued supplier PO messages (`purchase_order`) were written to `whatsapp_outbox`, but no dispatcher scan selected their `ref_type`. Under v2 they also stayed `sent` (normaliser knew 4 types only), so v2 could never claim them.

## Architecture
- `_shared/wa-milestone-dispatch-core.ts`: `MILESTONE_REF_TYPES` += lead, quotation, amc_contract, payment, audience_segment_match, purchase_order. Both scans (v2 `listPending`, legacy loop) get `.gte("created_at", dispatchCutoffIso())`, `MAX_DISPATCH_AGE_HOURS = 24`.
- Migration `20270125110000`: `_trg_wa_outbox_pending_normalise` covers the same types. Body copied from the LIVE definition (20261016330000, per-number scope via `wa_dispatch_v2_applies`), not the older file.
- `waOutboxSentGuard.test.ts`: 20261204220000 added to the frozen baseline (already live; neutralised by the normaliser) + new test that the latest normaliser covers every baseline ref type.

## Impact map
- `wa-milestone-dispatch` (cron), `wa-dispatch-now`, `wa-otp-dispatch` (passes its own refTypes; 24 h cutoff is longer than OTP expiry), `wa-scheduled-tasks` failed-send retry pass (now also retries the new types' transient failures).
- Live state 2026-12-01 (read-only): v2 OFF for both orgs, real org in WA test mode. Backlog: 16 lifecycle rows `sent`/no body (legacy will mark them "no body", nothing sent), 2 segment rows from 18 Nov (> 24 h, never sent).
- Owner Q1 kept: v2 sends only event types with an active `whatsapp_event_templates` row; otherwise `skipped_no_template`.

## Edge cases
- Backlog burst when v2 is switched on: blocked by the 24 h cutoff.
- Legacy mode, lifecycle rows have no body: skipped and marked, nothing sent (they need v2 templates).
- Per-number v2 rollout: unlisted recipients stay on legacy (test AC6).
- Rows older than 24 h are left untouched (not marked), visible in the outbox for audit.

## Acceptance criteria
- AC1 dispatcher scans all six new types. AC2 v2: a fresh pending row of each is sent. AC3 a row older than 24 h is never sent (v2 and legacy). AC4 explicit refTypes override still scoped.
- AC5 v2 on: an optimistic `sent` row of every dispatcher type becomes `pending`. AC6 v2 off / unlisted number / non-dispatcher type: unchanged; normaliser not client-callable.

## Not in scope (owner step)
- The lifecycle and segment messages actually reach customers only after v2 is switched on (settings `wa_dispatch_v2_enabled`) with approved gvm_* templates mapped. That is a launch decision, not code.
- Edge functions must be redeployed for the dispatcher change.
