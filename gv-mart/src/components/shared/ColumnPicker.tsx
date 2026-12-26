import { useTranslation } from "react-i18next"
import { ArrowDown, ArrowUp, Columns3 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"

export type ColumnPickerOption<K extends string> = { key: K; label: string }

/** "Columns" dropdown for a report — tick/untick fields from the report's
 * fixed catalog. Pair with useColumnPrefs. With `onMove`, each row also gets
 * up/down buttons and `options` should come in the current display order. */
export function ColumnPicker<K extends string>({
  options,
  visible,
  onToggle,
  onReset,
  onMove,
}: {
  options: ColumnPickerOption<K>[]
  visible: Set<K>
  onToggle: (key: K) => void
  onReset: () => void
  onMove?: (key: K, delta: -1 | 1) => void
}) {
  const { t } = useTranslation()
  return (
    <Popover>
      <PopoverTrigger render={<Button type="button" variant="outline" size="sm" className="print:hidden" />}>
        <Columns3 className="size-4" />
        {t("reports.columns.button")}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 space-y-2">
        <p className="text-xs font-semibold text-text">{t("reports.columns.title")}</p>
        <div className="space-y-1.5">
          {options.map((o, i) => (
            <div key={o.key} className="flex items-center gap-2">
              <label className="flex flex-1 items-center gap-2 text-sm text-text">
                <input type="checkbox" checked={visible.has(o.key)} onChange={() => onToggle(o.key)} className="size-4" />
                <span>{o.label}</span>
              </label>
              {onMove ? (
                <>
                  <button
                    type="button"
                    className="rounded p-1 text-text-muted hover:text-text disabled:opacity-30"
                    disabled={i === 0}
                    onClick={() => onMove(o.key, -1)}
                    aria-label={t("reports.columns.moveUp", { name: o.label })}
                  >
                    <ArrowUp className="size-3.5" />
                  </button>
                  <button
                    type="button"
                    className="rounded p-1 text-text-muted hover:text-text disabled:opacity-30"
                    disabled={i === options.length - 1}
                    onClick={() => onMove(o.key, 1)}
                    aria-label={t("reports.columns.moveDown", { name: o.label })}
                  >
                    <ArrowDown className="size-3.5" />
                  </button>
                </>
              ) : null}
            </div>
          ))}
        </div>
        <button type="button" onClick={onReset} className="text-xs text-accent underline">
          {t("reports.columns.reset")}
        </button>
      </PopoverContent>
    </Popover>
  )
}
