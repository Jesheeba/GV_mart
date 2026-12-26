# Sale date on New Sale (2026-12-26)

Status: PLAN, waiting for owner approval. Nothing built.

## Purpose
- A sale made yesterday (or up to a few weeks ago) but not billed yet must be entered with its real date, so warranty, AMC visits and service reminders run from that date.
- Today every sale is dated the moment it is saved. Only "Sell AMC" has a start date.

## Owner decisions needed
- D1 how far back sales staff may go. Recommended: 30 days; master any date in the current financial year.
- D2 bill date. Recommended: the bill carries the chosen date.
- D3 old sales 2020 onwards: separate Excel import (see below), not New Sale.

## Architecture (proposed)
- New Sale: "Sale date" field, default today, no future dates. Shown again on Review when it is not today.
- `create_sale` reads `p_cart.sale_date` (IST date; absent = today, so older app builds keep working) and re-checks the limit on the server.
- `_sale_create_line_invoice` gets `p_created_at timestamptz default now()`. The date must be set on insert: the invoice number trigger and the customer's product unit both read it then.
- New `invoices.entered_at timestamptz default now()`: when it was really typed in (audit).
- Sale date replaces today in: the three bills, warranty start/expiry/visits, AMC start/expiry/visits.
- Still from today: delivery date, installation assignment, payment follow-up date, cheque follow-up.

## Impact map
- Bill number: next number of the year of the chosen date. A back-dated bill gets a higher number than bills dated after it.
- Warranty visits: the loop makes a ticket for every visit and auto-assigns it. Visits already past must be skipped, as AMC does.
- AMC: `_schedule_amc_visits` puts visit 1 on the start date and skips past dates. A sale dated yesterday therefore skips visit 1 (recorded in `visits_skipped`).
- Reports, sales targets: the sale counts on the chosen date, so an earlier day or month can change after it was read.
- Staff incentives count bills by month of `created_at`. A sale dated into a month whose salary is already posted would not be paid; warn or refuse (settle during build).
- WhatsApp: purchase and AMC messages are still queued on save.
- Stock: goes down on save, as now.
- Paid service schedule, customer units: purchase date follows the bill date, no change needed.

## Edge cases
- Future date, date beyond the limit, previous financial year: refused by the server with a clear message.
- Quotation or lead newer than the sale date: allowed.
- Page left open over midnight: an untouched date means today at save time.

## Acceptance criteria
- AC1: no date chosen = same result as today.
- AC2: sale dated yesterday with a 4-year AMC: bill, warranty and AMC start yesterday; expiry is 4 years from yesterday; no past visit ticket.
- AC3: warranty visits earlier than today are not created; later ones keep their numbers.
- AC4: sales admin beyond the limit is refused, also when calling the server directly.
- AC5: customer's product shows the chosen purchase date.
- AC6: `entered_at` holds the real time.

## Old sales, 2020 onwards (separate feature)
- Not through New Sale: each entry would take today's stock down, make a new GST bill for a closed year, and queue a purchase message to the customer.
- Proposed: Excel import into `customer_installed_products` (it already has purchase date and "bought from GV Mart"). The paid service schedule reads the purchase date already.
- No 6-year RO replacement list was found in the code; it needs its own small feature on the same dates.
- Needs a sample of the owner's file before design.
