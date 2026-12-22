import { useTranslation } from "react-i18next"
import { useNavigate } from "react-router-dom"
import { PackageOpen, Undo2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { FullPageError, FullPageLoader } from "@/components/shared/FullPageLoader"
import { StatusDot } from "@/components/shared/StatusDot"
import { useMyReturns, useMyStock, useMyStockLedger, useMyTechnician, useQueuedReturnRequests } from "@/hooks/useTechnician"
import { useOnlineStatus } from "@/hooks/useOnlineStatus"
import { formatDate, formatShortDateTime } from "@/lib/formatDate"

const RETURN_TONE = { requested: "warning", received: "success", rejected: "danger" } as const

/**
 * Requirement 3 (2026-11-14 gap fix) — "every technician has his own inventory (his held
 * stock), he sees only his own." The RLS (technician_stock_levels_select_own) already
 * scoped this correctly; this screen was the missing piece — before this, a technician had
 * no way to see their own running balance at all, only today's hand-over block and history.
 */
export function MySparesPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const technician = useMyTechnician()
  const stock = useMyStock(technician.data?.id)
  const returns = useMyReturns(technician.data?.id)
  const ledger = useMyStockLedger(technician.data?.id)
  const { queued, stuck } = useQueuedReturnRequests()
  const online = useOnlineStatus()

  if (technician.isLoading) return <FullPageLoader label={t("common.loading")} />
  if (technician.isError || !technician.data) {
    return <FullPageError message={t("technician.errors.loadFailed")} onRetry={() => technician.refetch()} retryLabel={t("common.retry")} />
  }

  return (
    <div className="space-y-4 pt-2">
      <div>
        <h1 className="text-xl font-bold text-text">{t("technician.myStock.title")}</h1>
        <p className="text-xs text-text-muted">{t("technician.myStock.subtitle")}</p>
      </div>
      {!online ? <p role="status" className="px-1 text-xs font-medium text-warning">{t("technician.returnStock.offlineNote")}</p> : null}

      {stock.isLoading ? (
        <Card className="items-center py-8 text-center">
          <p className="text-sm text-text-muted">{t("common.loading")}</p>
        </Card>
      ) : stock.isError ? (
        <FullPageError message={t("technician.myStock.loadFailed")} onRetry={() => stock.refetch()} retryLabel={t("common.retry")} />
      ) : !stock.data || stock.data.length === 0 ? (
        <Card className="items-center gap-2 py-8 text-center">
          <PackageOpen className="size-8 text-text-muted" />
          <p className="text-sm font-medium text-text">{t("technician.myStock.empty")}</p>
        </Card>
      ) : (
        <Card className="gap-0 divide-y divide-border p-0">
          {stock.data.map((row) => (
            <div key={row.id} className="flex items-center justify-between px-4 py-3">
              <div>
                <p className="text-sm font-medium text-text">{row.item?.name ?? "—"}</p>
                <p className="text-xs text-text-muted">
                  {t(`technician.spareHandover.itemType.${row.item_type}`)}
                  {row.item?.sku ? ` · ${row.item.sku}` : ""}
                </p>
              </div>
              <span className="text-sm font-semibold text-text">{t("technician.myStock.qty", { qty: row.stock_qty })}</span>
            </div>
          ))}
        </Card>
      )}

      {stock.data && stock.data.length > 0 ? (
        <Button type="button" variant="accent" className="w-full" onClick={() => navigate("/technician/spares/return")}>
          <Undo2 className="size-4" />
          {t("technician.returnStock.open")}
        </Button>
      ) : null}

      <div className="space-y-2">
        <h2 className="px-1 text-sm font-semibold text-text">{t("technician.returnStock.myRequests")}</h2>
        {queued.length > 0 ? (
          <p role="status" className="px-1 text-xs font-medium text-warning">{t("technician.returnStock.queuedCount", { count: queued.length })}</p>
        ) : null}
        {stuck > 0 ? (
          <p role="alert" className="rounded-xl bg-danger/10 px-3.5 py-2.5 text-xs font-medium text-danger">{t("technician.returnStock.stuckNotice")}</p>
        ) : null}
        {returns.isLoading ? (
          <p role="status" className="px-1 text-sm text-text-muted">{t("common.loading")}</p>
        ) : returns.isError ? (
          <p className="px-1 text-sm text-danger">{t("technician.returnStock.listFailed")}</p>
        ) : !returns.data || returns.data.length === 0 ? (
          <p className="px-1 text-sm text-text-muted">{t("technician.returnStock.noRequests")}</p>
        ) : (
          <Card className="gap-0 divide-y divide-border p-0">
            {returns.data.map((r) => (
              <div key={r.id} className="space-y-1 px-4 py-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-text-muted">{formatDate(r.date)}</span>
                  <StatusDot tone={RETURN_TONE[r.status] ?? "neutral"} label={t(`technician.returnStock.status.${r.status}`)} />
                </div>
                {r.spare_return_items.map((i) => (
                  <p key={i.id} className="text-sm text-text">
                    {t("technician.returnStock.lineSummary", { name: i.item?.name ?? "—", qty: i.qty_returned, reason: t(`technician.returnStock.reasons.${i.reason}`) })}
                    {r.status === "received" && i.qty_received != null && i.qty_received !== i.qty_returned
                      ? ` · ${t("technician.returnStock.receivedOnly", { qty: i.qty_received })}`
                      : ""}
                  </p>
                ))}
                {r.status === "rejected" && r.rejected_reason ? (
                  <p className="text-xs text-danger">{t("technician.returnStock.rejectedReason", { reason: r.rejected_reason })}</p>
                ) : null}
              </div>
            ))}
          </Card>
        )}
      </div>

      <div className="space-y-2">
        <h2 className="px-1 text-sm font-semibold text-text">{t("technician.myStock.ledgerTitle")}</h2>
        {ledger.isLoading ? (
          <p role="status" className="px-1 text-sm text-text-muted">{t("common.loading")}</p>
        ) : ledger.isError ? (
          <div className="flex items-center justify-between gap-2 px-1">
            <p className="text-sm text-danger">{t("technician.myStock.ledgerFailed")}</p>
            <Button type="button" size="sm" variant="outline" onClick={() => ledger.refetch()} disabled={ledger.isFetching}>
              {t("common.retry")}
            </Button>
          </div>
        ) : !ledger.data || ledger.data.length === 0 ? (
          <p className="px-1 text-sm text-text-muted">{t("technician.myStock.ledgerEmpty")}</p>
        ) : (
          <Card className="gap-0 divide-y divide-border p-0">
            {ledger.data.map((m, idx) => (
              <div key={`${m.moved_at}:${m.item_type}:${m.item_id}:${m.kind}:${idx}`} className="flex items-center justify-between gap-2 px-4 py-3">
                <div className="min-w-0">
                  <p className="break-words text-sm font-medium text-text">{m.item_name}</p>
                  <p className="text-xs text-text-muted">
                    {t(`technician.spareHandover.itemType.${m.item_type}`)} · {formatShortDateTime(m.moved_at)} · {t(`technician.myStock.kinds.${m.kind}`)}
                  </p>
                </div>
                <span className={`shrink-0 text-sm font-semibold ${m.qty < 0 ? "text-danger" : "text-success"}`}>
                  {m.qty > 0 ? `+${m.qty}` : m.qty}
                </span>
              </div>
            ))}
          </Card>
        )}
      </div>

      <Button type="button" variant="outline" onClick={() => navigate(-1)}>
        {t("common.back")}
      </Button>
    </div>
  )
}
