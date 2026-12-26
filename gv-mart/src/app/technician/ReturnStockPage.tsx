import { useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { useNavigate } from "react-router-dom"
import { Loader2, PackageOpen, Plus, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { ChoiceSelect } from "@/components/shared/ChoiceSelect"
import { FullPageError, FullPageLoader } from "@/components/shared/FullPageLoader"
import { MinNumberInput } from "@/components/shared/MinNumberInput"
import { useToast } from "@/components/ui/toast-context"
import { PhotoCapture } from "./components/PhotoCapture"
import { SignaturePad } from "./components/SignaturePad"
import { useMyReturns, useMyStock, useMyTechnician, useQueuedReturnRequests, useRequestReturn } from "@/hooks/useTechnician"
import { useOnlineStatus } from "@/hooks/useOnlineStatus"
import { returnableQty, type ReturnRequestItem } from "@/services/technician"
import { returnLinesBlock, type ReturnDraftLine, type ReturnReasonChoice } from "@/lib/validation/technician"

const emptyLine = (): ReturnDraftLine => ({ itemKey: "", qty: 1, reason: "", note: "", photo: null })

/** Technician stock 1.3: the technician asks to give stock back (Unused / Damaged), signs, and sends. Nothing moves
 * until the office receives it; works offline through the outbox (request_spare_return, idempotent). */
export function ReturnStockPage() {
  const { t } = useTranslation()
  const { toast } = useToast()
  const navigate = useNavigate()
  const technician = useMyTechnician()
  const stock = useMyStock(technician.data?.id)
  const returns = useMyReturns(technician.data?.id)
  const { queued, refresh } = useQueuedReturnRequests()
  const request = useRequestReturn()
  const [lines, setLines] = useState<ReturnDraftLine[]>([emptyLine()])
  const [sign, setSign] = useState<string | null>(null)
  const online = useOnlineStatus()

  const available = useMemo(() => returnableQty(stock.data ?? [], returns.data ?? [], queued), [stock.data, returns.data, queued])
  // Items with nothing free to return (all in open requests) are not offered, unless a line already picked one.
  const options = (stock.data ?? []).flatMap((s) => {
    const key = `${s.item_type}:${s.item_id}`
    const qty = available.get(key) ?? 0
    if (qty <= 0 && !lines.some((l) => l.itemKey === key)) return []
    const type = t(`technician.spareHandover.itemType.${s.item_type}`)
    return [{ value: key, label: t("technician.returnStock.itemOption", { name: s.item?.name ?? "—", type, qty }) }]
  })
  const block = returnLinesBlock({ lines, available, sign, signRequired: true })

  if (technician.isLoading || stock.isLoading || returns.isLoading) return <FullPageLoader label={t("common.loading")} />
  if (technician.isError || !technician.data || stock.isError || returns.isError) {
    return <FullPageError message={t("technician.myStock.loadFailed")} onRetry={() => { void stock.refetch(); void returns.refetch() }} retryLabel={t("common.retry")} />
  }

  function update(idx: number, patch: Partial<ReturnDraftLine>) {
    setLines((prev) => prev.map((l, i) => (i === idx ? { ...l, ...patch } : l)))
  }

  async function send() {
    if (block || !sign) return
    const items: ReturnRequestItem[] = lines.map((l) => {
      const [item_type, item_id] = l.itemKey.split(":") as [ReturnRequestItem["item_type"], string]
      const damaged = l.reason === "damaged"
      return { item_type, item_id, qty: l.qty, reason: l.reason as ReturnReasonChoice, note: damaged ? l.note.trim() || null : null, photo_url: damaged ? l.photo : null }
    })
    try {
      const result = await request.mutateAsync({ items, techSignUrl: sign })
      await refresh()
      toast.success(t(result === "queued" ? "technician.returnStock.queued" : "technician.returnStock.sent"))
      navigate("/technician/spares/mine")
    } catch (err) {
      toast.error(t(err instanceof Error ? err.message : "", { defaultValue: t("technician.returnStock.failed") }))
    }
  }

  return (
    <div className="space-y-4 pt-2">
      <div>
        <h1 className="text-xl font-bold text-text">{t("technician.returnStock.title")}</h1>
        <p className="text-xs text-text-muted">{t("technician.returnStock.subtitle")}</p>
      </div>
      {!online ? <p role="status" className="px-1 text-xs font-medium text-warning">{t("technician.returnStock.offlineNote")}</p> : null}

      {options.length === 0 ? (
        <Card className="items-center gap-2 py-8 text-center">
          <PackageOpen className="size-8 text-text-muted" />
          <p className="text-sm font-medium text-text">{t((stock.data ?? []).length > 0 ? "technician.returnStock.nothingFree" : "technician.myStock.empty")}</p>
        </Card>
      ) : (
        <>
          {lines.map((line, idx) => (
            <Card key={idx} className="gap-3">
              <div className="flex items-start gap-2">
                <ChoiceSelect
                  id={`return-${idx}-item`}
                  label={t("technician.returnStock.item")}
                  className="flex-1"
                  value={line.itemKey}
                  options={options}
                  onChange={(itemKey) => update(idx, { itemKey })}
                />
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  className="mt-6 size-11"
                  aria-label={t("common.remove")}
                  disabled={lines.length === 1}
                  onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))}
                >
                  <Trash2 className="size-4 text-danger" />
                </Button>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <Label htmlFor={`return-${idx}-qty`}>{t("technician.returnStock.qty")}</Label>
                  <MinNumberInput id={`return-${idx}-qty`} value={line.qty} max={Math.max(1, available.get(line.itemKey) ?? 1)} onValueChange={(qty) => update(idx, { qty })} />
                </div>
                <ChoiceSelect
                  id={`return-${idx}-reason`}
                  label={t("technician.returnStock.reason")}
                  value={line.reason}
                  options={(["unused", "damaged"] as const).map((r) => ({ value: r, label: t(`technician.returnStock.reasons.${r}`) }))}
                  onChange={(reason) => update(idx, { reason })}
                />
              </div>
              {line.reason === "damaged" ? (
                <>
                  <p className="px-1 text-xs text-text-muted">{t("technician.returnStock.damagedHint")}</p>
                  <div className="space-y-1">
                    <Label htmlFor={`return-${idx}-note`}>{t("technician.returnStock.note")}</Label>
                    <Input id={`return-${idx}-note`} maxLength={1000} value={line.note} onChange={(e) => update(idx, { note: e.target.value })} />
                  </div>
                  <PhotoCapture label={t("technician.returnStock.photo")} dataUrl={line.photo} onCaptured={(photo) => update(idx, { photo })} />
                </>
              ) : null}
            </Card>
          ))}
          <Button type="button" variant="outline" size="sm" onClick={() => setLines((prev) => [...prev, emptyLine()])}>
            <Plus className="size-3.5" />
            {t("technician.returnStock.addItem")}
          </Button>

          <Card className="gap-3">
            <p className="px-1 text-sm font-semibold text-text">{t("technician.returnStock.signTitle")}</p>
            <SignaturePad onChange={setSign} disabled={request.isPending} />
            <Button type="button" disabled={!!block || request.isPending} aria-describedby={block ? "return-block-reason" : undefined} onClick={send}>
              {request.isPending ? <Loader2 className="size-4 animate-spin" /> : t("technician.returnStock.send")}
            </Button>
            {block ? (
              <p id="return-block-reason" role="status" className="px-1 text-xs text-text-muted">{t(block)}</p>
            ) : null}
          </Card>
        </>
      )}

      <Button type="button" variant="outline" onClick={() => navigate(-1)}>
        {t("common.back")}
      </Button>
    </div>
  )
}
