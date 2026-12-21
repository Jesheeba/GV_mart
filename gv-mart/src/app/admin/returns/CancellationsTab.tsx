import { useState } from "react"
import { useTranslation } from "react-i18next"
import { useInvoiceRefs } from "@/hooks/useSales"
import { Link } from "react-router-dom"
import { Loader2, PackageCheck, Undo2, Wrench } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { StatusDot, type StatusTone } from "@/components/shared/StatusDot"
import { useProfile } from "@/hooks/useProfile"
import { useAssignableProfiles } from "@/hooks/useTasks"
import { useCancellations, useDecideReturnedStock, useMarkReturnCollected, useRejectSaleCancellation } from "@/hooks/useSaleCancellations"
import { formatCurrency } from "@/lib/sale-calc"
import { formatDate } from "@/lib/formatDate"
import { getIstNow } from "@/lib/ist"
import { creditNoteNo, fromDeductions, returnedItemState, type ReturnedItemState } from "@/lib/saleCancellation"
import type { CancellationListItem, ReturnedItem } from "@/services/saleCancellations"
import { cn } from "@/lib/utils"
import { ApproveCancellationDialog } from "./ApproveCancellationDialog"
import { rpcMessage } from "@/lib/saleCancellation"

type Filter = "requested" | "open" | "approved" | "rejected"
const STATUS_TONE: Record<CancellationListItem["status"], StatusTone> = { requested: "warning", approved: "danger", rejected: "neutral" }
const ITEM_TONE: Record<ReturnedItemState, StatusTone> = { awaitingPickup: "warning", toDecide: "warning", inService: "info", inStock: "success", scrapped: "neutral" }
const selectClass = "h-9 rounded-xl border border-border bg-surface px-2 text-sm text-text outline-none"

/** "Open" = cancelled, but a returned item still needs someone (pick-up, decision or service). */
const hasOpenItems = (c: CancellationListItem) =>
  c.status === "approved" && c.returns.some((r) => ["awaitingPickup", "toDecide", "inService"].includes(returnedItemState(r)))

export function CancellationsTab() {
  const { t } = useTranslation()
  const { data: profile } = useProfile()
  const orgId = profile?.org_id
  const { data, isLoading, isError, refetch } = useCancellations(orgId)
  const [filter, setFilter] = useState<Filter>("requested")

  const rows = data ?? []
  const counts: Record<Filter, number> = {
    requested: rows.filter((c) => c.status === "requested").length,
    open: rows.filter(hasOpenItems).length,
    approved: rows.filter((c) => c.status === "approved").length,
    rejected: rows.filter((c) => c.status === "rejected").length,
  }
  const shown = rows.filter((c) => (filter === "open" ? hasOpenItems(c) : c.status === filter))

  if (isError) {
    return (
      <Card className="items-center gap-2 py-8 text-center">
        <p className="text-sm text-danger">{t("saleCancel.loadFailed")}</p>
        <Button type="button" variant="outline" size="sm" onClick={() => refetch()}>
          {t("common.retry")}
        </Button>
      </Card>
    )
  }

  return (
    <div className="space-y-3">
      <div role="tablist" aria-label={t("saleCancel.filtersLabel")} className="flex flex-wrap gap-2">
        {(["requested", "open", "approved", "rejected"] as const).map((f) => (
          <button
            key={f}
            type="button"
            role="tab"
            aria-selected={filter === f}
            onClick={() => setFilter(f)}
            className={cn(
              "rounded-full border px-3 py-1.5 text-sm font-medium",
              filter === f ? "border-accent bg-accent/10 text-accent" : "border-border text-text-muted hover:bg-surface-alt"
            )}
          >
            {t(`saleCancel.filter.${f}`)} ({counts[f]})
          </button>
        ))}
      </div>

      {isLoading ? (
        <Card className="items-center py-10">
          <Loader2 className="size-5 animate-spin text-text-muted" />
        </Card>
      ) : shown.length === 0 ? (
        <Card className="items-center gap-2 py-10 text-center">
          <Undo2 className="size-6 text-text-muted" />
          <p className="text-sm text-text-muted">{t(`saleCancel.empty.${filter}`)}</p>
        </Card>
      ) : (
        shown.map((c) => <CancellationCard key={c.id} c={c} />)
      )}
    </div>
  )
}

