import { useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { useToast } from "@/components/ui/toast-context"
import { useProfile } from "@/hooks/useProfile"
import { useSaveScorecardMetrics, useScorecardMetrics } from "@/hooks/useScorecard"
import { NO_SPINNER } from "@/lib/fieldWidth"
import { cn } from "@/lib/utils"
import { METRICS, PILLARS, scorecardMetricEditSchema, scorecardSaveProblem, type MetricKey, type ScorecardMetricEdit } from "@/lib/validation/scorecard"

type Draft = { points: string; zero_at: string; full_at: string; is_active: boolean }
const toDraft = (r: { points: number; zero_at: number; full_at: number; is_active: boolean }): Draft => ({
  points: String(r.points),
  zero_at: String(r.zero_at),
  full_at: String(r.full_at),
  is_active: r.is_active,
})

/** Technician scorecard feature 2 — Masters → Scorecard targets (master-only page). Each metric scores linearly from
 *  "0 marks at" to "Full marks at"; active points must total 100 (also enforced by set_scorecard_metrics). */
export function ScorecardTargetsTab() {
  const { t } = useTranslation()
  const { data: profile } = useProfile()
  const { data: rows, isLoading, isError, refetch } = useScorecardMetrics(profile?.org_id)
  const save = useSaveScorecardMetrics()
  const { toast } = useToast()
  const [draft, setDraft] = useState<Record<string, Draft>>({})

  useEffect(() => {
    if (rows) setDraft(Object.fromEntries(rows.map((r) => [r.key, toDraft(r)])))
  }, [rows])

  // Parse every row; the first problem (bad number, same targets, total, empty pillar) blocks Save.
  const parsed = useMemo(() => {
    const out: ScorecardMetricEdit[] = []
    const rowErrors: Record<string, string> = {}
    for (const r of rows ?? []) {
      const d = draft[r.key]
      if (!d) continue
      const p = scorecardMetricEditSchema.safeParse({ key: r.key, ...d })
      if (p.success) out.push(p.data)
      else rowErrors[r.key] = p.error.issues[0]?.message ?? "masters.scorecard.errors.target"
    }
    return { out, rowErrors }
  }, [rows, draft])
  const valid = Object.keys(parsed.rowErrors).length === 0
  const problem = valid ? scorecardSaveProblem(parsed.out) : null
  const activeTotal = parsed.out.filter((r) => r.is_active).reduce((s, r) => s + r.points, 0)
  const dirty = (rows ?? []).some((r) => JSON.stringify(toDraft(r)) !== JSON.stringify(draft[r.key]))

  if (isLoading) return <Skeleton className="h-96 w-full" />
  if (isError)
    return (
      <Card className="items-start gap-2 px-5">
        <p className="text-sm text-danger">{t("masters.scorecard.loadFailed")}</p>
        <Button size="sm" variant="outline" onClick={() => refetch()}>
          {t("common.retry")}
        </Button>
      </Card>
    )
  if (!rows?.length) return <p className="text-sm text-text-muted">{t("masters.scorecard.empty")}</p>

  const set = (key: string, patch: Partial<Draft>) => setDraft((s) => ({ ...s, [key]: { ...s[key], ...patch } }))
  const cell = (key: string, field: "points" | "zero_at" | "full_at", label: string) => (
    <Input
      aria-label={label}
      type="number"
      inputMode="decimal"
      step="any"
      className={cn("h-9 w-24", NO_SPINNER)}
      value={draft[key]?.[field] ?? ""}
      onChange={(e) => set(key, { [field]: e.target.value })}
    />
  )

  return (
    <div className="space-y-3">
      <Card className="gap-1.5 px-5">
        <p className="text-sm font-semibold text-text">{t("masters.scorecard.title")}</p>
        <p className="text-xs text-text-muted">{t("masters.scorecard.howItWorks")}</p>
        <p className="text-xs text-text-muted">{t("masters.scorecard.grades")}</p>
      </Card>

      {PILLARS.map((pillar) => {
        const pillarRows = rows.filter((r) => METRICS[r.key as MetricKey]?.pillar === pillar)
        const pillarPoints = parsed.out.filter((r) => r.is_active && METRICS[r.key].pillar === pillar).reduce((s, r) => s + r.points, 0)
        return (
          <Card key={pillar} className="gap-2 px-5">
            <div className="flex items-baseline justify-between gap-2">
              <h3 className="text-sm font-bold text-text">{t(`scorecard.pillars.${pillar}`)}</h3>
              <span className="text-xs font-semibold tabular-nums text-text-muted">{t("masters.scorecard.pillarPoints", { points: pillarPoints })}</span>
            </div>
            <div className="-mx-5 overflow-x-auto px-5">
              <table className="w-full min-w-[34rem] text-sm">
                <thead>
                  <tr className="text-left text-xs text-text-muted">
                    <th scope="col" className="py-1 font-medium">{t("masters.scorecard.metric")}</th>
                    <th scope="col" className="py-1 font-medium">{t("masters.scorecard.points")}</th>
                    <th scope="col" className="py-1 font-medium">{t("masters.scorecard.zeroAt")}</th>
                    <th scope="col" className="py-1 font-medium">{t("masters.scorecard.fullAt")}</th>
                    <th scope="col" className="py-1 font-medium">{t("masters.scorecard.active")}</th>
                  </tr>
                </thead>
                <tbody>
                  {pillarRows.map((r) => {
                    const key = r.key as MetricKey
                    const d = draft[key]
                    const label = t(`scorecard.metrics.${key}`)
                    const lowerBetter = d && Number(d.full_at) < Number(d.zero_at)
                    const err = parsed.rowErrors[key]
                    return (
                      <tr key={key} className={cn("border-t border-border align-top", d && !d.is_active && "opacity-60")}>
                        <th scope="row" className="py-2 pr-2 text-left font-normal">
                          <span className="text-text">{label}</span>
                          <span className="block text-xs text-text-muted">
                            {t(`scorecard.units.${METRICS[key].unit}`)}
                            {lowerBetter ? ` · ${t("masters.scorecard.lowerIsBetter")}` : ""}
                          </span>
                          {err ? (
                            <span role="alert" className="block text-xs text-danger">
                              {t(err)}
                            </span>
                          ) : null}
                        </th>
                        <td className="py-2 pr-2">{cell(key, "points", `${label} — ${t("masters.scorecard.points")}`)}</td>
                        <td className="py-2 pr-2">{cell(key, "zero_at", `${label} — ${t("masters.scorecard.zeroAt")}`)}</td>
                        <td className="py-2 pr-2">{cell(key, "full_at", `${label} — ${t("masters.scorecard.fullAt")}`)}</td>
                        <td className="py-2">
                          <input
                            type="checkbox"
                            className="size-4 accent-accent"
                            aria-label={`${label} — ${t("masters.scorecard.active")}`}
                            checked={d?.is_active ?? true}
                            onChange={(e) => set(key, { is_active: e.target.checked })}
                          />
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </Card>
        )
      })}

      <Card className="flex-row flex-wrap items-center justify-between gap-3 px-5">
        <div>
          <p className={cn("text-sm font-bold tabular-nums", activeTotal === 100 ? "text-text" : "text-danger")}>
            {t("masters.scorecard.total", { points: Math.round(activeTotal * 100) / 100 })}
          </p>
          {problem ? (
            <p role="alert" className="text-xs text-danger">
              {t(problem.key, { total: problem.total })}
            </p>
          ) : null}
          {save.error ? <p className="text-xs text-danger">{(save.error as Error).message}</p> : null}
        </div>
        <div className="flex gap-2">
          <Button type="button" size="sm" variant="outline" disabled={!dirty || save.isPending} onClick={() => setDraft(Object.fromEntries(rows.map((r) => [r.key, toDraft(r)])))}>
            {t("masters.scorecard.reset")}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!dirty || !valid || !!problem || save.isPending}
            onClick={() => save.mutate(parsed.out, { onSuccess: () => toast.success(t("masters.scorecard.saved")) })}
          >
            {save.isPending ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
            {t("masters.scorecard.save")}
          </Button>
        </div>
      </Card>
    </div>
  )
}
