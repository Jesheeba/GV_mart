import { useTranslation } from "react-i18next"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"
import { percentChange, rangeLabel, type DateRange } from "@/services/reports"

/**
 * sales-report-compare (owner 2026-12-09): one line under a figure — "▲ 13% vs 1–9 Dec 2025 (₹1,10,000)".
 * Up = green, down = red, "New" when the compared period was 0, "No change" when equal. Loading shows a skeleton
 * (never a fake 0%); a failed comparison shows "—" + retry and never hides the current figure.
 */
export function ChangeLine({
  cur,
  prev,
  compared,
  format,
  loading,
  failed,
  onRetry,
  onAccent = false,
  short = false,
  lowerIsBetter = false,
}: {
  cur: number | null | undefined
  prev: number | null | undefined
  compared: DateRange | null
  format: (n: number) => string
  loading: boolean
  failed: boolean
  onRetry: () => void
  /** On the filled highlight card: plain white text, no green/red. */
  onAccent?: boolean
  /** Leave the compared range out (the screen states it once): "▲ 25% (₹27,84,000)". */
  short?: boolean
  /** A rise is bad news (rework, cancellations, cost, resolution time): red up, green down. */
  lowerIsBetter?: boolean
}) {
  const { t, i18n } = useTranslation()
  if (!compared) return null
  if (loading) return <Skeleton className={cn("mt-1 block h-3.5 w-32", onAccent && "bg-white/30")} />
  if (failed) {
    return (
      <span className="mt-0.5 block font-normal">
        {t("reports.compare.failed")}{" "}
        <button type="button" className="underline" onClick={onRetry}>
          {t("common.retry")}
        </button>
      </span>
    )
  }
  const c = percentChange(cur, prev)
  if (c === null) return null
  const vars = { range: rangeLabel(compared, i18n.language === "ta" ? "ta-IN" : "en-IN"), value: format(prev as number) }
  const base = short ? "reports.compare.changeShort" : "reports.compare.change"
  const text =
    c === "new" ? t(`${base}.new`, vars)
    : c === "same" ? t(`${base}.same`, vars)
    : t(c.pct >= 0 ? `${base}.up` : `${base}.down`, { ...vars, pct: Math.abs(c.pct) })
  const tone = onAccent || typeof c === "string" || c.pct === 0 ? "" : (c.pct > 0) !== lowerIsBetter ? "text-success" : "text-danger"
  return <span className={cn("mt-0.5 block font-semibold tabular-nums", tone)}>{text}</span>
}
