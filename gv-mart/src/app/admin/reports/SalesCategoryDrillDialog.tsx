import { Fragment, useState } from "react"
import { useTranslation } from "react-i18next"
import { ChevronDown, ChevronRight } from "lucide-react"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Skeleton } from "@/components/ui/skeleton"
import { useSalesCategoryDrill } from "@/hooks/useReports"
import { formatCurrency } from "@/lib/sale-calc"
import { avg, pctOf, type DrillRow } from "@/services/salesManagement"
import type { DateRange } from "@/services/reports"

const pct = (v: number | null) => (v == null ? "—" : `${v}%`)

/** Docx §05: clicking a product category shows brand-wise, then model-wise sales. `categoryId` undefined = closed. */
export function SalesCategoryDrillDialog({
  orgId,
  range,
  categoryId,
  title,
  totalRevenue,
  onClose,
}: {
  orgId: string | undefined
  range: DateRange
  categoryId: string | null | undefined
  title: string
  totalRevenue: number
  onClose: () => void
}) {
  const { t } = useTranslation()
  const k = (key: string, opts?: Record<string, unknown>) => t(`reports.salesMgmt.${key}`, opts)
  const { data, isLoading, isError, refetch } = useSalesCategoryDrill(orgId, range, categoryId)
  const [open, setOpen] = useState<Set<string>>(new Set())
  const toggle = (key: string) => setOpen((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n })

  const cells = (r: DrillRow) => (
    <>
      <td className="px-2 py-1.5 text-right tabular-nums">{r.qty}</td>
      <td className="px-2 py-1.5 text-right tabular-nums">{formatCurrency(r.revenue)}</td>
      <td className="px-2 py-1.5 text-right tabular-nums">{(() => { const a = avg(r.revenue, r.qty); return a == null ? "—" : formatCurrency(a) })()}</td>
      <td className="px-2 py-1.5 text-right tabular-nums">{pct(pctOf(r.revenue, totalRevenue))}</td>
      <td className="px-2 py-1.5 text-right tabular-nums">{pct(r.grossMargin)}</td>
    </>
  )

  return (
    <Dialog open={categoryId !== undefined} onOpenChange={(o) => { if (!o) { setOpen(new Set()); onClose() } }}>
      <DialogContent className="max-w-2xl">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{k("drill.subtitle")}</DialogDescription>
        {isLoading ? (
          <Skeleton className="h-24 w-full" />
        ) : isError ? (
          <p className="text-sm text-danger">
            {t("reports.loadFailed")}{" "}
            <button type="button" className="underline" onClick={() => refetch()}>{t("common.retry")}</button>
          </p>
        ) : !data || data.length === 0 ? (
          <p className="text-sm text-text-muted">{k("drill.empty")}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[520px] text-sm">
              <thead className="text-xs text-text-muted">
                <tr>
                  <th className="px-2 py-1.5 text-left font-medium">{k("drill.brandModel")}</th>
                  <th className="px-2 py-1.5 text-right font-medium">{k("cols.qty")}</th>
                  <th className="px-2 py-1.5 text-right font-medium">{k("cols.revenue")}</th>
                  <th className="px-2 py-1.5 text-right font-medium">{k("cols.avgValue")}</th>
                  <th className="px-2 py-1.5 text-right font-medium">{k("cols.share")}</th>
                  <th className="px-2 py-1.5 text-right font-medium">{k("cols.gm")}</th>
                </tr>
              </thead>
              <tbody>
                {data.map((b) => {
                  const key = b.id ?? "none"
                  const isOpen = open.has(key)
                  return (
                    <Fragment key={key}>
                      <tr className="border-t border-border font-semibold">
                        <td className="px-2 py-1.5">
                          <button type="button" className="flex items-center gap-1 text-left" aria-expanded={isOpen} onClick={() => toggle(key)}>
                            {isOpen ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
                            {b.name ?? k("drill.noBrand")}
                          </button>
                        </td>
                        {cells(b)}
                      </tr>
                      {isOpen
                        ? b.models.map((m) => (
                            <tr key={`${key}-${m.id ?? "none"}`} className="text-text-muted">
                              <td className="px-2 py-1.5 pl-7">{m.name ?? k("drill.noModel")}</td>
                              {cells(m)}
                            </tr>
                          ))
                        : null}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
