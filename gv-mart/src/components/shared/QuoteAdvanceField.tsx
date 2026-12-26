import { useTranslation } from "react-i18next"
import { ChoiceSelect } from "@/components/shared/ChoiceSelect"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"

export type AdvanceDraft = { type: string; value: string }

/** Advance as % of the total or a fixed ₹ amount; "Not set" = `emptyLabel`. Check with parseAdvance before saving. */
export function QuoteAdvanceField({ id, draft, onChange, emptyLabel }: { id: string; draft: AdvanceDraft; onChange: (d: AdvanceDraft) => void; emptyLabel: string }) {
  const { t } = useTranslation()
  return (
    <div className="flex flex-wrap items-end gap-2">
      <ChoiceSelect
        id={`${id}-type`}
        className="w-48"
        label={t("quoteTemplate.advance")}
        emptyLabel={emptyLabel}
        value={draft.type as "percent" | "amount" | ""}
        options={[{ value: "percent", label: t("quoteTemplate.percent") }, { value: "amount", label: t("quoteTemplate.amount") }]}
        onChange={(type) => onChange({ type, value: type ? draft.value : "" })}
      />
      {draft.type ? (
        <div className="w-28 space-y-1.5">
          <Label htmlFor={`${id}-value`}>{draft.type === "percent" ? "%" : "₹"}</Label>
          <Input id={`${id}-value`} type="number" min="0" max={draft.type === "percent" ? 100 : undefined} step="any" inputMode="decimal" value={draft.value} onChange={(e) => onChange({ ...draft, value: e.target.value })} />
        </div>
      ) : null}
    </div>
  )
}
