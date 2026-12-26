import { useEffect, useMemo, useRef, useState } from "react"
import { getIstNow } from "@/lib/ist"
import { useTranslation } from "react-i18next"
import { Lightbulb, Loader2, PackageOpen, Plus, Printer, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { DatePicker } from "@/components/ui/date-picker"
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs"
import { DataTable, type DataTableColumn } from "@/components/shared/DataTable"
import { SparePicker } from "@/components/shared/ItemPicker"
import { StatusDot } from "@/components/shared/StatusDot"
import { ChoiceSelect } from "@/components/shared/ChoiceSelect"
import { MinNumberInput } from "@/components/shared/MinNumberInput"
import { HandoverPrintSheet, handoverPrintItems } from "@/components/shared/HandoverPrintSheet"
import { SignaturePad } from "@/app/technician/components/SignaturePad"
import { useToast } from "@/components/ui/toast-context"
import { useProfile } from "@/hooks/useProfile"
import { useOrganization } from "@/hooks/useSales"
import {
  useAdminSignSpareHandover,
  useCancelSpareHandover,
  useCreateSpareHandover,
  useHandoverItemOptions,
  useResolveHandoverDispute,
  useSpareHandovers,
  useSuggestHandoverQty,
} from "@/hooks/useTechniciansAdmin"
import { useTechniciansList } from "@/hooks/useTechniciansAdmin"
import { handoverErrorKey, isOpenDifference, mergeSuggestedLines, type HandoverItemType, type SpareHandoverListItem } from "@/services/techniciansAdmin"
import { formatDate } from "@/lib/formatDate"
import { TechniciansSpareReturnTab } from "./TechniciansSpareReturnTab"
import { TechniciansStockLevelsTab } from "./TechniciansStockLevelsTab"
import { TechniciansDeliveriesTab } from "./TechniciansDeliveriesTab"

function todayIso() {
  return getIstNow().date
}

type DraftLine = { itemType: HandoverItemType | ""; itemId: string; qty: number }
const emptyLine = (): DraftLine => ({ itemType: "spare", itemId: "", qty: 1 })
// D4 (technician stock 1.3): any item type; products and gifts come back through returns.
const ITEM_TYPES: HandoverItemType[] = ["spare", "product", "gift"]
const STATUS_TONE = { pending: "warning", confirmed: "success", cancelled: "neutral" } as const

/**
 * ADM-17 / technician stock 1.1. The office picks any active item (spare, product, gift), signs, and saves; nothing
 * moves until the technician accepts on his phone. A pending hand-over can be cancelled here.
 */
// Refusals that mean the line is no longer closable from this form (the list is refreshed by then).
const STALE_RESOLVE_ERRORS = new Set([
  "technicians.spares.disputeErrors.alreadyClosed",
  "technicians.spares.disputeErrors.notFound",
  "technicians.spares.disputeErrors.noDifference",
  "technicians.spares.disputeErrors.legacyFullMove",
])

export function TechniciansSpareHandoverPage() {
  const { t } = useTranslation()
  const { toast } = useToast()
  const { data: profile } = useProfile()
  const orgId = profile?.org_id
  const { data: org } = useOrganization(orgId)

  const { data: handovers, isLoading, isError, refetch } = useSpareHandovers(orgId)
  const { data: technicians } = useTechniciansList(orgId)
  const { data: itemOptions } = useHandoverItemOptions(orgId)
  const createMut = useCreateSpareHandover()
  const adminSignMut = useAdminSignSpareHandover()
  const cancelMut = useCancelSpareHandover()
  const resolveMut = useResolveHandoverDispute()
  const suggestMut = useSuggestHandoverQty()

  const [formOpen, setFormOpen] = useState(false)
  const [technicianId, setTechnicianId] = useState("")
  const [date, setDate] = useState(todayIso())
  const [lines, setLines] = useState<DraftLine[]>([emptyLine()])
  const [createSign, setCreateSign] = useState<string | null>(null)
  // Technician stock 1.5: what the last Suggest did (spares added, already on the form, or nothing to suggest).
  const [suggestNote, setSuggestNote] = useState<{ key: string; count?: number } | null>(null)
  const [signingId, setSigningId] = useState<string | null>(null)
  const [adminSign, setAdminSign] = useState<string | null>(null)
  const [printingId, setPrintingId] = useState<string | null>(null)
  // Technician stock 1.4: the short-received line being closed, with the office's note.
  const [resolving, setResolving] = useState<{ itemId: string; label: string } | null>(null)
  const [resolveNote, setResolveNote] = useState("")
  const resolveCardRef = useRef<HTMLDivElement>(null)
  const printingHandover = (handovers ?? []).find((h) => h.id === printingId) ?? null

  // Print sheet only renders once printingHandover is set — wait a tick for
  // that render to commit before invoking the browser dialog, same reason
  // InvoicePage/QuotationDetailPage don't need this (their printout is
  // always already in the DOM, nothing to pick first).
  useEffect(() => {
    if (!printingHandover) return
    const id = setTimeout(() => window.print(), 50)
    return () => clearTimeout(id)
  }, [printingHandover])

  function addLine() {
    setLines((prev) => [...prev, emptyLine()])
  }
  function removeLine(idx: number) {
    setLines((prev) => prev.filter((_, i) => i !== idx))
  }
  function updateLine(idx: number, patch: Partial<DraftLine>) {
    setLines((prev) => prev.map((l, i) => (i === idx ? { ...l, ...patch } : l)))
  }

  const validLines = useMemo(
    () => lines.flatMap((l) => (l.itemType && l.itemId && l.qty > 0 ? [{ itemType: l.itemType, itemId: l.itemId, qty: l.qty }] : [])),
    [lines]
  )
  // One plain reason Save is disabled, shown under the button.
  const submitBlock = !technicianId
    ? "technicians.spares.errors.technicianRequired"
    : !date
      ? "technicians.spares.errors.dateRequired"
      : validLines.length === 0
        ? "technicians.spares.errors.itemsRequired"
        : !createSign
          ? "technicians.spares.errors.signRequired"
          : null
  const canSubmit = !!orgId && !submitBlock

  function resetForm() {
    setTechnicianId("")
    setDate(todayIso())
    setLines([emptyLine()])
    setCreateSign(null)
    setFormOpen(false)
    setSuggestNote(null)
    suggestMut.reset()
  }

  function chooseTechnician(id: string) {
    setTechnicianId(id)
    setSuggestNote(null)
    suggestMut.reset()
  }

  // Fills the form with his last-30-days use minus what he holds or has pending; every line stays editable. The
  // technician picker and the item lines are locked while this loads, so the answer belongs to the technician on the
  // form and is merged into the lines as they were when Suggest was pressed (no edit can be lost in between).
  function suggest() {
    if (!technicianId) return
    setSuggestNote(null)
    suggestMut.mutate(technicianId, {
      onSuccess: (rows) => {
        if (rows.length === 0) return setSuggestNote({ key: "technicians.spares.suggest.none" })
        const merged = mergeSuggestedLines(lines, rows)
        if (merged.added === 0) return setSuggestNote({ key: "technicians.spares.suggest.alreadyOnForm" })
        setLines(merged.lines)
        setSuggestNote({ key: "technicians.spares.suggest.added", count: merged.added })
      },
    })
  }
  const suggestErrorKey = suggestMut.error ? handoverErrorKey(suggestMut.error) : null

  function submit() {
    if (!orgId || !canSubmit || !createSign) return
    createMut.mutate(
      { orgId, technicianId, date, items: validLines, adminSignUrl: createSign },
      { onSuccess: () => resetForm() }
    )
  }

  function cancelHandover(id: string) {
    if (!window.confirm(t("technicians.spares.cancelConfirm"))) return
    cancelMut.mutate(id, { onError: (err) => toast.error(t(handoverErrorKey(err))) })
  }

  function submitAdminSign() {
    if (!signingId || !adminSign) return
    adminSignMut.mutate(
      { handoverId: signingId, adminSignUrl: adminSign },
      { onSuccess: () => { setSigningId(null); setAdminSign(null) } }
    )
  }

  function closeResolve() {
    setResolving(null)
    setResolveNote("")
    resolveMut.reset()
  }

  function submitResolve() {
    const note = resolveNote.trim()
    if (!resolving || !note) return
    resolveMut.mutate(
      { itemId: resolving.itemId, note },
      {
        onSuccess: () => { closeResolve(); toast.success(t("technicians.spares.differenceClosed")) },
        onError: (err) => {
          // The line changed under us (closed by someone else, gone, or not closable): the list refetches on settle,
          // so close the form and say why instead of leaving a stale form open.
          const key = handoverErrorKey(err)
          if (STALE_RESOLVE_ERRORS.has(key)) { closeResolve(); toast.error(t(key)) }
        },
      }
    )
  }

  // The note form sits above the history table: bring it into view when a lower row's button opens it.
  useEffect(() => {
    if (resolving) resolveCardRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" })
  }, [resolving])

  const columns: DataTableColumn<SpareHandoverListItem>[] = [
    { key: "date", header: t("technicians.spares.date"), render: (r) => formatDate(r.date) },
    { key: "technician", header: t("technicians.spares.technician"), render: (r) => r.technicians?.profiles?.full_name ?? "—" },
    { key: "givenBy", header: t("technicians.spares.givenBy"), render: (r) => r.given_by_profile?.full_name ?? "—" },
    {
      key: "items",
      header: t("technicians.spares.itemsGiven"),
      render: (r) =>
        r.spare_handover_items.length === 0 ? (
          "—"
        ) : (
          <ul className="space-y-1 text-xs text-text-muted">
            {r.spare_handover_items.map((i) => {
              const short = i.received_qty != null && i.received_qty < i.qty_given
              const label = `${i.item?.name ?? "?"} ×${i.qty_given}`
              return (
                <li key={i.id} className="flex flex-wrap items-center gap-1.5">
                  <span>
                    {label}
                    {short ? ` (${t("technicians.spares.receivedShort", { qty: i.received_qty })})` : ""}
                  </span>
                  {r.status === "confirmed" && isOpenDifference(i) ? (
                    // accepted_at is set only by the step A accept. An older hand-over moved the full quantity to
                    // the technician, so the server refuses to close it; say what to do instead of offering the button.
                    r.accepted_at ? (
                      <Button
                        size="xs"
                        variant="outline"
                        aria-label={t("technicians.spares.closeDifferenceTitle", { item: label })}
                        onClick={() => { resolveMut.reset(); setResolveNote(""); setResolving({ itemId: i.id, label }) }}
                      >
                        {t("technicians.spares.closeDifference")}
                      </Button>
                    ) : (
                      <span className="text-warning">{t("technicians.spares.disputeErrors.legacyFullMove")}</span>
                    )
                  ) : short && i.resolved_at ? (
                    <span className="min-w-0 max-w-64" title={i.resolved_note ?? undefined}>
                      <span className="text-success">{t("technicians.spares.differenceClosedOn", { date: formatDate(i.resolved_at) })}</span>{" "}
                      <span className="line-clamp-2 break-words">{i.resolved_note}</span>
                    </span>
                  ) : null}
                </li>
              )
            })}
          </ul>
        ),
    },
    {
      key: "adminSign",
      header: t("technicians.spares.adminSign"),
      render: (r) =>
        r.admin_sign_url ? (
          <StatusDot tone="success" label={t("technicians.spares.signed")} />
        ) : r.status !== "pending" ? (
          "—"
        ) : (
          <Button size="xs" variant="outline" onClick={() => setSigningId(r.id)}>
            {t("technicians.spares.signNow")}
          </Button>
        ),
    },
    { key: "techSign", header: t("technicians.spares.techSign"), render: (r) => <StatusDot tone={r.tech_sign_url ? "success" : "neutral"} label={r.tech_sign_url ? t("technicians.spares.signed") : t("technicians.spares.pending")} /> },
    {
      key: "status",
      header: t("technicians.spares.status"),
      render: (r) => (
        <StatusDot
          tone={STATUS_TONE[r.status as keyof typeof STATUS_TONE] ?? "neutral"}
          label={t(`technicians.spares.statusValues.${r.status}`, { defaultValue: r.status })}
        />
      ),
    },
    {
      key: "print",
      header: "",
      render: (r) => (
        <div className="flex items-center gap-1">
          <Button size="icon-xs" variant="ghost" title={t("technicians.spares.print")} aria-label={t("technicians.spares.print")} onClick={() => setPrintingId(r.id)}>
            <Printer className="size-3.5 text-text-muted" />
          </Button>
          {r.status === "pending" ? (
            <Button size="xs" variant="outline" disabled={cancelMut.isPending} onClick={() => cancelHandover(r.id)}>
              {t("technicians.spares.cancelHandover")}
            </Button>
          ) : null}
        </div>
      ),
    },
  ]

  return (
    <div className="space-y-4 pt-2">
      <div className="print:hidden">
        <h1 className="text-2xl font-bold text-text">{t("technicians.spares.title")}</h1>
        <p className="text-sm text-text-muted">{t("technicians.spares.subtitle")}</p>
      </div>

      <Tabs defaultValue="handover" className="print:hidden">
        <TabsList>
          <TabsTrigger value="handover">{t("technicians.spares.tabs.handover")}</TabsTrigger>
          <TabsTrigger value="return">{t("technicians.spares.tabs.return")}</TabsTrigger>
          <TabsTrigger value="stock">{t("technicians.spares.tabs.stock")}</TabsTrigger>
          <TabsTrigger value="deliveries">{t("technicians.spares.tabs.deliveries")}</TabsTrigger>
        </TabsList>

        <TabsContent value="handover" className="space-y-4 pt-4">
          <div className="flex justify-end">
            <Button variant="accent" onClick={() => setFormOpen((v) => !v)}>
              <Plus className="size-4" />
              {t("technicians.spares.newHandover")}
            </Button>
          </div>

          {formOpen ? (
        <Card size="default" className="gap-3">
          <p className="text-sm font-semibold text-text">{t("technicians.spares.newHandover")}</p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="handover-technician">{t("technicians.spares.technician")}</Label>
              <select
                id="handover-technician"
                value={technicianId}
                onChange={(e) => chooseTechnician(e.target.value)}
                disabled={suggestMut.isPending}
                className="h-10 w-full rounded-xl border border-border bg-surface px-3 text-sm text-text outline-none"
              >
                <option value="">{t("technicians.spares.selectTechnician")}</option>
                {(technicians ?? []).map((tech) => (
                  <option key={tech.id} value={tech.id}>
                    {tech.profiles?.full_name ?? "—"}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <Label>{t("technicians.spares.date")}</Label>
              <DatePicker value={date} onChange={setDate} />
            </div>
          </div>

          <div className="space-y-2">
            <Label>{t("technicians.spares.items")}</Label>
            {/* Locked while Suggest loads: its answer is merged into these lines, so no edit may land in between. */}
            <fieldset disabled={suggestMut.isPending} className="contents">
            {lines.map((line, idx) => {
              const qtyId = `handover-line-${idx}-qty`
              const warnId = `handover-line-${idx}-warn`
              const inWarehouse = line.itemType ? itemOptions?.[line.itemType]?.find((o) => o.id === line.itemId)?.warehouseQty : undefined
              const overWarehouse = inWarehouse !== undefined && line.qty > inWarehouse
              const suggested = line.itemType === "spare" ? suggestMut.data?.find((s) => s.spare_id === line.itemId) : undefined
              const suggestId = `handover-line-${idx}-suggest`
              const qtyDescribedBy = [overWarehouse ? warnId : "", suggested ? suggestId : ""].filter(Boolean).join(" ") || undefined
              return (
              <div key={idx} className="space-y-1.5 rounded-xl border border-border p-2.5">
              <div className={`grid grid-cols-1 items-end gap-2 ${ITEM_TYPES.length > 1 ? "sm:grid-cols-[auto_1fr_auto_auto]" : "sm:grid-cols-[1fr_auto_auto]"}`}>
                {ITEM_TYPES.length > 1 ? (
                <ChoiceSelect
                  id={`handover-line-${idx}-type`}
                  label={t("technicians.spares.itemType")}
                  labelClassName="sr-only"
                  className="space-y-0"
                  value={line.itemType}
                  options={ITEM_TYPES.map((type) => ({ value: type, label: t(`technician.spareHandover.itemType.${type}`) }))}
                  onChange={(itemType) => updateLine(idx, { itemType, itemId: "" })}
                />
                ) : null}
                {/* Disabled until an item type is chosen; a fieldset disables its inputs natively. */}
                <fieldset disabled={!line.itemType} className="contents">
                  <SparePicker
                    inputClassName="h-10"
                    spares={line.itemType ? (itemOptions?.[line.itemType] ?? []) : []}
                    value={line.itemId}
                    onChange={(itemId) => updateLine(idx, { itemId })}
                    placeholder={t("technicians.spares.selectItem")}
                    renderMeta={(o) => t("technicians.spares.inWarehouse", { qty: o.warehouseQty })}
                    quickAdd={line.itemType === "spare" ? { orgId } : undefined}
                  />
                </fieldset>
                <div className="space-y-1">
                  <Label htmlFor={qtyId} className="sm:sr-only">{t("technicians.spares.qty")}</Label>
                  <MinNumberInput
                    id={qtyId}
                    className="w-24"
                    value={line.qty}
                    aria-describedby={qtyDescribedBy}
                    onValueChange={(qty) => updateLine(idx, { qty })}
                  />
                </div>
                <Button size="icon-sm" variant="ghost" className="size-11 sm:size-8" aria-label={t("common.remove")} onClick={() => removeLine(idx)} disabled={lines.length === 1}>
                  <Trash2 className="size-4 text-danger" />
                </Button>
              </div>
              {overWarehouse ? (
                <p id={warnId} role="status" className="text-xs font-medium text-warning">
                  {t("technicians.spares.overWarehouse", { qty: inWarehouse })}
                </p>
              ) : null}
              {suggested ? (
                <p id={suggestId} className="text-xs text-text-muted">
                  {t("technicians.spares.suggest.lineMeta", {
                    qty: suggested.suggested_qty,
                    used: suggested.used_30d,
                    held: suggested.balance,
                    pending: suggested.on_the_way,
                  })}
                </p>
              ) : null}
              </div>
              )
            })}
            </fieldset>
            {lines.some((l) => l.itemType === "product" || l.itemType === "gift") ? (
              <p role="status" className="rounded-xl bg-warning/10 px-3.5 py-2.5 text-xs font-medium text-warning">
                {t("technicians.spares.productGiftWarning")}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <Button size="xs" variant="outline" onClick={addLine} disabled={suggestMut.isPending}>
                <Plus className="size-3.5" />
                {t("technicians.spares.addLine")}
              </Button>
              <Button
                size="xs"
                variant="outline"
                onClick={suggest}
                disabled={!technicianId || suggestMut.isPending}
                aria-describedby="handover-suggest-hint"
              >
                {suggestMut.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <Lightbulb className="size-3.5" />}
                {t("technicians.spares.suggest.button")}
              </Button>
            </div>
            <p id="handover-suggest-hint" className="text-xs text-text-muted">
              {t(technicianId ? "technicians.spares.suggest.hint" : "technicians.spares.suggest.pickTechnician")}
            </p>
            {suggestErrorKey ? (
              <p role="alert" className="rounded-xl bg-danger/10 px-3.5 py-2.5 text-xs text-danger">
                {t(suggestErrorKey === "technicians.spares.errors.saveFailed" ? "technicians.spares.suggest.failed" : suggestErrorKey)}
              </p>
            ) : suggestNote ? (
              <p role="status" className="rounded-xl bg-surface-alt px-3.5 py-2.5 text-xs text-text">
                {t(suggestNote.key, { count: suggestNote.count })}
              </p>
            ) : null}
          </div>

          <div className="space-y-1">
            <Label>{t("technicians.spares.adminSignTitle")}</Label>
            <SignaturePad onChange={setCreateSign} disabled={createMut.isPending} />
          </div>

          {createMut.error ? (
            <p role="alert" className="rounded-xl bg-danger/10 px-3.5 py-2.5 text-sm text-danger">{t(handoverErrorKey(createMut.error))}</p>
          ) : null}

          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={resetForm}>
              {t("common.cancel")}
            </Button>
            <Button size="sm" onClick={submit} disabled={!canSubmit || createMut.isPending} aria-describedby={submitBlock ? "handover-save-block" : undefined}>
              {createMut.isPending ? <Loader2 className="size-3.5 animate-spin" /> : t("common.save")}
            </Button>
          </div>
          {submitBlock ? (
            <p id="handover-save-block" role="status" className="text-right text-xs text-text-muted">
              {t(submitBlock)}
            </p>
          ) : null}
        </Card>
      ) : null}

      {signingId ? (
        <Card size="default" className="gap-3">
          <p className="text-sm font-semibold text-text">{t("technicians.spares.adminSignTitle")}</p>
          <SignaturePad onChange={setAdminSign} disabled={adminSignMut.isPending} />
          {adminSignMut.error ? (
            <p role="alert" className="rounded-xl bg-danger/10 px-3.5 py-2.5 text-sm text-danger">{t(handoverErrorKey(adminSignMut.error))}</p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => { setSigningId(null); setAdminSign(null) }}>
              {t("common.cancel")}
            </Button>
            <Button size="sm" onClick={submitAdminSign} disabled={!adminSign || adminSignMut.isPending}>
              {adminSignMut.isPending ? <Loader2 className="size-3.5 animate-spin" /> : t("technicians.spares.signNow")}
            </Button>
          </div>
        </Card>
      ) : null}

      {resolving ? (
        <Card key={resolving.itemId} ref={resolveCardRef} size="default" className="gap-3">
          <p className="text-sm font-semibold text-text">{t("technicians.spares.closeDifferenceTitle", { item: resolving.label })}</p>
          <p className="text-xs text-text-muted">{t("technicians.spares.closeDifferenceHint")}</p>
          <div className="space-y-1">
            <Label htmlFor="resolve-note">{t("technicians.spares.closeDifferenceNote")}</Label>
            <Input
              id="resolve-note"
              autoFocus
              maxLength={500}
              value={resolveNote}
              onChange={(e) => setResolveNote(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Escape") closeResolve() }}
            />
          </div>
          {resolveMut.error ? (
            <p role="alert" className="rounded-xl bg-danger/10 px-3.5 py-2.5 text-sm text-danger">{t(handoverErrorKey(resolveMut.error))}</p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={closeResolve}>
              {t("common.cancel")}
            </Button>
            <Button size="sm" onClick={submitResolve} disabled={!resolveNote.trim() || resolveMut.isPending} aria-describedby={!resolveNote.trim() ? "resolve-note-needed" : undefined}>
              {resolveMut.isPending ? <Loader2 className="size-3.5 animate-spin" /> : t("technicians.spares.closeDifference")}
            </Button>
          </div>
          {!resolveNote.trim() ? (
            <p id="resolve-note-needed" role="status" className="text-right text-xs text-text-muted">{t("technicians.spares.disputeErrors.noteRequired")}</p>
          ) : null}
        </Card>
      ) : null}

      <Card size="default">
        <div className="mb-2 flex items-center gap-2 px-1">
          <PackageOpen className="size-4 text-text-muted" />
          <p className="text-sm font-semibold text-text">{t("technicians.spares.historyTitle")}</p>
        </div>
        <DataTable
          columns={columns}
          rows={handovers ?? []}
          rowKey={(r) => r.id}
          loading={isLoading}
          error={isError ? t("technicians.spares.loadFailed") : null}
          onRetry={() => refetch()}
          emptyMessage={t("technicians.spares.empty")}
        />
      </Card>
        </TabsContent>

        <TabsContent value="return" className="pt-4">
          <TechniciansSpareReturnTab orgId={orgId} />
        </TabsContent>

        <TabsContent value="stock" className="pt-4">
          <TechniciansStockLevelsTab orgId={orgId} />
        </TabsContent>
        <TabsContent value="deliveries" className="pt-4">
          <TechniciansDeliveriesTab />
        </TabsContent>
      </Tabs>

      {printingHandover ? (
        <HandoverPrintSheet
          orgName={org?.name ?? t("common.appName")}
          orgAddress={org?.address ?? null}
          orgPhone={org?.phone ?? null}
          technicianName={printingHandover.technicians?.profiles?.full_name ?? "—"}
          givenByName={printingHandover.given_by_profile?.full_name ?? null}
          date={printingHandover.date}
          status={printingHandover.status}
          items={handoverPrintItems(printingHandover)}
          adminSignUrl={printingHandover.admin_sign_url}
          techSignUrl={printingHandover.tech_sign_url}
        />
      ) : null}
    </div>
  )
}
