import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Skeleton } from "@/components/ui/skeleton"
import { useCustomerReports, useNewByMonth } from "@/hooks/useReports"
import { formatDate } from "@/lib/formatDate"
import { ratio } from "@/services/customerDashboard"
import {
  COMPLETENESS_GROUPS,
  INACTIVITY_BUCKETS,
  REASONS,
  SEGMENT_DIMS,
  bandRanges,
  count,
  ppChange,
  purchaseFrequency,
  segmentKeys,
  type CustomerFilters,
  type CustomerReports,
  type Reason,
  type Segment,
  type SegmentDim,
} from "@/services/customerReports"
import { compareRange, defaultPeriodValue, percentChange, periodToRange, rangeLabel, type CompareValue, type DateRange, type PeriodMode, type PeriodValue } from "@/services/reports"
import { formatRupees } from "@/services/salesManagement"
import { PeriodFilter } from "./PeriodFilter"
import { CompareWithFilter } from "./CompareWithFilter"
import { CountButton, CustomerFiltersBar, CustomerKeysDialog, ReportTable, type Column } from "./customerReportParts"
import { FeedbackListDialog, InactiveCustomerList } from "./customerReportLists"

const PERIOD_MODES: PeriodMode[] = ["day", "week", "month", "year", "range"]
const pct = (v: number | null) => (v == null ? "–" : `${v}%`)

type Open = { keys: string[]; title: string; range: DateRange } | null
type Ctx = {
  data: CustomerReports
  prev: CustomerReports | undefined
  range: DateRange
  compared: DateRange | null
  filters: CustomerFilters
  locale: string
  open: (keys: string[], title: string, range?: DateRange) => void
}

/** Reports → Customer Reports (spec Part F, master only): Reports 1, 2, 3C, 4A-D, 6B, 6D. 3A, 3B, 5, 6A, 6C are not built. */
export function CustomerReportsTab() {
  const { t, i18n } = useTranslation()
  const k = (key: string, o?: Record<string, unknown>) => t(`reports.customerReports.${key}`, o)
  const locale = i18n.language === "ta" ? "ta-IN" : "en-IN"
  const [period, setPeriod] = useState<PeriodValue>(defaultPeriodValue())
  const range = periodToRange(period)
  const [compare, setCompare] = useState<CompareValue>({ kind: "lastYear" })
  const compared = compareRange(period, compare)
  const [filters, setFilters] = useState<CustomerFilters>({})
  const q = useCustomerReports(true, range, filters)
  const pq = useCustomerReports(!!compared, compared ?? range, filters)
  const [list, setList] = useState<Open>(null)
  const data = q.data

  const ctx: Ctx | null = data
    ? { data, prev: compared ? pq.data : undefined, range, compared, filters, locale, open: (keys, title, r) => setList({ keys, title, range: r ?? range }) }
    : null

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <PeriodFilter value={period} onChange={setPeriod} modes={PERIOD_MODES} />
        <CompareWithFilter value={compare} onChange={setCompare} compared={compared} />
        <CustomerFiltersBar value={filters} onChange={setFilters} options={data?.filter_options} />
        {data && data.as_of < range.to ? <p className="text-xs text-text-muted">{t("reports.customerDashboard.asOf", { date: formatDate(data.as_of) })}</p> : null}
      </div>

      {q.isError ? (
        <p role="alert" className="text-sm text-danger">
          {t("reports.loadFailed")}{" "}
          <button type="button" className="underline" onClick={() => q.refetch()}>{t("common.retry")}</button>
        </p>
      ) : !ctx ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <Tabs defaultValue="growth">
          <TabsList className="flex-wrap justify-start gap-y-1 rounded-2xl group-data-horizontal/tabs:h-auto print:hidden">
            {["growth", "retention", "value", "segmentation", "experience"].map((s) => (
              <TabsTrigger key={s} value={s}>{k(`sections.${s}`)}</TabsTrigger>
            ))}
          </TabsList>
          <TabsContent value="growth" className="space-y-6 pt-4"><Growth c={ctx} /></TabsContent>
          <TabsContent value="retention" className="space-y-6 pt-4"><Retention c={ctx} /></TabsContent>
          <TabsContent value="value" className="space-y-6 pt-4"><ValueSegments c={ctx} /></TabsContent>
          <TabsContent value="segmentation" className="space-y-8 pt-4"><Segmentation c={ctx} /></TabsContent>
          <TabsContent value="experience" className="space-y-8 pt-4"><Experience c={ctx} /></TabsContent>
        </Tabs>
      )}
      <p className="text-xs text-text-muted">{k("footnote")}</p>

      <CustomerKeysDialog open={list} range={list?.range ?? range} filters={filters} locale={locale} onClose={() => setList(null)} />
    </div>
  )
}

