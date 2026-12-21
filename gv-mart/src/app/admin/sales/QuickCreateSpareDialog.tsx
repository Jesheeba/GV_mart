import { useTranslation } from "react-i18next"
import type { CrudFieldDef } from "@/components/shared/EntityCrudTable"
import { sparesHooks } from "@/hooks/useMasters"
import type { SpareRow } from "@/services/masters"
import { QuickCreateItemDialog } from "./QuickCreateItemDialog"
import { findSpareClash, quickSpareInsert } from "./quickCreate"

/** New Sale → Items → Spares: "+ Create spare" for a spare not in Masters yet (see QuickCreateItemDialog). */
export function QuickCreateSpareDialog({
  open,
  orgId,
  initialName,
  initialQty,
  onOpenChange,
  onCreated,
}: {
  open: boolean
  orgId: string
  initialName: string
  initialQty: string
  onOpenChange: (open: boolean) => void
  onCreated: (spare: SpareRow, openingStock: number) => void
}) {
  const { t } = useTranslation()
  const { data: spares } = sparesHooks.useList(orgId)
  const createSpare = sparesHooks.useCreate()

  const fields: CrudFieldDef[] = [
    { key: "name", label: t("masters.spares.name"), type: "text", required: true },
    { key: "price", label: t("masters.spares.price"), type: "number", step: "0.01", required: true, min: 1 },
    { key: "hsn_code", label: t("masters.spares.hsn"), type: "text", pattern: "\\d{4,8}", patternMessage: t("masters.errors.hsnInvalid") },
  ]

  return (
    <QuickCreateItemDialog<SpareRow>
      open={open}
      orgId={orgId}
      itemType="spare"
      title={t("sales.items.quickCreate.spareTitle")}
      fields={fields}
      initialName={initialName}
      initialQty={initialQty}
      findClash={(v) => {
        const clash = findSpareClash(spares ?? [], v.name)
        return clash ? t(clash.is_active ? "sales.items.quickCreate.spareExists" : "sales.items.quickCreate.spareSwitchedOff", { name: clash.name }) : null
      }}
      create={(v) => createSpare.mutateAsync(quickSpareInsert(orgId, v))}
      onOpenChange={onOpenChange}
      onCreated={onCreated}
    />
  )
}
