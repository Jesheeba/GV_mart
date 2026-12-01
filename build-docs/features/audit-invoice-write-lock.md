# Audit item 7: direct invoice writes by sales staff (Medium)

## Purpose
`invoices_write_sales` / `invoice_items_write_sales` (FOR ALL) let sales staff (and master) PATCH totals, amount_paid, discount or delete invoices over REST, bypassing `create_sale`'s discount caps, GST rules and approvals.

## Architecture
- Migration `20270125140000`: drop both write policies; revoke INSERT/UPDATE/DELETE on both tables from authenticated/anon. SELECT policies unchanged.

## Impact map (verified 2026-12-01)
- Live: no invoker function or trigger writes these tables; every writer (create_sale, sell_amc_plan, renew_amc_plan, rework, rental billing …) is SECURITY DEFINER → unaffected.
- App: no `.insert/.update/.upsert/.delete` on invoices/invoice_items in src or edge functions (edge functions read with service role).

## Edge cases
- A future feature that edits invoices must add a definer RPC with its own checks (Constraint added to MEMORY).

## Acceptance criteria
- AC1 create_sale still works for sales staff. AC2 reads unchanged. AC3 direct insert/update/delete refused (sales and master), invoice unchanged. AC4 no write policy or grant remains.
