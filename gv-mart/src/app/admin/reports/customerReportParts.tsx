import { useMemo, useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { Link } from "react-router-dom"
import { ChevronLeft, ChevronRight, Download, Loader2, Printer } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { ColumnPicker } from "@/components/shared/ColumnPicker"
import { useToast } from "@/components/ui/toast-context"
import { useColumnPrefs } from "@/hooks/useColumnPrefs"
import { useReportCustomers } from "@/hooks/useReports"
import { exportReport, type CustomerFilters, type FilterOptions } from "@/services/customerReports"
import { rangeLabel, type DateRange } from "@/services/reports"

// Shared pieces of the Customer Dashboard + Customer Reports tabs (customer-reports.md).

export const NOT_SET = ""

export function Pager({ page, count, pageSize, onPage }: { page: number; count: number; pageSize: number; onPage: (p: number) => void }) {
  const { t } = useTranslation()
  const pages = Math.max(1, Math.ceil(count / pageSize))
  return (
    <div className="flex items-center justify-between gap-2 text-xs text-text-muted print:hidden">
      <span>{t("reports.customerDashboard.pageOf", { page, pages, count })}</span>
      <div className="flex gap-1">
        <Button size="sm" variant="ghost" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label={t("reports.customerDashboard.prevPage")}>
          <ChevronLeft className="size-4" />
        </Button>
        <Button size="sm" variant="ghost" disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label={t("reports.customerDashboard.nextPage")}>
          <ChevronRight className="size-4" />
        </Button>
      </div>
    </div>
  )
}

export function ListState({ loading, error, empty, onRetry }: { loading: boolean; error: boolean; empty: boolean; onRetry: () => void }) {
  const { t } = useTranslation()
  if (loading) return <Loader2 className="mx-auto size-5 animate-spin text-text-muted" aria-label={t("common.loading")} />
  if (error)
    return (
      <p role="alert" className="text-sm text-danger">
        {t("reports.loadFailed")}{" "}
        <button type="button" className="underline" onClick={onRetry}>
          {t("common.retry")}
        </button>
      </p>
    )
  if (empty) return <p className="text-sm text-text-muted">{t("reports.customerDashboard.emptyList")}</p>
  return null
}

/** A number that opens the customers behind it (spec: every number → customer list → profile). */
export function CountButton({ n, label, onOpen, locale }: { n: number; label: string; onOpen: () => void; locale: string }) {
  const { t } = useTranslation()
  return (
    <button
      type="button"
      onClick={onOpen}
      className="font-semibold text-accent tabular-nums underline-offset-2 hover:underline focus-visible:ring-3 focus-visible:ring-ring/30 focus-visible:outline-none"
      aria-label={t("reports.customerDashboard.openList", { name: label })}
    >
      {n.toLocaleString(locale)}
    </button>
  )
}

export type ListOpen = { keys: string[]; title: string } | null

/** Paged customers holding every key in `open.keys`; its total equals the number that was clicked. */
export function CustomerKeysDialog({ open, range, filters, locale, onClose }: { open: ListOpen; range: DateRange; filters: CustomerFilters; locale: string; onClose: () => void }) {
  const [page, setPage] = useState(1)
  const q = useReportCustomers(open?.keys ?? null, range, filters, page)
  const close = () => {
    setPage(1)
    onClose()
  }
  return (
    <Dialog open={!!open} onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-w-2xl">
        <DialogTitle>{open?.title}</DialogTitle>
        <DialogDescription>{rangeLabel(range, locale)}</DialogDescription>
        <ListState loading={q.isLoading} error={q.isError} empty={!!q.data && q.data.count === 0} onRetry={() => q.refetch()} />
        {q.data && q.data.count > 0 ? (
          <>
            <ul className="divide-y divide-border">
              {q.data.rows.map((c) => {
                const area = (c.addresses.find((a) => a.is_primary) ?? c.addresses[0])?.area
                return (
                  <li key={c.id}>
                    <Link to={`/admin/customers/${c.id}`} className="flex items-center justify-between gap-3 py-2 text-sm hover:text-accent">
                      <span className="font-medium text-text">{c.name}</span>
                      <span className="text-xs text-text-muted">{[c.mobile, area].filter(Boolean).join(" · ")}</span>
                    </Link>
                  </li>
                )
              })}
            </ul>
            <Pager page={page} count={q.data.count} pageSize={q.data.pageSize} onPage={setPage} />
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

type ExportTable = { headers: string[]; rows: (string | number | null)[][] }

/** CSV + Print buttons; both log the export first (spec: log exports) and use the current filters. */
export function ExportButtons({ report, range, filters, table }: {
  report: string
  range: DateRange
  filters: CustomerFilters
  /** what the CSV holds; may fetch first (the inactive list exports every row, not just the page) */
  table: () => ExportTable | Promise<ExportTable>
}) {
  const { t } = useTranslation()
  const { toast } = useToast()
  const [busy, setBusy] = useState(false)
  const run = async (format: "csv" | "print") => {
    setBusy(true)
    try {
      await exportReport(report, format, range, filters, format === "csv" ? await table() : null)
    } catch {
      toast.error(t("reports.customerReports.exportFailed"))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex gap-1 print:hidden">
      <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => run("csv")}>
        <Download className="size-4" />
        {t("reports.customerReports.exportCsv")}
      </Button>
      <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => run("print")}>
        <Printer className="size-4" />
        {t("reports.customerReports.print")}
      </Button>
    </div>
  )
}

export type Column<R, K extends string> = {
  key: K
  label: string
  /** sort + CSV value */
  value: (row: R) => string | number | null
  /** cell content (default: the value) */
  render?: (row: R) => ReactNode
  numeric?: boolean
}

/**
 * Table with every column sortable, columns that can be shown / hidden / re-arranged (saved per admin), and CSV / print
 * export of what is shown (spec "Tables"). Rows are small aggregates already in memory, so sorting is client-side.
 */
export function ReportTable<R, K extends string>({ id, title, columns, rows, rowKey, range, filters, footer }: {
  id: string
  title: string
  columns: Column<R, K>[]
  rows: R[]
  rowKey: (row: R) => string
  range: DateRange
  filters: CustomerFilters
  footer?: ReactNode
}) {
  const { t } = useTranslation()
  const allKeys = useMemo(() => columns.map((c) => c.key), [columns])
  const prefs = useColumnPrefs<K>(`customerReports.${id}`, allKeys, allKeys)
  const [sort, setSort] = useState<{ key: K; desc: boolean } | null>(null)
  const byKey = new Map(columns.map((c) => [c.key, c]))
  const shown = prefs.ordered.filter((k) => prefs.isVisible(k)).map((k) => byKey.get(k)!).filter(Boolean)
  const sorted = useMemo(() => {
    if (!sort) return rows
    const col = columns.find((c) => c.key === sort.key)
    if (!col) return rows
    return [...rows].sort((a, b) => {
      const x = col.value(a)
      const y = col.value(b)
      if (x == null && y == null) return 0
      if (x == null) return 1 // empty last either way
      if (y == null) return -1
      const c = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y))
      return sort.desc ? -c : c
    })
  }, [rows, columns, sort])
  const table = () => ({ headers: shown.map((c) => c.label), rows: sorted.map((r) => shown.map((c) => c.value(r))) })

  return (
    <section className="space-y-2" aria-labelledby={`${id}-title`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={`${id}-title`} className="text-sm font-semibold text-text">{title}</h3>
        <div className="flex flex-wrap gap-1">
          <ColumnPicker
            options={prefs.ordered.map((k) => ({ key: k, label: byKey.get(k)?.label ?? k }))}
            visible={prefs.visible}
            onToggle={prefs.toggle}
            onMove={prefs.move}
            onReset={prefs.reset}
          />
          <ExportButtons report={id} range={range} filters={filters} table={table} />
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border text-left text-xs text-text-muted">
              {shown.map((c) => {
                const active = sort?.key === c.key
                return (
                  <th key={c.key} scope="col" aria-sort={active ? (sort!.desc ? "descending" : "ascending") : "none"} className={c.numeric ? "py-1.5 pr-3 text-right font-medium" : "py-1.5 pr-3 font-medium"}>
                    <button
                      type="button"
                      className="hover:text-text"
                      onClick={() => setSort(active ? { key: c.key, desc: !sort!.desc } : { key: c.key, desc: !!c.numeric })}
                    >
                      {c.label}
                      {active ? (sort!.desc ? " ↓" : " ↑") : ""}
                    </button>
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {sorted.length === 0 ? (
              <tr>
                <td colSpan={shown.length} className="py-3 text-text-muted">{t("reports.customerReports.noData")}</td>
              </tr>
            ) : (
              sorted.map((r) => (
                <tr key={rowKey(r)} className="border-b border-border/60">
                  {shown.map((c) => (
                    <td key={c.key} className={c.numeric ? "py-1.5 pr-3 text-right tabular-nums" : "py-1.5 pr-3"}>
                      {c.render ? c.render(r) : (c.value(r) ?? "–")}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
          {footer}
        </table>
      </div>
    </section>
  )
}

/** Area / Product / Customer Type / Source / Customer Status (spec common filters; the app has no branches). */
export function CustomerFiltersBar({ value, onChange, options }: { value: CustomerFilters; onChange: (f: CustomerFilters) => void; options: FilterOptions | undefined }) {
  const { t } = useTranslation()
  const k = (key: string) => t(`reports.customerReports.filters.${key}`)
  const set = (key: keyof CustomerFilters, v: string) => {
    const next = { ...value }
    if (v === "__all") delete next[key]
    else (next as Record<string, string>)[key] = v
    onChange(next)
  }
  const select = (key: keyof CustomerFilters, options: { value: string; label: string }[], withNotSet = true) => (
    <label className="flex flex-col gap-0.5 text-xs text-text-muted">
      {k(key)}
      <select
        value={value[key] ?? "__all"}
        onChange={(e) => set(key, e.target.value)}
        className="h-8 min-w-32 rounded-lg border border-border bg-surface px-2 text-xs text-text outline-none"
      >
        <option value="__all">{k("all")}</option>
        {withNotSet ? <option value={NOT_SET}>{t("common.notSet")}</option> : null}
        {options.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
    </label>
  )
  const active = Object.keys(value).length > 0
  return (
    <div className="flex flex-wrap items-end gap-2 print:hidden" role="group" aria-label={k("title")}>
      {select("area", (options?.areas ?? []).map((a) => ({ value: a, label: a })))}
      {select("product", (options?.categories ?? []).map((c) => ({ value: c.id, label: c.name })), false)}
      {select("customer_type", (options?.types ?? []).map((v) => ({ value: v, label: t(`customers.filters.${v}`, { defaultValue: v }) })))}
      {select("source", (options?.sources ?? []).map((v) => ({ value: v, label: t(`leads.source.${v}`, { defaultValue: v }) })))}
      {select("status", [{ value: "active", label: k("active") }, { value: "inactive", label: k("inactive") }], false)}
      {active ? (
        <Button type="button" variant="ghost" size="sm" onClick={() => onChange({})}>
          {k("clear")}
        </Button>
      ) : null}
    </div>
  )
}
