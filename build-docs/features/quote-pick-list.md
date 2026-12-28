# Quote pick list
Status: BUILT 2026-12-28 (owner approved). Extends quote-builder-editor.

## Purpose
Staff retyped the same Included / Not included lines on every quotation.

## Architecture
- `lineSuggestions` (`lib/quoteBuilder.ts`) builds the list from active products' templates + `content` of the latest 300 quotations (`listRecentQuoteContents`). No table, no migration.
- `QuoteRowsEditor` gets `suggestions` and shows them with the shared `Autocomplete` (new: `ariaLabel`, `autoFocus`, `emptyMessage` optional).

## Impact map
- `Autocomplete` (16 files use it): unchanged when `emptyMessage` is given, which every other caller does.
- `QuoteRowsEditor` in Masters and for specs / additional items: no suggestions passed, unchanged.

## Edge cases
- Past quotations fail to load: only product lines are suggested; typing always works.
- A mistyped line that was saved is suggested until the quotation is edited or is no longer among the latest 300.

## Acceptance criteria
1. Own box first, then the other box marked as such, most used first, each line once.
2. A line already in either box is not offered.
3. Picking fills only the text; new text can be typed; keyboard and 360 px work.
