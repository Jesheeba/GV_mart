# Sale Google review → which family member

Status: built 2026-12-04 on feat/sale-review-member; migration APPLIED LIVE 2026-12-04 (rehearsal 11/11, leak check clean, embeds 200); merged to main; Review step browser-checked 2026-12-04 (see TESTING.md).

## Purpose
- New Sale Review step asks "Did the customer give a Google review?" Yes/No. "Yes" is screen-only today: not saved, no family member named. Owner (2026-12-04): must record **who** in the family gave it.
- Owner choices: member + stars only (no screenshot); also save **which staff** logged it and **which sale**.

## Architecture
- **DB** (`20270205100000_member_google_review_attribution.sql`):
  - `customer_members.google_review_logged_by uuid → profiles(id) on delete set null`
  - `customer_members.google_review_invoice_id uuid → invoices(id) on delete set null` (no sales table; a sale = up to 3 invoices → store the primary one: product ?? spare ?? AMC, same rule as the post-sale redirect)
  - BEFORE UPDATE trigger on `customer_members`, fires only when stars or invoice link change:
    - sets `logged_by = auth.uid()`, `logged_at = now()` (server-truth, client can't fake)
    - stars changed but invoice not supplied → invoice link cleared (re-log from Customer Detail isn't tied to an old sale)
    - invoice supplied → must be same org + same customer as the member, else raise
  - No new RPC: existing RLS (`customer_members_write_sales`) already gates who can write; the trigger covers every write path (Customer Detail, sale step 1, technician RPC).
- **App**:
  - `SaleDiscussion` gains `reviewMemberId`, `reviewStars`. "Yes" is complete only with a member + 1–5 stars.
  - Review-step card: on "Yes", show a member dropdown (active members only) + 5 stars.
  - After `create_sale` succeeds: `logMemberGoogleReview(memberId, stars, primaryInvoiceId)`. If that fails, the sale stands; a warning tells staff to log it from Customer Detail.
  - "Already given" message names the member: "Already given by {name} ({stars}★)".
  - Customer Detail family card: under the stars, "Logged by {staff} · {date}" and the invoice link when present.

## Impact map
- `customer_members`: 2 columns + trigger. Risk: trigger blocks a legit write → only raises on cross-customer invoice.
- Embeds: first FKs between `customer_members`↔`profiles` and `customer_members`↔`invoices` → no PGRST201 ambiguity (checked: none exist today).
- `log_technician_google_review` RPC: also updates stars → trigger sets logged_by to the technician; invoice cleared. Correct.
- `services/customers.ts` `logMemberGoogleReview` + `getCustomer` select; `hooks/useCustomers.ts`.
- `sales/types.ts`, `SaleDiscussionCard.tsx`, `NewSalePage.tsx`; drafts in localStorage (old drafts lack new fields → read as unanswered).
- `FamilyMembersPanel.tsx`, `SaleFamilyReviewSection.tsx` (unchanged behaviour, now attributed).
- `types/database.ts` hand-patch; `i18n/en.json` + `ta.json` (keysComplete guard).
- Review counters/incentives read `google_review_stars` only → unaffected.

## Edge cases
- No active family members → can't pick; card shows "Add the family member on the Customer step first" and blocks Generate (primary-member backfill means this should be rare).
- Member moved out → not in dropdown.
- Restored draft with a member since deleted/moved out → selection cleared, must re-pick.
- Sale fails → nothing logged. Review save fails after sale → sale kept, warning shown.
- Customer switched mid-sale → member selection cleared.
- Double-click Generate → existing isPending guard.

## Acceptance criteria
1. "Yes" without member or stars keeps Generate disabled.
2. After Generate, chosen member has stars, `logged_by` = current staff, `invoice_id` = primary invoice.
3. Logging from Customer Detail sets `logged_by`, clears `invoice_id`.
4. Invoice from another customer/org is rejected by the DB.
5. "Already given" names the member.
6. Customer Detail shows who logged it.
7. "No" + reason flow unchanged.
