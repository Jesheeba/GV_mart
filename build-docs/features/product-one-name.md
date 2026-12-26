# One product name + quick-add in every picker (2026-12-24) — APPROVED + built 2026-12-24, migration LIVE 2026-12-26

## Purpose
- Staff see and enter one full product name (product name + model + brand) instead of three fields.
- A missing product or spare can be added from any office picker without leaving the form.

## Architecture
**One name**
- `products.name` holds the full name. Forms (Masters → Products, quick-add) have one "Product name" box; the Brand and Model boxes are removed.
- `brand_id` / `model_id` stay in the DB (NOT NULL; read by tickets, reports, customer app, WhatsApp segments) and are filled by a DB trigger (`products_fill_brand_model`): brand = an existing brand whose name appears in the typed name, else the existing hidden placeholder brand; model = same text as the product name. Same shape as the imported products.
- `productSearchLabel` becomes "name model brand", with no dash and no repeated or placeholder parts; the category is dropped from the label but still searchable. All screens, including `sales.ts` / `quotations.ts` item names (which today do not hide the placeholder brand), use this one helper.
- Existing products: no rename needed. Checked live 2026-12-24: all 34 names already contain the model, and the brand is only the import placeholder.
- **DB first:** apply migration 20270304100000 before deploying this UI; the new forms send no brand/model. The old UI works with the migration, but an old-UI rename re-resolves the brand.

**Quick-add**
- One shared `ProductPicker` (search + "+ Add product" button always visible) and the existing `SparePicker` with the same button. Native product/spare `<select>`s move to these.
- New RPC `quick_add_item` (SECURITY DEFINER; active master / sales_admin / operation_admin; org from session; validates name, price, HSN; blocks duplicates; no anon). Product, brand and model save together or not at all. No RLS widening.
- Opening stock is asked only in New Sale and Rent out (both are blocked at 0 stock) and only for master, as decided 2026-12-21; in those two screens the add button is master only. Elsewhere the new item starts at 0 stock, so a purchase bill does not double count.

## Pickers in scope
| Screen | Product | Spare |
|---|---|---|
| New Sale | yes (exists for master; add visible button) | yes (same) |
| Quotation new + edit | yes | yes |
| Purchase order, Bill entry | yes | yes |
| Suppliers → linked items | yes | yes |
| New Complaint, Ticket → product editor | yes | – |
| Ticket → convert to sale (office) | yes | – |
| Sell AMC, Rent out | yes | – |
| Technician spare hand-over | – | yes |
| Masters: AMC plan spares, complaint-type spares, product spares, lifecycle spares | – | yes |
| Masters: SOP steps, installation rates, gift exclusions, water quality, related products | yes | – |

New Lead no longer has an item list (`LeadItemsPicker` is unused), so nothing to add there.

Out of scope: customer app (customers must not add to Masters) and technician screens (they already have a custom spare line). Both still get the one-name display.

## Impact map
- `lib/productSearch.ts`: every product label in the admin, technician and customer apps, plus sale and quotation item names.
- `QuickCreate*Dialog`, `quickCreate.ts`, `ItemsStep`, `NewSalePage`: the brand/model fields leave the form; the cart line keeps its shape.
- `TicketDetailPage`: Brand → Model → Product selects become one search. Ticket still saves brand_id/model_id from the product.
- Reports (Sales, Service) brand → model drill: groups by the auto-filled brand, so a product whose name has no known brand lands under the placeholder.
- Old invoices and quotations read the product name live, so reprints show the new name.
- `EntityCrudTable` select fields on Masters tabs need a search + add option.

## Edge cases
- Same name with different case or spacing, active or switched off → blocked with "pick it from the list" / "switch it on in Masters".
- Two brands match the name → the longest match wins.
- Price below ₹1 blocked (₹0 invoice incident). Offline or server error → message shown, typed text kept. Double click → disabled while saving.
- RO-only pickers (Sell AMC, water quality): the product line is fixed to RO.

## Acceptance criteria
- AC1: no form asks for Brand or Model; saving a product needs one name.
- AC2: every product picker shows the full name once, with no repeats and no "(spreadsheet import)".
- AC3: searching by any word of name, model or brand finds the product.
- AC4: every picker in the table shows "+ Add" as the last option of its list, always in view, also before typing (2026-12-26: the button under the box was hidden by the open list); the new item is selected right after saving and appears in Masters.
- AC5: the RPC refuses technicians, customers, anon, inactive staff and other orgs.
- AC6: outside New Sale and Rent out the new item has no stock; duplicates are never inserted.
- AC7: tickets, sales and quotations still save the same ids as before.

## Build order
1. One name: label helper, forms, ticket editor. 2. RPC + SQL tests (not applied). 3. Pickers: sales, quotation, purchase, lead. 4. Pickers: service, AMC, rental, technicians, Masters. 5. ~~Rename list~~ (not needed).
