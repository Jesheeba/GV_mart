import { useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { Link } from "react-router-dom"
import { Skeleton } from "@/components/ui/skeleton"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { useCustomerDashboard, useDashboardCustomers, useDashboardReferrals } from "@/hooks/useReports"
import { formatDate } from "@/lib/formatDate"
import { cn } from "@/lib/utils"
import { ratio, type CustomerDashboard, type MetricKey } from "@/services/customerDashboard"
import type { CustomerFilters } from "@/services/customerReports"
import { compareRange, defaultPeriodValue, periodToRange, rangeLabel, type CompareValue, type DateRange, type PeriodMode, type PeriodValue } from "@/services/reports"
import { formatRupees } from "@/services/salesManagement"
import { PeriodFilter } from "./PeriodFilter"
import { CompareWithFilter } from "./CompareWithFilter"
import { ChangeLine } from "./ChangeLine"
import { CustomerFiltersBar, ExportButtons, ListState, Pager } from "./customerReportParts"

const PERIOD_MODES: PeriodMode[] = ["day", "week", "month", "year", "range"]
const pctText = (v: number | null) => (v == null ? "–" : `${v}%`)

type Box = {
  key: string
  /** list the box opens (count = this list's total) */
  list: MetricKey
  value: (d: CustomerDashboard) => number | null
  format?: (n: number) => string
  pct?: (d: CustomerDashboard) => number | null
  sub?: (d: CustomerDashboard, k: (key: string, o?: Record<string, unknown>) => string) => string | null
  lowerIsBetter?: boolean
}

// Spec Part E: the 14 KPI boxes, in the spec's order. Rules: build-docs/features/customer-dashboard.md.
const BOXES: Box[] = [
  { key: "total", list: "total", value: (d) => d.counts.total },
  { key: "new", list: "new", value: (d) => d.counts.new },
  { key: "active", list: "active", value: (d) => d.counts.active, pct: (d) => ratio(d.counts.active, d.counts.total) },
  { key: "inactive", list: "inactive", value: (d) => d.counts.inactive, pct: (d) => ratio(d.counts.inactive, d.counts.total), lowerIsBetter: true },
  {
    key: "repeat",
    list: "repeat",
    value: (d) => d.counts.repeat,
    sub: (d, k) => k("repeatRate", { pct: pctText(ratio(d.counts.repeat, d.counts.transacting)), n: d.counts.transacting }),
  },
  { key: "reactivated", list: "reactivated", value: (d) => d.counts.reactivated },
  {
    key: "retention",
    list: "retained",
    value: (d) => ratio(d.counts.retained, d.counts.activeAtStart),
    format: (n) => `${n}%`,
    sub: (d, k) => k("retentionSub", { retained: d.counts.retained, start: d.counts.activeAtStart }),
  },
  {
    key: "existingRevenue",
    list: "existingRevenue",
    value: (d) => d.revenue.existing,
    format: formatRupees,
    pct: (d) => ratio(d.revenue.existing, d.revenue.total),
    sub: (d, k) => k("customersN", { n: d.counts.existingRevenue }),
  },
  {
    key: "newRevenue",
    list: "newRevenue",
    value: (d) => d.revenue.new,
    format: formatRupees,
    pct: (d) => ratio(d.revenue.new, d.revenue.total),
    sub: (d, k) => k("customersN", { n: d.counts.newRevenue }),
  },
  {
    key: "rating",
    list: "rated",
    value: (d) => d.rating.average,
    format: (n) => `${n} ★`,
    sub: (d, k) => k("ratingsN", { n: d.rating.count }),
  },
  { key: "serviceDue", list: "serviceDue", value: (d) => d.counts.serviceDue, sub: (d, k) => k("serviceDueSub", { days: d.window_days }) },
  { key: "amcRenewalDue", list: "amcRenewalDue", value: (d) => d.counts.amcRenewalDue },
  { key: "crossSell", list: "crossSell", value: (d) => d.counts.crossSell },
  { key: "escalation", list: "escalation", value: (d) => d.counts.escalation, lowerIsBetter: true },
]

/** Reports → Customer Dashboard (spec Part E, master only): 14 KPI boxes + Referral list + Rewards; every box opens its customers.
 * Common filters + CSV / print export since Phase 6 (customer-reports.md). */
export function CustomerDashboardTab() {
  const { t, i18n } = useTranslation()
  const k = (key: string, o?: Record<string, unknown>) => t(`reports.customerDashboard.${key}`, o)
  const locale = i18n.language === "ta" ? "ta-IN" : "en-IN"
  const [period, setPeriod] = useState<PeriodValue>(defaultPeriodValue())
  const range = periodToRange(period)
  const [compare, setCompare] = useState<CompareValue>({ kind: "lastYear" })
  const compared = compareRange(period, compare)
  const [filters, setFilters] = useState<CustomerFilters>({})
  const q = useCustomerDashboard(true, range, filters)
  const pq = useCustomerDashboard(!!compared, compared ?? range, filters)
  const data = q.data
  const prev = compared ? pq.data : undefined
  const [open, setOpen] = useState<{ list: MetricKey; title: string } | null>(null)
  const [referralsOpen, setReferralsOpen] = useState(false)

  const change = (box: Box) =>
    data && compared ? (
      <ChangeLine
        cur={box.value(data)}
        prev={prev ? box.value(prev) : undefined}
        compared={compared}
        format={box.format ?? String}
        loading={pq.isLoading}
        failed={pq.isError}
        onRetry={() => pq.refetch()}
        lowerIsBetter={box.lowerIsBetter}
        short
      />
    ) : null

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <PeriodFilter value={period} onChange={setPeriod} modes={PERIOD_MODES} />
        <CompareWithFilter value={compare} onChange={setCompare} compared={compared} />
        <div className="flex flex-wrap items-end justify-between gap-2">
          <CustomerFiltersBar value={filters} onChange={setFilters} options={data?.filter_options} />
          <ExportButtons
            report="customerDashboard"
            range={range}
            filters={filters}
            table={() => ({
              headers: [k("exportBox"), k("exportValue"), k("exportCompared")],
              rows: data
                ? BOXES.map((box) => [k(`boxes.${box.key}`), box.value(data), prev ? box.value(prev) : null] as (string | number | null)[]).concat([
                    [k("boxes.referrals"), data.counts.referred, prev ? prev.counts.referred : null],
                    [k("boxes.rewards"), data.points.earned, prev ? prev.points.earned : null],
                  ])
                : [],
            })}
          />
        </div>
        {data && data.as_of < range.to ? <p className="text-xs text-text-muted">{k("asOf", { date: formatDate(data.as_of) })}</p> : null}
      </div>

      {q.isError ? (
        <p role="alert" className="text-sm text-danger">
          {t("reports.loadFailed")}{" "}
          <button type="button" className="underline" onClick={() => q.refetch()}>
            {t("common.retry")}
          </button>
        </p>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {BOXES.map((box) => {
              const v = data ? box.value(data) : null
              const title = k(`boxes.${box.key}`)
              return (
                <KpiBox
                  key={box.key}
                  label={title}
                  loading={q.isLoading}
                  value={v == null ? "–" : (box.format ?? ((n: number) => n.toLocaleString(locale)))(v)}
                  pct={data && box.pct ? pctText(box.pct(data)) : undefined}
                  sub={data && box.sub ? box.sub(data, k) : null}
                  change={change(box)}
                  onOpen={() => setOpen({ list: box.list, title })}
                  openLabel={k("openList", { name: title })}
                />
              )
            })}
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <KpiBox
              label={k("boxes.referrals")}
              loading={q.isLoading}
              value={data ? data.counts.referred.toLocaleString(locale) : "–"}
              sub={k("referralsSub")}
              change={change({ key: "referrals", list: "referred", value: (d) => d.counts.referred })}
              onOpen={() => setReferralsOpen(true)}
              openLabel={k("openList", { name: k("boxes.referrals") })}
            />
            <KpiBox
              label={k("boxes.rewards")}
              loading={q.isLoading}
              value={data ? k("pointsValue", { n: data.points.earned.toLocaleString(locale) }) : "–"}
              sub={data ? k("rewardsSub", { redeemed: data.points.redeemed.toLocaleString(locale), n: data.counts.rewards }) : null}
              change={change({ key: "rewards", list: "rewards", value: (d) => d.points.earned })}
              onOpen={() => setOpen({ list: "rewards", title: k("boxes.rewards") })}
              openLabel={k("openList", { name: k("boxes.rewards") })}
            />
          </div>
          <p className="text-xs text-text-muted">{k("footnote")}</p>
        </>
      )}

      <CustomerListDialog open={open} range={range} filters={filters} locale={locale} onClose={() => setOpen(null)} />
      <ReferralsDialog open={referralsOpen} range={range} filters={filters} locale={locale} onClose={() => setReferralsOpen(false)} />
    </div>
  )
}

