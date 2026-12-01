# PLAN — Batch 2026-12-01: Audit gap fixes

Branch `fix/audit-gaps-2026-12-01` (worktree `_local_only/worktrees/audit-main-2026-12-01`, base origin/main d64aa69). Source: full read-only audit of main, 2026-12-01 (memory `gv_mart_full_audit_main_2026_12_01`). Previous batch plan (task accountability) is in git history.

## 1. Goal and scope
- Close every gap the audit confirmed that can be fixed in code, ranked by risk. Each item = its own feature doc + commit.
- "100%" honestly means: every code-fixable gap closed + red tests green. Items that need the owner (keys, Google Cloud, payment-gateway merchant account, Meta approvals, business decisions) are listed in §6 with exact steps — they cannot be done from code.
- Out of scope: new features; rewriting old modules beyond the specific gap; removing Returns/Rentals/Automation Flows without an owner decision.

## 2. Project memory respected / changed
- DB writes only on the owner's exact words: every migration is tested in a rolled-back transaction ending in RAISE, applied only on "GO APPLY". Push/merge to main only on typed authorisation.
- Worktree-only git. `types/database.ts` hand-patched (no Docker).
- WhatsApp: each message type goes out only when its `whatsapp_event_templates` row is active (owner Q1) — the dispatcher fix keeps that switch.
- Task accountability "reassigner becomes accountable" (2026-11-30) — CHALLENGED, see decision D1.
- Supplier outbox pending-vs-sent precedent (vendor flow fixes) reused for the lifecycle triggers.

## 3. Items (build order = risk, then dependency)
| # | Item | Sev | Kind | Needs GO APPLY |
|---|---|---|---|---|
| 1 | segment-rpc-guard: `audience_segment_match_preview/_count/_field_values` require master + own org; new static guard test for every SECURITY DEFINER fn taking `p_org_id` | Critical | DB + test | yes |
| 2 | wa-dispatch-ref-types: add lead, quotation, amc_contract, payment, audience_segment_match, purchase_order to the dispatcher; 24 h freshness cutoff so the old backlog is never blasted; lifecycle triggers write pending/sent per v2 flag (fixes red guard test) | High | Edge + DB | yes + function deploy |
| 3 | wa-event-context: add missing `invoiceFirstItemName`; CI `deno check` on all edge functions so this class can't recur | High | Edge + CI | deploy |
| 4 | amc-renewal-payment: remove SIMULATED payment (per D2) | High | UI + DB | maybe |
| 5 | task-accountability gaps: D1 reassign rule; ops can verify when assigner inactive (UI); proof-required Complete in My Day opens detail; due date locked after completion; My Day cache invalidation | Medium | DB + UI | yes |
| 6 | maps-key split: `map-config` requires a signed-in user; `geocode` uses a separate server key (`GOOGLE_MAPS_SERVER_KEY`, falls back to old until set) | Med-High | Edge | deploy |
| 7 | invoice-write-lock: sales roles read-only on `invoices`/`invoice_items` (app never writes them directly — verified); writes only via RPCs. Check invoker RPCs first | Medium | DB | yes |
| 8 | attendance-integrity: trigger rejects future times / other-date times / deletes by technicians; offline times per D3 | Medium | DB | yes |
| 9 | row-cap: ~13 lists page through all rows (shared helper over `.range`); technician rating average moved to SQL | Medium | UI/services | maybe |
| 10 | ops hardening: security headers (CSP as Report-Only first), global mutation error toast, Android versionCode/allowBackup=false/fail release without keystore | Medium | config | no |
| 11 | dependency vulns: non-breaking upgrades (vite, react-router-dom, zod, shadcn) + full regression | Medium | deps | no |
| 12 | small fixes: product category in remaining pickers; Share % under category filter; deactivated referrer shows name; technician lead insert org check; constant-time cron secret compare; rollback/apply files moved out of `migrations/`; mojibake `â€”` in messages | Low | mixed | some |
| 13 | leftovers: commit Campaigns removal (owner already decided); merge login-activity branch; per D4 remove Returns/Rentals/Flows | — | UI | Campaigns drop: yes |

## 4. Per-item loop
Feature doc (`features/audit-<item>.md`: purpose, impact map, edge cases, AC) → implement (Ponytail) → tests mapped to AC → full vitest + tsc + build + SQL test → TESTING/CHANGELOG/MEMORY → commit `fix(<item>): …` → next. Push only on authorisation.

## 5. Decisions (owner, 2026-12-01) — see MEMORY.md "Audit gap fixes"
- D1 Assignee reassigning keeps the original assigner accountable; assigner/ops reassign = 2026-11-30 rule unchanged.
- D2 AMC renewal = request; staff collect payment through the normal payment flow. No gateway.
- D3 Offline check-in: device time accepted up to 12 h back; future/other-date rejected; technicians can't delete; flagged to master if > 10 min off server time.
- D4 Keep Returns, Rentals, Automation Flows (item 13 = Campaigns + login-activity only).

## 6. Owner-only steps (cannot be done from code)
- Rotate DB password, Supabase PAT, service_role key (end-of-work list).
- Google Cloud: create server key for geocode, restrict browser key to the app domains.
- Payment gateway merchant account (only if D2 = Razorpay).
- Android release keystore (`keystore.properties`).
- Error monitoring: create a Sentry project and give the DSN (code will be ready, off until DSN set).
- Typed GO APPLY per migration; authorisation to push/merge.
- OPEN_DECISIONS #1–6 (incentive rules) — business decisions.
