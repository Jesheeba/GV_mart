import { supabase } from "@/lib/supabase"
import type { Database, Json, Tables } from "@/types/database"

// Delivery hand-over (build-docs/features/delivery-handover.md, step F, migration 20270315100000).
// The office hands a delivery job's units (serials) to the assigned technician and signs; he accepts on his phone.

export type DeliveryHandoverRow = Tables<"delivery_handovers">
export type DeliveryHandoverUnitRow = Tables<"delivery_handover_units">
export type DeliveryHandoverWithUnits = DeliveryHandoverRow & {
  delivery_handover_units: (DeliveryHandoverUnitRow & { products: { name: string } | null })[]
}
export type DeliveryChoice = Database["public"]["Functions"]["delivery_handover_choices"]["Returns"][number]
export type DeliveryDue = Database["public"]["Functions"]["deliveries_due"]["Returns"][number]
export type DeliverySource = DeliveryHandoverRow["source"]
export type DeliveryUnitInput = { warranty_id: string; serial: string } | { product_id: string; serial: string | null }

/** Server refusal → i18n key (the server message stays in English for logs). */
const DELIVERY_ERRORS: [string, string][] = [
  ["already handed over", "deliveryHandover.errors.alreadyOpen"],
  ["assign a technician", "deliveryHandover.errors.noTechnician"],
  ["enter the serial number", "deliveryHandover.errors.serialRequired"],
  ["already on another warranty", "deliveryHandover.errors.serialTaken"],
  ["already set", "deliveryHandover.errors.serialLocked"],
  ["holds only", "deliveryHandover.errors.notHeld"],
  ["the sale has", "deliveryHandover.errors.moreThanSold"],
  ["missing or cancelled", "deliveryHandover.errors.saleCancelled"],
  ["already accepted", "deliveryHandover.errors.alreadyAccepted"],
  ["signature", "deliveryHandover.errors.signRequired"],
  ["only master or operation admin", "deliveryHandover.errors.notAllowed"],
  ["delivery job is already", "deliveryHandover.errors.jobClosed"],
  // The sale changed under an open form (line removed, warranty voided, stale tick list).
  ["not on this delivery's sale", "deliveryHandover.errors.notOnSale"],
  ["listed twice", "deliveryHandover.errors.listedTwice"],
  ["warranty was cancelled", "deliveryHandover.errors.warrantyCancelled"],
]

export function deliveryHandoverErrorKey(error: unknown): string {
  const message = error instanceof Error ? error.message : String((error as { message?: unknown })?.message ?? "")
  return DELIVERY_ERRORS.find(([m]) => message.includes(m))?.[1] ?? "deliveryHandover.errors.saveFailed"
}

/** A choice row's stable key: the warranty, or product + position for a unit sold without one. */
export function choiceKey(c: Pick<DeliveryChoice, "warranty_id" | "product_id">, index: number): string {
  return c.warranty_id ?? `${c.product_id}:${index}`
}

/**
 * Picked choices → the RPC's units. Every picked unit with a warranty needs a serial (prefilled from the warranty).
 * Returns the error key of the first problem instead, so Save can say why it is disabled.
 */
export function buildDeliveryUnits(
  choices: DeliveryChoice[],
  picked: ReadonlySet<string>,
  serials: Readonly<Record<string, string>>
): { units: DeliveryUnitInput[] } | { error: string } {
  const units: DeliveryUnitInput[] = []
  for (const [i, c] of choices.entries()) {
    const key = choiceKey(c, i)
    if (!picked.has(key)) continue
    const serial = (serials[key] ?? c.serial_no ?? "").trim()
    if (c.warranty_id) {
      if (!serial) return { error: "deliveryHandover.errors.serialRequired" }
      units.push({ warranty_id: c.warranty_id, serial })
    } else {
      units.push({ product_id: c.product_id, serial: serial || null })
    }
  }
  if (units.length === 0) return { error: "deliveryHandover.errors.unitsRequired" }
  const typed = units.flatMap((u) => ("warranty_id" in u ? [u.serial.toUpperCase()] : []))
  if (new Set(typed).size !== typed.length) return { error: "deliveryHandover.errors.serialTwice" }
  return { units }
}

/** From the technician's stock: he must hold every picked product (the server re-checks, incl. other deliveries). */
export function deliveryStockShort(choices: DeliveryChoice[], picked: ReadonlySet<string>): string[] {
  const need = new Map<string, { name: string; n: number; held: number }>()
  choices.forEach((c, i) => {
    if (!picked.has(choiceKey(c, i))) return
    const cur = need.get(c.product_id) ?? { name: c.product_name, n: 0, held: c.held_by_technician }
    cur.n += 1
    need.set(c.product_id, cur)
  })
  return [...need.values()].filter((v) => v.n > v.held).map((v) => v.name)
}

export async function listDeliveriesDue(): Promise<DeliveryDue[]> {
  const { data, error } = await supabase.rpc("deliveries_due")
  if (error) throw error
  return data ?? []
}

export async function getDeliveryChoices(ticketId: string): Promise<DeliveryChoice[]> {
  const { data, error } = await supabase.rpc("delivery_handover_choices", { p_ticket_id: ticketId })
  if (error) throw error
  return data ?? []
}

/** The ticket's open hand-over (pending / accepted), else the latest voided one (so the office sees why), else null. */
export async function getTicketDeliveryHandover(ticketId: string): Promise<DeliveryHandoverWithUnits | null> {
  const { data, error } = await supabase
    .from("delivery_handovers")
    .select("*, delivery_handover_units(*, products(name))")
    .eq("ticket_id", ticketId)
    .order("created_at", { ascending: false })
    .limit(5)
  if (error) throw error
  const rows = (data ?? []) as unknown as DeliveryHandoverWithUnits[]
  return rows.find((h) => h.status !== "voided") ?? rows[0] ?? null
}

export async function createDeliveryHandover(input: { ticketId: string; units: DeliveryUnitInput[]; staffSignUrl: string; source: DeliverySource }) {
  const { data, error } = await supabase.rpc("create_delivery_handover", {
    p_ticket_id: input.ticketId,
    p_units: input.units as unknown as Json,
    p_staff_sign_url: input.staffSignUrl,
    p_source: input.source,
  })
  if (error) throw error
  return data
}

export async function cancelDeliveryHandover(handoverId: string) {
  const { error } = await supabase.rpc("cancel_delivery_handover", { p_handover_id: handoverId })
  if (error) throw error
}
