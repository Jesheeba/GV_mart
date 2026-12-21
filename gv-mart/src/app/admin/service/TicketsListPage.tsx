import { useMemo, useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { ticketRef } from "@/lib/docRefs"
import { useNavigate, useSearchParams } from "react-router-dom"
import { CalendarClock, Inbox, LayoutGrid, Plus, Repeat, Star, Table2, TriangleAlert } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { useProfile } from "@/hooks/useProfile"
import { useCompletedTicketExtras, useRepeatComplaintCustomers, useTicketsList } from "@/hooks/useService"
import type { TicketFiltersInput, TicketListItem } from "@/services/service"
import {
  DEFAULT_AMC_ASSIGN_WINDOW_DAYS,
  PRIMARY_FILTERS,
  countByPrimaryFilter,
  filterRaisedInRange,
  filterTickets,
  isMissingProduct,
  parsePeriodParams,
  parsePrimaryFilter,
  withPeriodParams,
  type PrimaryFilter,
} from "@/lib/ticketFilters"
import { defaultPeriodValue, periodToRange, rangeLabel, type PeriodValue } from "@/services/reports"
import { PeriodFilter } from "@/app/admin/reports/PeriodFilter"
import { useSettings } from "@/hooks/useMasters"
import { cn } from "@/lib/utils"
import { formatCurrency } from "@/lib/sale-calc"
import { summarizeCompletedTicket, type CompletedSummary } from "@/lib/completedTicketSummary"
import { cancelledTicketCells } from "@/lib/cancelledTicketCells"
import { formatShortDate, formatShortDateTime } from "@/lib/formatDate"
import { SlaCountdown } from "./SlaCountdown"
import { ChannelBadge, PriorityText, TicketTypeBadge } from "./TicketBadges"
import { TicketsKanban } from "./TicketsKanban"

// Matches the design's 8-column table grid (design-template-decoded.html line 964):
// Ticket / Customer / Complaint / Type / Prio / Technician / Appointment / SLA.
const TABLE_GRID_COLS =
  "grid-cols-[minmax(90px,0.95fr)_minmax(150px,1.5fr)_minmax(140px,1.5fr)_minmax(70px,0.8fr)_minmax(70px,0.6fr)_minmax(110px,1.1fr)_minmax(120px,1.1fr)_minmax(100px,1fr)]"
// Completed chip (build-docs/features/service-completed-columns.md):
// Ticket / Customer / Type / Technician / Rating / Google review / Bill / Productivity.
// Cancelled chip: Ticket / Customer / Type / Product / Reason / Cancelled by / Cancelled on
// (no Technician: cancelling clears the appointment's technician).
const CANCELLED_GRID_COLS =
  "grid-cols-[minmax(90px,0.9fr)_minmax(150px,1.5fr)_minmax(70px,0.8fr)_minmax(120px,1.2fr)_minmax(160px,2fr)_minmax(110px,1.1fr)_minmax(120px,1fr)]"
const COMPLETED_GRID_COLS =
  "grid-cols-[minmax(90px,0.9fr)_minmax(150px,1.6fr)_minmax(70px,0.8fr)_minmax(110px,1.1fr)_minmax(70px,0.6fr)_minmax(120px,0.9fr)_minmax(130px,1.2fr)_minmax(100px,0.8fr)]"

// Everything this page fetches gets partitioned client-side (see
// src/lib/ticketFilters.ts), so the server-side status filter is never used
// here — that keeps the chip counts accurate no matter which tab is active,
// instead of only being accurate for whichever status the last request
// happened to narrow to.
const NO_SERVER_FILTERS: TicketFiltersInput = {}

const FILTER_LABEL_KEYS: Record<PrimaryFilter, string> = {
  all: "service.filters.all",
  overdue: "service.quickFilters.overdue",
  unassigned: "service.quickFilters.unassigned",
  pending: "service.quickFilters.pending",
  cancelled: "service.status.cancelled",
  completed: "service.status.completed",
}

export function TicketsListPage() {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const { data: profile } = useProfile()
  const orgId = profile?.org_id

  const [view, setView] = useState<"table" | "kanban">("table")
  // Links (e.g. Reports > Service Overview) can open the page pre-filtered: ?filter=<primary filter>&rework=1
  const [searchParams, setSearchParams] = useSearchParams()
  // Time filter by raised date (2026-12-19). Lives in the URL (?period=…) so Back from a ticket keeps it;
  // no period params = All time, which is also what ?filter= links from Reports open on.
  const period = useMemo(() => parsePeriodParams(searchParams), [searchParams])
  const setPeriod = (next: PeriodValue | null) => setSearchParams((prev) => withPeriodParams(prev, next), { replace: true })
  // Status chip and Rework also live in the URL (2026-12-19), so Back from a ticket restores the whole view.
  const primaryFilter: PrimaryFilter = parsePrimaryFilter(searchParams.get("filter")) ?? "pending"
  const reworkOnly = searchParams.get("rework") === "1"
  const setParam = (key: string, value: string | null) =>
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        if (value === null) next.delete(key)
        else next.set(key, value)
        return next
      },
      { replace: true }
    )
  const setPrimaryFilter = (f: PrimaryFilter) => setParam("filter", f === "pending" ? null : f)
  const setReworkOnly = (on: boolean) => setParam("rework", on ? "1" : null)
  // Independent toggles — AND with the primary filter instead of being
  // mutually exclusive with it. `repeatOnly` surfaces the same
  // repeat-customer set this page already used for row badges as a
  // selectable filter too (2026-10-28 proposal — see PHASE2_PROPOSALS.md
  // for retiring the separate Complaints tab's own "Repeat Complaint" view
  // in favor of this; Complaints itself is untouched here).
  const [missingProductOnly, setMissingProductOnly] = useState(false)
  const [repeatOnly, setRepeatOnly] = useState(false)

  const { data: rows, isLoading, isError, refetch } = useTicketsList(orgId, NO_SERVER_FILTERS)
  const { data: repeatCustomers } = useRepeatComplaintCustomers(orgId)
  // AMC visits beyond this many days are not "waiting for a technician" yet (settings.amc_assign_window_days)
  const { data: orgSettings } = useSettings(orgId)
  const amcWindowDays = (orgSettings as { amc_assign_window_days?: number } | undefined)?.amc_assign_window_days ?? DEFAULT_AMC_ASSIGN_WINDOW_DAYS

  const range = period ? periodToRange(period) : null
  const allRows = useMemo(() => {
    const loaded = rows ?? []
    return range ? filterRaisedInRange(loaded, range) : loaded
    // range is rebuilt each render; its two strings are the real dependency
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, range?.from, range?.to])
  const now = Date.now()

  // Chip counts and the visible list come from the same predicates
  // (ticketFilters.ts), so a chip's number always equals its list length.
  const counts = countByPrimaryFilter(allRows, now, amcWindowDays)
  const missingProductCount = allRows.filter(isMissingProduct).length

  const repeatFilteredRows = useMemo(
    () => filterTickets(allRows, primaryFilter, now, { missingProductOnly, windowDays: amcWindowDays }),
    [allRows, primaryFilter, missingProductOnly, now, amcWindowDays]
  )
  const visibleRows = repeatFilteredRows
    .filter((r) => !repeatOnly || repeatCustomers?.has(r.customer_id))
    .filter((r) => !reworkOnly || r.type === "rework")
  // Completed table only: rating, Google review, bill and productivity per ticket (one extra read).
  const completedMode = view === "table" && primaryFilter === "completed"
  const extras = useCompletedTicketExtras(
    completedMode ? visibleRows.map((r) => r.id) : [],
    completedMode ? [...new Set(visibleRows.flatMap((r) => (r.invoice_id ? [r.invoice_id] : [])))] : [],
    completedMode
  )
  const completedSummaries = useMemo(() => {
    if (!extras.data) return null
    const s = (orgSettings ?? {}) as {
      review_link_min_stars?: number
      review_incentives_enabled?: boolean
      review_time_allowance_minutes?: number
      enquiry_time_allowance_minutes?: number
    }
    const settings = {
      reviewLinkMinStars: Number(s.review_link_min_stars ?? 5),
      reviewAllowanceMinutes: s.review_incentives_enabled ? (s.review_time_allowance_minutes ?? 0) : 0,
      enquiryAllowanceMinutes: s.enquiry_time_allowance_minutes ?? 0,
    }
    const invoices = new Map(extras.data.invoices.map((i) => [i.id, i]))
    const map = new Map<string, CompletedSummary>()
    for (const r of rows ?? []) {
      if (r.status !== "completed") continue
      const visits = extras.data.visits.filter((v) => v.ticket_id === r.id)
      map.set(r.id, summarizeCompletedTicket(r, visits, r.invoice_id ? invoices.get(r.invoice_id) : null, settings))
    }
    return map
  }, [extras.data, rows, orgSettings])
  const reworkCount = allRows.filter((r) => r.type === "rework").length
  const repeatCount = allRows.filter((r) => repeatCustomers?.has(r.customer_id)).length

  const hasActiveFilters = primaryFilter !== "pending" || missingProductOnly || repeatOnly || reworkOnly || period !== null
  function clearAllFilters() {
    setSearchParams(new URLSearchParams(), { replace: true }) // period, status chip and rework
    setMissingProductOnly(false)
    setRepeatOnly(false)
  }

  return (
    <div className="space-y-4 pt-2">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-text">{t("nav.service")}</h1>
          <p className="text-sm font-medium text-text-muted">
            {isLoading
              ? t("service.subtitle")
              : range
                ? t("service.statsPeriod", {
                    range: rangeLabel(range, i18n.language === "ta" ? "ta-IN" : "en-IN"),
                    count: counts.all,
                    open: counts.pending,
                    overdue: counts.overdue,
                  })
                : t("service.stats", { open: counts.pending, overdue: counts.overdue })}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex gap-[3px] rounded-full border border-border bg-surface p-1">
            <button
              type="button"
              onClick={() => setView("table")}
              aria-pressed={view === "table"}
              title={t("service.view.table")}
              className={cn(
                "flex items-center gap-1.5 rounded-full px-3.5 py-[7px] text-xs font-semibold transition-colors",
                view === "table" ? "bg-ink text-white" : "text-text-muted"
              )}
            >
              <Table2 className="size-3.5" /> {t("service.view.table")}
            </button>
            <button
              type="button"
              onClick={() => setView("kanban")}
              aria-pressed={view === "kanban"}
              title={t("service.view.kanban")}
              className={cn(
                "flex items-center gap-1.5 rounded-full px-3.5 py-[7px] text-xs font-semibold transition-colors",
                view === "kanban" ? "bg-ink text-white" : "text-text-muted"
              )}
            >
              <LayoutGrid className="size-3.5" /> {t("service.view.kanban")}
            </button>
          </div>
          <button
            type="button"
            onClick={() => navigate("/admin/service/appointments")}
            className="flex items-center gap-2 rounded-full border border-border bg-surface px-4 py-2.5 text-sm font-bold text-text"
          >
            <CalendarClock className="size-4" />
            {t("service.appointments.title")}
          </button>
          <Button onClick={() => navigate("/admin/service/new")}>
            <Plus className="size-3.5" />
            {t("service.newComplaint.title")}
          </Button>
        </div>
      </div>

      <PeriodFilter
        label={t("service.periodLabel")}
        value={period ?? defaultPeriodValue()}
        onChange={setPeriod}
        modes={["day", "week", "month", "year", "range"]}
        all={{ active: period === null, onSelect: () => setPeriod(null) }}
      />

      <div className="flex flex-wrap items-center gap-2.5">
        {PRIMARY_FILTERS.map((f) =>
          f === "overdue" ? (
            <button
              key={f}
              type="button"
              onClick={() => setPrimaryFilter(f)}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full bg-[#FCEAEA] px-[15px] py-2 text-xs font-semibold text-danger",
                primaryFilter === f ? "outline outline-2 outline-danger" : ""
              )}
            >
              <span className="size-1.5 rounded-full bg-danger" />
              {t("service.quickFilters.overdue")} · {counts.overdue}
            </button>
          ) : (
            <QuickFilterChip key={f} active={primaryFilter === f} onClick={() => setPrimaryFilter(f)}>
              {t(FILTER_LABEL_KEYS[f])} · {counts[f]}
            </QuickFilterChip>
          )
        )}

        <span className="mx-0.5 h-5 w-px bg-border" aria-hidden="true" />

        <QuickFilterChip active={missingProductOnly} onClick={() => setMissingProductOnly((v) => !v)}>
          {t("service.quickFilters.missingProduct")} · {missingProductCount}
        </QuickFilterChip>

        <QuickFilterChip active={repeatOnly} onClick={() => setRepeatOnly((v) => !v)}>
          <span className="inline-flex items-center gap-1.5">
            <Repeat className="size-3" />
            {t("service.quickFilters.repeat")} · {repeatCount}
          </span>
        </QuickFilterChip>

        <QuickFilterChip active={reworkOnly} onClick={() => setReworkOnly(!reworkOnly)}>
          {t("service.quickFilters.rework")} · {reworkCount}
        </QuickFilterChip>

        {hasActiveFilters ? (
          <Button size="sm" variant="ghost" onClick={clearAllFilters}>
            {t("service.filters.clear")}
          </Button>
        ) : null}
      </div>

      {range && !isLoading && !isError && visibleRows.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-card border border-border bg-surface py-12 text-center">
          <Inbox className="size-6 text-text-muted" />
          <p className="text-sm text-text-muted">{t("service.emptyPeriod")}</p>
          <Button variant="outline" size="sm" onClick={() => setPeriod(null)}>
            {t("service.showAllTime")}
          </Button>
        </div>
      ) : view === "table" ? (
        <TicketsTable
          rows={visibleRows}
          loading={isLoading}
          error={isError ? t("service.loadFailed") : null}
          onRetry={() => refetch()}
          onRowClick={(r) => navigate(`/admin/service/${r.id}`)}
          repeatCustomers={repeatCustomers}
          completed={completedMode ? { summaries: completedSummaries, loading: extras.isLoading } : undefined}
          cancelledMode={primaryFilter === "cancelled"}
        />
      ) : (
        <TicketsKanban
          rows={visibleRows}
          loading={isLoading}
          error={isError ? t("service.loadFailed") : null}
          onRetry={() => refetch()}
          onCardClick={(r) => navigate(`/admin/service/${r.id}`)}
          repeatCustomers={repeatCustomers}
        />
      )}
    </div>
  )
}

