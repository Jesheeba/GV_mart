import { useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { Inbox, Pencil, TriangleAlert } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { StatusDot } from "@/components/shared/StatusDot"
import { useProfile } from "@/hooks/useProfile"
import { useWarranties } from "@/hooks/useAmc"
import { useSettings } from "@/hooks/useMasters"
import { getIstNow } from "@/lib/ist"
import { AMC_STATUS_TONE } from "@/lib/amc-status"
import { formatDate } from "@/lib/formatDate"
import { cn } from "@/lib/utils"
import { canEditWarrantySerial } from "@/lib/warrantySerial"
import type { WarrantyListItem } from "@/services/amc"
import { ListToolbar } from "./ListToolbar"
import { WarrantySerialDialog } from "./WarrantySerialDialog"

// Warranties now get proactive quarterly scheduled visits too (next_service_date
// on warranties), so the table mirrors the AMC grid's Next svc column —
// Customer / Product / Serial no / Expiry / Next svc / Status.
const WARRANTY_GRID =
  "grid-cols-[minmax(130px,1.2fr)_minmax(110px,1.4fr)_minmax(90px,0.9fr)_minmax(90px,0.85fr)_minmax(90px,0.85fr)_minmax(90px,0.9fr)]"

function warrantyStatus(expiryDate: string, windowDays: number): "active" | "due_soon" | "expired" {
  // Both sides as date-only UTC midnights: expiryDate is a plain date, and
  // "today" must be the IST date (the server compares expiry_date to the IST date).
  const diffDays = (Date.parse(expiryDate) - Date.parse(getIstNow().date)) / 86_400_000
  if (diffDays < 0) return "expired"
  if (diffDays <= windowDays) return "due_soon"
  return "active"
}

export function WarrantyListPage() {
  const { t } = useTranslation()
  const { data: profile } = useProfile()
  const orgId = profile?.org_id
  const [search, setSearch] = useState("")

  const { data: settings } = useSettings(orgId)
  const windowDays = settings ? settings.amc_book_window_days : 15
  const warranties = useWarranties(orgId)

  const rows = useMemo(
    () => (warranties.data ?? []).map((w) => ({ ...w, computedStatus: warrantyStatus(w.expiry_date, windowDays) })),
    [warranties.data, windowDays]
  )

  const searchTerm = search.trim().toLowerCase()
  const filteredRows = useMemo(
    () =>
      rows.filter(
        (w) =>
          !searchTerm ||
          (w.customers?.name ?? "").toLowerCase().includes(searchTerm) ||
          (w.customers?.mobile ?? "").includes(searchTerm) ||
          (w.products?.name ?? "").toLowerCase().includes(searchTerm) ||
          (w.serial_no ?? "").toLowerCase().includes(searchTerm)
      ),
    [rows, searchTerm]
  )

  return (
    <div className="space-y-4 pt-2">
      <h1 className="text-2xl font-bold text-text">{t("nav.warranty")}</h1>

      <div className="overflow-hidden rounded-card border border-border bg-surface shadow-[0_1px_2px_rgba(26,26,26,.04),0_14px_30px_-22px_rgba(26,26,26,.16)]">
        <ListToolbar search={search} onSearch={setSearch} count={filteredRows.length} />

        <WarrantyTable
          rows={filteredRows}
          loading={warranties.isLoading}
          error={warranties.isError ? t("amc.list.loadFailed") : null}
          onRetry={() => warranties.refetch()}
          canEditSerial={canEditWarrantySerial(profile?.role)}
        />
      </div>
    </div>
  )
}

function WarrantyTable({
  rows,
  loading,
  error,
  onRetry,
  canEditSerial,
}: {
  rows: (WarrantyListItem & { computedStatus: string })[]
  loading: boolean
  error: string | null
  onRetry: () => void
  /** serial numbers S4: master / sales person add or edit the serial. */
  canEditSerial: boolean
}) {
  const { t } = useTranslation()
  const [editing, setEditing] = useState<WarrantyListItem | null>(null)
  const headers = [
    t("amc.list.customer"),
    t("amc.list.product"),
    t("amc.list.serialNo"),
    t("amc.list.expiry"),
    t("amc.list.nextSvc"),
    t("amc.list.status"),
  ]

  return (
    <div className="overflow-x-auto">
      <div className={cn("grid items-center border-y border-border bg-surface-alt px-[22px] py-[10px]", WARRANTY_GRID)}>
        {headers.map((h) => (
          <span key={h} className="text-[11px] font-semibold uppercase tracking-wide text-text-muted">
            {h}
          </span>
        ))}
      </div>

      {error ? (
        <div className="flex flex-col items-center gap-3 py-12 text-center">
          <TriangleAlert className="size-6 text-danger" />
          <p className="text-sm text-text-muted">{error}</p>
          <Button variant="outline" size="sm" onClick={onRetry}>
            {t("common.retry")}
          </Button>
        </div>
      ) : loading ? (
        Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className={cn("grid items-center border-b border-border px-[22px] py-[14px]", WARRANTY_GRID)}>
            {headers.map((h) => (
              <Skeleton key={h} className="h-4 w-3/4 max-w-32" />
            ))}
          </div>
        ))
      ) : rows.length === 0 ? (
        <div className="flex flex-col items-center gap-2 py-12 text-center">
          <Inbox className="size-6 text-text-muted" />
          <p className="text-sm text-text-muted">{t("amc.list.emptyWarranty")}</p>
        </div>
      ) : (
        rows.map((w) => (
          <div key={w.id} className={cn("grid items-center border-b border-border px-[22px] py-[14px] last:border-b-0 hover:bg-surface-alt", WARRANTY_GRID)}>
            <div className="leading-tight">
              <div className="text-[13px] font-semibold text-text">{w.customers?.name ?? "—"}</div>
              <div className="text-[11px] font-medium text-text-muted">{w.customers?.mobile ?? "—"}</div>
            </div>
            <span className="text-[13px] font-medium text-text">{w.products?.name ?? "—"}</span>
            {canEditSerial && !w.voided_at ? (
              w.serial_no ? (
                <button
                  type="button"
                  onClick={() => setEditing(w)}
                  aria-label={t("amc.serial.editFor", { serial: w.serial_no })}
                  className="inline-flex min-w-0 items-center gap-1.5 text-left text-[13px] font-medium tabular-nums text-text hover:text-accent"
                >
                  <span className="truncate">{w.serial_no}</span>
                  <Pencil className="size-3 shrink-0 text-text-muted" aria-hidden />
                </button>
              ) : (
                <button type="button" onClick={() => setEditing(w)} className="w-fit text-[13px] font-semibold text-accent hover:underline">
                  {t("amc.serial.add")}
                </button>
              )
            ) : (
              <span className="text-[13px] font-medium tabular-nums text-text">{w.serial_no ?? "—"}</span>
            )}
            <span className="text-[13px] font-medium tabular-nums text-text">{formatDate(w.expiry_date)}</span>
            <span className="text-[13px] font-medium tabular-nums text-text">{formatDate(w.next_service_date)}</span>
            <StatusDot tone={AMC_STATUS_TONE[w.computedStatus as keyof typeof AMC_STATUS_TONE] ?? "neutral"} label={t(`amc.status.${w.computedStatus}`)} />
          </div>
        ))
      )}
      {editing ? (
        <WarrantySerialDialog
          warranty={{ id: editing.id, serial_no: editing.serial_no, productName: editing.products?.name ?? "—", customerName: editing.customers?.name ?? "—" }}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </div>
  )
}
