import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Link } from "react-router-dom"
import { useQueryClient } from "@tanstack/react-query"
import { Pencil } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { ColumnPicker } from "@/components/shared/ColumnPicker"
import { useToast } from "@/components/ui/toast-context"
import { useColumnPrefs } from "@/hooks/useColumnPrefs"
import { useFeedbackList, useInactiveCustomers } from "@/hooks/useReports"
import { formatDate } from "@/lib/formatDate"
import {
  INACTIVE_SORTS,
  REASONS,
  listInactive,
  setCustomerInactivity,
  setRatingReason,
  type CustomerFilters,
  type InactiveRow,
  type InactiveSort,
  type Reason,
} from "@/services/customerReports"
import { rangeLabel, type DateRange } from "@/services/reports"
import { ExportButtons, ListState, Pager } from "./customerReportParts"

const cell = (row: InactiveRow, key: InactiveSort): string | null =>
  ({
    name: row.name,
    mobile: row.mobile,
    area: row.area || null,
    products: row.products,
    last_service: row.last_service,
    last_txn: row.last_txn,
    reason: row.reason,
    follow_up: row.follow_up,
  })[key]

/**
 * Report 2 inactive customer list: server-side paging + sorting on every column (≥15,000 customers), columns can be
 * shown / hidden / re-arranged, Inactivity Reason + Next Follow-up are editable (master, audited), CSV = the whole list.
 */
