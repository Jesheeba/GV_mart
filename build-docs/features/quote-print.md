# Quote print / PDF (feature 4 of quotation-builder)
Status: BUILT 2026-12-26, together with quote-builder-editor (the live preview is this sheet).

## Purpose
The customer's copy. Uses the browser's print / Save as PDF, as today.

## Order on the page
1. Letterhead, GSTIN, quotation no., date, valid until.
2. Customer (falls back to the lead's name and mobile; blank today).
3. Items: S.No, Description, Qty, Rate, Value. Under the product name: description, then specs. Additional items follow as rows with **only Qty filled**; Rate and Value show no figure.
4. Subtotal, discount, net amount, GST, amount in words.
5. Advance payable and balance.
6. Inclusions | Exclusions, side by side.
7. **Terms & Conditions: own section after the totals, before the signature.** Product-specific clauses name their product.
8. Signature lines.

## Rules
- One component, `QuotePrintSheet`, used for both the live preview and the print, so they can't differ.
- Never printed: catalogue price, "lower on this quote", discount limit, "quote only" labels.
- Typed text is rendered as plain text, never as HTML.
- A product block and a clause don't split across pages where they fit; the table header repeats.

## Impact map
- `QuotationDetailPage` print block moves into the component. Invoice print and PDF: untouched.

## Edge cases
- Old quotes (no content): same content as before in the new layout, plus signature lines. Long quotes flow to page 2. Tamil prints (browser fonts).

## Acceptance criteria
1. A hidden block prints neither text nor heading.
2. Additional rows show quantity and no money.
3. Totals equal the quote page and the converted bill.
4. A lead-only quote prints the lead's name and mobile.
5. Prints on A4 with nothing cut off, 1 and 2 pages.