function CancellationCard({ c }: { c: CancellationListItem }) {
  const { t } = useTranslation()
  const billRef = useInvoiceRefs(c.invoice_ids)
  const { data: profile } = useProfile()
  const orgId = profile?.org_id
  const role = profile?.role
  const isMaster = role === "master"
  const isOps = role === "master" || role === "operation_admin"
  const reject = useRejectSaleCancellation()
  const collected = useMarkReturnCollected()
  const [approving, setApproving] = useState(false)
  const [rejecting, setRejecting] = useState(false)
  const [reason, setReason] = useState("")
  const [error, setError] = useState<string | null>(null)

  const proposed = fromDeductions(c.proposed_deductions)
  const proposedTotal = proposed.reduce((s, d) => s + (Number(d.amount) || 0), 0)
  const waitingPickup = c.status === "approved" && c.returns.some((r) => !r.collected_at && r.status === "approved")

  return (
    <Card className="gap-3 px-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-sm font-semibold text-text">
            {c.customers?.name ?? "—"} <span className="font-normal text-text-muted">· {c.customers?.mobile ?? ""}</span>
          </p>
          <p className="text-xs text-text-muted">
            {t("saleCancel.requestedBy", { name: c.requester?.full_name ?? "—", date: formatDate(c.requested_at) })}
            {c.decider && c.decided_at ? ` · ${t(c.status === "approved" ? "saleCancel.approvedBy" : "saleCancel.rejectedBy", { name: c.decider.full_name, date: formatDate(c.decided_at) })}` : ""}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {c.status === "approved" ? <span className="text-sm font-bold text-text">{creditNoteNo(c.credit_note_seq)}</span> : null}
          <StatusDot tone={STATUS_TONE[c.status]} label={t(`saleCancel.status.${c.status}`)} />
        </div>
      </div>

      <p className="text-sm text-text">
        <span className="text-text-muted">{t("saleCancel.reason")}: </span>
        {c.reason}
      </p>
      <p className="flex flex-wrap gap-x-3 text-xs">
        {c.invoice_ids.map((id) => (
          <Link key={id} to={`/admin/sales/invoices/${id}`} className="font-medium text-accent underline">
            {billRef(id)}
          </Link>
        ))}
      </p>

      {c.status === "requested" ? (
        <p className="text-sm text-text">
          {proposedTotal > 0 ? t("saleCancel.proposedDeductions", { amount: formatCurrency(proposedTotal) }) : t("saleCancel.fullRefundAsked")}
          {c.pickup_requested ? ` · ${t("saleCancel.pickupAsked", { name: c.pickup_assignee?.full_name ?? "—", date: c.pickup_date ? formatDate(c.pickup_date) : "—" })}` : ""}
        </p>
      ) : null}
      {c.status === "rejected" ? <p className="text-sm text-text-muted">{t("saleCancel.rejectedBecause", { reason: c.reject_reason ?? "—" })}</p> : null}
      {c.status === "approved" ? (
        <p className="text-sm text-text">
          {t("saleCancel.refundLine", {
            refund: formatCurrency(c.refund_amount ?? 0),
            method: c.refund_method ? t(`sales.payment.${c.refund_method}`) : "—",
            kept: formatCurrency(c.deduction_total ?? 0),
          })}
          {c.refund_reference ? ` · ${c.refund_reference}` : ""}
        </p>
      ) : null}

      {/* pending: master decides, the requester may withdraw */}
      {c.status === "requested" ? (
        rejecting ? (
          <div className="flex flex-wrap items-center gap-2">
            <Input
              aria-label={t("saleCancel.rejectReason")}
              placeholder={t(isMaster ? "saleCancel.rejectReason" : "saleCancel.withdrawReason")}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="min-w-0 flex-1"
            />
            <Button type="button" size="sm" variant="ghost" onClick={() => setRejecting(false)} disabled={reject.isPending}>
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              disabled={!reason.trim() || reject.isPending}
              onClick={() =>
                reject.mutate(
                  { id: c.id, reason: reason.trim() },
                  { onSuccess: () => setRejecting(false), onError: (e) => setError(rpcMessage(e, t("common.actionFailed"))) }
                )
              }
            >
              {reject.isPending ? <Loader2 className="size-3.5 animate-spin" /> : t("common.confirm")}
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            {isMaster ? (
              <Button type="button" size="sm" onClick={() => setApproving(true)}>
                {t("saleCancel.review")}
              </Button>
            ) : null}
            {isMaster || c.requested_by === profile?.id ? (
              <Button type="button" size="sm" variant="outline" onClick={() => setRejecting(true)}>
                {t(isMaster ? "saleCancel.reject" : "saleCancel.withdraw")}
              </Button>
            ) : null}
          </div>
        )
      ) : null}

      {/* cancelled: what happens to each returned item */}
      {c.status === "approved" && c.returns.length > 0 ? (
        <div className="space-y-2 border-t border-border pt-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-medium text-text">{t("saleCancel.returnedItems")}</p>
            {waitingPickup && isOps ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={collected.isPending}
                onClick={() => collected.mutate(c.id, { onError: (e) => setError(rpcMessage(e, t("common.actionFailed"))) })}
              >
                {collected.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <PackageCheck className="size-3.5" />}
                {t("saleCancel.receivedAtShop")}
              </Button>
            ) : null}
          </div>
          {waitingPickup && c.pickup_task ? (
            <p className="text-xs text-text-muted">
              {t("saleCancel.pickupTaskLine", {
                name: c.pickup_assignee?.full_name ?? "—",
                date: c.pickup_task.due_date ? formatDate(c.pickup_task.due_date) : "—",
                status: t(`saleCancel.taskStatus.${c.pickup_task.status}`),
              })}
            </p>
          ) : null}
          {c.returns.map((r) => (
            <ReturnedItemRow key={r.id} item={r} canDecide={isOps} orgId={orgId} />
          ))}
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
      {approving && orgId ? <ApproveCancellationDialog orgId={orgId} cancellation={c} onClose={() => setApproving(false)} /> : null}
    </Card>
  )
}

function ReturnedItemRow({ item, canDecide, orgId }: { item: ReturnedItem; canDecide: boolean; orgId: string | undefined }) {
  const { t } = useTranslation()
  const decide = useDecideReturnedStock()
  const people = useAssignableProfiles(canDecide ? orgId : undefined)
  const [mode, setMode] = useState<"idle" | "confirmRestock" | "service">("idle")
  const [assignee, setAssignee] = useState("")
  const [due, setDue] = useState(getIstNow().date)
  const [error, setError] = useState<string | null>(null)
  const state = returnedItemState(item)
  const task = item.service_task

  const onError = (e: unknown) => setError(rpcMessage(e, t("common.actionFailed")))

  return (
    <div className="rounded-xl border border-border px-3 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-text">
          {item.itemName} <span className="text-text-muted">× {item.qty}</span>
          {item.item_type === "gift" ? <span className="text-xs text-text-muted"> · {t("saleCancel.gift")}</span> : null}
        </p>
        <StatusDot tone={ITEM_TONE[state]} label={t(`saleCancel.itemState.${state}`)} />
      </div>

      {state === "inService" && task ? (
        <p className="text-xs text-text-muted">
          {t("saleCancel.serviceTaskLine", {
            name: task.assignee?.full_name ?? "—",
            date: task.due_date ? formatDate(task.due_date) : "—",
            status: t(`saleCancel.taskStatus.${task.status}`),
          })}
          {task.status === "done" ? ` · ${t("saleCancel.waitingVerify")}` : ""}
        </p>
      ) : null}
      {state === "scrapped" && task?.status_reason ? <p className="text-xs text-text-muted">{t("saleCancel.scrappedBecause", { reason: task.status_reason })}</p> : null}

      {state === "toDecide" && canDecide ? (
        mode === "idle" ? (
          <div className="mt-2 flex flex-wrap gap-2">
            <Button type="button" size="sm" onClick={() => setMode("confirmRestock")}>
              <PackageCheck className="size-3.5" />
              {t("saleCancel.addToInventory")}
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => setMode("service")}>
              <Wrench className="size-3.5" />
              {t("saleCancel.needsService")}
            </Button>
          </div>
        ) : mode === "confirmRestock" ? (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <span className="text-xs text-text">{t("saleCancel.confirmRestock", { qty: item.qty })}</span>
            <Button type="button" size="sm" variant="ghost" onClick={() => setMode("idle")} disabled={decide.isPending}>
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={decide.isPending}
              onClick={() => decide.mutate({ returnId: item.id, action: "restock" }, { onSuccess: () => setMode("idle"), onError })}
            >
              {decide.isPending ? <Loader2 className="size-3.5 animate-spin" /> : t("common.confirm")}
            </Button>
          </div>
        ) : (
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <label className="space-y-1 text-xs text-text-muted">
              <span className="block">{t("saleCancel.serviceWho")}</span>
              <select value={assignee} onChange={(e) => setAssignee(e.target.value)} className={selectClass} aria-label={t("saleCancel.serviceWho")}>
                <option value="">{t("common.chooseOption")}</option>
                {(people.data ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.full_name} · {t(`tasks.roleLabel.${p.role}`)}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1 text-xs text-text-muted">
              <span className="block">{t("saleCancel.serviceDue")}</span>
              <Input type="date" min={getIstNow().date} value={due} onChange={(e) => setDue(e.target.value)} className="h-9 w-40" />
            </label>
            <Button type="button" size="sm" variant="ghost" onClick={() => setMode("idle")} disabled={decide.isPending}>
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!assignee || !due || decide.isPending}
              onClick={() => decide.mutate({ returnId: item.id, action: "service", assigneeId: assignee, dueDate: due }, { onSuccess: () => setMode("idle"), onError })}
            >
              {decide.isPending ? <Loader2 className="size-3.5 animate-spin" /> : t("saleCancel.createServiceTask")}
            </Button>
          </div>
        )
      ) : null}
      {error ? (
        <p role="alert" className="mt-1 text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  )
}

