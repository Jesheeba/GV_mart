# Split "AMC & Warranty" into two sidebar pages

- **Purpose:** warranty was hidden behind a switch on the AMC page; the owner wants it as its own item.
- **Architecture:** `AmcListPage` (plans, Sell AMC, contracts) at `/admin/amc`; `WarrantyListPage` (list, serial dialog) at `/admin/warranty`; shared `ListToolbar`. Same hooks and tables as before; no database change.
- **Impact map:** `nav.ts` (nav.test.ts role snapshot), `router.tsx`, i18n en/ta. Customer page "Sell AMC", dashboard "AMC due" and contract "back" still use `/admin/amc`. Technician and customer apps untouched.
- **Edge cases:** loading, error + retry and empty list on each page; long lists load in pages (`fetchAllPages`); search is separate per page; non-master URLs are blocked by the same route guard.

## Acceptance criteria
- AC1: sidebar shows AMC then Warranty in Sales Pipeline; the combined item is gone.
- AC2: only master sees or opens either page.
- AC3: AMC page has plans, Sell AMC and contracts, and no Warranty switch.
- AC4: Warranty page lists warranties, searches by customer, mobile, product and serial, and opens the serial dialog.
- AC5: existing `/admin/amc` links and contract pages still work.
