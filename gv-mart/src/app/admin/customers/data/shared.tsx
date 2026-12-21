import type { ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { Card } from "@/components/ui/card"
import { cn } from "@/lib/utils"

/** One section of the tab: numbered title, optional right-side actions, body. */
export function DataSection({ n, title, actions, children }: { n: number; title: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <Card size="default">
      <section aria-labelledby={`cdf-section-${n}`} className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id={`cdf-section-${n}`} className="text-base font-semibold text-text">
            {n}. {title}
          </h2>
          {actions}
        </div>
        {children}
      </section>
    </Card>
  )
}

/** Yes / No pair with pressed state (an explicit answer, no default). */
export function YesNo({ value, onChange, disabled, label }: { value: boolean | null; onChange: (v: boolean) => void; disabled?: boolean; label: string }) {
  const { t } = useTranslation()
  const btn = (v: boolean) => (
    <button
      type="button"
      aria-pressed={value === v}
      disabled={disabled}
      onClick={() => onChange(v)}
      className={cn(
        "h-9 min-w-14 rounded-lg border px-3 text-sm font-medium transition-colors disabled:opacity-60",
        value === v ? "border-primary bg-primary text-primary-foreground" : "border-border bg-surface text-text hover:bg-surface-alt"
      )}
    >
      {v ? t("common.yes") : t("common.no")}
    </button>
  )
  return (
    <div role="group" aria-label={label} className="flex gap-1.5">
      {btn(true)}
      {btn(false)}
    </div>
  )
}
