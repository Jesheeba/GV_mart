# Quote line pricing + data model (feature 1 of quotation-builder)
Status: BUILT 2026-12-26 on feat/quotation-builder. Migration `20270321100000_quote_line_pricing` APPLIED LIVE 2026-12-26 (renumbered from 20270318100000, which sale_date took).

## Purpose
Let staff change a price on one quote, add items that are not in the catalogue, and keep what was quoted fixed even if the catalogue changes later.

## Data model (one migration + rollback)
`quotation_items`
| Column | Type | Meaning |
|---|---|---|
| `name` | text | Snapshot of the printed name. Backfilled from the catalogue |
| `catalog_price` | numeric(12,2) null | Catalogue price when the line was added, stamped by the server. Null = quote-only item. Old lines are backfilled with their quoted price (it was the catalogue price that day) |
| `price` (exists) | numeric(12,2) | Price on this quote |
| `item_id` (exists) | uuid, **becomes nullable** | Null = quote-only item; check: `item_id is not null or name <> ''` |
| `sort_order` | integer | Print order (none is stored today) |
| `details` | jsonb `{}` | See below |

`details` = `{description, specs:[{text,qty?}], extras:[{text,qty}], inclusions:[text], exclusions:[text], clauses:[{kind,title,body}], show:{description,specs}}`
- `extras` = quantity-only lines. They have **no price field**; the server rejects any key other than `text` and `qty`, so a price can't creep in.

`quotations`: `+ content` jsonb `{}` = `{inclusions:[text], exclusions:[text], terms:[{kind,title,body}], advance:{type:percent|amount, value}, show:{inclusions,exclusions,terms,advance}}`. No `advance` = none. (Simpler than two advance columns: nothing queries it.)

`quotation_revisions`: `+ content_before`, `+ content_after` jsonb (content + advance). Line details go in the existing `items_before/after`.

Why jsonb: this is a frozen copy printed as a whole and never searched by row. Limits checked by the server: 40 rows per list, 300 characters per row, 2,000 per clause.

## Server rules
- `create_quotation` / `update_quotation`: line input gains `id`, `price`, `name`, `details`; new param `p_content` (default null). Print order = the order sent.
- **Missing key = keep / default.** No `price` → catalogue price (new line) or quoted price (existing line). No `details` or `p_content` → stored value stays.
- Price must be > 0 and not NaN. Fixed ₹ advance <= total incl. GST. `catalog_price` is never accepted from the browser.
- Limit (Q1): `sum(max(0, catalog_price - price) * qty) + discount <= discount_admin_max% of sum(coalesce(catalog_price, price) * qty)`. A raised line does not offset a lowered one. The discount left over always passes `create_sale`'s own limit.
- A catalogue item appears once per quote (as today: convert finds the quoted price by item). Quote-only items may repeat.
- `quotation_items` direct write policy is dropped; only the two functions write lines. `create_quotation` becomes SECURITY DEFINER with an `is_sales_staff()` + same-org check. Today a direct write skips the discount limit.
- Convert guard: `_trg_quotation_locked` refuses status `converted` while a line has `item_id` null. `create_sale` is not re-issued; its own status update hits the guard and the whole sale rolls back.

## Does anything change the catalogue?
| Action | Quote | Catalogue |
|---|---|---|
| Change price, specs, clause, inclusion on a quote | Saved on this quote | **Unchanged** |
| Quick Add "This quote only" | New line, no `item_id` | **Unchanged** |
| Quick Add "Also save to catalogue" | Line linked to the new item | New item (`quick_add_item`, exists) |
| "Save to catalogue" next to a changed price/spec list (master, asks to confirm) | Unchanged | Price or template updated; other quotes keep theirs |
| Catalogue price or name changed later | **Unchanged** | - |

## Impact map
- `create_sale`, `_sale_create_line_invoice`, `_quoted_price`: not edited; they read `quotation_items.price` by item, so an override is billed as is.
- `NewSalePage`: skips lines it can't find in the catalogue. A quote-only line would silently vanish from the bill, so Convert is blocked first (UI + trigger).
- `wa-event-context` (WhatsApp quotation message): reads `quotation_items.name`; redeploy the functions that bundle it after the migration.
- `_stamp_item_code`: null item gives a null code; no change.
- `product_has_references` / soft delete: compares `item_id`; null never matches.
- `itemNameLookup` in `services/quotations.ts`: replaced by `name`. Lead timeline, dashboards, KPI: use totals only.
- `quotations_milestone_notify`, `zz_automation_emit_quotation`: fire as today.
- `database.ts`: hand-patched types.

## Edge cases
- Two tabs editing: row lock stays; last save wins, both are in the history.
- Catalogue item switched off after quoting: line stays; can't be newly added.
- Linking a quote-only line keeps the quoted price, but the discount limit then applies against the catalogue price (else a cheap typed line would be a way round it). A name that already exists in the catalogue → offer to link it instead.
- Rollback refuses while quote-only lines exist.

## Acceptance criteria
1. Override ₹48,000 to ₹46,000: quote and converted bill use 46,000; `products.price` stays 48,000.
2. Price cut + discount over the limit is refused by the server, not only the screen.
3. A quote with a quote-only line can't convert; after linking it converts at the quoted price.
4. `extras` with a price key is refused.
5. An old-format request (no price/details) keeps stored prices and content.
6. Renaming a product leaves existing quotes unchanged.
7. A direct insert/update on `quotation_items` by sales staff is refused.
