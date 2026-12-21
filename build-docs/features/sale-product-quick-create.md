# New Sale — quick-create product and spare (2026-12-21)

## Purpose
- A product not yet in Masters could not be sold without leaving New Sale, adding it in Masters → Products, then adding stock in Inventory.

## Owner decisions (2026-12-21)
- Opening stock is asked in the same form (new products start at 0 stock, and New Sale + create_sale block 0-stock items).
- Master only, so no DB change (products and inventory are master/ops writes under RLS).

## Architecture
- Items step → Product picker: when the typed text matches no active product, a last option "+ Create product "<text>"" opens `QuickCreateProductDialog`.
- Dialog fields: Name (prefilled), Brand and Model (pick or create, reusing `CreatableSelectField` from EntityCrudTable), Product line, Category (pick only), Price (≥ ₹1), HSN, Warranty months (blank = 12), Opening stock (whole number ≥ 1, prefilled from the qty box).
- Save: `products` insert → `addOpeningStock` (warehouse `inventory` row + `inventory_movements` reason `manual_adjustment`) → add a cart line with qty = min(qty box, opening stock).
- Pure rules in `src/app/admin/sales/quickCreateProduct.ts`.

## Impact map
- `ItemsStep.tsx`: add-line logic moved into `pushProductLine` (shared with the normal Add button).
- `EntityCrudTable.tsx`: `CreatableSelectField` exported, no behaviour change.
- `services/inventory.ts`: new `addOpeningStock`; existing functions unchanged.
- DB: none. New product's inventory row uses table defaults (min 10 / max 20), the same as a product's first purchase bill. When the sale brings stock under min, the existing auto-draft-PO trigger may draft a PO (same as every product).

## Edge cases
- Same name + brand + model already exists: blocked ("pick it from the list", or "switched off, switch it on in Masters").
- Stock step fails after the product saved: the dialog says so, Save is hidden (so the product can't be duplicated), and the user is pointed to Inventory. This is not atomic because no DB change was allowed.
- A non-master never sees the option. If RLS still refuses (42501), the dialog shows "Only the owner can create products."
- Price 0 is blocked (₹0 invoices were a past incident).

## Acceptance criteria
- AC1: master types an unknown name and sees "+ Create product"; an exact active name doesn't offer it; non-masters never see it.
- AC2: Save creates the product with the same field mapping as Masters → Products.
- AC3: it lands in the cart with qty ≤ opening stock; the stock shows in Inventory with a movement row.
- AC4: duplicates (active or switched off) are blocked.

## Spares (added 2026-12-21, same owner decisions)
- Spares tab picker (`SparePicker`, new optional `onCreate`/`createLabel`) offers "+ Create spare" when the typed text matches no active spare's exact name (`quickAddText`).
- `QuickCreateSpareDialog`: Name, Price (≥ ₹1), HSN, Opening stock. Same name (active or switched off) is blocked; spares have no brand/model.
- Shared flow moved into `QuickCreateItemDialog` (validate → duplicate check → create → opening stock → cart). The product dialog is now a wrapper; its behaviour is unchanged.
- Impact: SparePicker is also used by PO items and quotation lines. Those don't pass `onCreate`, so nothing changes there. Spare stock limits use table defaults (min 10 / max 20); set them in Masters → Spares if needed.
- S-AC1: master sees "+ Create spare" for an unknown name, others never do. S-AC2: insert maps like Masters → Spares. S-AC3: spare lands in the cart with qty ≤ opening stock. S-AC4: duplicates are blocked.
