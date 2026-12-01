# Customer primary member (2026-12-01, owner)

## Purpose
Edit Customer → People couldn't edit name/mobile for most customers. The primary `customer_members` row IS the customer (20261216120000); the People step / Family panel only edit member rows, and 15,630 customers had none.

## Root cause
- 16 Oct spreadsheet import created customers without member rows.
- Three live DB paths still do: `move_lead_to_customer`, `_lead_apply_status` (lead Won), `customer_auto_onboard` (customer-app sign-up). Only `create_customer_with_details` adds members.
- Not a regression: edit mode has used member rows only since the first commit.

## Fix (migration 20270123100000)
- Rule: deferred constraint trigger `zz_ensure_primary_member` on customers INSERT → at commit, if the customer has no member row, add the primary from the customer's latest name/mobile/email(valid only)/profession. Covers every current and future creation path; skipped when the path added members itself.
- Backfill: same insert for every customer with no member row (15,630), one statement.
- Member→customer sync is AFTER UPDATE only, so inserts never rewrite customers (no updated_at churn, no needs-review alerts).
- Not touched: 72 customers with members but none marked primary — Family panel "make primary" fixes each.
- App-side fallback (owner picked "both") dropped: with the rule + backfill no customer can be member-less, so it would be dead code.

## Acceptance criteria
1. No customer without a member row; each backfilled primary mirrors its customer.
2. Customers rows and existing member rows unchanged.
3. A customer created by any path without members gets one primary at commit; create_customer_with_details gets no extra.

## Status
- APPLIED LIVE 2026-12-01 (owner "go apply"): guarded DO block — added 15,630 = customers that had none, 0 left, customers + existing member fingerprints unchanged, grants checked, version registered. Backfill created_at = 2026-12-01 12:50:28.682915+00 (rollback deletes by it).