function KpiBox({ label, value, pct, sub, change, loading, onOpen, openLabel }: {
  label: string
  value: string
  pct?: string
  sub?: string | null
  change: ReactNode
  loading: boolean
  onOpen: () => void
  openLabel: string
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      disabled={loading}
      aria-label={openLabel}
      className="flex h-full flex-col items-start gap-0.5 rounded-xl border border-border bg-card px-4 py-3 text-left transition-colors hover:border-accent focus-visible:ring-3 focus-visible:ring-ring/30 focus-visible:outline-none disabled:cursor-default"
    >
      <span className="text-xs font-medium text-text-muted">{label}</span>
      {loading ? (
        <Skeleton className="mt-1 h-7 w-20" />
      ) : (
        <span className="flex flex-wrap items-baseline gap-x-2 tabular-nums">
          <span className="text-2xl font-bold text-text">{value}</span>
          {pct ? <span className="text-sm font-semibold text-text-muted">{pct}</span> : null}
        </span>
      )}
      {sub && !loading ? <span className="text-xs text-text-muted">{sub}</span> : null}
      {change ? <span className="text-xs">{change}</span> : null}
    </button>
  )
}

function CustomerListDialog({ open, range, filters, locale, onClose }: {
  open: { list: MetricKey; title: string } | null
  range: DateRange
  filters: CustomerFilters
  locale: string
  onClose: () => void
}) {
  const [page, setPage] = useState(1)
  const q = useDashboardCustomers(open?.list ?? null, range, page, filters)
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

function ReferralsDialog({ open, range, filters, locale, onClose }: { open: boolean; range: DateRange; filters: CustomerFilters; locale: string; onClose: () => void }) {
  const { t } = useTranslation()
  const k = (key: string) => t(`reports.customerDashboard.referrals.${key}`)
  const [page, setPage] = useState(1)
  const q = useDashboardReferrals(open, range, page, filters)
  const close = () => {
    setPage(1)
    onClose()
  }
  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-w-3xl">
        <DialogTitle>{t("reports.customerDashboard.boxes.referrals")}</DialogTitle>
        <DialogDescription>{rangeLabel(range, locale)}</DialogDescription>
        <ListState loading={q.isLoading} error={q.isError} empty={!!q.data && q.data.count === 0} onRetry={() => q.refetch()} />
        {q.data && q.data.count > 0 ? (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-text-muted">
                    <th className="py-1 pr-3 font-medium">{k("referrer")}</th>
                    <th className="py-1 pr-3 font-medium">{k("customer")}</th>
                    <th className="py-1 pr-3 font-medium">{k("date")}</th>
                    <th className="py-1 font-medium">{k("status")}</th>
                  </tr>
                </thead>
                <tbody>
                  {q.data.rows.map((r) => (
                    <tr key={r.customer_id} className="border-t border-border">
                      <td className="py-1.5 pr-3">
                        {r.referrer_customer_id ? (
                          <Link className="hover:text-accent" to={`/admin/customers/${r.referrer_customer_id}`}>{r.referrer_name ?? "—"}</Link>
                        ) : (
                          r.referrer_name ?? "—"
                        )}
                        <span className="ml-1 text-xs text-text-muted">({k(`kind.${r.referrer_kind}`)})</span>
                      </td>
                      <td className="py-1.5 pr-3">
                        <Link className="font-medium hover:text-accent" to={`/admin/customers/${r.customer_id}`}>{r.customer_name}</Link>
                      </td>
                      <td className="py-1.5 pr-3">{formatDate(r.referred_on)}</td>
                      <td className={cn("py-1.5", r.status === "converted" ? "text-success" : "text-text-muted")}>{k(`statuses.${r.status}`)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager page={page} count={q.data.count} pageSize={q.data.pageSize} onPage={setPage} />
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
