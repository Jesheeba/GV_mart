import { useState } from "react"
import { useTranslation } from "react-i18next"
import { FullPageLoader } from "@/components/shared/FullPageLoader"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { useApproveSaleCancellation, useCustomerAddressOptions, useSaleBills } from "@/hooks/useSaleCancellations"
import { fromDeductions } from "@/lib/saleCancellation"
import type { SaleCancellationRow } from "@/services/saleCancellations"
import { CancellationForm } from "./CancellationForm"
import { rpcMessage } from "@/lib/saleCancellation"

/** Master's approve screen for a pending request: reason fixed, deductions/pick-up editable, refund recorded. */
export function ApproveCancellationDialog({ orgId, cancellation, onClose }: { orgId: string; cancellation: SaleCancellationRow; onClose: () => void }) {
  const { t } = useTranslation()
  const bills = useSaleBills(orgId, cancellation.customer_id, cancellation.sale_created_at)
  const addresses = useCustomerAddressOptions(orgId, cancellation.customer_id)
  const approve = useApproveSaleCancellation()
  const [error, setError] = useState<string | null>(null)

  if (bills.isLoading || addresses.isLoading) {
    return (
      <Dialog open onOpenChange={(o) => !o && onClose()}>
        <DialogContent>
          <DialogTitle>{t("saleCancel.approveTitle")}</DialogTitle>
          <FullPageLoader label={t("common.loading")} />
        </DialogContent>
      </Dialog>
    )
  }
  const saleBills = (bills.data ?? []).filter((b) => cancellation.invoice_ids.includes(b.id))

  return (
    <CancellationForm
      mode="approve"
      orgId={orgId}
      bills={saleBills}
      addresses={addresses.data ?? []}
      initial={{
        reason: cancellation.reason,
        deductions: fromDeductions(cancellation.proposed_deductions),
        pickup:
          cancellation.pickup_requested && cancellation.pickup_assignee_id && cancellation.pickup_date
            ? { assigneeId: cancellation.pickup_assignee_id, date: cancellation.pickup_date, addressId: cancellation.pickup_address_id ?? "" }
            : null,
      }}
      withRefund
      hasGift={saleBills.some((b) => b.gift_id)}
      pending={approve.isPending}
      error={error}
      onClose={onClose}
      onSubmit={(v) => {
        setError(null)
        approve.mutate(
          {
            id: cancellation.id,
            deductions: v.deductions,
            refundMethod: v.refund?.method ?? null,
            refundReference: v.refund?.reference ?? null,
            giftReturned: v.refund?.giftReturned ?? false,
            pickup: v.pickup,
          },
          { onSuccess: onClose, onError: (e) => setError(rpcMessage(e, t("common.actionFailed"))) }
        )
      }}
    />
  )
}
