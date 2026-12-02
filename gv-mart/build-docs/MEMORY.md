
## Sale cancellation (2026-12-02, owner)
- Existing Returns page (ADM-37) only logs a status; nothing reverses. New feature builds on it (doc: features/sale-cancellation.md).
- Accounting: refund month (credit note). Original bill stays in its month; "Sales returns"/"Refunds" deducted in the cancellation month. Reason: closed months, filed GST, paid salaries never change.
- Flow: sales admin requests, master approves + records refund. Full refund = amount paid; unpaid balance written off.
- Incentives reversed (sales attributed / referral bonus); technician work already done stays paid.
- Pick-up: tick per cancel → pickup ticket (new ticket_type `pickup`).
- Sale key = (customer_id, created_at) of create_sale's bills (same transaction → same now()). No link column added.
- Phase 2 (not now): partial return, replacement/exchange, service/rent bill cancel.
