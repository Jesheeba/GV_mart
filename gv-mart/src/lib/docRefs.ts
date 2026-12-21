/**
 * How a ticket is named to people: its running number (`#12`, build-docs/features/ticket-numbers.md).
 * Falls back to the old uuid prefix only when the number is missing (a row cached before the column existed).
 */
export function ticketRef(t: { id: string; ticket_no?: number | null }): string {
  return t.ticket_no != null ? `#${t.ticket_no}` : `#${t.id.slice(0, 8)}`
}

/**
 * How a bill is named to people: its GST number (`2026-27/5`, or `TEST/3` for a test customer; invoice-numbers).
 * Falls back to the old upper-case uuid prefix only when the number is missing.
 */
export function invoiceRef(inv: { id: string; invoice_no?: string | null }): string {
  return inv.invoice_no ?? inv.id.slice(0, 8).toUpperCase()
}

/**
 * Does a search term name this bill? Full number (`2026-27/5`), its tail (`27/5`), the plain number (`5`, any year),
 * or the old 8-char code / its start (4+ hex chars).
 */
export function invoiceMatchesSearch(inv: { id: string; invoice_no?: string | null; invoice_seq?: number | null }, term: string): boolean {
  const q = term.trim().toLowerCase().replace(/^#\s*/, "")
  if (!q) return false
  const no = inv.invoice_no?.toLowerCase()
  if (no && (no === q || (q.includes("/") && no.endsWith(q)))) return true
  if (/^\d+$/.test(q) && inv.invoice_seq === Number(q)) return true
  return q.length >= 4 && /^[0-9a-f-]+$/.test(q) && inv.id.toLowerCase().startsWith(q)
}

/** A search term that names a ticket number (`12` or `#12`), or null. */
export function parseTicketNo(term: string): number | null {
  const m = /^#?\s*(\d{1,9})$/.exec(term.trim())
  if (!m) return null
  const n = Number(m[1])
  return n > 0 ? n : null // 9 digits always fits the int column
}
