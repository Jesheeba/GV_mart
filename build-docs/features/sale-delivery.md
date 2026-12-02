# Sale delivery + customer GSTIN (2026-12-01, owner)

## Purpose
- A sold product can be **delivered** by a technician: picked up at the office, taken to the customer's address on a chosen date/time.
- Delivery charge (default ₹0) is billed on the invoice.
- Installation of a delivered product happens on the same trip, as one task.
- The customer's GST number (optional) prints on the invoice (B2B bills).

## Owner decisions (2026-12-01)
- Delivery is a tick **per product** (next to Warranty, Installation); one **Delivery details** box per sale: date, address, charge, description.
- **2026-12-02 owner: no delivery time on the form.** The screen sends 09:00 IST to `create_sale` (same default as date-only AMC visits; no DB change). For a delivery today, `create_sale` moves a past time up to "now".
- Delivery + Installation on a product → **one combined task** ("Delivery + Installation"). Delivery only → a "Delivery" task. Installation only → unchanged (today's behaviour).
- Assignment: delivery **today** → auto-assigned at sale (same engine as installation). **Future** date → stays unassigned; a daily morning job assigns it on the delivery day (attendance/leave respected), like AMC visits.
- Delivery charge: **GST and discount apply**, same as the products.

## Architecture
### DB (one migration pair, `ALTER TYPE` in its own file first)
- `ticket_type` enum: add `delivery`.
- `service_tickets`: `includes_delivery boolean not null default false`, `delivery_description text`, `delivery_picked_up_at timestamptz`, `delivery_picked_up_by uuid`.
- `invoices`: `delivery_charge numeric(12,2) not null default 0`, `customer_gst_no text`.
- `customers`: `gst_no text` (optional; format-checked when set).
- `create_sale` (md5-pinned before apply): reads `p_cart.delivery = {date, time, address_id, charge, description}` and per line `delivery boolean`.
  - Validation: delivery lines need a delivery block; date not before today; address belongs to the customer; charge ≥ 0.
  - Product invoice: charge added to subtotal before discount + GST (owner: both apply). Stored also in `invoices.delivery_charge` so the bill shows it as its own line.
  - One ticket per sale for the delivered products: type `installation` + `includes_delivery` if any delivered line also has installation, else type `delivery`. `address_id` = chosen address. Appointment `mode datetime`, `scheduled_at` = date + time.
  - Installation-only lines: unchanged, except `address_id` now set to the customer's primary address (today it is null).
  - Today's delivery → `_auto_assign_ticket_internal`; future → unassigned.
  - `customer_gst_no` snapshot onto every invoice of the sale (the bill never changes if the customer record changes later); also saved to `customers.gst_no`.
- Daily job: `assign_due_deliveries()` via pg_cron, morning IST, assigns open unassigned delivery tickets dated today (isolated per ticket, heartbeat row), same pattern as `assign_due_amc_visits`.
- RPC `tech_mark_delivery_picked_up(ticket_id)`: assigned technician only; sets picked-up time once.

### App
- New Sale Items step: Delivery tick per product; **Delivery details** card when any line is ticked: date, time, address picker (customer's saved addresses, primary preselected, + "Add address"), charge (₹0 default), description.
- Summary panel + Review: delivery charge line; Review step **Customer GST number (optional)**, prefilled from the customer.
- Invoice page/print: "Delivery charges" line; "Customer GSTIN" under the customer when set.
- Customer form/detail: GST number field.
- Technician app job: for delivery tickets, a **"Picked up from office"** button must be pressed before Start/Navigate; shows delivery description + address.
- Admin ticket detail / task lists: "Delivery" / "Delivery + Installation" label, scheduled date-time, picked-up time.

## Impact map
- `create_sale` + `create_sale_with_referrer` (wrapper calls it; signature unchanged — cart is jsonb). Quotation → sale path passes the same cart.
- Invoices: totals now include delivery; revenue/GST reports read `invoices.total/gst` — correct automatically. Invoice print template.
- Tickets: new enum value → every `ticket_type` label map / filter (`ticketFilters.ts`, i18n, technician History, customer Bookings) needs `delivery`.
- Incentives: combined task stays type `installation` → installation rates/bonus unchanged. Delivery-only tickets earn no incentive (no rule exists) — follow-up if wanted.
- WhatsApp automation `ticket.created` emit: delivery tickets fire it like any ticket; template per type not added.
- Assignment engine `_auto_assign_ticket_internal`: reused, not changed. Unassigned counts (`ticketFilters.ts`) should not flag future deliveries as overdue backlog.
- Customer app bookings list shows the new type.

## Edge cases / failure modes
- Delivery ticked but date/address missing → Next blocked (UI) and RPC refuses.
- Date in the past → refused. Time outside business hours → allowed, warned.
- Customer with no saved address → must add one in the picker.
- Product line removed → its tick goes; delivery card hides when no line is ticked.
- Charge negative / non-number → refused; blank = ₹0.
- GSTIN set but malformed (not 15-char GSTIN pattern) → inline error; blank allowed.
- No technician free today → existing "needs manual assignment" alert.
- Daily job failure on one ticket never stops the rest; heartbeat + dead-man alert.
- Technician presses Picked up twice / for someone else's ticket → no-op / refused.
- Old drafts without delivery fields → read as no delivery.

## Acceptance criteria
1. Product card shows Delivery tick; ticking shows Delivery details with charge ₹0 default.
2. Generate creates one Delivery (or Delivery + Installation) ticket with the chosen address and date-time; installation-only lines unchanged.
3. Invoice shows "Delivery charges" with discount + GST applied; total matches the summary.
4. Today's delivery assigned at sale; future one unassigned until the morning job on that day.
5. Technician must press "Picked up from office" before starting a delivery job; time shown to admin.
6. Customer GSTIN (optional) prints on the invoice and is saved on the customer.
7. Past date, foreign address, negative charge, malformed GSTIN → refused with a clear message.

## Status
- D1 APPLIED LIVE 2026-12-01 (owner "go apply"): enum file, then main file in one guarded DO block (create_sale md5 pinned 6df514a5…, existing invoices/tickets fingerprint unchanged, grants + cron checked), both versions registered. New create_sale md5 **126851e21ed526d58f2f5f9b934e16be** = baseline for the next re-issue. Post-apply test (rolled back) 31/31 incl. delivery-only ticket; leak check clean.
- Changed from plan: no separate dead-man alert for the daily job (heartbeat row only); the check-in backlog assignment already picks today's deliveries first, the 09:30 IST job is the safety net.
- Known limit: one delivery ticket per sale — two delivered products that both need installation count as one installation for incentives.
- D2 BUILT (New Sale): Delivery tick per product (note changes to "delivered and installed on the same trip"), `DeliveryDetailsCard` (date ≥ today, time, address = primary preselected / shared `AddressPickerModal` to pick or add, charge ₹0 default, description ≤500), summary shows "incl. delivery charge", ₹-typed discount converts over goods + charge, Next blocked until complete, Generate re-checks. Review step: optional Customer GST number prefilled from the customer, validated (same GSTIN pattern as the DB).
- D3 BUILT: invoice (print + screen) shows a "Delivery charges" line and "Customer GSTIN"; customer page has an editable GST number (`CustomerGstField`, master/sales only, same GSTIN rule via `lib/gstin.ts`, shared with New Sale).
- D4 BUILT: technician job detail — delivery card (description, "Picked up from office" button → `tech_mark_delivery_picked_up`), route/arrival button hidden until pick-up (`deliveryPickUpPending`); admin ticket detail shows pick-up time. UI gate only: the map screen opened directly from elsewhere isn't blocked.
