# Serial numbers at sale + per-unit warranty (S1 DB, S2 New Sale) — 2026-12-07

**Status:** S1 DB built — `20270208100000_serial_numbers.sql` (+ rollback), rehearsal 32/32, **APPLIED LIVE 2026-12-08** (owner "go apply"; post-apply 32/32; create_sale md5 now bff0048665c80be69013b373de520e7d = baseline for the next re-issue). S2 New Sale screens built (branch only) — S1 being live, S2 may now go to main on the owner's word.

## Purpose
- Record which exact unit a customer bought, so warranty claims and visits are tied to a real serial.
- Fix the hidden gap: qty > 1 created only one warranty and one visit plan.

## Architecture
### DB (S1, one migration + rollback)
- `create_sale` re-issue (md5 pin: live 28a88aee7ec646f504d487ac2be83a2f). Change only the product-warranty loop:
  - `x(...)` record gains `serials jsonb` (array of text, optional).
  - Warranty line: loop `1..qty` and insert one warranty per unit. `serial_no` = trimmed `serials[i]`, blank becomes null. Each warranty gets its own 3-monthly visits (existing body, unchanged).
  - One notification per line: "N warranties registered from invoice X".
  - Validation (raise, whole sale refused): `serials` length ≤ qty; each serial 1–64 chars after trim with no control characters; `serials` given on a line without warranty → refused; duplicates inside the cart → refused, naming the serial; serial on an active warranty → refused, naming the serial.
- `create unique index warranties_org_serial_active_uidx on warranties (org_id, upper(serial_no)) where serial_no is not null and voided_at is null;` (DB-level guard for races).
- `set_warranty_serial(p_warranty_id uuid, p_serial text)` SECURITY DEFINER with org check:
  - Office: `is_sales_staff()` = active master or sales_admin (owner D5): set, change or clear. operation_admin is refused.
  - Assigned technician of an open delivery/installation ticket on the same invoice: set only when empty (S5).
  - Same validation as above. Writes `audit_log` (old → new). Refuses voided warranties.
  - EXECUTE revoked from public/anon (known default-privileges leak), granted to authenticated.

### App (S2)
- `services/sales.ts` `SaleItemInput.serials?: string[]` → sent as `product_items[].serials`.
- `ItemsStep`: when ≥1 product line has Warranty ticked, show the "Add serial numbers?" dropdown (Not set / Yes / No, not preselected; Not set blocks Next).
  - Yes → under each warranty line, `qty` inputs labelled "Unit 1 serial"… each with a scan button (S3).
  - Changing qty grows or shrinks the boxes (keeps the typed ones). Unticking warranty clears that line's serials.
- Handheld scanner: it types and presses Enter. Enter in a serial box moves focus to the next empty box and never submits or advances the step.
- Client-side duplicate check inside the cart (instant message). DB stays the authority.
- Review step: serials listed under each product, plus "2 of 3 serials entered" when some are blank.
- Draft restore keeps serials (they live on the cart line).

## Impact map
| Touches | Risk |
|---|---|
| `create_sale` (live, md5-pinned) | Re-issue must start from live def. Any other session's re-issue since 28a88aee → stop and rebase. |
| Warranty visit tickets | Qty N now makes N× tickets. Assignment engine load rises for multi-unit sales (intended, D1). |
| `sale_cancellation` (voids by invoice_id) | Works per unit, no change. Test it. |
| `register_product_via_qr` | Its own duplicate check ignores `voided_at` (pre-existing, stricter). New index may raise `unique_violation` on a race; message stays generic. Not changed. |
| `reportsInsights.ts`, warranty counts | Count units from now on. |
| `InvoicePage` | Already loads warranties; S4 shows serials. |
| Customer app product list / customer detail product card | Show N rows for N units. Correct, check the layout. |
| `NewSalePage` draft, `sale-calc`, `validation/sale.ts` | New optional field. Totals unaffected. |
| Quotation → sale prefill | Serials never come from a quotation. Answer starts Not set. |

## Edge cases
- Qty 0/negative: already refused by `create_sale`.
- Serial typed with spaces/lowercase → trimmed; duplicates compared case-insensitively, stored as typed.
- Same serial on a sale that was later cancelled (warranty voided) → can be sold again.
- Two counters sell the same serial at once → unique index makes the second sale fail entirely (no half sale, one transaction).
- Scanner sends trailing CR/LF or tab → trimmed.
- Warranty off for a line → no serial boxes. If staff tick warranty after typing Yes, boxes appear.
- AMC-only or spare-only cart → question hidden.

## Acceptance criteria
1. Qty 3 with warranty → 3 warranties, each with its own visits; 1 notification.
2. Serials ["A1","", "A3"] → warranties with A1, null, A3.
3. Duplicate in cart, or existing active serial (any case) → sale refused with the serial named; nothing written.
4. Voided-warranty serial → accepted.
5. Serials on a no-warranty line, more serials than qty, a 65-char serial or a control char → refused.
6. UI: question hidden without warranty lines; Not set blocks Next; Yes shows qty boxes; Enter moves to the next box and never advances the step; Review shows the count.
7. `set_warranty_serial`: office can set/change; other roles refused; voided refused; duplicate refused; audit row written.

## As built — S2 (2026-12-08)
- `types.ts`: `CartProductLine.serials`, `SaleCartState.serialsAnswer`; pure helpers `needsSerialQuestion`, `lineSerials`, `serialProblems`, `serialsComplete`, `serialsPayload`, `serialCount`, `cleanSerial` (same trim as `_normalize_serial`).
- `SerialNumbersCard.tsx` on the Items step (after AMC, before Delivery). Scan button is S3, not here.
- Next on Items and Generate both check `serialsComplete`. Blank boxes allowed; an answer of No ignores typed serials (kept in the draft in case it flips back).
- Unticking Warranty clears that line's serials. Shrinking qty hides extra boxes; only the first `qty` are sent.
- Review step lists serials per product + "N of M entered".