// ── Report 1 + 2 tables: last year (or the chosen comparison) vs this period ───────────────────────────────────────────
type CmpRow = { key: string; label: string; cur: number | null; prev: number | null; isPct?: boolean; isRate?: boolean; listKey?: string; format?: (n: number) => string }

function useCmpColumns(c: Ctx): Column<CmpRow, "metric" | "prev" | "cur" | "change">[] {
  const { t } = useTranslation()
  const k = (key: string, o?: Record<string, unknown>) => t(`reports.customerReports.${key}`, o)
  const fmt = (r: CmpRow, v: number | null) => (v == null ? "–" : r.isPct ? `${v}%` : (r.format ?? ((n: number) => n.toLocaleString(c.locale)))(v))
  const cell = (r: CmpRow, v: number | null, range: DateRange | null) =>
    v != null && r.listKey && range ? (
      <CountButton n={v} label={`${r.label} · ${rangeLabel(range, c.locale)}`} locale={c.locale} onOpen={() => c.open([r.listKey!], r.label, range)} />
    ) : (
      fmt(r, v)
    )
  const change = (r: CmpRow) => {
    if (r.isPct || r.isRate) {
      const d = ppChange(r.cur, r.prev)
      return d == null ? null : r.isPct ? `${d > 0 ? "+" : ""}${d} pp` : `${d > 0 ? "+" : ""}${d}`
    }
    const ch = percentChange(r.cur, r.prev)
    return ch == null || ch === "new" ? null : ch === "same" ? "0%" : `${ch.pct > 0 ? "+" : ""}${ch.pct}%`
  }
  return [
    { key: "metric", label: k("metric"), value: (r) => r.label },
    { key: "prev", label: c.compared ? rangeLabel(c.compared, c.locale) : k("previous"), value: (r) => r.prev, render: (r) => cell(r, r.prev, c.compared), numeric: true },
    { key: "cur", label: rangeLabel(c.range, c.locale), value: (r) => r.cur, render: (r) => cell(r, r.cur, c.range), numeric: true },
    { key: "change", label: k("growth"), value: (r) => change(r), render: (r) => change(r) ?? "–", numeric: true },
  ]
}

function Growth({ c }: { c: Ctx }) {
  const { t } = useTranslation()
  const k = (key: string) => t(`reports.customerReports.r1.${key}`)
  const rows = (d: CustomerReports | undefined) => ({
    total: d ? count(d, "total") : null,
    new: d ? count(d, "new") : null,
    active: d ? count(d, "active") : null,
    activePct: d ? ratio(count(d, "active"), count(d, "total")) : null,
    inactive: d ? count(d, "inactive") : null,
    inactivePct: d ? ratio(count(d, "inactive"), count(d, "total")) : null,
    transacting: d ? count(d, "transacting") : null,
  })
  const cur = rows(c.data)
  const prev = rows(c.prev)
  const list: Record<string, string | undefined> = { total: "total", new: "new", active: "active", inactive: "inactive", transacting: "transacting", activePct: "active", inactivePct: "inactive" }
  const data: CmpRow[] = (Object.keys(cur) as (keyof typeof cur)[]).map((key) => ({
    key,
    label: k(key),
    cur: cur[key],
    prev: c.compared ? prev[key] : null,
    isPct: key.endsWith("Pct"),
    listKey: key.endsWith("Pct") ? undefined : list[key],
  }))
  const columns = useCmpColumns(c)
  return (
    <>
      <ReportTable id="growth" title={k("title")} columns={columns} rows={data} rowKey={(r) => r.key} range={c.range} filters={c.filters} />
      <NewByMonth c={c} />
    </>
  )
}

