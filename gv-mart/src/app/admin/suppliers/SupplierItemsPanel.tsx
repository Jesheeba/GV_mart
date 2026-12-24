import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Loader2, Plus, Star, Trash2 } from "lucide-react"
import { Card } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { DataTable, type DataTableColumn } from "@/components/shared/DataTable"
import { ProductPicker, SparePicker } from "@/components/shared/ItemPicker"
import { ChoiceSelect } from "@/components/shared/ChoiceSelect"
import { useProfile } from "@/hooks/useProfile"
import {
  useCatalogForLinking,
  useLinkSupplierItem,
  useSupplierProducts,
  useUnlinkSupplierItem,
  useUpdateSupplierItem,
} from "@/hooks/useSuppliers"
import type { ItemType, SupplierRow } from "@/services/suppliers"
import { supplierWriteErrorKey } from "@/lib/purchase"
import { FIELD_W } from "@/lib/fieldWidth"

type LinkedRow = {
  id: string
  item_type: ItemType
  item_id: string
  itemName: string
  price: number
  price_updated_at: string | null
  lead_time_days: number | null
  is_preferred: boolean
}

/** Same relative-time shape as AutomationJobsTab's timeAgo — duplicated
 * locally rather than shared since it's a few lines and each caller's
 * "never" copy differs. */
