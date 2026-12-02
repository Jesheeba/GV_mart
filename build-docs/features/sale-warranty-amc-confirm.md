# Sale: warranty / AMC discussed check (2026-12-01, owner)

> **2026-12-02 owner: the "Did you discuss the warranty?" question is removed.** Only the AMC question (RO sale, no plan added) and the Google review question remain.

## Purpose
Staff must confirm on New Sale that they discussed warranty and AMC with the customer. Yes → continue; No → reason required.

## Owner decisions
- Screen check only: nothing saved (owner chose this; the reason is lost after billing).
- Asked once per sale, not per product.
- AMC question skipped when an AMC plan is already added (counts as Yes).

## Architecture
- `sales/types.ts`: optional `cart.discussion` (old drafts/quotation carts = unanswered); `needsWarrantyQuestion` (any product), `needsAmcQuestion` (RO product, no plan), `discussionGaps`, `discussionComplete`.
- `SaleDiscussionCard.tsx` in ItemsStep, below the AMC add-on. Yes/No via `ChoiceSelect` ("Not set" default).
- NewSalePage: Next from Items disabled until complete; `handleGenerate` sends back to Items if a restored draft skipped it.

## Impact map
- New Sale only (Items step, Generate). No DB, RPC, invoice or technician-app change. Draft save/restore carries the answers inside `cart`.

## Edge cases
- Spares-only sale: no questions. Non-RO product: warranty only. Product removed: question disappears.
- Reason: trimmed, at least 3 characters, max 300.

## Acceptance criteria
- Product in cart → warranty question; RO without plan → AMC question; Next blocked until Yes, or No + reason.

## Google review check (2026-12-01, owner)
- Review step: `SaleDiscussionCard keys={["review"]}` — "Did the customer give a Google review?", every sale. Generate disabled until `reviewComplete(cart)`; `handleGenerate` re-checks.
- Same answer/reason rules; screen-only. Old drafts read via `readDiscussion` (missing = unanswered).
- Not linked to the per-member Google review stars on the Customer step (asked every sale regardless).
