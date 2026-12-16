import { useTranslation } from "react-i18next"
import { cn } from "@/lib/utils"
import { fillPct, type TechnicianScore } from "@/services/technicianScorecard"

/** Grade chip: the grade is always written out, colour only repeats it. */
export function GradeChip({ grade, className }: { grade: string | null; className?: string }) {
  const { t } = useTranslation()
  const tone = !grade ? "bg-surface-alt text-text-muted"
    : grade.startsWith("A") ? "bg-success/15 text-success"
    : grade === "B" ? "bg-info/15 text-info"
    : grade === "C" ? "bg-warning/15 text-warning"
    : "bg-danger/15 text-danger"
  return <span className={cn("inline-flex min-w-9 justify-center rounded-full px-2 py-0.5 text-xs font-bold", tone, className)}>{grade ?? t("scorecard.card.noScore")}</span>
}

/** Thin labelled bar; the text beside it carries the value, the bar only repeats it. */
export function PointsBar({ label, earned, max, available }: { label: string; earned: number; max: number; available: number }) {
  const { t } = useTranslation()
  const pct = fillPct(earned, max)
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="truncate font-medium text-text">{label}</span>
        <span className="shrink-0 tabular-nums text-text-muted">
          {available > 0 ? t("scorecard.card.outOf", { value: earned, max }) : t("scorecard.card.noData")}
        </span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-surface-alt" role="meter" aria-label={label} aria-valuenow={earned} aria-valuemin={0} aria-valuemax={max}>
        <div className="h-full rounded-full bg-accent" style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}

/** Photo 4: "Technician final score card": score ring, grade and the six pillar bars. */
export function ScoreCard({ tech }: { tech: Pick<TechnicianScore, "score" | "grade" | "pillars" | "points_available"> }) {
  const { t } = useTranslation()
  const C = 2 * Math.PI * 42
  const filled = ((tech.score ?? 0) / 100) * C
  return (
    <div className="flex flex-col gap-5 rounded-xl border border-border bg-card p-5 sm:flex-row sm:items-center">
      <div className="flex shrink-0 flex-col items-center gap-2">
        <div
          className="relative size-32"
          role="img"
          aria-label={tech.score == null ? t("scorecard.card.noScore") : t("scorecard.card.scoreAria", { score: tech.score, grade: tech.grade })}
        >
          <svg viewBox="0 0 100 100" className="size-full -rotate-90" aria-hidden>
            <circle cx="50" cy="50" r="42" fill="none" strokeWidth="9" className="stroke-surface-alt" />
            <circle cx="50" cy="50" r="42" fill="none" strokeWidth="9" strokeLinecap="round" className="stroke-accent"
              strokeDasharray={`${filled} ${C}`} />
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center" aria-hidden>
            <span className="text-3xl font-bold tabular-nums text-text">{tech.score ?? "—"}</span>
            <span className="text-[11px] text-text-muted">/ 100</span>
          </div>
        </div>
        <GradeChip grade={tech.grade} className="text-sm" />
        <p className="text-center text-xs font-medium text-text-muted">{t("scorecard.card.title")}</p>
      </div>
      <div className="min-w-0 flex-1 space-y-3">
        {tech.pillars.map((p) => (
          <PointsBar key={p.pillar} label={t(`scorecard.pillars.${p.pillar}`)} earned={p.earned} max={p.max} available={p.available} />
        ))}
        {tech.points_available > 0 && tech.points_available < 100 ? (
          <p className="text-xs text-text-muted">{t("scorecard.card.scoredOn", { points: tech.points_available })}</p>
        ) : null}
      </div>
    </div>
  )
}
