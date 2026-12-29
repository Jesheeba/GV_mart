import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Download } from "lucide-react"
import { Button } from "@/components/ui/button"
import { SegButton } from "@/components/shared/SegButton"
import { useAccountsReport } from "@/hooks/useAccounts"
import { useExpensesYearOverYear, useSalarySpendByStaff } from "@/hooks/useReports"
import { cn } from "@/lib/utils"
import type { AccountsReport, Division } from "@/services/accounts"
import { downloadCsv, toCsv, type DateRange } from "@/services/reports"
import { money, moneyExact, percent } from "./accountsFormat"
import { BarRow, Loaded, Panel, Term, type TermKey } from "./accountsUi"
import { BreakevenBar } from "./BreakevenBar"

const REPORTS = ["pnl", "sales", "service", "expenses", "breakeven"] as const
type ReportKey = (typeof REPORTS)[number]
const DIVISION: Partial<Record<ReportKey, Division>> = { pnl: "total", sales: "sales", service: "service" }

export function ReportsTab({ orgId, range }: { orgId: string | undefined; range: DateRange }) {
  const { t } = useTranslation()
  const [active, setActive] = useState<ReportKey>("pnl")
  const query = useAccountsReport(orgId, range)
  const division = DIVISION[active]
  return (
    <div className="space-y-4">
      <div role="group" aria-label={t("accounts.tabs.reports")} className="flex max-w-full flex-wrap gap-[3px] self-start rounded-2xl border border-border bg-surface-alt p-1 sm:w-fit">
        {REPORTS.map((r) => <SegButton key={r} active={active === r} onClick={() => setActive(r)}>{t(`accounts.report.${r}`)}</SegButton>)}
      </div>
      <Loaded query={query} rows={7}>
        {(report) =>
          division ? <Statement report={report} division={division} name={active} range={range} />
          : active === "breakeven" ? <BreakevenReport report={report} range={range} />
          : <ExpenseAnalysis orgId={orgId} report={report} range={range} />
        }
      </Loaded>
    </div>
  )
}

function ExportButton({ name, range, headers, rows, disabled }: { name: string; range: DateRange; headers?: string[]; rows: (string | number | null)[][]; disabled?: boolean }) {
  const { t } = useTranslation()
  return (
    <Button
      size="sm" variant="outline" disabled={disabled}
      onClick={() => downloadCsv(`accounts-${name}_${range.from}_${range.to}.csv`, toCsv(headers ?? [t("accounts.item"), t("accounts.amount")], rows))}
    >
      <Download className="size-3.5" aria-hidden />
      {t("reports.filters.exportCsv")}
    </Button>
  )
}

type Row = { label: string; term?: TermKey; value: number; kind?: "minus" | "total"; pct?: number | null }
function Rows({ rows }: { rows: Row[] }) {
  return (
    <dl className="divide-y divide-border">
      {rows.map((r) => (
        <div key={r.label} className={cn("flex flex-wrap items-center justify-between gap-x-3 py-2.5 text-sm", r.kind === "total" && "font-bold")}>
          <dt className={r.kind === "total" ? "text-text" : "text-text-muted"}>{r.term ? <Term term={r.term} label={r.label} /> : r.label}</dt>
          <dd className={cn("ml-auto tabular-nums text-text", r.kind === "total" && r.value < 0 && "text-danger")}>
            {r.kind === "minus" && r.value > 0 ? "− " : ""}{moneyExact(r.value)}{r.pct == null ? "" : ` (${percent(r.pct)})`}
          </dd>
        </div>
      ))}
    </dl>
  )
}

/** Profit and loss, for the whole business or one side of it. */
function Statement({ report, division, name, range }: { report: AccountsReport; division: Division; name: ReportKey; range: DateRange }) {
  const { t } = useTranslation()
  const d = report.divisions[division]
  const term = (k: TermKey) => ({ term: k, label: t(`accounts.terms.${k}.label`) })
  const rows: Row[] = [
    { ...term("revenue"), value: d.revenue },
    { ...term("itemCost"), value: d.item_cost, kind: "minus" },
    { ...term("directExpenses"), value: d.direct_expenses, kind: "minus" },
    { ...term("grossProfit"), value: d.gross_profit, kind: "total", pct: d.gross_margin },
    { ...term("indirectExpenses"), value: d.indirect_expenses, kind: "minus" },
    { ...term("depreciation"), value: d.depreciation, kind: "minus" },
    ...(d.disposal_gain !== 0 ? [{ label: t(d.disposal_gain > 0 ? "accounts.disposalGain" : "accounts.disposalLoss"), value: d.disposal_gain }] : []),
    { ...term("netProfit"), value: d.net_profit, kind: "total" },
  ]
  const extra: Row[] = [
    { ...term("totalCost"), value: d.total_cost },
    ...(division === "total" ? [{ label: t("accounts.giftsCost"), value: report.gifts_cost }] : [{ ...term("commonShare"), value: d.common_share }]),
    { ...term("collected"), value: d.collected },
  ]
  return (
    <Panel title={t(`accounts.report.${name}`)} action={<ExportButton name={name} range={range} rows={[...rows, ...extra].map((r) => [r.label, r.value])} />}>
      <Rows rows={rows} />
      <h3 className="mb-1 mt-6 text-sm font-semibold text-text">{t("accounts.goodToKnow")}</h3>
      <Rows rows={extra} />
      <p className="mt-3 text-xs text-text-muted">{t("accounts.revenueNote")}</p>
    </Panel>
  )
}

