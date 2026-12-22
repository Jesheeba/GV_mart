import { useMemo, useState } from "react"
import { getIstNow } from "@/lib/ist"
import { useTranslation } from "react-i18next"
import { Inbox, Loader2, PackageCheck, Plus, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { DatePicker } from "@/components/ui/date-picker"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { DataTable, type DataTableColumn } from "@/components/shared/DataTable"
import { ChoiceSelect } from "@/components/shared/ChoiceSelect"
import { MinNumberInput } from "@/components/shared/MinNumberInput"
import { StatusDot } from "@/components/shared/StatusDot"
import { SignaturePad } from "@/app/technician/components/SignaturePad"
import { useToast } from "@/components/ui/toast-context"
import {
  useCreateSpareReturn,
  useReceiveSpareReturn,
  useRejectSpareReturn,
  useSpareReturns,
  useTechnicianStock,
  useTechniciansList,
} from "@/hooks/useTechniciansAdmin"
import { returnErrorKey, type HandoverItemType, type SpareReturnListItem } from "@/services/techniciansAdmin"
import { returnLinesBlock, type ReturnDraftLine, type ReturnReasonChoice } from "@/lib/validation/technician"
import { formatDate, formatTime } from "@/lib/formatDate"

const emptyLine = (): ReturnDraftLine => ({ itemKey: "", qty: 1, reason: "unused", note: "", photo: null })
const STATUS_TONE = { requested: "warning", received: "success", rejected: "danger" } as const
const REASONS = ["unused", "damaged"] as const

/**
 * Technician stock 1.3. Top: requests sent by technicians — receive (what actually came back, office signs) or reject
 * (with a reason; nothing moves). Middle: direct entry when a technician hands stock back at the counter. Bottom: all
 * returns with their status. Unused goes back to the warehouse; Damaged is written off (D3). The server re-checks all.
 */
export function TechniciansSpareReturnTab({ orgId }: { orgId: string | undefined }) {
  const { t } = useTranslation()
  const { toast } = useToast()
  const { data: returns, isLoading, isError, refetch } = useSpareReturns(orgId)
  const { data: technicians } = useTechniciansList(orgId)
  const createMut = useCreateSpareReturn()
  const receiveMut = useReceiveSpareReturn()
  const rejectMut = useRejectSpareReturn()

  const waiting = useMemo(() => (returns ?? []).filter((r) => r.status === "requested").reverse(), [returns])

  // ── receive / reject one request ──
  const [actingId, setActingId] = useState<string | null>(null)
  const [mode, setMode] = useState<"receive" | "reject">("receive")
  const [received, setReceived] = useState<Record<string, number>>({})
  const [staffSign, setStaffSign] = useState<string | null>(null)
  const [rejectReason, setRejectReason] = useState("")

  function openAction(id: string, next: "receive" | "reject") {
    setActingId(id)
    setMode(next)
    setReceived({})
    setStaffSign(null)
    setRejectReason("")
  }
  const [photo, setPhoto] = useState<string | null>(null)
  const closeAction = () => setActingId(null)
  const onError = (err: unknown) => toast.error(t(returnErrorKey(err)))

  function submitReceive(r: SpareReturnListItem) {
    if (!staffSign) return
    receiveMut.mutate(
      { returnId: r.id, staffSignUrl: staffSign, lines: r.spare_return_items.map((i) => ({ lineId: i.id, qtyReceived: received[i.id] ?? i.qty_returned })) },
      { onSuccess: () => { closeAction(); toast.success(t("technicians.spares.returnReceived")) }, onError }
    )
  }
  function submitReject(r: SpareReturnListItem) {
    if (!rejectReason.trim()) return
    rejectMut.mutate(
      { returnId: r.id, reason: rejectReason.trim() },
      { onSuccess: () => { closeAction(); toast.success(t("technicians.spares.returnRejected")) }, onError }
    )
  }

  // ── direct entry ──
  const [formOpen, setFormOpen] = useState(false)
  const [technicianId, setTechnicianId] = useState("")
  const [date, setDate] = useState(getIstNow().date)
  const [lines, setLines] = useState<ReturnDraftLine[]>([emptyLine()])
  const holdings = useTechnicianStock(orgId, technicianId || undefined)

  // Free to return = held minus this technician's open requests (same rule as the server).
  const available = useMemo(() => {
    const free = new Map((holdings.data ?? []).map((h) => [`${h.item_type}:${h.item_id}`, h.stock_qty]))
    for (const r of waiting) {
      if (r.technician_id !== technicianId) continue
      for (const i of r.spare_return_items) {
        const key = `${i.item_type}:${i.item_id}`
        if (free.has(key)) free.set(key, Math.max(0, free.get(key)! - i.qty_returned))
      }
    }
    return free
  }, [holdings.data, waiting, technicianId])
  const itemOptions = (holdings.data ?? []).map((h) => {
    const key = `${h.item_type}:${h.item_id}`
    return { value: key, label: `${h.spares?.name ?? "?"} (${t(`technician.spareHandover.itemType.${h.item_type}`)}) — ${t("technicians.spares.freeToReturn", { qty: available.get(key) ?? 0 })}` }
  })
  const formBlock = !technicianId
    ? "technicians.spares.errors.technicianRequired"
    : !date
      ? "technicians.spares.errors.dateRequired"
      : returnLinesBlock({ lines, available, signRequired: false })

  function updateLine(idx: number, patch: Partial<ReturnDraftLine>) {
    setLines((prev) => prev.map((l, i) => (i === idx ? { ...l, ...patch } : l)))
  }
  function resetForm() {
    setTechnicianId("")
    setDate(getIstNow().date)
    setLines([emptyLine()])
    setFormOpen(false)
  }
  function submitDirect() {
    if (!orgId || formBlock) return
    const items = lines.map((l) => {
      const [itemType, itemId] = l.itemKey.split(":") as [HandoverItemType, string]
      return { itemType, itemId, qty: l.qty, reason: l.reason as ReturnReasonChoice, note: l.note.trim() || null }
    })
    createMut.mutate({ orgId, technicianId, date, items }, { onSuccess: () => { resetForm(); toast.success(t("technicians.spares.returnSaved")) } })
  }

  const itemsText = (r: SpareReturnListItem) =>
    r.spare_return_items
      .map((i) => `${i.item?.name ?? "?"} ×${r.status === "received" ? (i.qty_received ?? i.qty_returned) : i.qty_returned} (${t(`technician.returnStock.reasons.${i.reason}`)})`)
      .join(", ") || "—"

  const columns: DataTableColumn<SpareReturnListItem>[] = [
    { key: "date", header: t("technicians.spares.date"), render: (r) => formatDate(r.date) },
    { key: "technician", header: t("technicians.spares.technician"), render: (r) => r.technicians?.profiles?.full_name ?? "—" },
    { key: "items", header: t("technicians.spares.itemsReturned"), render: (r) => <span className="text-xs text-text-muted">{itemsText(r)}</span> },
    { key: "source", header: t("technicians.spares.returnSource"), render: (r) => t(r.requested_by_technician ? "technicians.spares.returnByTechnician" : "technicians.spares.returnByOffice") },
    {
      key: "status",
      header: t("technicians.spares.status"),
      render: (r) => (
        <span className="space-y-0.5">
          <StatusDot tone={STATUS_TONE[r.status] ?? "neutral"} label={t(`technician.returnStock.status.${r.status}`)} />
          {r.status === "rejected" && r.rejected_reason ? <span className="block text-xs text-text-muted">{r.rejected_reason}</span> : null}
        </span>
      ),
    },
  ]

  return (
    <div className="space-y-4">
      {/* Incoming requests */}
      <Card size="default" className="gap-3">
        <div className="flex items-center gap-2 px-1">
          <Inbox className="size-4 text-text-muted" />
          <p className="text-sm font-semibold text-text">{t("technicians.spares.incomingTitle", { count: waiting.length })}</p>
        </div>
        {isLoading ? (
          <p className="px-1 text-sm text-text-muted">{t("common.loading")}</p>
        ) : isError ? (
          <div role="alert" className="flex flex-wrap items-center gap-2 px-1">
            <p className="text-sm text-danger">{t("technicians.spares.returnLoadFailed")}</p>
            <Button size="sm" variant="outline" onClick={() => refetch()}>{t("common.retry")}</Button>
          </div>
        ) : waiting.length === 0 ? (
          <p className="px-1 text-sm text-text-muted">{t("technicians.spares.incomingEmpty")}</p>
        ) : (
          waiting.map((r) => {
            const acting = actingId === r.id
            const busy = receiveMut.isPending || rejectMut.isPending
            return (
              <div key={r.id} className="space-y-2 rounded-xl border border-border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-medium text-text">
                    {r.technicians?.profiles?.full_name ?? "—"} · {formatDate(r.date)} {formatTime(r.created_at)}
                  </p>
                  {!acting ? (
                    <div className="flex w-full gap-2 sm:w-auto">
                      <Button size="sm" variant="outline" className="min-h-11 flex-1 sm:min-h-0 sm:flex-none" onClick={() => openAction(r.id, "reject")}>{t("technicians.spares.rejectReturn")}</Button>
                      <Button size="sm" className="min-h-11 flex-1 sm:min-h-0 sm:flex-none" onClick={() => openAction(r.id, "receive")}>{t("technicians.spares.receiveReturn")}</Button>
                    </div>
                  ) : null}
                </div>
                <ul className="divide-y divide-border">
                  {r.spare_return_items.map((i) => {
                    const inputId = `receive-${i.id}`
                    return (
                      <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <p className="text-sm text-text">
                            {i.item?.name ?? "?"} · {t(`technician.spareHandover.itemType.${i.item_type}`)} · {t("technicians.spares.askedQty", { qty: i.qty_returned })}
                          </p>
                          <StatusDot tone={i.reason === "damaged" ? "danger" : "info"} label={t(`technician.returnStock.reasons.${i.reason}`)} />
                          {i.note ? <p className="text-xs text-text-muted">{i.note}</p> : null}
                          {/* Only an in-app photo (data:image) is shown; the server refuses anything else too. */}
                          {i.photo_url?.startsWith("data:image/") ? (
                            <button type="button" className="inline-block rounded-lg" aria-label={t("technicians.spares.openPhoto")} onClick={() => setPhoto(i.photo_url)}>
                              <img src={i.photo_url} alt="" className="h-16 w-24 rounded-lg border border-border object-cover" />
                            </button>
                          ) : null}
                        </div>
                        {acting && mode === "receive" ? (
                          <div className="flex flex-col items-end gap-1">
                            <Label htmlFor={inputId} className="text-xs text-text-muted">{t("technicians.spares.receivedColumn")}</Label>
                            <MinNumberInput
                              id={inputId}
                              className="w-20"
                              min={0}
                              max={i.qty_returned}
                              value={received[i.id] ?? i.qty_returned}
                              onValueChange={(qty) => setReceived((prev) => ({ ...prev, [i.id]: qty }))}
                            />
                          </div>
                        ) : null}
                      </li>
                    )
                  })}
                </ul>
                {acting && mode === "receive" ? (
                  <div className="space-y-2">
                    <p className="text-xs text-text-muted">{t("technicians.spares.receiveHint")}</p>
                    <p className="text-sm font-medium text-text">{t("technicians.spares.staffSignTitle")}</p>
                    <SignaturePad onChange={setStaffSign} disabled={busy} />
                    <div className="flex justify-end gap-2">
                      <Button size="sm" variant="ghost" onClick={closeAction}>{t("common.cancel")}</Button>
                      <Button size="sm" disabled={!staffSign || busy} aria-describedby={!staffSign ? `sign-needed-${r.id}` : undefined} onClick={() => submitReceive(r)}>
                        {receiveMut.isPending ? <Loader2 className="size-3.5 animate-spin" /> : t("technicians.spares.receiveReturn")}
                      </Button>
                    </div>
                    {!staffSign ? <p id={`sign-needed-${r.id}`} role="status" className="text-right text-xs text-text-muted">{t("technicians.spares.errors.signRequired")}</p> : null}
                  </div>
                ) : null}
                {acting && mode === "reject" ? (
                  <div className="space-y-2">
                    <Label htmlFor={`reject-${r.id}`}>{t("technicians.spares.rejectReason")}</Label>
                    <Input id={`reject-${r.id}`} maxLength={500} value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} />
                    <div className="flex justify-end gap-2">
                      <Button size="sm" variant="ghost" onClick={closeAction}>{t("common.cancel")}</Button>
                      <Button
                        size="sm"
                        variant="destructive"
                        disabled={!rejectReason.trim() || busy}
                        aria-describedby={!rejectReason.trim() ? `reject-needed-${r.id}` : undefined}
                        onClick={() => submitReject(r)}
                      >
                        {rejectMut.isPending ? <Loader2 className="size-3.5 animate-spin" /> : t("technicians.spares.rejectReturn")}
                      </Button>
                    </div>
                    {!rejectReason.trim() ? (
                      <p id={`reject-needed-${r.id}`} role="status" className="text-right text-xs text-text-muted">{t("technicians.spares.rejectReasonNeeded")}</p>
                    ) : null}
                  </div>
                ) : null}
              </div>
            )
          })
        )}
      </Card>

      {/* Direct entry */}
      <div className="flex flex-wrap items-start justify-end gap-3">
        <Button variant="accent" onClick={() => setFormOpen((v) => !v)}>
          <Plus className="size-4" />
          {t("technicians.spares.newReturn")}
        </Button>
      </div>

      {formOpen ? (
        <Card size="default" className="gap-3">
          <p className="text-sm font-semibold text-text">{t("technicians.spares.newReturn")}</p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <ChoiceSelect
              id="direct-return-technician"
              label={t("technicians.spares.technician")}
              value={technicianId}
              options={(technicians ?? []).map((tech) => ({ value: tech.id, label: tech.profiles?.full_name ?? "—" }))}
              onChange={(id) => {
                setTechnicianId(id)
                setLines([emptyLine()])
              }}
            />
            <div className="space-y-1">
              <Label htmlFor="direct-return-date">{t("technicians.spares.date")}</Label>
              <DatePicker id="direct-return-date" aria-label={t("technicians.spares.date")} value={date} onChange={setDate} />
            </div>
          </div>

          {!technicianId ? (
            <p className="text-sm text-text-muted">{t("technicians.spares.selectTechnicianFirst")}</p>
          ) : holdings.isLoading ? (
            <p className="text-sm text-text-muted">{t("common.loading")}</p>
          ) : itemOptions.length === 0 ? (
            <p className="text-sm text-text-muted">{t("technicians.spares.noHoldings")}</p>
          ) : (
            <div className="space-y-2">
              <Label>{t("technicians.spares.items")}</Label>
              {lines.map((line, idx) => (
                <div key={idx} className="grid grid-cols-1 items-end gap-2 rounded-xl border border-border p-2.5 sm:grid-cols-[1fr_auto_auto_1fr_auto]">
                  <ChoiceSelect id={`direct-${idx}-item`} label={t("technician.returnStock.item")} value={line.itemKey} options={itemOptions} onChange={(itemKey) => updateLine(idx, { itemKey })} />
                  <div className="space-y-1">
                    <Label htmlFor={`direct-${idx}-qty`}>{t("technicians.spares.qty")}</Label>
                    <MinNumberInput id={`direct-${idx}-qty`} className="w-24" value={line.qty} onValueChange={(qty) => updateLine(idx, { qty })} />
                  </div>
                  <ChoiceSelect
                    id={`direct-${idx}-reason`}
                    label={t("technician.returnStock.reason")}
                    value={line.reason}
                    options={REASONS.map((r) => ({ value: r, label: t(`technician.returnStock.reasons.${r}`) }))}
                    onChange={(reason) => updateLine(idx, { reason })}
                  />
                  <div className="space-y-1">
                    <Label htmlFor={`direct-${idx}-note`}>{t(line.reason === "damaged" ? "technicians.spares.noteRequired" : "technician.returnStock.note")}</Label>
                    <Input id={`direct-${idx}-note`} maxLength={1000} value={line.note} onChange={(e) => updateLine(idx, { note: e.target.value })} />
                  </div>
                  <Button size="icon-sm" variant="ghost" className="size-11 sm:size-8" aria-label={t("common.remove")} onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))} disabled={lines.length === 1}>
                    <Trash2 className="size-4 text-danger" />
                  </Button>
                </div>
              ))}
              <Button size="xs" variant="outline" onClick={() => setLines((prev) => [...prev, emptyLine()])}>
                <Plus className="size-3.5" />
                {t("technicians.spares.addLine")}
              </Button>
            </div>
          )}

          {createMut.error ? (
            <p role="alert" className="rounded-xl bg-danger/10 px-3.5 py-2.5 text-sm text-danger">{t(returnErrorKey(createMut.error))}</p>
          ) : null}

          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={resetForm}>
              {t("common.cancel")}
            </Button>
            <Button size="sm" onClick={submitDirect} disabled={!!formBlock || createMut.isPending} aria-describedby={formBlock ? "direct-return-block" : undefined}>
              {createMut.isPending ? <Loader2 className="size-3.5 animate-spin" /> : t("common.save")}
            </Button>
          </div>
          {formBlock ? (
            <p id="direct-return-block" role="status" className="text-right text-xs text-text-muted">{t(formBlock)}</p>
          ) : null}
        </Card>
      ) : null}

      <Card size="default">
        <div className="mb-2 flex items-center gap-2 px-1">
          <PackageCheck className="size-4 text-text-muted" />
          <p className="text-sm font-semibold text-text">{t("technicians.spares.returnHistoryTitle")}</p>
        </div>
        <DataTable
          columns={columns}
          rows={returns ?? []}
          rowKey={(r) => r.id}
          loading={isLoading}
          error={isError ? t("technicians.spares.returnLoadFailed") : null}
          onRetry={() => refetch()}
          emptyMessage={t("technicians.spares.returnEmpty")}
        />
      </Card>

      <Dialog open={!!photo} onOpenChange={(open) => !open && setPhoto(null)}>
        <DialogContent className="max-w-2xl">
          <DialogTitle>{t("technician.returnStock.photo")}</DialogTitle>
          {photo ? <img src={photo} alt={t("technician.returnStock.photo")} className="max-h-[70vh] w-full rounded-lg object-contain" /> : null}
        </DialogContent>
      </Dialog>
    </div>
  )
}
