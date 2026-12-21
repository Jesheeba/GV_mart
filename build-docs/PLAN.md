# PLAN — Simple ticket numbers + GST invoice numbers (2026-12-19, approved by owner 2026-12-19)

Branch `feat/doc-numbering` (from origin/main 0319c5d), worktree `_local_only/worktrees/doc-numbering`. Previous plans are in git history.

## 1. Goal and scope
- Tickets show `#1, #2 …` (running number per business) instead of `#3f9a1c7e` (first 8 chars of the database id).
- Invoices get a GST-proper number: consecutive, no gaps, restarts every 1 April, shown `2026-27/1` (max 13 chars; GST limit 16).
- Every existing ticket and invoice is numbered in the order it was created. The old 8-char code still finds the record in search.
- **Out of scope:** quotations and purchase requests (keep their codes), e-invoicing/IRN, credit-note numbering, changing WhatsApp template wording.

## 2. Project memory respected
- No DB write until the owner names it; tests run in a transaction I open and roll back.
- Numbers are given by a database trigger at insert, so the ~15 functions that create tickets/invoices (`create_sale`, AMC, rental, rework …) are **not** re-issued. This avoids the "same RPC redefined twice" clash.
- New internal functions: EXECUTE revoked from `anon`/`authenticated` explicitly (default-privileges leak).
- Invoices stay write-locked for app users (audit item 7); only the trigger writes the number.
- Worktree only; push the branch; merge to main only on the owner's word.

## 3. Features (build order)
1. **[ticket-numbers](features/ticket-numbers.md)**: shared counter table + ticket number + all ticket screens + WhatsApp ticket ref.
2. **[invoice-numbers](features/invoice-numbers.md)**: financial-year invoice number + all bill screens + PDF + WhatsApp invoice no. Uses the counter from 1.
3. **Later, separate (needs approval):** task titles and alert texts written inside the database (`create_sale`, cancellation, payment follow-up …) still say the old code. Fixing them means re-issuing those big functions from their live bodies. Until then, old-style codes appear only in those texts.

## 4. Owner decisions (2026-12-19)
1. Tickets: plain `#1`.
2. Invoices: restart each April with the year, `2026-27/1`.
3. Existing invoices: number them all in date order; old code stays searchable.

## 5. Proposed (my call, owner can change)
- Bills for **test customers** (`customers.is_test`) use their own series `TEST/1 …`, so test bills never take or leave gaps in the real GST series.
- Real invoices are **never deleted** from now on, only cancelled (the cancelled bill keeps its number). A delete leaves a gap in the GST series.

---

# Customer Management upgrade (2026-12-21, owner spec, Section 0 approved with defaults)
- Goal: staff working cards, Customer Data form, suggestion engine → opportunities → Move to Lead, paid 3-month service schedule, management Customer Dashboard, approved reports (1, 2, 3C, 4A–D, 6B, 6D). Out of scope: Reports 3A/3B/5/6A/6C, new message sending, a rewards rules engine, branches.
- Phases (stop for review after each): 1 cards (`features/customer-cards.md`) → 2 data form → 3 suggestions/opportunities/lead → 4 paid service → 5 shared metrics + dashboard → 6 reports.
- Supersedes the 2026-12-09 customer-dashboard plan (worktree `customer-dashboard`, never built).
- Data reality: 15,706 of 15,850 customers are 16 Oct legacy imports with no history, so most metrics start near zero until data is captured or imported.
