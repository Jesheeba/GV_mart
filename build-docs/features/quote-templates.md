# Quote templates (feature 2 of quotation-builder)
Status: BUILT 2026-12-26. Migration 20270323100000 NOT applied live; the screens stay hidden until it is. Needs quote-line-pricing.

## Purpose
Picking a product fills its specs, inclusions, exclusions and terms, so staff don't retype them.

## Data model
- `products.quote_template` jsonb `{}`: `{specs:[{text,qty?}], inclusions, exclusions, clauses:[{kind,title,body}], advance:{type,value}}`. Description reuses `products.description`. `feature_bullets` is not reused: it is marketing text shown in the customer app.
- New `quote_clauses`: `id, org_id, kind (payment|delivery|warranty|other), title, body, is_default, is_active, sort_order`. RLS: staff read, master write. Seeded: Payment, Delivery, Warranty, all with `is_default` off, so no wording is used until the master checks it and switches it on.
- `settings.quote_advance_type`, `quote_advance_value`: default advance, empty = none.

## Which value wins
quote (typed) > product template > organisation default.
- A product clause replaces the default of the same kind for that product and prints as "Delivery (RO Water Softener 50 L)". The default still prints for the other products.
- One advance per quote. If two products ask for different advances, use the larger ₹ amount and show a note; staff can change it.
- `{advance}` and `{balance}` in a clause print the calculated ₹, so the text can't disagree with the advance. If a clause uses them and no advance is set, saving asks to fix it.

- "Other" clauses never replace each other (two can be about different things).
- Rules live in `src/lib/quoteTemplate.ts`; the server cleans templates with `_clean_quote_content` (trigger `products_clean_quote_template`).
- Nothing reads templates on a quote yet: quote-builder-editor calls `lineDetailsFromProduct`, `resolveAdvance`, `resolveTerms`.

## Screens
- Masters > Products: "Quotation details" panel beside Features (rows: add, edit, move, delete).
- Masters > Settings: "Quotation" section with clauses and default advance.

## Impact map
- `products`: one column; readable by customers like the rest of the row, so no internal notes in it. `ProductsTab`, `MasterCrud` form unchanged.
- `settings`: the save form must skip the new fields when the loaded row lacks them (same pattern as `technicians_own_stock_only`).

## Edge cases
- No template: product adds with name and price only.
- Template edited later: existing quotes keep their copy.
- Clause switched off: hidden from new quotes, stays on old ones.

## Acceptance criteria
1. Picking `RO Water Softener 50 L` fills its specs with no price on any spec row.
2. A product delivery clause overrides the default for that product only.
3. A template edit changes no existing quote.
4. Non-master can read but not change templates or clauses (server-checked).