function QuickFilterChip({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "rounded-full border border-border px-[15px] py-2 text-xs font-bold transition-colors",
        active ? "bg-ink text-white" : "bg-surface text-ink"
      )}
    >
      {children}
    </button>
  )
}

// Bespoke grid table (not the shared <DataTable>) — the design's column
// widths are fractional CSS-grid tracks (design line 964), which a real
// <table> element can't express; this mirrors the grid-div pattern already
// used for OwnerDashboard's "Recent Tickets" panel.
function TicketsTable({
  rows,
  loading,
  error,
  onRetry,
  onRowClick,
  repeatCustomers,
  completed,
  cancelledMode = false,
}: {
  rows: TicketListItem[]
  loading: boolean
  error: string | null
  onRetry: () => void
  onRowClick: (row: TicketListItem) => void
  repeatCustomers?: Set<string>
  /** Set only for the Completed chip: swaps booking columns for result columns. */
  completed?: { summaries: Map<string, CompletedSummary> | null; loading: boolean }
  /** Cancelled chip: swaps booking columns for who/why/when it was cancelled. */
  cancelledMode?: boolean
}) {
  const { t } = useTranslation()
  const gridCols = cancelledMode ? CANCELLED_GRID_COLS : completed ? COMPLETED_GRID_COLS : TABLE_GRID_COLS

  const headers = cancelledMode
    ? [
        t("service.table.ticket"),
        t("service.table.customer"),
        t("service.table.type"),
        t("service.table.product"),
        t("service.table.cancellationReason"),
        t("service.table.cancelledBy"),
        t("service.table.cancelledOn"),
      ]
    : completed
    ? [
        t("service.table.ticket"),
        t("service.table.customer"),
        t("service.table.type"),
        t("service.table.technician"),
        t("service.table.rating"),
        t("service.table.googleReview"),
        t("service.table.bill"),
        t("service.table.productivity"),
      ]
    : [
        t("service.table.ticket"),
        t("service.table.customer"),
        t("service.table.complaint"),
        t("service.table.type"),
        t("service.table.priority"),
        t("service.table.technician"),
        t("service.table.appointment"),
        t("service.table.sla"),
      ]

  return (
    <div className="overflow-x-auto rounded-card border border-border bg-surface shadow-[0_1px_2px_rgba(26,26,26,.04),0_14px_30px_-22px_rgba(26,26,26,.16)]">
      <div className={cn("grid items-center border-b border-border bg-surface-alt px-[22px] py-[11px]", gridCols)}>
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
          <div key={i} className={cn("grid items-center border-b border-border px-[22px] py-[14px]", gridCols)}>
            {headers.map((h) => (
              <Skeleton key={h} className="h-4 w-3/4 max-w-32" />
            ))}
          </div>
        ))
      ) : rows.length === 0 ? (
        <div className="flex flex-col items-center gap-2 py-12 text-center">
          <Inbox className="size-6 text-text-muted" />
          <p className="text-sm text-text-muted">{t("service.empty")}</p>
        </div>
      ) : (
        rows.map((r) => (
          <div
            key={r.id}
            role="button"
            tabIndex={0}
            onClick={() => onRowClick(r)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") onRowClick(r)
            }}
            className={cn(
              "grid cursor-pointer items-center border-b border-border px-[22px] py-[14px] last:border-b-0",
              r.status === "completed" ? "bg-success/10 hover:bg-success/20" : "hover:bg-surface-alt",
              gridCols
            )}
          >
            <div className="leading-tight">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-bold text-ink">{ticketRef(r)}</span>
                {repeatCustomers?.has(r.customer_id) ? (
                  <Repeat className="size-3.5 text-warning" aria-label={t("service.table.repeatComplaint")} />
                ) : null}
              </div>
              <div className="whitespace-nowrap text-[11px] font-medium text-text-muted">
                {t("service.table.raised", { date: formatShortDate(r.created_at) })}
              </div>
            </div>
            <div className="leading-tight">
              <div className="text-[13px] font-semibold text-text">{r.customers?.name ?? "—"}</div>
              <div className="text-[11px] font-medium text-text-muted">
                {[r.addresses?.area, cancelledMode ? null : (r.products?.name ?? r.unlisted_product_name)].filter(Boolean).join(" · ") || "—"}
              </div>
            </div>
            {completed || cancelledMode ? null : <span className="truncate text-[13px] font-medium text-text">{r.name_of_complaint || "—"}</span>}
            <span className="flex flex-wrap items-center gap-1">
              <TicketTypeBadge type={r.type} />
              <ChannelBadge channel={r.channel} />
            </span>
            {cancelledMode ? (
              <CancelledCells row={r} />
            ) : (
              <>
            {completed ? null : <PriorityText priority={r.priority} />}
            <span className="text-[13px] font-medium text-text">
              {r.appointments[0]?.technicians?.profiles?.full_name ?? t("service.table.unassigned")}
            </span>
            {completed ? (
              <CompletedCells summary={completed.summaries?.get(r.id)} loading={completed.loading} />
            ) : (
              <>
            <span className="whitespace-nowrap text-xs font-medium text-text">
              {r.appointments[0]?.mode === "always"
                ? t("service.appointment.always")
                : r.appointments[0]?.scheduled_at
                  ? formatShortDateTime(r.appointments[0].scheduled_at)
                  : "—"}
            </span>
            <SlaCountdown slaDueAt={r.sla_due_at} status={r.status} />
              </>
            )}
              </>
            )}
          </div>
        ))
      )}
    </div>
  )
}