function BreakevenReport({ report, range }: { report: AccountsReport; range: DateRange }) {
  const { t } = useTranslation()
  const b = report.breakeven
  const costs: Row[] = [
    { label: t("accounts.breakeven.fixedLogged"), value: b.fixed_logged },
    ...(b.fixed_expected > 0 ? [{ label: t("accounts.breakeven.fixedExpected"), value: b.fixed_expected }] : []),
    { label: t("accounts.terms.depreciation.label"), term: "depreciation", value: b.depreciation },
    { label: t("accounts.breakeven.fixedTotal"), value: b.fixed_total, kind: "total" },
    { label: t("accounts.breakeven.variableCost"), value: b.variable_cost },
  ]
  const needed = [
    { key: "with", value: b.revenue_needed },
    { key: "without", value: b.revenue_needed_cash },
  ]
  const rows: (string | number | null)[][] = [
    ...costs.map((r) => [r.label, r.value]),
    [t("accounts.terms.margin.label"), b.margin],
    ...needed.map((n) => [t(`accounts.breakeven.${n.key}`), n.value]),
    [t("accounts.terms.revenue.label"), b.revenue],
    [t("accounts.breakeven.achieved"), b.achieved],
  ]
  return (
    <Panel title={<Term term="breakeven" />} action={<ExportButton name="breakeven" range={range} rows={rows} />}>
      <BreakevenBar report={report} />
      <div className="my-5 grid gap-3 sm:grid-cols-2">
        {needed.map((n) => (
          <div key={n.key} className="rounded-xl bg-surface-alt p-4">
            <p className="text-xs font-medium text-text-muted">{t(`accounts.breakeven.${n.key}`)}</p>
            <p className="mt-1 text-xl font-extrabold tabular-nums text-text">{n.value == null ? "—" : money(n.value)}</p>
          </div>
        ))}
      </div>
      <Rows rows={costs} />
      <p className="mt-3 flex flex-wrap items-center gap-x-2 text-sm text-text-muted"><Term term="margin" />: <strong className="text-text">{percent(b.margin)}</strong></p>
    </Panel>
  )
}

function ExpenseAnalysis({ orgId, report, range }: { orgId: string | undefined; report: AccountsReport; range: DateRange }) {
  const { t } = useTranslation()
  const years = useExpensesYearOverYear(orgId, 3)
  const staff = useSalarySpendByStaff(orgId, range)
  const top = report.expense_groups[0]?.amount ?? 0
  const rows: (string | number | null)[][] = [
    ...report.expense_groups.map((g) => [t("accounts.byGroup"), t(`accounts.group.${g.main_group}`), g.amount]),
    ...(years.data ?? []).map((y, i) => [t("accounts.yearOverYear"), y.year, i === 0 ? y.ytdComparableTotal : y.fullYearTotal]),
    ...(staff.data ?? []).map((s) => [t("accounts.salaryByStaff"), s.staffName, s.total]),
  ]
  return (
    <div className="space-y-4">
      <Panel
        title={t("accounts.byGroup")}
        action={<ExportButton name="expenses" range={range} headers={[t("accounts.section"), t("accounts.item"), t("accounts.amount")]} rows={rows} disabled={!years.data || !staff.data} />}
      >
        {report.expense_groups.length === 0 ? <p className="text-sm text-text-muted">{t("accounts.noExpenses")}</p> : (
          <div className="space-y-4">
            {report.expense_groups.map((g) => <BarRow key={g.main_group} label={t(`accounts.group.${g.main_group}`)} value={moneyExact(g.amount)} share={top > 0 ? g.amount / top : 0} />)}
          </div>
        )}
      </Panel>
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title={t("accounts.yearOverYear")}>
          <p className="mb-4 text-xs text-text-muted">{t("accounts.yearOverYearNote")}</p>
          <Loaded query={years}>
            {(list) => {
              const max = Math.max(1, ...list.map((y) => y.fullYearTotal))
              const [cur, last] = list
              return (
                <div className="space-y-4">
                  {list.map((y, i) => (
                    <BarRow
                      key={y.year} muted={i === 0} share={(i === 0 ? y.ytdComparableTotal : y.fullYearTotal) / max} value={money(i === 0 ? y.ytdComparableTotal : y.fullYearTotal)}
                      label={<>{y.year}{i === 0 ? <span className="ml-1.5 text-xs font-normal text-text-muted">{t("accounts.soFar")}</span> : null}</>}
                    />
                  ))}
                  {cur && last ? <p className="text-sm text-text">{t("accounts.yearSoFarCompare", { now: money(cur.ytdComparableTotal), before: money(last.ytdComparableTotal) })}</p> : null}
                </div>
              )
            }}
          </Loaded>
        </Panel>
        <Panel title={t("accounts.salaryByStaff")}>
          <Loaded query={staff}>
            {(list) => {
              const max = Math.max(1, ...list.map((s) => s.total))
              return list.length === 0 ? <p className="text-sm text-text-muted">{t("accounts.noSalaries")}</p> : (
                <div className="space-y-4">{list.map((s) => <BarRow key={s.staffId} label={s.staffName} value={moneyExact(s.total)} share={s.total / max} />)}</div>
              )
            }}
          </Loaded>
        </Panel>
      </div>
    </div>
  )
}
