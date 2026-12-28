import { useTranslation } from "react-i18next"
import { cn } from "@/lib/utils"
import type { AccountsReport } from "@/services/accounts"
import { money, percent } from "./accountsFormat"
import { breakevenReliable, breakevenSentence } from "./accountsLogic"

/** The break-even sentence, its bar, and where any estimate in it comes from. */
export function BreakevenBar({ report }: { report: AccountsReport }) {
  const { t } = useTranslation()
  const b = report.breakeven
  const { key, amounts } = breakevenSentence(report)
  const reliable = breakevenReliable(report.attention)
  const reached = (b.gap ?? -1) >= 0
  return (
    <div className="space-y-3">
      <p className="text-lg font-semibold leading-snug text-text">{t(key, Object.fromEntries(Object.entries(amounts).map(([k, v]) => [k, money(v)])))}</p>
      {reliable ? null : <p className="text-sm font-semibold text-danger">{t("accounts.breakeven.costMissing", { amount: money(report.attention.no_basis_revenue) })}</p>}
      {b.status === "ok" && reliable ? (
        <div className="flex items-center gap-3">
          <div className="h-3 min-w-0 flex-1 overflow-hidden rounded-full bg-border" aria-hidden>
            <div className={cn("h-full rounded-full", reached ? "bg-success" : "bg-accent")} style={{ width: `${Math.min(100, Math.max(0, b.achieved ?? 100))}%` }} />
          </div>
          {b.achieved == null ? null : <span className="shrink-0 text-sm font-bold tabular-nums text-text">{percent(b.achieved)}</span>}
        </div>
      ) : null}
      {report.running_month && b.fixed_expected > 0 ? <p className="text-xs text-text-muted">{t("accounts.breakeven.expectedNote", { amount: money(b.fixed_expected) })}</p> : null}
      {b.margin_basis === "last_3_months" && b.status !== "no_data" ? <p className="text-xs text-text-muted">{t("accounts.breakeven.last3Note")}</p> : null}
    </div>
  )
}
