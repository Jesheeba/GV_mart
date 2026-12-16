import { useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { Link } from "react-router-dom"
import { Info, TriangleAlert } from "lucide-react"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import { InlineErrorState } from "@/components/shared/InlineErrorState"
import { GradeChip, ScoreCard } from "@/components/shared/ScoreCard"
import { useProfile } from "@/hooks/useProfile"
import { useTechnicianScorecard } from "@/hooks/useScorecard"
import { toLocalMonthString } from "@/lib/local-date"
import { cn } from "@/lib/utils"
import { EMPLOYEE_COST_LINES } from "@/lib/validation/technicianCosts"
import { formatRupees } from "@/services/salesManagement"
import { fillPct, shareOf, type TechnicianScore } from "@/services/technicianScorecard"
import { MiniTile, Section } from "./ReportTiles"

const pct = (v: number | null | undefined) => (v == null ? "—" : `${v}%`)
const money = (v: number | null | undefined) => (v == null ? "—" : formatRupees(v))
const hours = (v: number) => `${v} h`

/** Reports → Technician Scorecard (build-docs/features/tech-scorecard-reports-tab.md): the client's five sheets
 *  (photos 1-3, 5) and the final score card (photo 4) for one month, all from report_technician_scorecard. */
export function TechnicianScorecardTab() {
  const { t } = useTranslation()
  const k = (key: string, o?: Record<string, unknown>) => t(`reports.scorecard.${key}`, o)
  const { data: profile } = useProfile()
  const thisMonth = toLocalMonthString(new Date())
  const [month, setMonth] = useState(thisMonth)
  const q = useTechnicianScorecard(profile?.org_id, `${month}-01`)
  const [selectedId, setSelectedId] = useState<string | null>(null)

  const data = q.data
  const techs = data?.technicians ?? []
  const tech = techs.find((x) => x.technician_id === selectedId) ?? techs[0]
  const totalCalls = techs.reduce((s, x) => s + x.calls.assigned, 0) + (data?.unassigned_calls ?? 0)

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <Label htmlFor="scorecard-month">{k("month")}</Label>
          <Input id="scorecard-month" type="month" value={month} max={thisMonth}
            onChange={(e) => e.target.value && setMonth(e.target.value > thisMonth ? thisMonth : e.target.value)} className="h-9 max-w-44" />
        </div>
        {data ? <p className="text-xs text-text-muted">{k("asOf", { date: data.as_of })} · {k("exGst")}</p> : null}
      </div>

      {q.isError ? (
        <InlineErrorState message={t("reports.loadFailed")} onRetry={() => q.refetch()} retryLabel={t("common.retry")} />
      ) : q.isLoading ? (
        <div className="space-y-3"><Skeleton className="h-40 w-full" /><Skeleton className="h-64 w-full" /></div>
      ) : !tech ? (
        <p className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-text-muted">{k("empty")}</p>
      ) : (
        <>
          <Notices
            configMissing={data!.config_missing}
            unassigned={data!.unassigned_calls ?? 0}
            noMoney={!data!.can_see_costs}
          />

          <section aria-label={k("ranking")} className="space-y-2">
            <h2 className="text-sm font-semibold text-text">{k("ranking")}</h2>
            <ol className="max-h-96 divide-y divide-border overflow-y-auto rounded-xl border border-border">
              {techs.map((x, i) => (
                <li key={x.technician_id}>
                  <button
                    type="button"
                    aria-pressed={x.technician_id === tech.technician_id}
                    onClick={() => setSelectedId(x.technician_id)}
                    className={cn("flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 text-left hover:bg-surface-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent",
                      x.technician_id === tech.technician_id && "bg-accent/10")}
                  >
                    <span className="w-6 shrink-0 text-xs tabular-nums text-text-muted">{i + 1}</span>
                    <span className="min-w-0 flex-1 basis-28 break-words text-sm font-medium text-text">{x.name}</span>
                    <span className="hidden w-40 shrink-0 gap-1 md:flex" aria-hidden>
                      {x.pillars.map((p) => (
                        <span key={p.pillar} className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-alt">
                          <span className="block h-full rounded-full bg-accent" style={{ width: `${fillPct(p.earned, p.max)}%` }} />
                        </span>
                      ))}
                    </span>
                    <span className="ml-auto shrink-0 text-right text-sm font-bold tabular-nums text-text">{x.score ?? "—"}</span>
                    <GradeChip grade={x.grade} />
                  </button>
                </li>
              ))}
            </ol>
          </section>

          <div className="space-y-2">
            <h2 className="text-base font-semibold text-text">{tech.name}</h2>
            <ScoreCard tech={tech} />
          </div>

          <ScorecardDetail tech={tech} totalCalls={totalCalls} canSeeCosts={data!.can_see_costs} />
        </>
      )}
    </div>
  )
}

