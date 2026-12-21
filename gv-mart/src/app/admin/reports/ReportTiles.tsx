import type { ReactNode } from "react"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"
import type { Growth } from "@/services/salesManagement"

/** Service Overview tiles (owner 2026-12-08: small tiles, 2/3/6 per row). */
export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2" aria-label={title}>
      <div className="flex items-center gap-3">
        <h2 className="text-sm font-semibold text-text">{title}</h2>
        <span className="h-px flex-1 bg-border" aria-hidden />
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">{children}</div>
    </section>
  )
}

/** Small figure tile (owner 2026-12-08: cards much smaller): label, value with its % beside it, one short note. */
export function MiniTile({ label, value, pct, sub, loading }: { label: string; value: ReactNode; pct?: string; sub?: ReactNode; loading: boolean }) {
  return (
    <div className="h-full rounded-lg border border-border bg-card px-3 py-2">
      <p className="truncate text-[11px] font-medium text-text-muted" title={label}>{label}</p>
      {loading ? (
        <Skeleton className="mt-1 h-5 w-16" />
      ) : (
        <p className="flex flex-wrap items-baseline gap-x-1.5 tabular-nums">
          <span className="text-base font-bold text-text">{value}</span>
          {pct ? <span className="text-[11px] font-semibold text-text-muted">{pct}</span> : null}
        </p>
      )}
      {sub && !loading ? <p className="line-clamp-2 text-[10px] leading-tight text-text-muted">{sub}</p> : null}
    </div>
  )
}

// ── Sales Management + Service tabs (2026-12-09 / 2026-12-11) ──

/** "+25%" / "−5 pp" / "No data" / "—", green when better (up, or down for lowerIsBetter), red when worse. */
export function GrowthText({ g, noData, lowerIsBetter = false }: { g: Growth; noData: string; lowerIsBetter?: boolean }) {
  if (g.kind === "noData") return <span className="text-text-muted">{noData}</span>
  if (g.kind === "none") return <span className="text-text-muted">—</span>
  const text = `${g.value > 0 ? "+" : ""}${g.value}${g.kind === "pp" ? " pp" : "%"}`
  return <span className={cn("font-semibold", g.value === 0 ? "text-text-muted" : (g.value > 0) !== lowerIsBetter ? "text-success" : "text-danger")}>{text}</span>
}

export function Block({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="space-y-4" aria-label={title}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <h2 className="text-base font-semibold text-text">{title}</h2>
        {hint ? <p className="text-xs text-text-muted">{hint}</p> : null}
      </div>
      {children}
    </section>
  )
}

/** Summary card: label, big value with its % beside it, then one change line and at most one warning. */
export function StatCard({ label, value, pctText, change, note, warning, loading, className, tone, footer }: {
  label: string; value: ReactNode; pctText?: string; change?: ReactNode; note?: ReactNode; warning?: ReactNode; loading: boolean; className?: string
  /** Colour the big number (Collected green, Outstanding red); default plain text. */
  tone?: "success" | "danger"
  /** Extra content under the number, before the change line (e.g. a target progress bar). */
  footer?: ReactNode
}) {
  return (
    <div className={cn("flex h-full min-w-0 flex-col gap-1.5 rounded-xl border border-border bg-card p-5", className)}>
      <p className="truncate text-xs font-medium text-text-muted" title={label}>{label}</p>
      {loading ? (
        <Skeleton className="h-7 w-28" />
      ) : (
        <p className="flex flex-wrap items-baseline gap-x-2 tabular-nums">
          <span className={cn("text-2xl font-bold", tone === "success" ? "text-success" : tone === "danger" ? "text-danger" : "text-text")}>{value}</span>
          {pctText ? <span className="rounded-full bg-surface-alt px-2 py-0.5 text-xs font-semibold text-text-muted">{pctText}</span> : null}
        </p>
      )}
      {!loading ? (
        <div className="space-y-1 text-xs leading-snug">
          {footer}
          {change}
          {note ? <p className="text-text-muted">{note}</p> : null}
          {warning ? <p className="text-warning">{warning}</p> : null}
        </div>
      ) : null}
    </div>
  )
}
