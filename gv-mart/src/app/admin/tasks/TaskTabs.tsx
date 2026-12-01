import type { ReactNode } from "react"
import type { CompletedFilter, TaskTab } from "@/lib/task-rules"
import { cn } from "@/lib/utils"

export const TASK_TABS: TaskTab[] = ["active", "mine", "verify", "completed", "cancelled"]
export const COMPLETED_FILTERS: CompletedFilter[] = ["all", "onTime", "late", "awaiting", "verified"]

export function FilterChip({
  active,
  onClick,
  children,
  highlight,
  small,
}: {
  active: boolean
  onClick: () => void
  children: ReactNode
  /** draws attention without being selected (To verify has tasks waiting) */
  highlight?: boolean
  small?: boolean
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={cn(
        "rounded-full border px-[15px] font-bold transition-colors",
        small ? "py-1 text-[11px]" : "py-2 text-xs",
        active ? "border-border bg-ink text-white" : highlight ? "border-warning bg-warning/10 text-warning" : "border-border bg-surface text-ink"
      )}
    >
      {children}
    </button>
  )
}
