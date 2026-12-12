import { Fragment, useState } from "react"
import { useTranslation } from "react-i18next"
import { ChevronDown, ChevronRight } from "lucide-react"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { cn } from "@/lib/utils"
import type { ServiceDrillBrand, ServiceDrillRow } from "@/services/serviceManagement"
import type { ServiceCell } from "./serviceProductColumns"

/** Service tab: a product category's brand rows, each opening to its model rows, with the table's current columns. */
export function ServiceCategoryDrillDialog({
  open,
  title,
  brands,
  cells,
  onClose,
}: {
  open: boolean
  title: string
  brands: ServiceDrillBrand[]
  cells: ServiceCell[]
  onClose: () => void
}) {
  const { t } = useTranslation()
  const k = (key: string) => t(`reports.serviceOverview.${key}`)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const toggle = (key: string) => setExpanded((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n })

  const tds = (r: ServiceDrillRow) => cells.map((c) => <td key={c.key} className="px-2 py-1.5 text-right tabular-nums">{c.render(r)}</td>)

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) { setExpanded(new Set()); onClose() } }}>
      <DialogContent className="max-w-3xl">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{k("drill.subtitle")}</DialogDescription>
        {brands.length === 0 ? (
          <p className="text-sm text-text-muted">{k("drill.empty")}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-sm">
              <thead className="text-xs text-text-muted">
                <tr>
                  <th className="px-2 py-1.5 text-left font-medium">{k("drill.brandModel")}</th>
                  {cells.map((c) => <th key={c.key} className="px-2 py-1.5 text-right font-medium">{c.header}</th>)}
                </tr>
              </thead>
              <tbody>
                {brands.map((b) => {
                  const key = b.id ?? "none"
                  const isOpen = expanded.has(key)
                  return (
                    <Fragment key={key}>
                      <tr className="border-t border-border font-semibold">
                        <td className="px-2 py-1.5">
                          <button type="button" className="flex items-center gap-1 text-left" aria-expanded={isOpen} onClick={() => toggle(key)}>
                            {isOpen ? <ChevronDown className="size-3.5" aria-hidden /> : <ChevronRight className="size-3.5" aria-hidden />}
                            <span className={cn(!b.name && "text-text-muted")}>{b.name ?? k("drill.noBrand")}</span>
                          </button>
                        </td>
                        {tds(b)}
                      </tr>
                      {isOpen
                        ? b.models.map((m) => (
                            <tr key={`${key}-${m.id ?? "none"}`} className="text-text-muted">
                              <td className="px-2 py-1.5 pl-7">{m.name ?? k("drill.noModel")}</td>
                              {tds(m)}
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
