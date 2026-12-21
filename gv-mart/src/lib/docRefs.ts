/**
 * How a ticket is named to people: its running number (`#12`, build-docs/features/ticket-numbers.md).
 * Falls back to the old uuid prefix only when the number is missing (a row cached before the column existed).
 */
export function ticketRef(t: { id: string; ticket_no?: number | null }): string {
  return t.ticket_no != null ? `#${t.ticket_no}` : `#${t.id.slice(0, 8)}`
}

/** A search term that names a ticket number (`12` or `#12`), or null. */
export function parseTicketNo(term: string): number | null {
  const m = /^#?\s*(\d{1,9})$/.exec(term.trim())
  if (!m) return null
  const n = Number(m[1])
  return n > 0 ? n : null // 9 digits always fits the int column
}
