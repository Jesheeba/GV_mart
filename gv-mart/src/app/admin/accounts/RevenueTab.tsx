import { useTranslation } from "react-i18next"
import { useAccountsReport } from "@/hooks/useAccounts"
import type { AccountsReport } from "@/services/accounts"
import type { DateRange } from "@/services/reports"
import { money } from "./accountsFormat"
import { BarRow, Loaded, Panel, Term } from "./accountsUi"

export function RevenueTab({ orgId, range }: { orgId: string | undefined; range: DateRange }) {
  const { t } = useTranslation()
  return (
    <Loaded query={useAccountsReport(orgId, range)} rows={6}>
      {(report) => (
        <div className="space-y-4">
          <p className="text-sm text-text-muted">{t("accounts.revenueNote")}</p>
          <div className="grid gap-4 lg:grid-cols-2">
            <RevenueBlock report={report} division="sales" />
            <RevenueBlock report={report} division="service" />
          </div>
        </div>
      )}
    </Loaded>
  )
}

function RevenueBlock({ report, division }: { report: AccountsReport; division: "sales" | "service" }) {
  const { t } = useTranslation()
  const d = report.divisions[division]
  const total = report.divisions.total.revenue
  const share = (v: number) => (total > 0 ? v / total : 0)
  const shareText = (v: number) => t("accounts.shareOfRevenue", { pct: Math.round(share(v) * 1000) / 10 })
  return (
    <Panel title={t(`accounts.costCentre.${division}`)}>
      <p className="text-2xl font-extrabold tabular-nums tracking-tight text-text">{money(d.revenue)}</p>
      <p className="mb-5 mt-1 flex flex-wrap items-center gap-x-2 text-sm text-text-muted">
        {shareText(d.revenue)} · <Term term="collected" />: <span className="font-semibold tabular-nums text-text">{money(d.collected)}</span>
      </p>
      <div className="space-y-4">
        {report.sources.filter((s) => s.division === division).map((s) => (
          <div key={s.source}>
            <BarRow label={t(`accounts.source.${s.source}`)} value={money(s.revenue)} share={share(s.revenue)} />
            <p className="mt-1 text-xs text-text-muted">{shareText(s.revenue)} · {t("accounts.collectedAmount", { amount: money(s.collected) })}</p>
          </div>
        ))}
      </div>
      {division === "service" ? <p className="mt-4 text-xs text-text-muted">{t("accounts.amcNote")}</p> : null}
    </Panel>
  )
}
