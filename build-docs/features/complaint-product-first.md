# complaint-product-first (2026-11-30)

**Purpose:** New Complaint → Product step → "New" tab made staff pick Brand → Model → Product. Every live product has exactly one brand + model (33/33 active, read 2026-11-30), so Brand/Model were redundant clicks with a chance to pick wrong. Also: "Referred by → Existing customer" silently hid the complaint's own customer, which looked like a broken search.

**Owner decision (2026-11-30):** product first (search), Brand/Model auto-filled read-only — chosen over a plain Product → Brand → Model reorder.

**Architecture**
- `NewComplaintPage.tsx` "New" tab: one `Autocomplete` over active products (`productMatchesQuery`, `productSearchLabel`, openOnFocus) — same pattern as `PoItemRows.tsx`. Brand/Model are read-only inputs showing `products.brands.name` / `models.name`.
- `newBrandId`/`newModelId` state removed; `resolvedBrandId/ModelId` derive from the picked product's `brand_id`/`model_id`. Ticket payload unchanged (productId, brandId, modelId).
- Draft: `newBrandId/newModelId` dropped from the draft shape; old drafts' extra keys are ignored, `newProductId` still restores.
- `referrer.ts` `isOwnCustomerHidden(results, excludeCustomerId)`; `ReferrerField` shows a status line + swaps the empty message when it's true. Applies to every screen using ReferrerField with `excludeCustomerId`.
- i18n: `service.newComplaint.productSearchPlaceholder`, `referrer.ownCustomerHidden` (en + ta).

**Impact map:** NewComplaintPage only for the picker (Owned / Not-in-inventory tabs untouched); complaint-type suggestions, ticket-type detection and rework check read `resolvedProductId` — unchanged. ReferrerField consumers: complaint, sale, AMC, customer form, leads. No DB / RPC / service change.

**Edge cases:** empty search → full list on focus; no match → "No data"; editing the text clears the picked product (Next disabled again); inactive products excluded; live data brand is the import placeholder "RO (spreadsheet import)" — shown as stored; referrer hint only when a search term is typed and the own customer was actually matched.

**Acceptance**
- AC1 Typing a product name, model name or real brand name lists matching active products.
- AC2 Picking a product fills Brand and Model (read-only); Next enables.
- AC3 Changing the search text clears the product, Brand and Model.
- AC4 The ticket saves the same product/brand/model ids as before.
- AC5 Referrer search matching the form's own customer shows "can't be their own referrer" instead of a bare empty list.
