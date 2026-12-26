# Quote builder editor (feature 3 of quotation-builder)
Status: BUILT 2026-12-26. See quotation-builder-mockup.html.

## Purpose
One screen to build or edit a quote. The Edit popup is replaced by the same page (`/admin/quotations/:id/edit`): the content no longer fits a popup.

## Layout
Desktop: editor left, live print preview right. Phone: Edit / Preview switch.
1. Customer, valid until (as today).
2. Items: one card per product.
   - Name, qty, **price (editable)**; under it "Catalogue ₹48,000 · ₹2,000 lower on this quote", Reset, Save to catalogue (master).
   - Description [switch], Specifications [switch]: rows of text + optional qty, no price.
   - Additional items: text + qty only, marked "included in the product price".
   - Add: product picker, spare picker, **Quick Add**.
3. Inclusions [switch], Exclusions [switch].
4. Discount, GST choice (as today), limit meter.
5. Advance [switch; stored in `content.advance`]: % or ₹, shows advance and balance.
6. Terms & conditions [switch]: clauses, add from saved clauses, add new, edit, remove.
7. Reason for change (Edit only, as today).

**Quick Add**: choose Product, Specification, Additional item, Inclusion, Exclusion or Clause. Product asks price and "This quote only" (default) / "Also save to catalogue" (reuses the existing quick-add form).

Switch off = hidden on the print, text kept, comes back when switched on. Bin = removed.

## Code
- Split: `QuotationFormPage` (page, New + Edit), `QuoteLineCard`, `QuoteQuickAdd`, `QuoteRowsEditor` (specs, extras, inclusions, exclusions), `QuoteClausesEditor` (also in Masters), `QuoteAdvanceField`. Pure maths in `lib/quoteBuilder.ts`. `QuotationEditDialog` and `QuotationLinesEditor` are deleted.
- Reuse: `ItemPicker`, `QuotationDiscountField`, `GstModeToggle`, `useLocalDraft` (New only), `MinNumberInput` for quantities.
- Lists reorder with up/down buttons, as in the features panel (keyboard friendly, no new library).
- Convert button: stays disabled while a quote-only item exists; a "Match items" link opens the editor, where the line is matched to a product (products only, not spares).
- A product's own inclusions/exclusions are merged into the quote-level lists. Clauses of kind "other" are always added, never replaced.
- New Sale from a quote shows "Advance agreed ₹X" with a tap to fill the collected amount. Not filled automatically, so money not received is never recorded.

## Impact map
- `QuotationDetailPage` (Edit button, Convert), `NewSalePage` (advance hint), `LeadDetailPanel` (prefilled items still arrive the same way), router, en/ta texts.

## Edge cases
- Changing the quantity does not multiply spec or additional quantities; they are per quote line as typed.
- Picking a product already on the quote raises its quantity (as today) and leaves edited specs alone.
- Fixed ₹ advance above the payable after an edit → error at the field, save blocked.
- Empty rows are dropped on save; blocks with no rows never print a heading.
- Customer changed: content stays.

## Acceptance criteria
1. Each block can be hidden and shown again without losing text.
2. All six Quick Add kinds work and none changes the catalogue unless chosen.
3. Additional items have no price anywhere.
4. Advance 40% of ₹46,000 shows ₹18,400 and balance ₹27,600.
5. Edit opens with exactly what was saved; saving needs a reason and adds a history row.
6. Works by keyboard, at 360 px width, in English and Tamil.
