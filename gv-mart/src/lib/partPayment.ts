// F8 part payment on site (build-docs/features/tech-onsite-part-payment.md). Same rule as create_service_invoice:
// more than Rs 1 left unpaid needs a follow-up date (today or later). Empty input = paid in full (amount not sent).

export type PartPaymentResult =
  | { ok: true; amountPaid: number | undefined; followupDate: string | null; balance: number }
  | { ok: false; error: string }

export function checkPartPayment(amountInput: string, total: number, followupDate: string, today: string): PartPaymentResult {
  const raw = amountInput.trim()
  if (raw === "") return { ok: true, amountPaid: undefined, followupDate: null, balance: 0 }
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) return { ok: false, error: "technician.onsite.partPay.errors.amountInvalid" }
  const amount = Number(raw)
  if (amount > total) return { ok: false, error: "technician.onsite.partPay.errors.amountTooHigh" }
  const balance = Math.round((total - amount) * 100) / 100
  if (balance <= 1) return { ok: true, amountPaid: amount, followupDate: null, balance }
  if (!followupDate) return { ok: false, error: "technician.onsite.partPay.errors.dateRequired" }
  if (followupDate < today) return { ok: false, error: "technician.onsite.partPay.errors.datePast" }
  return { ok: true, amountPaid: amount, followupDate, balance }
}
