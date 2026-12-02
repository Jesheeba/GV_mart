import type { Enums } from "@/types/database"

/** service-to-sale (2026-12-02): a ticket is closed when it was completed, cancelled, or converted to a sale.
 * The one place that decides it — screens must not repeat "completed || cancelled". */
export const CLOSED_TICKET_STATUSES: readonly Enums<"ticket_status">[] = ["completed", "cancelled", "converted"]

export function isClosedTicketStatus(status: string | null | undefined): boolean {
  return !!status && (CLOSED_TICKET_STATUSES as readonly string[]).includes(status)
}