function NewByMonth({ c }: { c: Ctx }) {
  const { t } = useTranslation()
  const k = (key: string, o?: Record<string, unknown>) => t(`reports.customerReports.r1.${key}`, o)
  const year = Number(c.range.to.slice(0, 4))
  const q = useNewByMonth(year, c.filters)
  const monthName = (m: number) => new Intl.DateTimeFormat(c.locale, { month: "short", timeZone: "UTC" }).format(new Date(Date.UTC(2000, m, 1)))
  const monthRange = (y: number, m: number): DateRange => {
    const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate()
    const mm = String(m + 1).padStart(2, "0")
    return { from: `${y}-${mm}-01`, to: `${y}-${mm}-${String(last).padStart(2, "0")}` }
  }
  if (q.isLoading) return <Skeleton className="h-48 w-full" />
  if (q.isError || !q.data)
    return (
      <p role="alert" className="text-sm text-danger">
        {t("reports.loadFailed")} <button type="button" className="underline" onClick={() => q.refetch()}>{t("common.retry")}</button>
      </p>
    )
  const d = q.data
  const max = Math.max(1, ...d.last, ...d.this.map((v) => v ?? 0))
  const bar = (v: number, cls: string) => <span className={`block h-2.5 rounded-sm ${cls}`} style={{ width: `${(v / max) * 100}%` }} aria-hidden />
  return (
    <section className="space-y-2" aria-labelledby="new-by-month">
      <h3 id="new-by-month" className="text-sm font-semibold text-text">{k("chartTitle")}</h3>
      <div className="flex gap-4 text-xs text-text" aria-hidden>
        <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-info" />{year - 1}</span>
        <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-accent" />{year}</span>
      </div>
      <table className="w-full text-sm">
        <thead className="sr-only">
          <tr><th scope="col">{k("month")}</th><th scope="col">{year - 1}</th><th scope="col">{year}</th></tr>
        </thead>
        <tbody>
          {d.last.map((lastN, m) => {
            const thisN = d.this[m]
            return (
              <tr key={m} className="align-middle">
                <th scope="row" className="w-12 py-1 pr-2 text-left text-xs font-normal text-text-muted">{monthName(m)}</th>
                <td className="w-1/2 py-1 pr-2">
                  <div className="flex items-center gap-2">
                    <div className="flex-1">{bar(lastN, "bg-info")}</div>
                    <span className="w-10 text-right text-xs">
                      <CountButton n={lastN} label={`${k("chartTitle")} · ${monthName(m)} ${year - 1}`} locale={c.locale} onOpen={() => c.open(["new"], `${t("reports.customerDashboard.boxes.new")} · ${monthName(m)} ${year - 1}`, monthRange(year - 1, m))} />
                    </span>
                  </div>
                </td>
                <td className="w-1/2 py-1">
                  {thisN == null ? (
                    <span className="text-xs text-text-muted">–</span>
                  ) : (
                    <div className="flex items-center gap-2">
                      <div className="flex-1">{bar(thisN, "bg-accent")}</div>
                      <span className="w-10 text-right text-xs">
                        <CountButton n={thisN} label={`${k("chartTitle")} · ${monthName(m)} ${year}`} locale={c.locale} onOpen={() => c.open(["new"], `${t("reports.customerDashboard.boxes.new")} · ${monthName(m)} ${year}`, monthRange(year, m))} />
                      </span>
                    </div>
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </section>
  )
}

// ── Report 2 ───────────────────────────────────────────────────────────────────────────────────────────────────────────
function Retention({ c }: { c: Ctx }) {
  const { t } = useTranslation()
  const k = (key: string, o?: Record<string, unknown>) => t(`reports.customerReports.r2.${key}`, o)
  const vals = (d: CustomerReports | undefined) =>
    d
      ? {
          repeat: count(d, "repeat"),
          repeatRate: ratio(count(d, "repeat"), count(d, "transacting")),
          reactivated: count(d, "reactivated"),
          retention: ratio(count(d, "retained"), count(d, "activeAtStart")),
          churn: ratio(count(d, "churned"), count(d, "activeAtStart")),
          frequency: purchaseFrequency(d.purchases, count(d, "transacting"), d.days),
        }
      : null
  const cur = vals(c.data)!
  const prev = vals(c.prev)
  const listKey: Record<keyof typeof cur, string | undefined> = { repeat: "repeat", repeatRate: undefined, reactivated: "reactivated", retention: undefined, churn: undefined, frequency: undefined }
  const rows: CmpRow[] = (Object.keys(cur) as (keyof typeof cur)[]).map((key) => ({
    key,
    label: k(key),
    cur: cur[key],
    prev: c.compared && prev ? prev[key] : null,
    isPct: key === "repeatRate" || key === "retention" || key === "churn",
    isRate: key === "frequency",
    listKey: listKey[key],
  }))
  const columns = useCmpColumns(c)
  const total = count(c.data, "total")
  type B = { key: string; n: number }
  const buckets: B[] = INACTIVITY_BUCKETS.map((b) => ({ key: b, n: count(c.data, `inact:${b}`) }))
  const bucketCols: Column<B, "bucket" | "customers" | "share">[] = [
    { key: "bucket", label: k("lastActivity"), value: (r) => k(`buckets.${r.key}`) },
    { key: "customers", label: k("customers"), value: (r) => r.n, numeric: true, render: (r) => <CountButton n={r.n} label={k(`buckets.${r.key}`)} locale={c.locale} onOpen={() => c.open([`inact:${r.key}`], k(`buckets.${r.key}`))} /> },
    { key: "share", label: k("share"), value: (r) => ratio(r.n, total), numeric: true, render: (r) => pct(ratio(r.n, total)) },
  ]
  return (
    <>
      <ReportTable id="retention" title={k("title")} columns={columns} rows={rows} rowKey={(r) => r.key} range={c.range} filters={c.filters} />
      <p className="text-xs text-text-muted">{k("rateHint", { retained: count(c.data, "retained"), churned: count(c.data, "churned"), start: count(c.data, "activeAtStart") })}</p>
      <ReportTable
        id="inactivity"
        title={k("inactivityTitle")}
        columns={bucketCols}
        rows={buckets}
        rowKey={(r) => r.key}
        range={c.range}
        filters={c.filters}
        footer={<tfoot><tr className="font-semibold"><td className="py-1.5 pr-3">{k("total")}</td><td className="py-1.5 pr-3 text-right tabular-nums">{total.toLocaleString(c.locale)}</td><td /></tr></tfoot>}
      />
      <InactiveCustomerList range={c.range} filters={c.filters} locale={c.locale} />
    </>
  )
}

// ── Report 3C ──────────────────────────────────────────────────────────────────────────────────────────────────────────
function ValueSegments({ c }: { c: Ctx }) {
  const { t } = useTranslation()
  const k = (key: string, o?: Record<string, unknown>) => t(`reports.customerReports.r3.${key}`, o)
  const total = count(c.data, "total")
  type B = { key: string; label: string; n: number }
  const rows: B[] = bandRanges(c.data.settings.bands).map((b) => ({
    key: b.key,
    label:
      b.key === "none" ? k("none") : b.max == null ? k("above", { min: formatRupees(b.min!) }) : b.min == null ? k("below", { max: formatRupees(b.max) }) : k("between", { min: formatRupees(b.min), max: formatRupees(b.max) }),
    n: count(c.data, `value:${b.key}`),
  }))
  const cols: Column<B, "band" | "customers" | "share">[] = [
    { key: "band", label: k("band"), value: (r) => r.label },
    { key: "customers", label: k("customers"), value: (r) => r.n, numeric: true, render: (r) => <CountButton n={r.n} label={r.label} locale={c.locale} onOpen={() => c.open([`value:${r.key}`], r.label)} /> },
    { key: "share", label: k("share"), value: (r) => ratio(r.n, total), numeric: true, render: (r) => pct(ratio(r.n, total)) },
  ]
  return (
    <>
      <ReportTable id="valueSegments" title={k("title")} columns={cols} rows={rows} rowKey={(r) => r.key} range={c.range} filters={c.filters} />
      <p className="text-xs text-text-muted">{k("hint")}</p>
    </>
  )
}

// ── Report 4 ───────────────────────────────────────────────────────────────────────────────────────────────────────────
function Segmentation({ c }: { c: Ctx }) {
  const { t } = useTranslation()
  const k = (key: string, o?: Record<string, unknown>) => t(`reports.customerReports.r4.${key}`, o)
  const total = count(c.data, "total")
  const btn = (key: string, label: string) => <CountButton n={count(c.data, key)} label={label} locale={c.locale} onOpen={() => c.open([key], label)} />

  type P = { id: string; name: string }
  const productCols: Column<P, "product" | "owning" | "penetration" | "units" | "amc" | "due" | "upgrade">[] = [
    { key: "product", label: k("product"), value: (r) => r.name },
    { key: "owning", label: k("owning"), value: (r) => count(c.data, `own:${r.id}`), numeric: true, render: (r) => btn(`own:${r.id}`, `${r.name} · ${k("owning")}`) },
    { key: "penetration", label: k("penetration"), value: (r) => ratio(count(c.data, `own:${r.id}`), total), numeric: true, render: (r) => pct(ratio(count(c.data, `own:${r.id}`), total)) },
    { key: "units", label: k("units"), value: (r) => c.data.units[r.id] ?? 0, numeric: true },
    { key: "amc", label: k("amc"), value: (r) => count(c.data, `ownAmc:${r.id}`), numeric: true, render: (r) => btn(`ownAmc:${r.id}`, `${r.name} · ${k("amc")}`) },
    { key: "due", label: k("due"), value: (r) => count(c.data, `ownDue:${r.id}`), numeric: true, render: (r) => btn(`ownDue:${r.id}`, `${r.name} · ${k("due")}`) },
    { key: "upgrade", label: k("upgrade", { years: c.data.settings.upgrade_years }), value: (r) => count(c.data, `ownUp:${r.id}`), numeric: true, render: (r) => btn(`ownUp:${r.id}`, `${r.name} · ${k("upgrade", { years: c.data.settings.upgrade_years })}`) },
  ]

  const problems: P[] = [...c.data.problems, { id: "tds", name: k("highTds", { ppm: c.data.settings.tds_limit }) }]
  const problemCols: Column<P, "problem" | "identified" | "solved" | "open">[] = [
    { key: "problem", label: k("problem"), value: (r) => r.name },
    { key: "identified", label: k("identified"), value: (r) => count(c.data, `prob:${r.id}`), numeric: true, render: (r) => btn(`prob:${r.id}`, `${r.name} · ${k("identified")}`) },
    { key: "solved", label: k("solved"), value: (r) => count(c.data, `probSol:${r.id}`), numeric: true, render: (r) => btn(`probSol:${r.id}`, `${r.name} · ${k("solved")}`) },
    { key: "open", label: k("open"), value: (r) => count(c.data, `probOpen:${r.id}`), numeric: true, render: (r) => btn(`probOpen:${r.id}`, `${r.name} · ${k("open")}`) },
  ]

  type G = { key: string; missing: number; complete: number | null }
  const groups: G[] = COMPLETENESS_GROUPS.map((g) => {
    const missing = count(c.data, `missing:${g}`)
    return { key: g, missing, complete: ratio(total - missing, total) }
  })
  const done = groups.map((g) => g.complete).filter((v): v is number => v != null)
  const overall = done.length === groups.length ? Math.round((done.reduce((a, b) => a + b, 0) / done.length) * 10) / 10 : null
  const groupCols: Column<G, "group" | "complete" | "missing">[] = [
    { key: "group", label: k("group"), value: (r) => k(`groups.${r.key}`) },
    { key: "complete", label: k("complete"), value: (r) => r.complete, numeric: true, render: (r) => pct(r.complete) },
    { key: "missing", label: k("missing"), value: (r) => r.missing, numeric: true, render: (r) => btn(`missing:${r.key}`, `${k(`groups.${r.key}`)} · ${k("missing")}`) },
  ]

  return (
    <>
      <ReportTable id="productOwnership" title={k("ownershipTitle")} columns={productCols} rows={c.data.filter_options.categories} rowKey={(r) => r.id} range={c.range} filters={c.filters} />
      <p className="text-xs text-text-muted">{k("ownershipHint", { days: c.data.settings.window_days })}</p>
      <ReportTable id="waterIntelligence" title={k("waterTitle")} columns={problemCols} rows={problems} rowKey={(r) => r.id} range={c.range} filters={c.filters} />
      <Matrix c={c} />
      <ReportTable
        id="dataCompleteness"
        title={k("completenessTitle")}
        columns={groupCols}
        rows={groups}
        rowKey={(r) => r.key}
        range={c.range}
        filters={c.filters}
        footer={<tfoot><tr className="font-semibold"><td className="py-1.5 pr-3">{k("overall")}</td><td className="py-1.5 pr-3 text-right tabular-nums">{pct(overall)}</td><td /></tr></tfoot>}
      />
    </>
  )
}

function Matrix({ c }: { c: Ctx }) {
  const { t } = useTranslation()
  const k = (key: string, o?: Record<string, unknown>) => t(`reports.customerReports.r4.${key}`, o)
  const [dim, setDim] = useState<SegmentDim>("customer_type")
  const names = new Map([...c.data.filter_options.categories, ...c.data.problems].map((x) => [x.id, x.name]))
  const label = (s: Segment) => {
    if (s.value === "") return t("common.notSet")
    if (s.dim === "product" || s.dim === "problem") return names.get(s.value) ?? s.value
    if (s.dim === "customer_type") return t(`customers.filters.${s.value}`, { defaultValue: s.value })
    if (s.dim === "source") return t(`leads.source.${s.value}`, { defaultValue: s.value })
    return s.value
  }
  const rows = c.data.segments.filter((s) => s.dim === dim)
  const cell = (s: Segment, key: "customers" | "active" | "inactive" | "opportunities") => (
    <CountButton n={s[key]} label={`${label(s)} · ${k(`matrix.${key}`)}`} locale={c.locale} onOpen={() => c.open(segmentKeys(s.dim, s.value, key), `${label(s)} · ${k(`matrix.${key}`)}`)} />
  )
  const cols: Column<Segment, "segment" | "customers" | "active" | "inactive" | "revenue" | "opportunities">[] = [
    { key: "segment", label: k(`dims.${dim}`), value: (s) => label(s) },
    { key: "customers", label: k("matrix.customers"), value: (s) => s.customers, numeric: true, render: (s) => cell(s, "customers") },
    { key: "active", label: k("matrix.active"), value: (s) => s.active, numeric: true, render: (s) => cell(s, "active") },
    { key: "inactive", label: k("matrix.inactive"), value: (s) => s.inactive, numeric: true, render: (s) => cell(s, "inactive") },
    { key: "revenue", label: k("matrix.revenue"), value: (s) => s.revenue, numeric: true, render: (s) => formatRupees(s.revenue) },
    { key: "opportunities", label: k("matrix.opportunities"), value: (s) => s.opportunities, numeric: true, render: (s) => cell(s, "opportunities") },
  ]
  return (
    <div className="space-y-2">
      <label className="flex items-center gap-2 text-xs text-text-muted print:hidden">
        {k("segmentBy")}
        <select value={dim} onChange={(e) => setDim(e.target.value as SegmentDim)} className="h-8 rounded-lg border border-border bg-surface px-2 text-xs text-text outline-none">
          {SEGMENT_DIMS.map((d) => <option key={d} value={d}>{k(`dims.${d}`)}</option>)}
        </select>
      </label>
      <ReportTable id={`segmentation-${dim}`} title={k("matrixTitle")} columns={cols} rows={rows} rowKey={(s) => `${s.dim}:${s.value}`} range={c.range} filters={c.filters} />
      <p className="text-xs text-text-muted">{k("matrixHint")}</p>
    </div>
  )
}

// ── Report 6B + 6D ─────────────────────────────────────────────────────────────────────────────────────────────────────
function Experience({ c }: { c: Ctx }) {
  const { t } = useTranslation()
  const k = (key: string, o?: Record<string, unknown>) => t(`reports.customerReports.r6.${key}`, o)
  const [open, setOpen] = useState<{ by: { stars?: number; reason?: Reason | "none" }; title: string } | null>(null)
  const fb = c.data.feedback
  type S = { stars: number; n: number }
  const stars: S[] = [5, 4, 3, 2, 1].map((s) => ({ stars: s, n: fb.stars[String(s) as "1"] ?? 0 }))
  const starCols: Column<S, "stars" | "count" | "share">[] = [
    { key: "stars", label: k("rating"), value: (r) => r.stars, render: (r) => `${r.stars} ★` },
    { key: "count", label: k("count"), value: (r) => r.n, numeric: true, render: (r) => <CountButton n={r.n} label={`${r.stars} ★`} locale={c.locale} onOpen={() => setOpen({ by: { stars: r.stars }, title: `${r.stars} ★` })} /> },
    { key: "share", label: k("share"), value: (r) => ratio(r.n, fb.total), numeric: true, render: (r) => pct(ratio(r.n, fb.total)) },
  ]
  type R = { reason: Reason | "none"; n: number }
  const reasons: R[] = [...REASONS, "none" as const].map((r) => ({ reason: r, n: fb.reasons[r] ?? 0 }))
  const reasonCols: Column<R, "reason" | "count" | "share">[] = [
    { key: "reason", label: k("reason"), value: (r) => k(`reasons.${r.reason}`) },
    { key: "count", label: k("count"), value: (r) => r.n, numeric: true, render: (r) => <CountButton n={r.n} label={k(`reasons.${r.reason}`)} locale={c.locale} onOpen={() => setOpen({ by: { reason: r.reason }, title: k(`reasons.${r.reason}`) })} /> },
    { key: "share", label: k("shareLow"), value: (r) => ratio(r.n, fb.low), numeric: true, render: (r) => pct(ratio(r.n, fb.low)) },
  ]
  const totalRow = (label: string, n: number, by: { stars?: number }) => (
    <tfoot>
      <tr className="font-semibold">
        <td className="py-1.5 pr-3">{label}</td>
        <td className="py-1.5 pr-3 text-right"><CountButton n={n} label={label} locale={c.locale} onOpen={() => setOpen({ by, title: label })} /></td>
        <td />
      </tr>
    </tfoot>
  )
  return (
    <>
      <ReportTable id="ratingDistribution" title={k("ratingTitle")} columns={starCols} rows={stars} rowKey={(r) => String(r.stars)} range={c.range} filters={c.filters} footer={totalRow(k("totalFeedback"), fb.total, {})} />
      <ReportTable id="dissatisfaction" title={k("reasonTitle")} columns={reasonCols} rows={reasons} rowKey={(r) => r.reason} range={c.range} filters={c.filters} />
      <p className="text-xs text-text-muted">{k("reasonHint", { n: fb.low })}</p>
      <FeedbackListDialog open={open} range={c.range} filters={c.filters} locale={c.locale} onClose={() => setOpen(null)} />
    </>
  )
}
