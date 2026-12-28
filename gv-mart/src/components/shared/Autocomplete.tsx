import { useEffect, useId, useRef, useState, type HTMLAttributes, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { Loader2, Plus } from "lucide-react"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"

/**
 * Search-autocomplete — suggests existing matches as you type (design
 * system §8 shared component list). Generic over the suggestion item type.
 */
export function Autocomplete<T>({
  id,
  value,
  onChange,
  suggestions,
  loading,
  placeholder,
  getLabel,
  getKey,
  onSelect,
  emptyMessage,
  icon,
  className,
  inputClassName,
  openOnFocus,
  maxLength,
  inputMode,
  ariaInvalid,
  onFocus,
  onCreate,
  createLabel,
  createAlways,
  creating,
  ariaLabel,
  autoFocus,
}: {
  id?: string
  value: string
  onChange: (value: string) => void
  suggestions: T[]
  loading?: boolean
  placeholder?: string
  getLabel: (item: T) => ReactNode
  getKey: (item: T) => string
  onSelect: (item: T) => void
  /** Leave out where new text is welcome: with nothing to suggest, no list opens. */
  emptyMessage?: string
  icon?: ReactNode
  className?: string
  /** Overrides the input's own classes (e.g. a pill-shaped search box) instead of the wrapper's. */
  inputClassName?: string
  /** Forwarded to the underlying input, e.g. a 6-digit Pincode field. */
  maxLength?: number
  /** Forwarded to the underlying input, e.g. "numeric" for a Pincode field so phones open the number keypad. */
  inputMode?: HTMLAttributes<HTMLInputElement>["inputMode"]
  /** Forwarded to the underlying input's aria-invalid, for callers with their own validation error state. */
  ariaInvalid?: boolean
  /**
   * Show the full suggestion list on focus, before any text is typed —
   * i.e. behave like a real dropdown. Off by default: most callers here
   * back onto a server-side/open-ended search (customers, addresses,
   * products) where an empty query has no meaningful "show everything"
   * result. Only turn this on for a bounded, pre-filtered suggestion set
   * (e.g. complaint types for an already-selected product).
   */
  openOnFocus?: boolean
  /** Fires once per focus — callers use this to lazily enable a recent-values query only once the field is actually opened, instead of on every page load. */
  onFocus?: () => void
  /**
   * Quick-add: when set (and something is typed), a last "+ Add" option
   * calls this. Callers pass it only when the typed text has no exact match
   * and the user is allowed to create — Autocomplete doesn't decide either.
   */
  onCreate?: () => void
  /** Text of the quick-add option, e.g. Add "Low flow". */
  createLabel?: ReactNode
  /** Offer the quick-add option before anything is typed too (the full list is already open). */
  createAlways?: boolean
  /** Quick-add in flight — option disabled to prevent double inserts. */
  creating?: boolean
  /** For an input without a visible label of its own. */
  ariaLabel?: string
  autoFocus?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(-1)
  const listboxId = useId()
  const showCreate = !!onCreate && (createAlways || value.trim().length > 0)
  const showList = open && (openOnFocus || value.trim().length > 0) && (emptyMessage !== undefined || loading || showCreate || suggestions.length > 0)
  const optionCount = suggestions.length + (showCreate ? 1 : 0)
  const activeOptionId = activeIndex >= 0 && activeIndex < optionCount ? `${listboxId}-option-${activeIndex}` : undefined

  // Dropdown is portalled to <body> instead of absolutely positioned inside
  // the wrapper — several callers render this inside a Card, and Card
  // always sets overflow-hidden (for its own rounded corners), which would
  // otherwise silently clip the suggestion list the moment it overflows the
  // card's bounds. Position is recomputed on open and kept in sync with
  // scroll/resize while open (same approach as AdminShell's sidebar
  // tooltip, which hit the identical clipping problem).
  const wrapperRef = useRef<HTMLDivElement>(null)
  const [dropdownRect, setDropdownRect] = useState<{ top: number; left: number; width: number } | null>(null)
  useEffect(() => {
    if (!showList) return
    function updateRect() {
      const rect = wrapperRef.current?.getBoundingClientRect()
      if (rect) setDropdownRect({ top: rect.bottom + 4, left: rect.left, width: rect.width })
    }
    updateRect()
    window.addEventListener("scroll", updateRect, true)
    window.addEventListener("resize", updateRect)
    return () => {
      window.removeEventListener("scroll", updateRect, true)
      window.removeEventListener("resize", updateRect)
    }
  }, [showList])

  const selectItem = (item: T) => {
    onSelect(item)
    setOpen(false)
    setActiveIndex(-1)
  }
  const create = () => {
    if (creating || !onCreate) return
    onCreate()
    setOpen(false)
    setActiveIndex(-1)
  }

  return (
    <div ref={wrapperRef} className={cn("relative", className)}>
      {icon ? <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-text-muted">{icon}</span> : null}
      <Input
        id={id}
        value={value}
        onChange={(e) => {
          onChange(e.target.value)
          setOpen(true)
          setActiveIndex(-1)
        }}
        onFocus={() => {
          setOpen(true)
          onFocus?.()
        }}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (!showList || optionCount === 0) return
          if (e.key === "ArrowDown") {
            e.preventDefault()
            setActiveIndex((i) => (i + 1) % optionCount)
          } else if (e.key === "ArrowUp") {
            e.preventDefault()
            setActiveIndex((i) => (i <= 0 ? optionCount - 1 : i - 1))
          } else if (e.key === "Enter") {
            if (activeIndex >= 0 && activeIndex < suggestions.length) {
              e.preventDefault()
              selectItem(suggestions[activeIndex])
            } else if (showCreate && activeIndex === suggestions.length) {
              e.preventDefault()
              create()
            }
          } else if (e.key === "Escape") {
            setOpen(false)
            setActiveIndex(-1)
          }
        }}
        placeholder={placeholder}
        className={cn(icon && "pl-10", inputClassName)}
        autoComplete="off"
        maxLength={maxLength}
        inputMode={inputMode}
        role="combobox"
        aria-label={ariaLabel}
        autoFocus={autoFocus}
        aria-expanded={showList}
        aria-controls={listboxId}
        aria-autocomplete="list"
        aria-activedescendant={activeOptionId}
        aria-invalid={ariaInvalid}
      />
      {showList && dropdownRect
        ? createPortal(
            <div
              id={listboxId}
              role="listbox"
              style={{ top: dropdownRect.top, left: dropdownRect.left, width: dropdownRect.width }}
              className="fixed z-50 max-h-56 overflow-auto rounded-xl border border-border bg-surface shadow-lg"
            >
              {loading ? (
                <div className="flex items-center gap-2 px-3.5 py-2.5 text-sm text-text-muted">
                  <Loader2 className="size-3.5 animate-spin" /> …
                </div>
              ) : (
                <>
                {suggestions.length === 0 && (!showCreate || createAlways) ? <div className="px-3.5 py-2.5 text-sm text-text-muted">{emptyMessage}</div> : null}
                {suggestions.map((item, index) => (
                  <button
                    key={getKey(item)}
                    id={`${listboxId}-option-${index}`}
                    role="option"
                    aria-selected={index === activeIndex}
                    type="button"
                    className={cn(
                      "block w-full px-3.5 py-2.5 text-left text-sm text-text hover:bg-surface-alt",
                      index === activeIndex && "bg-surface-alt"
                    )}
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => selectItem(item)}
                  >
                    {getLabel(item)}
                  </button>
                ))}
                {showCreate ? (
                  <button
                    id={`${listboxId}-option-${suggestions.length}`}
                    role="option"
                    aria-selected={activeIndex === suggestions.length}
                    aria-disabled={creating}
                    type="button"
                    disabled={creating}
                    className={cn(
                      // sticky: stays in view under a long list
                      "sticky bottom-0 flex w-full items-center gap-2 border-t border-border bg-surface px-3.5 py-2.5 text-left text-sm font-medium text-accent hover:bg-surface-alt disabled:text-text-muted",
                      activeIndex === suggestions.length && "bg-surface-alt"
                    )}
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseEnter={() => setActiveIndex(suggestions.length)}
                    onClick={create}
                  >
                    {creating ? <Loader2 className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />}
                    {createLabel}
                  </button>
                ) : null}
                </>
              )}
            </div>,
            document.body
          )
        : null}
    </div>
  )
}
