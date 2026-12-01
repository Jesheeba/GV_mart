# Audit item 12: small fixes (Low)

## Changes
- DB `20270125160000`: (1) `leads_insert_own_technician` also requires `org_id = current_org_id()` (a technician could insert a lead into another org). (2) Mojibake `â€”` in staff notifications / errors (create_sale ×3, _auto_assign_ticket_internal ×2): each function re-created from its OWN live definition with only those sequences replaced (no hand copy; grants kept).
- Edge: `_shared/bearer.ts` constant-time Bearer check used by wa-milestone-dispatch, technician-shift-reset, wa-otp-dispatch, wa-scheduled-tasks (was `!==`).
- Repo: 31 rollback/apply/dry-run/verify/review files moved out of `supabase/migrations` (rollbacks → `supabase/rollbacks`, the rest → `supabase/ops`); the CLI would have read them as migrations with duplicate versions. Guard test keeps the folder forward-only.
- Product pickers (product-categories AC8): technician install picker (label + category search), Sell AMC product select, owned-equipment lines on New Complaint / Ticket detail show the category.
- Sales insights: under a category filter Share % is of the filtered revenue (sums to 100); CSV Type/Category columns match the table (no raw "product", "Not set" instead of blank).
- Referrer: a saved GV staff referrer who was deactivated stays shown ("Former staff member" if no saved name) instead of "None".

## Impact map
- leads insert (technician app lead capture), create_sale + auto-assign notifications text, cron/OTP Edge Functions (redeploy), migration tooling (paths only), InstallationSelectStep, SellAmcPanel, NewComplaintPage, TicketDetailPage, SalesInsightsReportTab, ReferrerField.

## Acceptance criteria
- AC1 technician lead in own org ok; AC2 other org refused. AC3 no public function keeps `â€”`; create_sale/_auto_assign differ only by those characters; grants unchanged.
- AC4 bearer check accepts only the exact header. AC5 migrations folder forward-only, unique versions.
- AC6 typing a category in the install picker finds its products (active only). AC7 filtered Share % sums to 100.
