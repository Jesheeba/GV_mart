# A — Service → Sale conversion (2026-12-02)

## Purpose
One action ends a service job as "the customer is buying a new one" and hands it to sales already started — no prices, no estimates on site.

## Flow
1. **Technician, on the visit** (from arrival until the service bill exists): **"Customer wants a new product"** → reason (Repair too costly / Product too old / Customer's choice / Other), optional product of interest (catalogue search with price + stock), "Will hand over the old unit?" (Yes / No / Not sure) + optional photo, optional note. Ticked spares are dropped (never deducted). Works offline (queued like other visit actions).
2. **Office, on the ticket page**: the same **"Convert to sale"** (customer called back / technician forgot). Also allowed after a service bill exists — that bill stays.
3. **Result**: ticket status **Converted** (not Completed, not Cancelled); the open visit is closed with its real time (no penalty); a **Replacement lead** (source "field" like other technician leads, `source_ticket_id` marks it as a replacement; linked to ticket + visit + product) is assigned by the existing round robin; the finder is the converting technician.
4. **Sales**: the lead shows **"Start sale"** → New Sale prefilled (customer, product, ticket/lead link); on Generate the lead is Won and the ticket shows the sale. Delivery + installation as today.
5. **Customer doesn't buy**: lead marked Lost (existing reason) → ticket and lead show **"Reopen service"** → back to Open for a new visit.

## Architecture
- DB: `ticket_status` + `converted` (own migration file). `service_tickets`: converted_at, converted_by, conversion_reason, conversion_note, old_unit_handover (yes/no/unsure), old_unit_photo_path, replacement_lead_id.
- RPC `convert_ticket_to_sale(ticket, reason, product_id?, old_unit, note?, photo?)`: the assigned technician with an open visit and no service bill, OR sales/ops staff on any non-cancelled ticket; once per ticket; closes the open visit/appointment; creates the lead; AMC/warranty → master notification.
- RPC `reopen_converted_ticket(ticket)`: ops/sales; only when its lead is Lost and no sale exists; status → Open, ready for assignment.
- `create_sale`: `p_cart.lead_id` (an open lead of the same customer) → lead Won + finder credit, same as the quotation path (re-issue, md5-pinned).
- App: technician visit button + dialog; ticket page button, "Converted" badge, links; lead detail "Start sale" / "Reopen service"; New Sale `?leadId=` prefill + banner (incl. AMC/warranty warning).

## Impact map
- Every ticket-status label/filter (`TicketBadges`, `ticketFilters.ts`, technician lists, customer app bookings, reports counting open/completed): `converted` counts as closed, not completed.
- Assignment engine / check-in backlog: converted tickets are closed → never picked.
- WhatsApp "service completed" milestone: not sent for converted tickets.
- Rework: only from completed tickets → unaffected.
- Technician productivity: the converted visit keeps its actual minutes; finder credit via the existing lead path.
- create_sale re-issue (+ create_sale_with_referrer wrapper unchanged).

## Edge cases (tester view)
- Spares ticked before converting → discarded, no stock change. Service bill already made → technician button hidden; the office path keeps the bill.
- Double tap / two people → second conversion refused. Offline replay → idempotent.
- Customer changes mind → Reopen service; lead closed Lost.
- AMC/warranty → warning + master notified, never blocked.
- Product not in catalogue → product of interest blank; the note carries it.

## Acceptance criteria
1. Technician converts from the visit before the bill; ticket = Converted, visit closed, no stock moved, lead created + assigned.
2. Office converts from the ticket page, also after a service bill.
3. "Start sale" opens New Sale prefilled; Generate marks the lead Won with finder credit.
4. Lost lead → Reopen service → ticket Open again.
5. Second conversion refused; converted tickets never auto-assigned; no "completed" WhatsApp.

## Status
- A DB APPLIED LIVE 2026-12-02 (owner "go apply"): renumbered to `20270129100000_ticket_status_converted.sql` + `20270129100100_service_to_sale.sql` (20270128100000 was taken by another session's sale_cancellation). Enum applied → gate rehearsal caught a bug (notifications.role needs user_role cast) → fixed → gate 25/25 → main applied (4 md5 pins held, tickets/leads/invoices unchanged) → post-apply 25/25, leak clean. New md5: create_sale 3197127a70e4b65ebbdbc0c21c7d31a2, convert_ticket_to_sale 692dde53…, reopen_converted_ticket 4772d2e8….
- Found while building: refresh_operational_alerts, wa_identify_customer, delete_my_address treat "not completed/cancelled" as open → patched to include 'converted'. App: 8 such checks (TicketBadges/SlaCountdown/ticketFilters/ticketOverdue/technician isTicketClosed/…) → one shared helper in the app part.
- Changed from plan: no lead "priority" column exists; the Replacement badge comes from `source_ticket_id`. Repeat conversion returns the same lead (offline replay safe) instead of an error.
- INCIDENT + HOTFIX 2026-12-02: 20270129100100's three new FKs (replacement_invoice_id, replacement_lead_id, leads.source_ticket_id) made un-hinted PostgREST embeds between service_tickets and invoices ambiguous (PGRST201) — customer service history + customer-app booking detail failed for ~1 hour. `20270129100200_service_to_sale_drop_ambiguous_fks.sql` APPLIED (owner "go fix"): back to 1 FK each way; columns kept; phase A test re-run 25/25. Rule going forward: before adding a 2nd FK between two tables, grep the app for embeds between them.
- A SCREENS BUILT (see CHANGELOG). Changed from plan: the old-unit photo moved to phase B's delivery step (the unit is handed over there; avoids an offline image upload at diagnosis).
- `20270129100300_wa_identify_customer_org_guard.sql` APPLIED LIVE 2026-12-02 (owner "go apply"; md5 pin 741c2c2d… held; grants unchanged; post-apply: non-service caller refused, service_role ok). New md5 f56827ad231d70d21180528df83a98bc.
