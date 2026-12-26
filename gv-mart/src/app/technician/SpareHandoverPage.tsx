import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { useNavigate } from "react-router-dom"
import { History, Loader2, PackageOpen, Printer } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { FullPageError, FullPageLoader } from "@/components/shared/FullPageLoader"
import { HandoverPrintSheet, handoverPrintItems } from "@/components/shared/HandoverPrintSheet"
import { MinNumberInput } from "@/components/shared/MinNumberInput"
import { SignaturePad } from "./components/SignaturePad"
import { useToast } from "@/components/ui/toast-context"
import { useProfile } from "@/hooks/useProfile"
import { useOrganization } from "@/hooks/useSales"
import { useAcceptHandover, useMyTechnician, usePendingHandovers, useQueuedHandoverAccepts } from "@/hooks/useTechnician"
import { handoverAcceptBlock } from "@/lib/validation/technician"
import { formatDate, formatTime } from "@/lib/formatDate"

/** Hand-overs waiting for this technician (any date). He enters what he actually received per line, signs once, and
 * accepts; only then does the stock move from the warehouse to his own stock (accept_spare_handover). */
export function SpareHandoverPage() {
  const { t } = useTranslation()
  const { toast } = useToast()
  const navigate = useNavigate()
  const { data: profile } = useProfile()
  const { data: org } = useOrganization(profile?.org_id)
  const technician = useMyTechnician()
  const pending = usePendingHandovers(technician.data?.id)
  const accept = useAcceptHandover()
  // Accepted offline: the job waits in the outbox and nothing has moved yet; the card says so instead of asking again.
  const queued = useQueuedHandoverAccepts()
  const [openId, setOpenId] = useState<string | null>(null)
  const [received, setReceived] = useState<Record<string, number>>({})
  const [techSign, setTechSign] = useState<string | null>(null)
  const [printing, setPrinting] = useState(false)

  const handovers = pending.data ?? []
  const open = handovers.find((h) => h.id === openId) ?? handovers.find((h) => !queued.ids.has(h.id)) ?? handovers[0] ?? null
  const openQueued = !!open && queued.ids.has(open.id)

  useEffect(() => {
    if (!printing) return
    const id = setTimeout(() => window.print(), 50)
    return () => clearTimeout(id)
  }, [printing])

  if (technician.isLoading || pending.isLoading) return <FullPageLoader label={t("common.loading")} />
  if (technician.isError || !technician.data) {
    return <FullPageError message={t("technician.errors.loadFailed")} onRetry={() => technician.refetch()} retryLabel={t("common.retry")} />
  }
  if (pending.isError) {
    return <FullPageError message={t("technician.errors.loadFailed")} onRetry={() => pending.refetch()} retryLabel={t("common.retry")} />
  }

  const lines = (open?.spare_handover_items ?? []).map((i) => ({ id: i.id, given: i.qty_given, received: received[i.id] ?? i.qty_given }))
  const block = !open
    ? null
    : openQueued
      ? "technician.spareHandover.acceptQueuedNote"
      : handoverAcceptBlock({ adminSigned: !!open.admin_sign_url, techSign, lines })

  function choose(id: string) {
    setOpenId(id)
    setReceived({})
    setTechSign(null)
  }

  async function handleAccept() {
    if (!open || !techSign || block) return
    try {
      const result = await accept.mutateAsync({
        handoverId: open.id,
        techSignUrl: techSign,
        lines: lines.map((l) => ({ itemId: l.id, receivedQty: l.received })),
      })
      if (result === "queued") {
        await queued.refresh()
        toast.success(t("technician.spareHandover.acceptQueued"))
      } else {
        toast.success(t("technician.spareHandover.acceptDone"))
      }
      setOpenId(null)
      setReceived({})
      setTechSign(null)
    } catch (err) {
      const key = err instanceof Error ? err.message : ""
      toast.error(t(key, { defaultValue: t("technician.spareHandover.acceptFailed") }))
    }
  }

  return (
    <div className="space-y-4 pt-2">
      <div className="flex items-center justify-between gap-2 print:hidden">
        <h1 className="text-xl font-bold text-text">{t("technician.spareHandover.title")}</h1>
        <div className="flex items-center gap-1.5">
          {open ? (
            <Button type="button" size="icon-sm" variant="outline" title={t("technicians.spares.print")} aria-label={t("technicians.spares.print")} onClick={() => setPrinting(true)}>
              <Printer className="size-4" />
            </Button>
          ) : null}
          <Button type="button" size="icon-sm" variant="outline" title={t("technician.myStock.title")} aria-label={t("technician.myStock.title")} onClick={() => navigate("/technician/spares/mine")}>
            <PackageOpen className="size-4" />
          </Button>
          <Button type="button" size="icon-sm" variant="outline" title={t("technician.spareHandover.history")} aria-label={t("technician.spareHandover.history")} onClick={() => navigate("/technician/spares/history")}>
            <History className="size-4" />
          </Button>
        </div>
      </div>

      {!open ? (
        <Card className="items-center gap-2 py-8 text-center print:hidden">
          <PackageOpen className="size-8 text-text-muted" />
          <p className="text-sm font-medium text-text">{t("technician.spareHandover.emptyTitle")}</p>
          <p className="text-xs text-text-muted">{t("technician.spareHandover.emptyBody")}</p>
        </Card>
      ) : (
        <div className="space-y-4 print:hidden">
          {handovers.length > 1 ? (
            <div className="space-y-2">
              <p className="px-1 text-xs text-text-muted">{t("technician.spareHandover.pendingList", { count: handovers.length })}</p>
              {handovers.map((h) => (
                <Button
                  key={h.id}
                  type="button"
                  variant={h.id === open.id ? "accent" : "outline"}
                  aria-pressed={h.id === open.id}
                  className="w-full justify-between"
                  onClick={() => choose(h.id)}
                >
                  <span>
                    {formatDate(h.date)} · {formatTime(h.created_at)}
                  </span>
                  <span className="text-xs">
                    {queued.ids.has(h.id)
                      ? t("technician.spareHandover.queuedBadge")
                      : t("technician.spareHandover.lineCount", { count: h.spare_handover_items.length })}
                  </span>
                </Button>
              ))}
            </div>
          ) : null}

          <Card className="gap-3">
            <p className="px-1 text-sm font-semibold text-text">
              {t("technician.spareHandover.itemsTitle")} · {formatDate(open.date)}
            </p>
            {open.spare_handover_items.length === 0 ? (
              <p className="px-1 text-sm text-text-muted">{t("technician.spareHandover.noItems")}</p>
            ) : (
              <div className="divide-y divide-border">
                {open.spare_handover_items.map((item) => {
                  const inputId = `received-${item.id}`
                  const value = received[item.id] ?? item.qty_given
                  return (
                    <div key={item.id} className="flex items-center justify-between gap-2 px-1 py-2.5">
                      <div className="min-w-0 flex-1">
                        <p className="break-words text-sm font-medium text-text">{item.item?.name ?? "—"}</p>
                        <p className="text-xs text-text-muted">
                          {t(`technician.spareHandover.itemType.${item.item_type}`)} · {t("technician.spareHandover.givenQty", { qty: item.qty_given })}
                        </p>
                        {value < item.qty_given ? (
                          <p className="text-xs font-medium text-warning">{t("technician.spareHandover.shortNote", { count: item.qty_given - value })}</p>
                        ) : null}
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-1">
                        <label htmlFor={inputId} className="text-xs text-text-muted">
                          {t("technician.spareHandover.receivedShortLabel")}
                        </label>
                        <MinNumberInput
                          id={inputId}
                          aria-label={t("technician.spareHandover.receivedQtyLabel")}
                          className="w-20"
                          min={0}
                          max={item.qty_given}
                          value={value}
                          disabled={accept.isPending || openQueued}
                          onValueChange={(qty) => setReceived((prev) => ({ ...prev, [item.id]: qty }))}
                        />
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </Card>

          <Card className="gap-3">
            <p className="px-1 text-sm font-semibold text-text">{t("technician.spareHandover.adminSignTitle")}</p>
            {open.admin_sign_url ? (
              <img src={open.admin_sign_url} alt={t("technician.spareHandover.adminSignTitle")} className="h-24 w-full rounded-xl border border-border bg-surface-alt object-contain" />
            ) : (
              <p className="px-1 text-sm text-text-muted">{t("technician.spareHandover.adminSignPending")}</p>
            )}
          </Card>

          <Card className="gap-3">
            <p className="px-1 text-sm font-semibold text-text">{t("technician.spareHandover.techSignTitle")}</p>
            <SignaturePad key={open.id} onChange={setTechSign} disabled={accept.isPending || !open.admin_sign_url || openQueued} />
            <Button type="button" disabled={!!block || accept.isPending} aria-describedby={block ? "accept-block-reason" : undefined} onClick={handleAccept}>
              {accept.isPending ? <Loader2 className="size-4 animate-spin" /> : t("technician.spareHandover.acceptButton")}
            </Button>
            {block ? (
              <p id="accept-block-reason" className="px-1 text-xs text-text-muted" role="status">
                {t(block)}
              </p>
            ) : null}
          </Card>
        </div>
      )}

      <Button type="button" variant="outline" className="print:hidden" onClick={() => navigate(-1)}>
        {t("common.back")}
      </Button>

      {printing && open ? (
        <HandoverPrintSheet
          orgName={org?.name ?? t("common.appName")}
          orgAddress={org?.address ?? null}
          orgPhone={org?.phone ?? null}
          technicianName={profile?.full_name ?? "—"}
          date={open.date}
          status={open.status}
          items={handoverPrintItems(open)}
          adminSignUrl={open.admin_sign_url}
          techSignUrl={open.tech_sign_url}
        />
      ) : null}
    </div>
  )
}
