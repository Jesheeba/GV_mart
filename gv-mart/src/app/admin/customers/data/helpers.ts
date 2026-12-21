/** Server messages come as "customer data: <reason>"; the prefix is noise on screen. */
export function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error ?? "")
  return message.replace(/^customer data:\s*/i, "")
}

/** "12.5" -> 12.5, "" -> null (number inputs hold strings while typing). */
export function numOrNull(s: string): number | null {
  if (s.trim() === "") return null
  const n = Number(s)
  return Number.isFinite(n) ? n : Number.NaN
}

export const TEXTAREA_CLASS =
  "w-full resize-none rounded-xl border border-input bg-surface px-3 py-2 text-sm text-text outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30"
