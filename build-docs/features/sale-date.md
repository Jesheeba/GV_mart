# Sale date on New Sale (2026-12-26)

Status: BUILT on feat/sale-date, tested on a local database. Migration 20270318100000 NOT applied live, screens NOT merged. Order: database first, then screens (an old database ignores the date and bills today).

## Purpose
- A sale made yesterday (or up to a few weeks ago) but not billed yet must be entered with its real date, so warranty, AMC visits and service reminders run from that date.
- Today every sale is dated the moment it is saved. Only "Sell AMC" has a start date.

## Owner decisions (2026-12-26)
- D1: sales staff up to 30 days back; master any date in the current financial year (from 1 April).
- D2: the bill carries the chosen date; the real entry time is saved too.
- D3 OPEN: old sales 2020 onwards by Excel import (see below), not New Sale. Waiting for a sample file.

## Architecture
- New Sale: "Sale date" field, default today, no future dates. Shown again on Review when it is not today.
- `create_sale` reads `p_cart.sale_date` (IST date; absent = today, so older app builds keep working) and re-checks the limit on the server.
- `_sale_create_line_invoice` gets `p_created_at timestamptz default now()`. The date must be set on insert: the invoice number trigger and the customer's product unit both read it then.
- `invoice_items.created_at` gets the same date: several reports count by the line's date.
- New `invoices.entered_at timestamptz default now()`: when it was really typed in; null on older bills. The bill page shows "Entered on" when it differs (not printed).
- All bills of one sale share one exact time, because sale cancellation groups them by it.
- Limits live in `src/lib/saleDate.ts` (screen) and `create_sale` (server).
- Sale date replaces today in: the three bills, warranty start/expiry/visits, AMC start/expiry/visits.
- Still from today: delivery date, installation assignment, payment follow-up date, cheque follow-up.

## Impact map
- Bill number: next number of the year of the chosen date. A back-dated bill gets a higher number than bills dated after it.
- Warranty visits: the loop makes a ticket for every visit and auto-assigns it. Visits already past must be skipped, as AMC does.
- AMC: `_schedule_amc_visits` puts visit 1 on the start date and skips past dates. A sale dated yesterday therefore skips visit 1 (recorded in `visits_skipped`).
- Reports, sales targets: the sale counts on the chosen date, so an earlier day or month can change after it was read.
- Technician incentives count bills the technician sold himself; New Sale is used by master / sales admin only, so posted salaries are not affected by those. Referral bonuses go by a qualifying date read from bills, so a referred customer's back-dated bill can fall in an earlier month.
- WhatsApp: purchase and AMC messages are still queued on save.
- Stock: goes down on save, as now.
- Paid service schedule, customer units: purchase date follows the bill date, no change needed.

## Edge cases
- Future date, date beyond the limit, previous financial year: refused by the server with a clear message. In April this means a March sale cannot be entered, not even by the master.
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