export function InactiveCustomerList({ range, filters, locale }: { range: DateRange; filters: CustomerFilters; locale: string }) {
  const { t } = useTranslation()
  const k = (key: string, o?: Record<string, unknown>) => t(`reports.customerReports.inactive.${key}`, o)
  const [sort, setSort] = useState<{ key: InactiveSort; desc: boolean }>({ key: "last_txn", desc: true })
  const [page, setPage] = useState(1)
  const [edit, setEdit] = useState<InactiveRow | null>(null)
  const prefs = useColumnPrefs<InactiveSort>("customerReports.inactiveList", INACTIVE_SORTS, INACTIVE_SORTS)
  const q = useInactiveCustomers(range, filters, sort.key, sort.desc, page)
  const shown = prefs.ordered.filter((c) => prefs.isVisible(c))
  const isDate = (c: InactiveSort) => c === "last_service" || c === "last_txn" || c === "follow_up"
  const show = (row: InactiveRow, c: InactiveSort) => {
    const v = cell(row, c)
    if (c === "name") return <Link to={`/admin/customers/${row.customer_id}`} className="font-medium text-text hover:text-accent">{row.name}</Link>
    return v == null ? "–" : isDate(c) ? formatDate(v) : v
  }
  // CSV = every inactive customer in the current sort (one call, up to 20,000 rows)
  const exportAll = async () => {
    const all = await listInactive(range, filters, sort.key, sort.desc, 1, 20000)
    return { headers: shown.map((c) => k(`cols.${c}`)), rows: all.rows.map((r) => shown.map((c) => cell(r, c))) }
  }

  return (
    <section className="space-y-2" aria-labelledby="inactive-list-title">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="inactive-list-title" className="text-sm font-semibold text-text">{k("title")}</h3>
        <div className="flex flex-wrap gap-1">
          <ColumnPicker
            options={prefs.ordered.map((c) => ({ key: c, label: k(`cols.${c}`) }))}
            visible={prefs.visible}
            onToggle={prefs.toggle}
            onMove={prefs.move}
            onReset={prefs.reset}
          />
          <ExportButtons report="inactiveCustomers" range={range} filters={filters} table={exportAll} />
        </div>
      </div>
      <ListState loading={q.isLoading} error={q.isError} empty={!!q.data && q.data.count === 0} onRetry={() => q.refetch()} />
      {q.data && q.data.count > 0 ? (
        <>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-left text-xs text-text-muted">
                  {shown.map((c) => {
                    const active = sort.key === c
                    return (
                      <th key={c} scope="col" aria-sort={active ? (sort.desc ? "descending" : "ascending") : "none"} className="py-1.5 pr-3 font-medium">
                        <button
                          type="button"
                          className="hover:text-text"
                          onClick={() => {
                            setSort(active ? { key: c, desc: !sort.desc } : { key: c, desc: isDate(c) })
                            setPage(1)
                          }}
                        >
                          {k(`cols.${c}`)}
                          {active ? (sort.desc ? " ↓" : " ↑") : ""}
                        </button>
                      </th>
                    )
                  })}
                  <th scope="col" className="py-1.5 print:hidden"><span className="sr-only">{k("edit")}</span></th>
                </tr>
              </thead>
              <tbody>
                {q.data.rows.map((r) => (
                  <tr key={r.customer_id} className="border-b border-border/60">
                    {shown.map((c) => (
                      <td key={c} className="py-1.5 pr-3">{show(r, c)}</td>
                    ))}
                    <td className="py-1.5 print:hidden">
                      <Button type="button" size="sm" variant="ghost" onClick={() => setEdit(r)} aria-label={k("editFor", { name: r.name })}>
                        <Pencil className="size-3.5" />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager page={page} count={q.data.count} pageSize={q.data.pageSize} onPage={setPage} />
        </>
      ) : null}
      <p className="text-xs text-text-muted">{k("hint", { range: rangeLabel(range, locale) })}</p>
      <InactivityEditDialog row={edit} onClose={() => setEdit(null)} />
    </section>
  )
}

function InactivityEditDialog({ row, onClose }: { row: InactiveRow | null; onClose: () => void }) {
  const { t } = useTranslation()
  const k = (key: string, o?: Record<string, unknown>) => t(`reports.customerReports.inactive.${key}`, o)
  const qc = useQueryClient()
  const { toast } = useToast()
  const [reason, setReason] = useState("")
  const [followUp, setFollowUp] = useState("")
  const [saving, setSaving] = useState(false)
  const [forId, setForId] = useState<string | null>(null)
  if (row && forId !== row.customer_id) {
    setForId(row.customer_id)
    setReason(row.reason ?? "")
    setFollowUp(row.follow_up ?? "")
  }
  const save = async () => {
    if (!row) return
    setSaving(true)
    try {
      await setCustomerInactivity(row.customer_id, reason.trim(), followUp || null)
      await qc.invalidateQueries({ queryKey: ["reports", "customerReports", "inactive"] })
      toast.success(k("saved"))
      setForId(null)
      onClose()
    } catch {
      toast.error(k("saveFailed"))
    } finally {
      setSaving(false)
    }
  }
  return (
    <Dialog
      open={!!row}
      onOpenChange={(o) => {
        if (!o) {
          setForId(null)
          onClose()
        }
      }}
    >
      <DialogContent className="max-w-md">
        <DialogTitle>{k("editTitle")}</DialogTitle>
        <DialogDescription>{row?.name}</DialogDescription>
        <div className="space-y-3">
          <label className="block space-y-1 text-sm text-text">
            <span>{k("cols.reason")}</span>
            <Input value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} />
          </label>
          <label className="block space-y-1 text-sm text-text">
            <span>{k("cols.follow_up")}</span>
            <Input type="date" value={followUp} onChange={(e) => setFollowUp(e.target.value)} />
          </label>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>{t("common.cancel")}</Button>
            <Button type="button" disabled={saving} onClick={save}>{t("common.save")}</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** 6B / 6D feedback rows; a low rating (≤3★) gets the dissatisfaction reason dropdown (Section 0 decision 15). */
export function FeedbackListDialog({ open, range, filters, locale, onClose }: {
  open: { by: { stars?: number; reason?: Reason | "none" }; title: string } | null
  range: DateRange
  filters: CustomerFilters
  locale: string
  onClose: () => void
}) {
  const { t } = useTranslation()
  const k = (key: string) => t(`reports.customerReports.r6.${key}`)
  const qc = useQueryClient()
  const { toast } = useToast()
  const [page, setPage] = useState(1)
  const q = useFeedbackList(open?.by ?? null, range, filters, page)
  const close = () => {
    setPage(1)
    onClose()
  }
  const change = async (ratingId: string, v: string) => {
    try {
      await setRatingReason(ratingId, v === "" ? null : (v as Reason))
      await qc.invalidateQueries({ queryKey: ["reports", "customerReports"] })
    } catch {
      toast.error(t("reports.customerReports.inactive.saveFailed"))
    }
  }
  return (
    <Dialog open={!!open} onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-w-3xl">
        <DialogTitle>{open?.title}</DialogTitle>
        <DialogDescription>{rangeLabel(range, locale)}</DialogDescription>
        <ListState loading={q.isLoading} error={q.isError} empty={!!q.data && q.data.count === 0} onRetry={() => q.refetch()} />
        {q.data && q.data.count > 0 ? (
          <>
            <ul className="divide-y divide-border">
              {q.data.rows.map((r) => (
                <li key={r.rating_id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                  <div className="min-w-0">
                    <Link to={`/admin/customers/${r.customer_id}`} className="font-medium text-text hover:text-accent">{r.customer_name}</Link>
                    <span className="ml-2 text-xs text-text-muted">{r.stars} ★ · {formatDate(r.created_at)}</span>
                    {r.review ? <p className="truncate text-xs text-text-muted">{r.review}</p> : null}
                  </div>
                  {r.stars <= 3 ? (
                    <select
                      value={r.reason ?? ""}
                      onChange={(e) => change(r.rating_id, e.target.value)}
                      aria-label={`${k("reason")} · ${r.customer_name}`}
                      className="h-8 rounded-lg border border-border bg-surface px-2 text-xs text-text outline-none"
                    >
                      <option value="">{k("reasons.none")}</option>
                      {REASONS.map((x) => <option key={x} value={x}>{k(`reasons.${x}`)}</option>)}
                    </select>
                  ) : null}
                </li>
              ))}
            </ul>
            <Pager page={page} count={q.data.count} pageSize={q.data.pageSize} onPage={setPage} />
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
