/**
 * Technician-added spares (build-docs/features/tech-adhoc-spares.md): a part not in the Spares master, typed in on
 * the Spares step and priced at the Invoice step. Limits mirror create_service_invoice's p_custom_spares checks, so
 * an offline-queued invoice is never refused later by the server.
 */
export type CustomSpare = { id: string; name: string; qty: number; price: string }

export const CUSTOM_SPARE_NAME_MAX = 80
export const CUSTOM_SPARE_QTY_MAX = 999
export const CUSTOM_SPARE_PRICE_MAX = 100000

export function cleanCustomSpareName(name: string): string | null {
  const trimmed = name.trim()
  return trimmed.length >= 1 && trimmed.length <= CUSTOM_SPARE_NAME_MAX ? trimmed : null
}

export function clampCustomSpareQty(qty: number): number {
  return Math.min(CUSTOM_SPARE_QTY_MAX, Math.max(1, Math.floor(qty) || 1))
}

/** Rupees with at most 2 decimals, 0 to 1,00,000; anything else (blank, negative, "12.345", "abc") is null. */
export function parseCustomSparePrice(input: string): number | null {
  const s = input.trim()
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null
  const n = Number(s)
  return n <= CUSTOM_SPARE_PRICE_MAX ? n : null
}

export function customSparesPriced(lines: CustomSpare[]): boolean {
  return lines.every((l) => parseCustomSparePrice(l.price) !== null)
}

export function customSparesTotal(lines: CustomSpare[]): number {
  return lines.reduce((sum, l) => sum + (parseCustomSparePrice(l.price) ?? 0) * l.qty, 0)
}

/** The create_service_invoice p_custom_spares shape. Call only after customSparesPriced(). */
export function toCustomSparesPayload(lines: CustomSpare[]): { name: string; qty: number; price: number }[] {
  return lines.map((l) => ({ name: l.name.trim(), qty: l.qty, price: parseCustomSparePrice(l.price) ?? 0 }))
}
