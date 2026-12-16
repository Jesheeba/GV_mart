import { useState } from "react"
import { useTranslation } from "react-i18next"
import { TrendingUp } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { SegButton } from "@/components/shared/SegButton"
import { ScoreCard } from "@/components/shared/ScoreCard"
import { useMyScorecard } from "@/hooks/useScorecard"
import { toLocalMonthString } from "@/lib/local-date"
import { METRICS, type MetricKey } from "@/lib/validation/scorecard"
import type { MyScorecard, ScorecardMetric } from "@/services/technicianScorecard"

const MONTHS = ["thisMonth", "previousMonth"] as const

/** "6%", "4.5 ★", "2 days"… Money metrics never reach this card (technician_my_scorecard drops their values). */
export function formatValue(key: string, v: number, t: (k: string, o?: Record<string, unknown>) => string) {
  const unit = METRICS[key as MetricKey]?.unit
  if (unit === "pct") return `${v}%`
  if (unit === "stars") return `${v} ★`
  if (unit === "days") return t("technician.profile.scorecard.days", { count: v })
  return String(v)
}

/** Technician scorecard feature 5 (build-docs/features/tech-scorecard-technician-view.md): the technician's own score,
 *  grade and pillar bars, and per pillar the metric lines with what full marks needs. No money. */
export function MyScorecardCard({ enabled }: { enabled: boolean }) {
  const { t } = useTranslation()
  const k = (key: string, o?: Record<string, unknown>) => t(`technician.profile.scorecard.${key}`, o)
  const [which, setWhich] = useState<(typeof MONTHS)[number]>("thisMonth")
  const now = new Date()
  const month = `${toLocalMonthString(which === "thisMonth" ? now : new Date(now.getFullYear(), now.getMonth() - 1, 1))}-01`
  const q = useMyScorecard(enabled, month)
  const sc = q.data?.scorecard

  return (
    <Card className="gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <div className="flex items-center gap-2">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-info/10 text-info">
            <TrendingUp className="size-4" />
          </span>
          <p className="text-sm font-semibold text-text">{t("technician.profile.kpiTitle")}</p>
        </div>
        <div className="flex gap-[3px] rounded-full border border-border bg-surface-alt p-1">
          {MONTHS.map((m) => (
            <SegButton key={m} active={which === m} onClick={() => setWhich(m)}>{t(`reports.filters.presets.${m}`)}</SegButton>
          ))}
        </div>
      </div>

      {q.isLoading ? (
        <p className="px-1 text-sm text-text-muted">{t("common.loading")}</p>
      ) : q.isError ? (
        <div className="flex flex-col items-start gap-2 px-1">
          <p className="text-sm text-danger">{t("technician.errors.loadFailed")}</p>
          <Button type="button" variant="outline" size="sm" onClick={() => q.refetch()}>{t("common.retry")}</Button>
        </div>
      ) : q.data?.config_missing ? (
        <p className="px-1 text-sm text-text-muted">{k("notSetUp")}</p>
      ) : !sc || sc.points_available === 0 ? (
        <p className="px-1 text-sm text-text-muted">{k("notEnoughData")}</p>
      ) : (
        <>
          <ScoreCard tech={sc} />
          <PillarDetails sc={sc} />
          <p className="px-1 text-[11px] text-text-muted">{k("asOf", { date: q.data!.as_of })}</p>
        </>
      )}
    </Card>
  )
}

/** Per pillar: its metric lines, the value, points earned and what full marks needs (native disclosure, keyboard-friendly). */
export function PillarDetails({ sc }: { sc: Pick<NonNullable<MyScorecard["scorecard"]>, "pillars" | "metrics"> }) {
  const { t } = useTranslation()
  const k = (key: string, o?: Record<string, unknown>) => t(`technician.profile.scorecard.${key}`, o)
  const line = (m: ScorecardMetric) => {
    const pts = m.earned == null ? k("noData") : k("points", { earned: m.earned, points: m.points })
    const hint = m.value != null && m.full_at != null && m.earned != null && m.earned < m.points
      ? k("fullAt", { value: formatValue(m.key, m.full_at, t) }) : null
    return (
      <li key={m.key} className="flex items-start justify-between gap-3 py-1.5 text-xs">
        <span className="min-w-0">
          <span className="font-medium text-text">{t(`scorecard.metrics.${m.key}`)}</span>
          {m.value != null ? <span className="text-text-muted"> · {formatValue(m.key, m.value, t)}</span> : null}
          {hint ? <span className="block text-text-muted">{hint}</span> : null}
        </span>
        <span className="shrink-0 tabular-nums text-text-muted">{pts}</span>
      </li>
    )
  }

  return (
    <div className="divide-y divide-border rounded-xl border border-border px-3">
      {sc.pillars.map((p) => (
        <details key={p.pillar} className="py-1">
          <summary className="flex cursor-pointer items-center justify-between gap-2 py-1.5 text-sm font-medium text-text">
            <span>{t(`scorecard.pillars.${p.pillar}`)}</span>
            <span className="text-xs tabular-nums text-text-muted">{t("scorecard.card.outOf", { value: p.earned, max: p.max })}</span>
          </summary>
          <ul className="pb-1">{sc.metrics.filter((m) => m.pillar === p.pillar).map(line)}</ul>
        </details>
      ))}
    </div>
  )
}
