import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Link } from "react-router-dom"
import { Loader2, RefreshCcw, ShoppingCart } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { ConvertToSaleDialog } from "@/components/shared/ConvertToSaleDialog"
import { useToast } from "@/components/ui/toast-context"
import { useLead } from "@/hooks/useAutomation"
import { useConvertTicketToSale, useReopenConvertedTicket } from "@/hooks/useService"
import { formatDateTime } from "@/lib/formatDate"
import { canReopenService, officeCanConvert } from "@/lib/serviceToSale"

type ConvertibleTicket = {
  id: string
  status: string
  converted_at: string | null
  conversion_reason: string | null
  conversion_note: string | null
  old_unit_handover: string | null
  replacement_lead_id: string | null
  replacement_invoice_id: string | null
}

/**
 * service-to-sale (2026-12-02): office side of "the customer is buying a new one instead". Before: a "Convert to sale"
 * button (customer called back / technician forgot). After: what was decided, links to the replacement lead and sale,
 * and "Reopen service" once the lead is lost.
 */
export function TicketConversionPanel({ ticket, orgId, canAct }: { ticket: ConvertibleTicket; orgId: string | undefined; canAct: boolean }) {
  const { t } = useTranslation()
  const { toast } = useToast()
  const [open, setOpen] = useState(false)
  const lead = useLead(ticket.replacement_lead_id ?? undefined)
  const leadStatus = lead.data?.status ?? null
  const convert = useConvertTicketToSale()
  const reopen = useReopenConvertedTicket()

  const showButton = canAct && officeCanConvert(ticket, leadStatus)
  if (!ticket.converted_at && !showButton) return null

  return (
    <>
      {ticket.converted_at ? (
        <Card className="gap-2 border-info/40 bg-info/5 px-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="flex items-center gap-1.5 text-sm font-semibold text-text">
              <ShoppingCart className="size-4 text-info" />
              {t("serviceToSale.panelTitle")}
            </p>
            <span className="text-xs text-text-muted">{formatDateTime(ticket.converted_at)}</span>
          </div>
          <p className="text-sm text-text">
            {t("serviceToSale.reason")}: {ticket.conversion_reason ? t(`serviceToSale.reasons.${ticket.conversion_reason}`) : "—"}
            {" · "}
            {t("serviceToSale.oldUnit")}: {ticket.old_unit_handover ? t(`serviceToSale.oldUnitOptions.${ticket.old_unit_handover}`) : "—"}
          </p>
          {ticket.conversion_note ? <p className="text-sm text-text-muted">{ticket.conversion_note}</p> : null}
          <div className="flex flex-wrap items-center gap-3 text-sm">
            {ticket.replacement_lead_id ? (
              <Link to={`/admin/leads/${ticket.replacement_lead_id}`} className="font-medium text-accent underline">
                {t("serviceToSale.openLead")}
                {leadStatus ? ` (${t(`leads.status.${leadStatus}`)})` : ""}
              </Link>
            ) : null}
            {ticket.replacement_invoice_id ? (
              <Link to={`/admin/sales/invoices/${ticket.replacement_invoice_id}`} className="font-medium text-accent underline">
                {t("serviceToSale.openSale")}
              </Link>
            ) : null}
          </div>
          {canAct && canReopenService(ticket, leadStatus) ? (
            <div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={reopen.isPending}
                onClick={() =>
                  reopen.mutate(ticket.id, {
                    onSuccess: () => toast.success(t("serviceToSale.reopened")),
                    onError: (e) => toast.error(e instanceof Error && e.message ? e.message : t("common.actionFailed")),
                  })
                }
              >
                {reopen.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCcw className="size-3.5" />}
                {t("serviceToSale.reopen")}
              </Button>
              <p className="mt-1 text-xs text-text-muted">{t("serviceToSale.reopenHint")}</p>
            </div>
          ) : null}
        </Card>
      ) : null}

      {showButton ? (
        <div>
          <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
            <ShoppingCart className="size-3.5" />
            {t("serviceToSale.officeButton")}
          </Button>
        </div>
      ) : null}

      {open ? (
        <ConvertToSaleDialog
          open
          onOpenChange={setOpen}
          orgId={orgId}
          busy={convert.isPending}
          error={convert.isError ? (convert.error instanceof Error && convert.error.message ? convert.error.message : t("common.actionFailed")) : null}
          onSubmit={(f) =>
            convert.mutate(
              { ticketId: ticket.id, reason: f.reason, productId: f.productId || null, oldUnit: f.oldUnit, note: f.note },
              {
                onSuccess: () => {
                  setOpen(false)
                  toast.success(t("serviceToSale.sentToSales"))
                },
              }
            )
          }
        />
      ) : null}
    </>
  )
}
