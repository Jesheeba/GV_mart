/**
 * Sale cancellation (build-docs/features/sale-cancellation.md): the screen-side mirror of the rules the database enforces
 * in request_/approve_sale_cancellation, so the form can show the refund before saving and block what the server would
 * refuse. The server stays the authority; these never replace its checks.
 */
import type { Enums } from "@/types/database"

export const DEDUCTION_TYPES = ["usage", "delivery_travel", "installation", "damage", "other"] as const
export type DeductionType = (typeof DEDUCTION_TYPES)[number]
export type Deduction = { type: DeductionType; amount: number; note: string }
/** What the form holds while typing (amount is the raw input text). */
export type DeductionDraft = { type: DeductionType | ""; amount: string; note: string }

export const MAX_DEDUCTION_LINES = 10
export const MAX_NOTE = 200
export const MAX_REASON = 500
export const MAX_REFERENCE = 60

const paise = (n: number) => Math.round(n * 100)
const rupees = (p: number) => p / 100

/** i18n key of the first problem on a line, or null when the line is fine. */
export function deductionLineError(line: DeductionDraft): string | null {
  if (!line.type) return "saleCancel.errors.deductionType"
  const amount = Number(line.amount)
  if (line.amount.trim() === "" || !Number.isFinite(amount) || amount <= 0) return "saleCancel.errors.deductionAmount"
  if (Math.abs(amount * 100 - paise(amount)) > 1e-6) return "saleCancel.errors.deductionAmount" // paise at most
  if (!line.note.trim()) return "saleCancel.errors.deductionNote"
  if (line.note.trim().length > MAX_NOTE) return "saleCancel.errors.deductionNoteLong"
  return null
}

/** Valid lines as the RPC expects them, or null when any line has a problem. */
export function toDeductions(lines: DeductionDraft[]): Deduction[] | null {
  if (lines.length > MAX_DEDUCTION_LINES) return null
  if (lines.some((l) => deductionLineError(l) !== null)) return null
  return lines.map((l) => ({ type: l.type as DeductionType, amount: rupees(paise(Number(l.amount))), note: l.note.trim() }))
}

export function fromDeductions(json: unknown): DeductionDraft[] {
  if (!Array.isArray(json)) return []
  return json
    .filter((d): d is { type: string; amount: number | string; note: string } => !!d && typeof d === "object")
    .map((d) => ({
      type: (DEDUCTION_TYPES as readonly string[]).includes(d.type) ? (d.type as DeductionType) : "",
      amount: String(d.amount ?? ""),
      note: String(d.note ?? ""),
    }))
}

export type RefundPreview = {
  deductionTotal: number
  /** amount paid − deductions: what goes back to the customer */
  refund: number
  /** the unpaid balance that is dropped */
  writtenOff: number
  /** bill − deductions: the value the credit note reverses */
  credit: number
  /** deductions are more than the customer paid (the server refuses this) */
  overCap: boolean
}

/** Same arithmetic as approve_sale_cancellation, in paise so ₹0.10 + ₹0.20 is exactly ₹0.30. */
export function refundPreview(billTotal: number, amountPaid: number, deductions: { amount: number }[]): RefundPreview {
  const ded = deductions.reduce((s, d) => s + paise(d.amount), 0)
  const paid = paise(amountPaid)
  const total = paise(billTotal)
  return {
    deductionTotal: rupees(ded),
    refund: rupees(Math.max(0, paid - ded)),
    writtenOff: rupees(Math.max(0, total - paid)),
    credit: rupees(Math.max(0, total - ded)),
    overCap: ded > paid,
  }
}

/** Every refund except cash needs the transaction / cheque / card reference. */
export function refundNeedsReference(method: Enums<"payment_method"> | null): boolean {
  return method !== null && method !== "cash"
}

export function creditNoteNo(seq: number | null | undefined): string {
  return seq == null ? "—" : `CN-${String(seq).padStart(4, "0")}`
}

export type ReturnedItemState = "awaitingPickup" | "toDecide" | "inService" | "inStock" | "scrapped"

/** Where a returned line stands, from its returns row (status + stock columns). */
export function returnedItemState(r: { status: string; collected_at: string | null; stock_action: string | null; restocked_at: string | null }): ReturnedItemState {
  if (r.status === "rejected") return "scrapped"
  if (r.restocked_at) return "inStock"
  if (!r.collected_at) return "awaitingPickup"
  if (r.stock_action === "service") return "inService"
  return "toDecide"
}

/** Strips the "function_name: " prefix the RPCs put on their messages; the rest is written for people. */
export function rpcMessage(err: unknown, fallback: string): string {
  const msg = err instanceof Error ? err.message : typeof err === "object" && err && "message" in err ? String((err as { message: unknown }).message) : ""
  return msg ? msg.replace(/^[a-z_ ]+:\s*/i, "") : fallback
}
