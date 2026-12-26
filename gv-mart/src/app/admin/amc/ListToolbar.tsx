import { useTranslation } from "react-i18next"
import { Search } from "lucide-react"

/** Search box + record count above the AMC and Warranty tables. */
export function ListToolbar({ search, onSearch, count }: { search: string; onSearch: (value: string) => void; count: number }) {
  const { t } = useTranslation()
  return (
    <div className="flex flex-wrap items-center justify-between gap-2.5 px-[22px] py-4">
      <div className="flex w-56 items-center gap-2.25 rounded-full border border-border bg-surface-alt px-3.5 py-2">
        <Search className="size-3.75 shrink-0 text-text-muted" />
        <input
          type="text"
          value={search}
          onChange={(e) => onSearch(e.target.value)}
          placeholder={t("amc.list.search")}
          aria-label={t("amc.list.search")}
          className="w-full bg-transparent text-xs font-medium text-text outline-none placeholder:text-text-muted"
        />
      </div>
      <span className="text-xs font-semibold text-text-muted">{t("amc.list.recordCount", { count })}</span>
    </div>
  )
}
