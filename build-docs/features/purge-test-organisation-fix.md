# purge-test-organisation-fix (2026-12-01) — built + rehearsed, NOT applied

## Purpose
`purge_test_organisation()` (the only way to remove a `__TEST_` org) failed on EVERY org: each new org is seeded with
system expense categories, and `_guard_expense_category_system_locked` refused the org cascade deleting them.
Found while building product categories (2026-11-30); test cleanup had no working route.

## Architecture
- Migration `20270121100000_purge_test_org_expense_guard.sql` re-issues the guard from the live body (md5-guarded
  `57457d51…`). One new branch on DELETE: let a system category go only when ALL hold:
  - `current_user = 'postgres'` (owner role — the purge is SECURITY DEFINER),
  - `app.audit_purge_ok = '1'` (set only inside `purge_test_organisation`, same gate audit_log uses since 20261011110000),
  - the organisation row is already gone (= the org cascade, not a direct delete).
- Rollback restores the old body verbatim (rehearsed: md5 matches).
- No app code change.

## Impact map
- `expense_categories` guard only. Renames / deactivation / direct deletes of system rows: unchanged.
- `purge_test_organisation`, audit_log append-only trigger: unchanged.
- Real orgs: unaffected (purge still refuses non-`__TEST_` names; anon/authenticated still have no EXECUTE).

## Edge cases
- Flag set by a caller while the org still exists → still refused (tested).
- Signed-in master with the flag set → refused (no DELETE grant + guard) (tested).
- Org with users, products, product categories, audit rows → fully purged (tested).

## Acceptance criteria
- AC1 a fresh `__TEST_` org purges completely, flag cleared afterwards.
- AC2 a used `__TEST_` org (master, brand/model/product with category, custom expense category, audit rows) purges completely.
- AC3 system-category lock unchanged outside the purge; non-system categories still deletable.
- AC4 purge still refuses non-`__TEST_` orgs and outside callers; real orgs' system categories untouched.