function timeAgo(iso: string, locale: string): string {
  const ms = Date.now() - new Date(iso).getTime()
  const minutes = Math.max(0, Math.round(ms / 60_000))
  if (minutes < 1) return locale === "ta" ? "இப்போது தான்" : "just now"
  if (minutes < 60) return `${minutes}m`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h`
  return `${Math.round(hours / 24)}d`
}

export function SupplierItemsPanel({ supplier }: { supplier: SupplierRow }) {
  const { t, i18n } = useTranslation()
  const { data: profile } = useProfile()
  const orgId = profile?.org_id

  const { data: links, isLoading, isError, refetch } = useSupplierProducts(orgId, supplier.id)
  const { data: catalog } = useCatalogForLinking(orgId)
  const linkMut = useLinkSupplierItem(orgId, supplier.id)
  const updateMut = useUpdateSupplierItem(orgId, supplier.id)
  const unlinkMut = useUnlinkSupplierItem(orgId, supplier.id)

  const [showForm, setShowForm] = useState(false)
  // Unchosen until picked (choice-no-preselect); the item list below stays disabled until then.
  const [itemType, setItemType] = useState<ItemType | null>(null)
  const [itemId, setItemId] = useState("")
  const [price, setPrice] = useState("")
  const [leadTime, setLeadTime] = useState("")
  const [confirmingId, setConfirmingId] = useState<string | null>(null)

  const writeError = linkMut.error ?? updateMut.error ?? unlinkMut.error
  const writeErrorKey = writeError ? supplierWriteErrorKey(writeError) : null
  const writeErrorText = writeError ? (writeErrorKey ? t(writeErrorKey) : (writeError as Error).message || t("suppliers.actionFailed")) : null

  function submitLink() {
    if (!itemType || !itemId || !(Number(price) > 0)) return
    linkMut.mutate(
      { item_type: itemType, item_id: itemId, price: Number(price) || 0, lead_time_days: leadTime ? Number(leadTime) : null, is_preferred: false },
      { onSuccess: () => { setShowForm(false); setItemType(null); setItemId(""); setPrice(""); setLeadTime("") } }
    )
  }

  const columns: DataTableColumn<LinkedRow>[] = [
    { key: "item", header: t("suppliers.item"), render: (r) => <span className="font-medium text-text">{r.itemName}</span> },
    { key: "price", header: t("suppliers.price"), render: (r) => `₹${r.price}` },
    {
      key: "priceUpdated",
      header: t("suppliers.priceUpdated"),
      render: (r) => (
        <span className="text-xs text-text-muted">
          {r.price_updated_at ? timeAgo(r.price_updated_at, i18n.language) : t("suppliers.priceNeverUpdated")}
        </span>
      ),
    },
    { key: "leadTime", header: t("suppliers.leadTime"), render: (r) => (r.lead_time_days != null ? t("suppliers.days", { count: r.lead_time_days }) : "—") },
    {
      key: "preferred",
      header: t("suppliers.preferred"),
      render: (r) => (
        <button
          type="button"
          onClick={() => updateMut.mutate({ id: r.id, patch: { is_preferred: !r.is_preferred } })}
          className={`flex items-center gap-1 text-xs font-medium ${r.is_preferred ? "text-accent" : "text-text-muted"}`}
        >
          <Star className={r.is_preferred ? "size-3.5 fill-current" : "size-3.5"} />
          {r.is_preferred ? t("suppliers.preferredYes") : t("suppliers.markPreferred")}
        </button>
      ),
    },
    {
      key: "actions",
      header: "",
      className: "text-right",
      render: (r) =>
        confirmingId === r.id ? (
          <span className="flex items-center justify-end gap-1.5 text-xs">
            <button type="button" className="text-danger hover:underline" onClick={() => { unlinkMut.mutate(r.id); setConfirmingId(null) }}>
              {t("masters.confirmDelete")}
            </button>
            <button type="button" className="text-text-muted hover:underline" onClick={() => setConfirmingId(null)}>
              {t("common.cancel")}
            </button>
          </span>
        ) : (
          <div className="flex justify-end">
            <Button size="icon-xs" variant="ghost" onClick={() => setConfirmingId(r.id)}>
              <Trash2 className="size-3.5 text-danger" />
            </Button>
          </div>
        ),
    },
  ]

  return (
    <Card className="gap-3 px-5">
      <div className="flex items-center justify-between px-1">
        <h3 className="text-sm font-semibold text-text">{t("suppliers.itemsFor", { name: supplier.name })}</h3>
        <Button size="sm" variant={showForm ? "outline" : "accent"} onClick={() => setShowForm((v) => !v)}>
          <Plus className="size-3.5" />
          {t("suppliers.linkItem")}
        </Button>
      </div>

      {showForm ? (
        <div className="grid grid-cols-2 gap-3 rounded-xl border border-border p-3.5 sm:grid-cols-4">
          <ChoiceSelect
            id="supplier-item-type"
            label={t("suppliers.itemType")}
            className="space-y-1"
            value={itemType}
            options={(["product", "spare", "gift"] as const).map((v) => ({ value: v, label: t(`masters.tabs.${v === "gift" ? "gifts" : v + "s"}`) }))}
            onChange={(v) => { setItemType(v || null); setItemId("") }}
          />
          <div className="space-y-1">
            <Label>{t("suppliers.item")}</Label>
            {itemType === "product" ? (
              <ProductPicker products={catalog?.products ?? []} value={itemId} onChange={setItemId} placeholder={t("suppliers.selectItem")} inputClassName="h-10" quickAdd={{ orgId }} />
            ) : itemType === "spare" ? (
              <SparePicker spares={catalog?.spares ?? []} value={itemId} onChange={setItemId} placeholder={t("suppliers.selectItem")} inputClassName="h-10" quickAdd={{ orgId }} />
            ) : (
              <select
                value={itemId}
                onChange={(e) => setItemId(e.target.value)}
                disabled={!itemType}
                aria-label={t("suppliers.item")}
                className="h-10 w-full rounded-xl border border-border bg-surface px-3 text-sm text-text outline-none disabled:opacity-50"
              >
                <option value="">{t("suppliers.selectItem")}</option>
                {(itemType === "gift" ? (catalog?.gifts ?? []) : []).map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            )}
          </div>
          <div className="space-y-1">
            <Label>{t("suppliers.price")}</Label>
            <Input type="number" inputMode="decimal" min={0} step="0.01" className={FIELD_W.amount} value={price} onChange={(e) => setPrice(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label>{t("suppliers.leadTime")}</Label>
            <Input type="number" inputMode="numeric" min={0} step="1" className={FIELD_W.qty} value={leadTime} onChange={(e) => setLeadTime(e.target.value)} />
          </div>
          <div className="col-span-full flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setShowForm(false)}>
              {t("common.cancel")}
            </Button>
            <Button size="sm" onClick={submitLink} disabled={linkMut.isPending || !itemId || !(Number(price) > 0)}>
              {linkMut.isPending ? <Loader2 className="size-3.5 animate-spin" /> : t("common.save")}
            </Button>
          </div>
        </div>
      ) : null}

      {writeErrorText ? <p className="rounded-xl bg-danger/10 px-3.5 py-2.5 text-sm text-danger">{writeErrorText}</p> : null}

      <DataTable
        columns={columns}
        rows={(links ?? []) as LinkedRow[]}
        rowKey={(r) => r.id}
        loading={isLoading}
        error={isError ? t("suppliers.loadFailed") : null}
        onRetry={() => refetch()}
        emptyMessage={t("suppliers.noItemsLinked")}
      />
    </Card>
  )
}
