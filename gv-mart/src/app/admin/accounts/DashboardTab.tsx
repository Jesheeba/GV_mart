import type { ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { Link } from "react-router-dom"
import { ChevronRight, TriangleAlert } from "lucide-react"
import { useAccountsReport } from "@/hooks/useAccounts"
import { cn } from "@/lib/utils"
import type { AccountsReport, DivisionFigures } from "@/services/accounts"
import { compareRange, periodToRange, rangeLabel, type PeriodValue } from "@/services/reports"
import { ChangeLine } from "../reports/ChangeLine"
import type { AccountsTab } from "./AccountsPage"
import { money, percent } from "./accountsFormat"
import { attentionKeys, type AccountsPanel, type AttentionKey } from "./accountsLogic"
import { Loaded, Panel, Term, type TermKey } from "./accountsUi"
import { BreakevenBar } from "./BreakevenBar"

const CARDS: { term: TermKey; field: "revenue" | "total_cost" | "gross_profit" | "net_profit"; tab: AccountsTab }[] = [
  { term: "revenue", field: "revenue", tab: "revenue" },
  { term: "totalCost", field: "total_cost", tab: "expenses" },
  { term: "grossProfit", field: "gross_profit", tab: "reports" },
  { term: "netProfit", field: "net_profit", tab: "reports" },
]

export function DashboardTab({ orgId, period, openTab, open }: { orgId: string | undefined; period: PeriodValue; openTab: (t: AccountsTab) => void; open: (p: AccountsPanel) => void }) {
  const { t, i18n } = useTranslation()
  const compared = compareRange(period, { kind: "previous" })
  const query = useAccountsReport(orgId, periodToRange(period))
  const prev = useAccountsReport(orgId, compared)

  return (
    <Loaded query={query} rows={8}>
      {(report) => (
        <div className="space-y-4">
          <Panel title={<Term term="breakeven" />}><BreakevenBar report={report} /></Panel>

          <div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {CARDS.map(({ term, field, tab }) => {
                const value = report.divisions.total[field]
                return (
                  <div key={field} className="relative rounded-card border border-border bg-surface p-5 transition-colors hover:border-accent">
                    {/* The whole card opens its tab; the "?" and Retry sit above it and keep their own tap. */}
                    <button
                      type="button" onClick={() => openTab(tab)} aria-label={t("accounts.openDetails", { name: t(`accounts.terms.${term}.label`) })}
                      className="absolute inset-0 rounded-card outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                    />
                    <div className="flex items-center justify-between text-sm font-medium text-text-muted">
                      <Term term={term} className="relative" />
                      <ChevronRight className="size-4" aria-hidden />
                    </div>
                    <p className={cn("mt-2 text-2xl font-extrabold tabular-nums tracking-tight text-text", term === "netProfit" && (value < 0 ? "text-danger" : "text-success"))}>
                      {money(value)}
                    </p>
                    {term === "netProfit" && value < 0 ? <p className="text-xs font-semibold text-danger">{t("accounts.loss")}</p> : null}
                    {/* Early in a month profit looks too good: rent and salaries are not entered yet. */}
                    {term === "netProfit" && report.running_month && report.breakeven.fixed_expected > 0 ? (
                      <p className="text-xs font-semibold text-warning">{t("accounts.stillToCome", { amount: money(report.breakeven.fixed_expected) })}</p>
                    ) : null}
                    <div className="pointer-events-none relative text-xs [&_button]:pointer-events-auto">
                      <ChangeLine
                        cur={value} prev={prev.data?.divisions.total[field]} compared={compared} format={money} short lowerIsBetter={field === "total_cost"}
                        loading={prev.isLoading} failed={prev.isError} onRetry={() => prev.refetch()}
                      />
                    </div>
                  </div>
                )
              })}
            </div>
            {compared ? <p className="mt-2 text-xs text-text-muted">{t("reports.compare.comparedWith", { range: rangeLabel(compared, i18n.language === "ta" ? "ta-IN" : "en-IN") })}</p> : null}
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <DivisionPanel title={t("accounts.costCentre.sales")} d={report.divisions.sales} />
            <DivisionPanel title={t("accounts.costCentre.service")} d={report.divisions.service} />
          </div>

          <Attention report={report} openTab={openTab} open={open} />
        </div>
      )}
    </Loaded>
  )
}

function DivisionPanel({ title, d }: { title: string; d: DivisionFigures }) {
  const rows: { term: TermKey; value: string; strong?: boolean; negative?: boolean }[] = [
    { term: "revenue", value: money(d.revenue) },
    { term: "itemCost", value: money(d.item_cost) },
    { term: "directExpenses", value: money(d.direct_expenses) },
    { term: "grossProfit", value: `${money(d.gross_profit)}${d.gross_margin == null ? "" : ` (${percent(d.gross_margin)})`}`, strong: true, negative: d.gross_profit < 0 },
    { term: "netProfit", value: money(d.net_profit), strong: true, negative: d.net_profit < 0 },
  ]
  return (
    <Panel title={title}>
      <dl className="divide-y divide-border">
        {rows.map((r) => (
          <div key={r.term} className="flex flex-wrap items-center justify-between gap-x-3 py-2 text-sm">
            <dt className={r.strong ? "font-semibold text-text" : "text-text-muted"}><Term term={r.term} /></dt>
            <dd className={cn("ml-auto tabular-nums text-text", r.strong && "font-bold", r.negative && "text-danger")}>{r.value}</dd>
          </div>
        ))}
      </dl>
    </Panel>
  )
}

function Attention({ report, openTab, open }: { report: AccountsReport; openTab: (t: AccountsTab) => void; open: (p: AccountsPanel) => void }) {
  const { t } = useTranslation()
  const a = report.attention
  const keys = attentionKeys(a)
  if (keys.length === 0) return null
  const linkClass = "font-semibold text-accent underline-offset-2 hover:underline focus-visible:underline"
  const items: Record<AttentionKey, { text: ReactNode; action: ReactNode }> = {
    uncosted: {
      text: (
        <>
          {t("accounts.attention.uncosted", { count: a.uncosted_bills, amount: money(a.est_cost) })}
          {a.no_basis_revenue > 0 ? <strong className="mt-1 block text-danger">{t("accounts.attention.noBasis", { amount: money(a.no_basis_revenue) })}</strong> : null}
        </>
      ),
      action: <Link to="/admin/masters" className={linkClass}>{t("accounts.attention.setCostPrices")}</Link>,
    },
    giftsMissingCost: {
      text: t("accounts.attention.giftsMissingCost", { count: a.gifts_missing_cost }),
      action: <Link to="/admin/masters" className={linkClass}>{t("accounts.attention.setCostPrices")}</Link>,
    },
    categories: {
      text: t("accounts.attention.categories", { count: a.unclassified_categories }),
      action: <button type="button" className={linkClass} onClick={() => open({ kind: "categories" })}>{t("accounts.manageCategories")}</button>,
    },
    salaries: {
      text: t("accounts.attention.salaries", { count: a.salaries_not_posted }),
      action: <Link to="/admin/hr" className={linkClass}>{t("accounts.openSalary")}</Link>,
    },
    petrol: {
      text: t("accounts.attention.petrol", { amount: money(a.petrol_overlap) }),
      action: <button type="button" className={linkClass} onClick={() => openTab("expenses")}>{t("accounts.attention.seeExpenses")}</button>,
    },
  }
  return (
    <Panel title={t("accounts.attention.title")}>
      <ul className="divide-y divide-border">
        {keys.map((k) => (
          <li key={k} className="flex flex-wrap items-start gap-x-3 gap-y-1 py-2.5 text-sm text-text">
            <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
            <div className="min-w-0 flex-1 basis-52">{items[k].text}</div>
            {items[k].action}
          </li>
        ))}
      </ul>
    </Panel>
  )
}
