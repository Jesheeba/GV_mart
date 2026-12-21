// Service > Cancelled table cells (build-docs/features/service-cancelled-columns.md). null renders as "—".
export function cancelledTicketCells(r: {
  products: { name: string } | null
  unlisted_product_name: string | null
  cancellation_reason: string | null
  cancelled_by_profile: { full_name: string } | null
  cancelled_at: string | null
}) {
  return {
    product: r.products?.name || r.unlisted_product_name?.trim() || null,
    reason: r.cancellation_reason?.trim() || null,
    cancelledBy: r.cancelled_by_profile?.full_name || null,
    cancelledAt: r.cancelled_at,
  }
}
