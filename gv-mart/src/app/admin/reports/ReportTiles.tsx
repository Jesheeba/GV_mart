import type { ReactNode } from "react"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"

/** Shared by Service Overview and Sales Management (owner 2026-12-08: small tiles, 2/3/6 per row). */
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
/** `wrap`: show the whole note instead of clamping it to two lines (Sales Management notes carry warnings + links). */
export function MiniTile({ label, value, pct, sub, loading, wrap = false }: { label: string; value: ReactNode; pct?: string; sub?: ReactNode; loading: boolean; wrap?: boolean }) {
  return (
    <div className="h-full rounded-lg border border-border bg-card px-3 py-2">
      <p className="truncate text-[11px] font-medium text-text-muted" title={label}>{label}</p>
      {loading ? (
        <Skeleton className="mt-1 h-5 w-16" />
      ) : (
        <p className="flex items-baseline gap-1.5 tabular-nums">
          <span className="text-base font-bold text-text">{value}</span>
          {pct ? <span className="text-[11px] font-semibold text-text-muted">{pct}</span> : null}
        </p>
      )}
      {sub && !loading ? <div className={cn(!wrap && "line-clamp-2", "text-[10px] leading-tight text-text-muted")}>{sub}</div> : null}
    </div>
  )
}
