import { useEffect, useState, type ComponentProps } from "react"
import { Input } from "@/components/ui/input"

/** Whole number from typed text, or null while it isn't a usable value yet (blank, below `min`, not a number). Capped at `max`. */
export function parseMinNumber(raw: string, min = 1, max?: number): number | null {
  if (raw.trim() === "") return null
  const n = Math.floor(Number(raw))
  if (!Number.isFinite(n) || n < min) return null
  return max != null ? Math.min(max, n) : n
}

/**
 * A whole-number box with a minimum (default 1) that can still be cleared while typing.
 * Bug fix: inputs that forced `Number(value) || 1` on every keystroke made the "1" impossible
 * to backspace away, so typing "2" gave "12"/"21". Here the text is a local draft; only a
 * valid number reaches `onValueChange`, and leaving the box blank snaps back to the last valid value.
 */
export function MinNumberInput({
  value,
  onValueChange,
  min = 1,
  max,
  onBlur,
  ...props
}: Omit<ComponentProps<typeof Input>, "value" | "onChange" | "type" | "min" | "max"> & {
  value: number
  onValueChange: (value: number) => void
  min?: number
  max?: number
}) {
  const [draft, setDraft] = useState(String(value))
  useEffect(() => {
    setDraft((d) => (parseMinNumber(d, min, max) === value ? d : String(value)))
  }, [value, min, max])

  return (
    <Input
      {...props}
      type="number"
      inputMode="numeric"
      min={min}
      max={max}
      step={1}
      value={draft}
      onChange={(e) => {
        setDraft(e.target.value)
        const n = parseMinNumber(e.target.value, min, max)
        if (n != null && n !== value) onValueChange(n)
      }}
      onBlur={(e) => {
        setDraft(String(value))
        onBlur?.(e)
      }}
    />
  )
}
