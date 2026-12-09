import { useTranslation } from "react-i18next"
import { toLocalDateString, toLocalMonthString } from "@/lib/local-date"
import { Download } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { SegButton } from "@/components/shared/SegButton"
import { cn } from "@/lib/utils"
import { periodToRange, rangeLabel, type PeriodMode, type PeriodValue } from "@/services/reports"
import { DateRangeFilter } from "./DateRangeFilter"

const SELECT_CLASS =
  "h-10 w-full min-w-0 rounded-xl border border-input bg-surface px-3.5 py-1 text-sm text-text transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30 disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-surface-alt disabled:opacity-50"

export const DEFAULT_MODES: PeriodMode[] = ["month", "year", "range"]

/** Shared Month/Year/Custom period picker — the default entry point for
 * every dashboard/report screen's date filter (see services/reports.ts's
 * PeriodValue doc comment for why this composes DateRangeFilter for Custom
 * mode instead of extending it in place). Fully controlled: callers own
 * `value: PeriodValue` and call `periodToRange(value)` once to feed their
 * existing report hooks — no query/hook signature needs to change. */
export function PeriodFilter({
  value,
  onChange,
  onExport,
  exportLabel,
  modes = DEFAULT_MODES,
}: {
  value: PeriodValue
  /** Which buttons to show; Day/Week only where a screen opts in (Sales & Service, 2026-12-09). */
  modes?: PeriodMode[]
  onChange: (value: PeriodValue) => void
  onExport?: () => void
  exportLabel?: string
}) {
  const { t, i18n } = useTranslation()
  const now = new Date()
  const currentYear = now.getFullYear()
  const years = Array.from({ length: 6 }, (_, i) => currentYear - i)

  function switchMode(mode: PeriodMode) {
    if (mode === value.mode) return
    if (mode === "day" || mode === "week") onChange({ mode, date: toLocalDateString(now) })
    else if (mode === "month") onChange({ mode: "month", month: toLocalMonthString(now) })
    else if (mode === "year") onChange({ mode: "year", year: currentYear })
    else onChange({ mode: "range", range: { from: toLocalDateString(now), to: toLocalDateString(now) } })
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex min-w-0 max-w-full flex-wrap items-end gap-2.5">
          <div className="flex max-w-full gap-[3px] overflow-x-auto rounded-full border border-border bg-surface-alt p-1">
            {modes.map((mode) => (
              <SegButton key={mode} className="shrink-0" active={value.mode === mode} onClick={() => switchMode(mode)}>
                {t(`reports.filters.mode.${mode}`)}
              </SegButton>
            ))}
          </div>

          {value.mode === "day" || value.mode === "week" ? (
            <div className="space-y-1">
              <label htmlFor="period-filter-date" className="block text-xs font-medium text-text-muted">
                {t(`reports.filters.mode.${value.mode}`)}
              </label>
              <div className="flex items-center gap-2">
                <Input
                  id="period-filter-date"
                  type="date"
                  value={value.date}
                  onChange={(e) => e.target.value && onChange({ mode: value.mode, date: e.target.value })}
                  className="h-9 w-auto"
                  aria-describedby={value.mode === "week" ? "period-filter-week" : undefined}
                />
                {value.mode === "week" ? (
                  <span id="period-filter-week" className="text-xs text-text-muted">
                    {t("reports.filters.weekRange", { range: rangeLabel(periodToRange(value), i18n.language === "ta" ? "ta-IN" : "en-IN") })}
                  </span>
                ) : null}
              </div>
            </div>
          ) : null}

          {value.mode === "month" ? (
            <div className="space-y-1">
              <label htmlFor="period-filter-month" className="block text-xs font-medium text-text-muted">
                {t("reports.filters.mode.month")}
              </label>
              <Input
                id="period-filter-month"
                type="month"
                value={value.month}
                onChange={(e) => onChange({ mode: "month", month: e.target.value })}
                className="h-9 w-auto"
              />
            </div>
          ) : null}

          {value.mode === "year" ? (
            <div className="space-y-1">
              <label htmlFor="period-filter-year" className="block text-xs font-medium text-text-muted">
                {t("reports.filters.mode.year")}
              </label>
              <select
                id="period-filter-year"
                value={value.year}
                onChange={(e) => onChange({ mode: "year", year: Number(e.target.value) })}
                className={cn(SELECT_CLASS, "h-9 w-auto")}
              >
                {years.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
        </div>

        {onExport && value.mode !== "range" ? (
          <Button type="button" variant="outline" size="sm" onClick={onExport}>
            <Download className="size-3.5" />
            {exportLabel ?? t("reports.filters.exportCsv")}
          </Button>
        ) : null}
      </div>

      {value.mode === "range" ? (
        <DateRangeFilter
          range={value.range}
          onChange={(range) => onChange({ mode: "range", range })}
          onExport={onExport}
          exportLabel={exportLabel}
        />
      ) : null}
    </div>
  )
}
