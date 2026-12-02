# product-categories (2026-11-30) — Phase 1 LIVE (migration applied 2026-12-01); Phases 2-4 built + merged; Phase 4 DB change (20270115100100) APPLIED 2026-12-01 — all LIVE

**Purpose:** let each business group products as Domestic RO, Commercial RO, Softener, etc. Ship 7 defaults and let the master add more ("+ Add New Category").

**Owner decisions (2026-11-30)**
- Keep both: the existing `products.category` enum (RO / AC / Inverter / Battery) stays. It drives technician skill match, installation incentives, complaint types, ticket/report filters, WA bot and segments. Its label becomes **"Product line"**. The new list is **"Category"**.
- Scope (owner, "in all"): Masters, every product picker, Inventory, Reports. Built in 4 phases, each its own commit + review stop.

**Architecture**
- Table `product_categories` (id, org_id → organizations cascade, name, is_default, is_active, created_at, updated_at; unique (org_id, lower(name))). Mirrors `lead_sources` (20261005130000).
- RLS: select = `org_id = current_org_id()`; write = same + `is_master()` (matches `products_write_master`). Audit trigger `audit_master_change`. anon gets nothing (revoke; see default-privileges leak memo).
- Seed function `seed_product_categories(org)` (security definer, EXECUTE revoked from public/anon/authenticated) inserts the 7 defaults with `on conflict do nothing`; run for every existing org; trigger on `organizations` insert for new orgs.
- Defaults: Domestic RO, Commercial RO, Softener, Multi Grade Filter, Scale Remover, Water Conditioner, Water Ionizer.
- `products.product_category_id uuid null references product_categories(id) on delete restrict`. Nullable: existing 34 products start as "Not set". Trigger/check that the category's org = the product's org.
- App: `services/masters.ts` list/create; `useMasters` hooks; ProductsTab Category field = `creatable` (same as Brand) → typing a new name shows "+ Add New Category"; list column + filter. i18n en/ta. Old field label → "Product line".
- Default rows: renamable/deactivatable, not deletable (`is_default`). Any category in use by a product can't be deleted (FK restrict) → deactivate instead.

**Phases**
1. **DB + Masters:** table, seed, `products.product_category_id`; ProductsTab field (+ Add New Category), list column + filter. Manage categories (rename / switch off) inside the existing "Manage brands & models" panel.
2. **Product pickers:** label shows category, search matches category (`productSearch.ts`: `productSearchLabel`, `productMatchesQuery`). Screens: New Complaint, New Sale (ItemsStep), Quotation (QuotationLinesEditor), Purchase (PoItemRows), Rentals (RentOutPanel), Lead items (LeadItemsPicker), Ticket detail. Masters sub-pickers (gift exclusions, installation rates, SOP, water quality, features/related) get the label for free via the shared helper where they use it.
3. **Inventory:** category shown under Brand (second line, not a new grid column), search matches it, Category filter next to search on the Products tab.
4. **Reports:** Sales insights gets a separate Category column (Type keeps the Product line), a Category filter (products only) and the CSV field. Needs the insights SQL function re-issued (md5-pinned from live, rehearsed, applied only when named).

**Impact map**
- DB: new table, new column on `products`, new trigger on `organizations`. No existing function changed. `products` `select *` callers get one extra column — harmless.
- `types/database.ts`: hand-patched (gen types needs Docker).
- Phase 1: ProductsTab, ManageBrandsModelsPanel, CrudForm `creatable` (reused, unchanged), masters service/hooks, i18n.
- Phase 2: `productSearch.ts` is shared by all pickers → one change, every picker; risk: label length on narrow screens; `listProducts` must embed `product_categories(name)`.
- Phase 3: InventoryTable product join.
- Phase 4: insights report SQL function (+ its test-customer exclusion guard `testCustomerGuard.test.ts`), SalesInsightsReportTab, reports parity test.
- Not touched: products.category enum and everything using it.

**Edge cases**
- Duplicate name in any case ("softener" vs "Softener") → blocked by unique index; UI shows the existing one instead.
- Empty / whitespace name → rejected (check constraint + form validation). Max 60 chars.
- Non-master: sees categories, can't add (RLS); "+ Add" hidden.
- Deactivated category: hidden from the picker, still shown on products already using it.
- Cross-org id on a product → rejected by trigger.
- Network failure on inline add → error shown, product form keeps its values.

**Acceptance**
- AC1 Every org has the 7 defaults after the migration; a newly created org gets them too.
- AC2 Product form shows Category with the defaults; typing a new name offers "+ Add New Category" and saves it.
- AC3 Products list shows a Category column and can filter by it.
- AC4 Duplicate (case-insensitive) and blank names are rejected.
- AC5 Non-master cannot insert/update/delete categories; anon cannot read them.
- AC6 A category used by a product cannot be deleted; a default cannot be deleted.
- AC7 Product line (RO/AC/…) and technician assignment behave exactly as before.
- AC8 Every product picker shows the category and finds products by typing it (e.g. "softener").
- AC9 Inventory can filter by category.
- AC10 Sales insights shows/filters by category; totals unchanged vs before (parity).

**Tests**
- SQL test (own transaction, ends in RAISE, rolled back): AC1, AC4, AC5, AC6, cross-org trigger.
- Vitest: name validation (AC4); i18n key/parity guards.
- Browser: AC2, AC3 by hand.

**Rollout:** migration rehearsed (rolled back), applied live only when the owner names it.
- Migration `20270115100000_product_categories.sql` (+ `.rollback.sql`). 20270111100000 was taken live by rework_integrity_guards → renumbered.
- Defaults are protected by RLS (delete policy `not is_default`) + column grants (clients can't write `is_default`), not a trigger — a trigger would also block org cleanup.
- FK is NO ACTION, not RESTRICT: RESTRICT fires even when the org cascade deletes the products in the same statement.
- **Order matters:** `listProducts` now embeds `product_categories(name)` and feeds every product picker. Apply the migration BEFORE merging, or every product list fails.
- Inline add label: optional `createOptionLabel` on the shared creatable field ("+ Add New Category: …"); other creatable fields unchanged.

**Follow-up (2026-12-02, owner): Category filter on New Complaint → Product step ("New" mode)**
- Owner chose "Category filter first" over a read-only box next to Brand/Model.
- Dropdown above the Product search: All categories (default) / Not set / each active category. Narrows the product suggestions via the shared `matchesCategoryFilter`.
- Switching to a category the already-picked product isn't in clears that product. Filter is screen-only (not saved in the draft, not sent with the ticket).
- Owned / Not-in-inventory modes unchanged (Owned list already shows the category name).
- Impact: `NewComplaintPage.tsx` only. No DB change. Reuses existing i18n keys (en + ta).
- Note: all 34 live products are "Not set" today, so picking a named category shows nothing until products are categorised in Masters → Products.
