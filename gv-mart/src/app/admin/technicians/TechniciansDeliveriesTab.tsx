import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Link } from "react-router-dom"
import { ChevronDown, ChevronUp, Loader2 } from "lucide-react"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { useDeliveriesDue } from "@/hooks/useDeliveryHandover"
import { formatShortDateTime } from "@/lib/formatDate"
import { DeliveryHandoverPanel } from "./DeliveryHandoverPanel"

/** Step F: delivery jobs due up to today whose products the technician has not accepted yet, with "Hand over". */
export function TechniciansDeliveriesTab() {
  const { t } = useTranslation()
  const due = useDeliveriesDue()
  const [openId, setOpenId] = useState<string | null>(null)

  if (due.isLoading) return <Loader2 className="size-5 animate-spin text-text-muted" aria-label={t("common.loading")} />
  if (due.isError) {
    return (
      <Card className="gap-2 px-4">
        <p role="alert" className="text-sm text-danger">{t("deliveryHandover.loadFailed")}</p>
        <Button size="sm" variant="outline" className="w-fit" onClick={() => due.refetch()}>{t("common.retry")}</Button>
      </Card>
    )
  }
  const rows = due.data ?? []
  if (rows.length === 0) return <p className="text-sm text-text-muted">{t("deliveryHandover.dueEmpty")}</p>

  return (
    <div className="space-y-2">
      <p className="text-xs text-text-muted">{t("deliveryHandover.dueHint")}</p>
      {rows.map((d) => {
        const open = openId === d.ticket_id
        const panelId = `delivery-due-${d.ticket_id}`
        return (
          <Card key={d.ticket_id} className="gap-2 px-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <Link to={`/admin/service/${d.ticket_id}`} className="text-sm font-medium text-accent underline-offset-2 hover:underline">
                  {d.ticket_no != null ? `#${d.ticket_no}` : d.ticket_id.slice(0, 8).toUpperCase()} · {d.customer_name ?? "—"}
                </Link>
                <p className="text-xs text-text-muted">
                  {formatShortDateTime(d.scheduled_at)} · {d.technician_name ?? t("deliveryHandover.unassigned")} ·{" "}
                  {t(d.handover_status === "pending" ? "deliveryHandover.status.pending" : "deliveryHandover.status.none")}
                </p>
              </div>
              {d.technician_id ? (
                <Button size="sm" variant={open ? "ghost" : "outline"} aria-expanded={open} aria-controls={panelId} onClick={() => setOpenId(open ? null : d.ticket_id)}>
                  {open ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
                  {t(d.handover_status === "pending" ? "deliveryHandover.view" : "deliveryHandover.handOver")}
                </Button>
              ) : (
                <Link to={`/admin/service/${d.ticket_id}`} className={buttonVariants({ variant: "outline", size: "sm" })}>
                  {t("deliveryHandover.assignTechnician")}
                </Link>
              )}
            </div>
            {open && d.technician_id ? (
              <div id={panelId}>
                <DeliveryHandoverPanel ticketId={d.ticket_id} canManage ticketOpen hasTechnician />
              </div>
            ) : null}
          </Card>
        )
      })}
    </div>
  )
}
