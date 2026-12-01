# Audit item 4: AMC renewal without a fake payment (High)

## Purpose
The customer app renewed an AMC with a fake `SIMULATED-<time>` payment reference ("Pay ₹X" button, simulated-payment note) and stored it as `invoices.txn_id`. Owner decision D2: renewal is a request; staff collect the payment through the normal payment flow. No gateway.

## Architecture
- Migration `20270125120000`: `renew_amc_plan` from the LIVE body (= gst_everywhere). `p_payment_reference` DEFAULT NULL and ignored (old app builds still work); `txn_id` null; staff notification fixed (`â€”` mojibake) and says "payment to be collected by staff". Unchanged: unpaid invoice (amount_paid 0, status due), contract + visits created, outstanding flow picks up the due invoice.
- App: `AmcBookingPanel` no longer builds a reference; button "Confirm renewal"; note "No payment is taken in the app. Our team will contact you to collect ₹X (UPI or cash)". `RenewAmcInput.paymentReference` removed; `database.ts` arg optional. en + ta.

## Impact map
- `src/services/customerApp.ts` renewAmcPlan, `useRenewAmcPlan`, customer AMC pages. i18n keys `paymentSimulatedNote`/`payAmount` replaced by `paymentCollectedNote`/`requestRenewal` (no other users).
- Staff side: notification `amc_renewed`; unpaid invoice appears in outstanding (existing sync-outstanding tasks).

## Edge cases
- Old app build sends `SIMULATED-…`: accepted, ignored, never stored.
- Contract is active before payment (same as any credit sale): staff follow up from outstanding. Not changed here; would need an AMC "pending payment" status (larger change) if the owner wants it.

## Acceptance criteria
- AC1 renewal with no reference: contract created, invoice unpaid, txn_id null, description "payment to be collected".
- AC2 a fake reference from an old build is ignored. AC3 notification readable, says payment to be collected. AC4 grants unchanged.
