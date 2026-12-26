/**
 * Technician stock step 1.2: the job spare picker's "My stock" rules. The server (create_service_invoice) is the
 * authority; these only tell the technician before he bills.
 */

/** A spare the technician holds, with what the picker needs to add it to the bill. */
export type OwnStockSpare = { spareId: string; name: string; sku: string | null; price: number; standardTimeMinutes: number | null; held: number }

/** Lines that need more than he holds (the same spare on two lines is summed, as the server does). */
export function ownStockShortfalls(
  selected: readonly { spareId: string; name: string; qty: number }[],
  stock: readonly OwnStockSpare[]
): { spareId: string; name: string; need: number; held: number }[] {
  const held = new Map(stock.map((s) => [s.spareId, s.held]))
  const need = new Map<string, { name: string; need: number }>()
  for (const s of selected) {
    const prev = need.get(s.spareId)
    need.set(s.spareId, { name: s.name, need: (prev?.need ?? 0) + s.qty })
  }
  return [...need].flatMap(([spareId, { name, need: n }]) => {
    const h = held.get(spareId) ?? 0
    return n > h ? [{ spareId, name, need: n, held: h }] : []
  })
}

/** Installation picker: the most units of the job's product that can still be logged; null = no cap. */
export function installationQtyCap(
  productId: string,
  cap: { productId: string; left: number } | null | undefined
): number | null {
  return cap && cap.productId === productId ? Math.max(0, cap.left) : null
}

/** A bill waiting in the outbox, as queueCreateServiceInvoice wrote it (only the spare lines matter here). */
export type QueuedBillPayload = { spares?: readonly { spare_id: string; qty: number }[] } | null | undefined

/**
 * His balances minus the spares of bills still waiting in the outbox (the server has not taken them yet), never below 0.
 * Without this, two jobs billed offline back to back could both pass the own-stock check for the same spare and the
 * second bill would be refused after the visit was closed.
 */
export function subtractQueuedSpares(stock: readonly OwnStockSpare[], queued: readonly QueuedBillPayload[]): OwnStockSpare[] {
  const used = new Map<string, number>()
  for (const bill of queued) for (const s of bill?.spares ?? []) used.set(s.spare_id, (used.get(s.spare_id) ?? 0) + (Number(s.qty) || 0))
  return stock.map((s) => (used.has(s.spareId) ? { ...s, held: Math.max(0, s.held - used.get(s.spareId)!) } : s))
}

/** Spares step: with "bill only from own stock" ON, typed spares or more than he holds block Next. Unknown stock
 * (undefined) never blocks: the server re-checks every bill. OFF never blocks. */
export function sparesStepBlocked(
  ownStockOnly: boolean,
  customCount: number,
  selected: readonly { spareId: string; name: string; qty: number }[],
  myStock: readonly OwnStockSpare[] | undefined
): boolean {
  return ownStockOnly && (customCount > 0 || (!!myStock && ownStockShortfalls(selected, myStock).length > 0))
}

/** Installation picker: the job's product logged on this bill (lines summed, as the server does) is over the cap. */
export function installationsOverCap(
  selected: readonly { productId: string; qty: number }[],
  cap: { productId: string; left: number } | null | undefined
): boolean {
  if (!cap) return false
  const total = selected.reduce((n, s) => (s.productId === cap.productId ? n + s.qty : n), 0)
  return total > Math.max(0, cap.left)
}