function Notices({ configMissing, unassigned, noMoney }: { configMissing: boolean; unassigned: number; noMoney: boolean }) {
  const { t } = useTranslation()
  const k = (key: string, o?: Record<string, unknown>) => t(`reports.scorecard.${key}`, o)
  const items = [
    configMissing ? <>{k("configMissing")} <Link className="font-medium underline" to="/admin/masters">{k("setTargets")}</Link></> : null,
    unassigned > 0 ? k("unassigned", { count: unassigned }) : null,
    noMoney ? k("hiddenMoney") : null,
  ].filter(Boolean)
  if (!items.length) return null
  return (
    <ul className="space-y-1 rounded-xl border border-warning/30 bg-warning/5 px-3.5 py-2.5 text-xs text-text">
      {items.map((it, i) => (
        <li key={i} className="flex items-start gap-1.5">
          {configMissing && i === 0 ? <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" /> : <Info className="mt-0.5 size-3.5 shrink-0 text-text-muted" />}
          <span>{it}</span>
        </li>
      ))}
    </ul>
  )
}

/** The five sheets for one technician (exported for the render test). */
export function ScorecardDetail({ tech, totalCalls, canSeeCosts }: { tech: TechnicianScore; totalCalls: number; canSeeCosts: boolean }) {
  const { t } = useTranslation()
  const k = (key: string, o?: Record<string, unknown>) => t(`reports.scorecard.${key}`, o)
  const m = (key: string) => tech.metrics.find((x) => x.key === key)
  /** "10.5 / 12 pts" under a figure that feeds the score. */
  const pts = (key: string) => {
    const x = m(key)
    if (!x) return undefined
    return x.earned == null ? t("scorecard.card.noData") : k("metricPoints", { earned: x.earned, points: x.points })
  }
  /** "first · second", or just the first when there is no second. */
  const both = (first: ReactNode, second: ReactNode) => (second ? <>{first} · {second}</> : first)
  const { attendance: a, calls: c, profit: p, contribution: ct, employee_cost: ec } = tech
  const ofAssigned = (v: number) => pct(shareOf(v, c.assigned))
  const ofRevenue = (v: number) => (p && p.revenue ? k("profit.ofRevenue", { pct: pct(shareOf(v, p.revenue)) }) : undefined)
  const tile = (label: string, value: ReactNode, extra?: { pct?: string; sub?: ReactNode }) => (
    <MiniTile label={label} value={value} pct={extra?.pct} sub={extra?.sub} loading={false} />
  )

  return (
    <div className="space-y-6">
      <Section title={k("sections.attendance")}>
        {tile(k("att.workingDays"), a.working_days)}
        {tile(k("att.present"), a.present_days)}
        {tile(k("att.absent"), a.absent_days)}
        {tile(k("att.leave"), a.leave_days)}
        {tile(t("scorecard.metrics.attendance_pct"), pct(m("attendance_pct")?.value), { sub: pts("attendance_pct") })}
        {tile(t("scorecard.metrics.late_days"), a.late_days, { sub: both(k("att.lateHours", { hours: a.late_hours }), pts("late_days")) })}
        {tile(k("att.paidHours"), hours(a.paid_hours))}
        {tile(k("att.productiveHours"), hours(a.productive_hours), { pct: pct(m("productive_hours_pct")?.value), sub: pts("productive_hours_pct") })}
        {tile(k("att.travelHours"), hours(a.travel_hours), { sub: k("estimate") })}
        {tile(k("att.idleHours"), hours(a.idle_hours), { sub: k("estimate") })}
        {tile(k("att.overtimeHours"), hours(a.overtime_hours))}
      </Section>

      <Section title={k("sections.calls")}>
        {tile(k("calls.assigned"), c.assigned, { sub: k("calls.assignedShare", { pct: pct(shareOf(c.assigned, totalCalls)) }) })}
        {tile(k("calls.completed"), c.completed, { pct: ofAssigned(c.completed), sub: pts("completion_pct") })}
        {tile(k("calls.pending"), c.pending, { pct: ofAssigned(c.pending), sub: pts("pending_pct") })}
        {tile(k("calls.cancelled"), c.cancelled, { pct: ofAssigned(c.cancelled) })}
        {tile(k("calls.paid"), c.paid, { pct: ofAssigned(c.paid) })}
        {tile(k("calls.warranty"), c.warranty, { pct: ofAssigned(c.warranty) })}
        {tile(k("calls.amc"), c.amc, { pct: ofAssigned(c.amc) })}
        {tile(t("scorecard.metrics.rework_pct"), pct(m("rework_pct")?.value), { sub: both(k("calls.reworkCaused", { count: c.rework_responsible }), pts("rework_pct")) })}
        {tile(t("scorecard.metrics.first_time_fix_pct"), pct(m("first_time_fix_pct")?.value), { sub: both(`${c.first_time_fix} / ${c.first_time_fix_base}`, pts("first_time_fix_pct")) })}
        {tile(t("scorecard.metrics.calls_per_day"), m("calls_per_day")?.value ?? "—", { sub: pts("calls_per_day") })}
        {canSeeCosts ? tile(k("calls.paidAvg"), money(c.paid_call_avg), { sub: k("calls.paidAvgNote", { count: c.paid_completed }) }) : null}
      </Section>

      {canSeeCosts && ec ? (
        <section className="space-y-2" aria-label={k("sections.employeeCost")}>
          <div className="flex items-center gap-3">
            <h2 className="text-sm font-semibold text-text">{k("sections.employeeCost")}</h2>
            <span className="h-px flex-1 bg-border" aria-hidden />
            <Link to={`/admin/technicians/${tech.technician_id}?tab=costs`} className="text-xs font-medium text-accent underline">{k("cost.edit")}</Link>
          </div>
          {!ec.payroll_computed ? <p className="text-xs text-warning">{t("technicians.costs.payrollNotComputed")}</p> : null}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            {EMPLOYEE_COST_LINES.map(([line]) => tile(t(`technicians.costs.lines.${line}`), money(ec[line])))}
            {tile(k("cost.total"), money(ec.total))}
          </div>
        </section>
      ) : null}

      {canSeeCosts && p ? (
        <Section title={k("sections.profit")}>
          {tile(k("profit.revenue"), money(p.revenue))}
          {tile(k("profit.spareCost"), money(p.spare_cost), { sub: p.missing_cost_lines ? both(ofRevenue(p.spare_cost), k("missingCost", { count: p.missing_cost_lines })) : ofRevenue(p.spare_cost) })}
          {tile(k("profit.employeeCost"), money(p.employee_cost), { sub: ofRevenue(p.employee_cost) })}
          {tile(k("profit.overhead"), money(p.overhead), { sub: ofRevenue(p.overhead) })}
          {tile(k("profit.totalCost"), money(p.total_cost), { sub: ofRevenue(p.total_cost) })}
          {tile(k("profit.gross"), money(p.gross_profit), { pct: pct(m("gross_margin_pct")?.value), sub: pts("gross_margin_pct") })}
          {tile(k("profit.net"), money(p.net_profit), { pct: pct(m("net_margin_pct")?.value), sub: pts("net_margin_pct") })}
          {tile(k("profit.avgCost"), money(p.avg_cost_per_call))}
        </Section>
      ) : null}

      <Section title={k("sections.contribution")}>
        {tile(t("scorecard.metrics.avg_rating"), ct.avg_rating ?? "—", { sub: pts("avg_rating") })}
        {tile(t("scorecard.metrics.review_count"), ct.rating_count, { sub: pts("review_count") })}
        {tile(k("contrib.googleReviews"), ct.google_reviews)}
        {tile(k("contrib.leads"), ct.leads)}
        {tile(k("contrib.converted"), ct.converted)}
        {tile(t("scorecard.metrics.lead_conversion_pct"), pct(m("lead_conversion_pct")?.value), { sub: pts("lead_conversion_pct") })}
        {canSeeCosts ? (
          <>
            {tile(k("contrib.incentive"), money(ct.incentive))}
            {tile(t("scorecard.metrics.referral_revenue"), money(ct.referral_revenue), { sub: pts("referral_revenue") })}
            {tile(k("contrib.amc"), money(ct.amc_value))}
            {tile(k("contrib.service"), money(ct.service_value))}
            {tile(k("contrib.product"), money(ct.product_value))}
          </>
        ) : (
          tile(t("scorecard.metrics.referral_revenue"), "—", { sub: pts("referral_revenue") })
        )}
      </Section>
    </div>
  )
}
