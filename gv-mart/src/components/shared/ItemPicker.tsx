import { useMemo, useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { Search } from "lucide-react"
import { Autocomplete } from "@/components/shared/Autocomplete"
import { QuickAddItem } from "@/components/shared/QuickAddItem"
import { useCanQuickAddItem, type QuickAddItemOptions } from "@/hooks/useCanQuickAddItem"
import { matchesAllWords, productMatchesQuery, productSearchLabel, type ProductForSearch } from "@/lib/productSearch"
import { quickAddText } from "@/lib/quickAdd"
import type { QuickItemType } from "@/lib/quickAddItem"
import type { QuickAddedItem } from "@/services/masters"
import { cn } from "@/lib/utils"

type PickerProps<T> = {
  id?: string
  /** Selected item id, "" when none. */
  value: string
  onChange: (id: string) => void
  placeholder: string
  /** Extra text after the name in each suggestion (price, stock…). */
  renderMeta?: (item: T) => ReactNode
  className?: string
  inputClassName?: string
  ariaInvalid?: boolean
  /** Last option of the list is "+ Add product / spare" (only to people who may add one). The new item is selected unless `onAdded` takes it. */
  quickAdd?: QuickAddItemOptions & { onAdded?: (item: QuickAddedItem, openingStock: number) => void }
}

/**
 * Type-to-search product / spare picker, matching every typed word in any order. Replaces native <select>s:
 * their type-ahead treats Space as "open/confirm", so staff could never type past the first word.
 */
function ItemPicker<T extends { id: string; name: string }>({
  itemType,
  items,
  labelOf,
  matches,
  id,
  value,
  onChange,
  placeholder,
  renderMeta,
  className,
  inputClassName,
  ariaInvalid,
  quickAdd,
}: PickerProps<T> & { itemType: QuickItemType; items: T[]; labelOf: (item: T) => string; matches: (item: T, query: string) => boolean }) {
  const { t } = useTranslation()
  const [query, setQuery] = useState("")
  const [adding, setAdding] = useState(false)
  const canAdd = useCanQuickAddItem(quickAdd)
  const selected = value ? items.find((i) => i.id === value) : undefined
  const suggestions = useMemo(() => items.filter((i) => matches(i, query)), [items, matches, query])
  const createText = canAdd && !selected ? quickAddText(query, items.map(labelOf)) : null

  return (
    <div className={cn("min-w-0", className)}>
      <Autocomplete
        id={id}
        value={selected ? labelOf(selected) : query}
        onChange={(v) => {
          setQuery(v)
          if (value) onChange("")
        }}
        onSelect={(i) => {
          setQuery("")
          onChange(i.id)
        }}
        suggestions={suggestions}
        openOnFocus
        icon={<Search className="size-4" />}
        placeholder={placeholder}
        ariaInvalid={ariaInvalid}
        emptyMessage={t("common.noData")}
        onCreate={canAdd ? () => setAdding(true) : undefined}
        createAlways
        createLabel={createText ? t("common.addNewOption", { value: createText }) : t(`common.quickAddItem.${itemType}`)}
        getKey={(i) => i.id}
        getLabel={(i) => (
          <span>
            {labelOf(i)}
            {renderMeta ? <span className="text-text-muted"> — {renderMeta(i)}</span> : null}
          </span>
        )}
        inputClassName={inputClassName}
      />
      {quickAdd ? (
        <QuickAddItem
          itemType={itemType}
          options={quickAdd}
          typed={selected ? "" : query}
          open={adding}
          hideButton
          onOpenChange={setAdding}
          onAdded={(item, openingStock) => {
            setQuery("")
            if (quickAdd.onAdded) quickAdd.onAdded(item, openingStock)
            else onChange(item.id)
          }}
        />
      ) : null}
    </div>
  )
}

/** Shows each product as its one full name (name, model, brand). Pass only the products that may be picked. */
export function ProductPicker<T extends ProductForSearch & { id: string }>({ products, ...props }: PickerProps<T> & { products: T[] }) {
  return <ItemPicker itemType="product" items={products} labelOf={productSearchLabel} matches={productMatchesQuery} {...props} />
}

const spareLabel = (s: { name: string }) => s.name
const spareMatches = (s: { name: string; sku?: string | null }, query: string) => matchesAllWords(`${s.name} ${s.sku ?? ""}`, query)

export function SparePicker<T extends { id: string; name: string; sku?: string | null }>({ spares, ...props }: PickerProps<T> & { spares: T[] }) {
  return <ItemPicker itemType="spare" items={spares} labelOf={spareLabel} matches={spareMatches} {...props} />
}