function CompletedCells({ summary, loading }: { summary: CompletedSummary | undefined; loading: boolean }) {
  const { t } = useTranslation()
  if (loading) return Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-4 w-3/4 max-w-24" />)
  const s = summary
  const bill = s?.bill
  return (
    <>
      <span className="text-[13px] font-semibold text-text">
        {s?.stars != null ? (
          <span className="inline-flex items-center gap-1" aria-label={t("service.table.ratingStars", { stars: s.stars })}>
            <Star className="size-3.5 fill-warning text-warning" aria-hidden="true" />
            {s.stars}
          </span>
        ) : (
          <span title={t("service.table.notRated")}>—</span>
        )}
      </span>
      <span
        role="img"
        aria-label={s?.sentToGoogle ? t("service.table.sentToGoogle") : t("service.table.notSentToGoogle")}
        title={s?.sentToGoogle ? t("service.table.sentToGoogle") : t("service.table.notSentToGoogle")}
        className={cn("size-3 rounded-full", s?.sentToGoogle ? "bg-success" : "bg-danger")}
      />
      <span className="whitespace-nowrap text-xs font-semibold leading-tight">
        {!bill || bill.kind === "none" ? (
          <span className="text-text-muted">{t("service.table.noBill")}</span>
        ) : (
          <>
            <div className="text-[13px] text-text">{formatCurrency(bill.total)}</div>
            {bill.kind === "paid" ? (
              <div className="text-success">{t("service.table.billPaid")}</div>
            ) : bill.kind === "pending" ? (
              <div className="text-danger">{t("service.table.billPending", { amount: formatCurrency(bill.pending) })}</div>
            ) : (
              <div className="text-text-muted">{t("service.table.billCancelled")}</div>
            )}
          </>
        )}
      </span>
      {s?.productivity ? (
        <span
          title={t("service.table.productivityHint", { actual: s.productivity.actualMinutes, allowed: s.productivity.allowedMinutes })}
          className={cn("text-[13px] font-bold", s.productivity.pct >= 100 ? "text-success" : "text-danger")}
        >
          {s.productivity.pct}%
        </span>
      ) : (
        <span className="text-[13px] text-text-muted" title={t("service.table.noEstimate")}>
          —
        </span>
      )}
    </>
  )
}

function CancelledCells({ row }: { row: TicketListItem }) {
  const c = cancelledTicketCells(row)
  return (
    <>
      <span className="truncate text-[13px] font-medium text-text">{c.product ?? "—"}</span>
      <span className="line-clamp-2 text-[13px] font-medium text-text" title={c.reason ?? undefined}>
        {c.reason ?? "—"}
      </span>
      <span className="text-[13px] font-medium text-text">{c.cancelledBy ?? "—"}</span>
      <span className="whitespace-nowrap text-xs font-medium text-text">{c.cancelledAt ? formatShortDateTime(c.cancelledAt) : "—"}</span>
    </>
  )
}
