// F1 (build-docs/features/tech-onsite-timer.md): the on-site header shows
// "work left" from the checklist, so ticking a 10-min step drops it by 10.
// The red overrun limit uses the same checklist total, so the two can't disagree.

export interface TimedStep {
  id: string
  expectedMinutes: number
  doneAt: string | null
}

/** Total planned minutes of every checklist step. */
export function planMinutes(steps: TimedStep[]): number {
  return steps.reduce((sum, s) => sum + Math.max(0, s.expectedMinutes), 0)
}

/** Planned minutes of the steps not yet ticked. */
export function workLeftMinutes(steps: TimedStep[]): number {
  return planMinutes(steps.filter((s) => !s.doneAt))
}

/**
 * When work on `step` started: the most recent tick of any OTHER step, or the visit start.
 * Order-independent: ticking items out of list order no longer measures from the visit start
 * (which double-counted time and showed false "completed late" flags).
 */
export function stepStartMs(steps: TimedStep[], step: TimedStep, visitStartMs: number | null, atMs: number): number | null {
  let latest = visitStartMs
  for (const s of steps) {
    if (s.id === step.id || !s.doneAt) continue
    const ms = new Date(s.doneAt).getTime()
    if (ms <= atMs && (latest == null || ms > latest)) latest = ms
  }
  return latest
}

/** m:ss under an hour, h:mm:ss after, so 100 minutes reads "1:40:00", not "100:00". */
export function formatElapsed(totalSec: number): string {
  const sec = Math.max(0, Math.floor(totalSec))
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = String(sec % 60).padStart(2, "0")
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`
}
