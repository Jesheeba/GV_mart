import { useTranslation } from "react-i18next"
import { Input } from "@/components/ui/input"
import { rangeLabel, type CompareValue, type DateRange } from "@/services/reports"

const KINDS = ["lastYear", "previous", "custom"] as const

/**
 * sales-report-compare (owner 2026-12-09): "Compare With" — same period last year / previous period / custom.
 * `compared` is the resolved range (null while a custom range is incomplete or reversed).
 */
export function CompareWithFilter({
  value,
  onChange,
  compared,
}: {
  value: CompareValue
  onChange: (value: CompareValue) => void
  compared: DateRange | null
}) {
  const { t, i18n } = useTranslation()
  const custom = value.kind === "custom" ? value.range : null
  const incomplete = custom !== null && (!custom.from || !custom.to)
  const invalid = custom !== null && !incomplete && compared === null

  function pick(kind: (typeof KINDS)[number]) {
    if (kind === value.kind) return
    onChange(kind === "custom" ? { kind, range: { from: "", to: "" } } : { kind })
  }

  return (
    <fieldset className="space-y-2">
      <legend className="mb-1 text-xs font-medium text-text-muted">{t("reports.compare.title")}</legend>
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        {KINDS.map((kind) => (
          <label key={kind} className="flex cursor-pointer items-center gap-2 text-sm text-text">
            <input
              type="radio"
              name="report-compare-with"
              className="size-4 accent-[var(--ink)]"
              checked={value.kind === kind}
              onChange={() => pick(kind)}
            />
            {t(`reports.compare.${kind}`)}
          </label>
        ))}
      </div>

      {custom ? (
        <div className="flex flex-wrap items-end gap-2">
          {(["from", "to"] as const).map((side) => (
            <div key={side} className="space-y-1">
              <label htmlFor={`compare-${side}`} className="block text-xs font-medium text-text-muted">
                {t(`reports.filters.${side}`)}
              </label>
              <Input
                id={`compare-${side}`}
                type="date"
                value={custom[side]}
                onChange={(e) => onChange({ kind: "custom", range: { ...custom, [side]: e.target.value } })}
                className="h-9 w-auto"
                aria-invalid={invalid ? true : undefined}
                aria-describedby={invalid ? "compare-error" : undefined}
              />
            </div>
          ))}
        </div>
      ) : null}

      {incomplete ? (
        <p className="text-xs text-text-muted">{t("reports.compare.pickDates")}</p>
      ) : invalid ? (
        <p id="compare-error" role="alert" className="text-xs text-danger">
          {t("reports.compare.invalid")}
        </p>
      ) : compared ? (
        <p className="text-xs text-text-muted">{t("reports.compare.comparedWith", { range: rangeLabel(compared, i18n.language === "ta" ? "ta-IN" : "en-IN") })}</p>
      ) : null}
    </fieldset>
  )
}
