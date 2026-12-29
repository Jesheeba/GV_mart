import { useState } from "react"
import { ChequeTaskPanel } from "./ChequeTaskPanel"
import { useTranslation } from "react-i18next"
import { Link, useNavigate } from "react-router-dom"
import { Loader2 } from "lucide-react"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { DatePicker } from "@/components/ui/date-picker"
import { useToast } from "@/components/ui/toast-context"
import { useAssignableProfiles, useUpdateTask } from "@/hooks/useTasks"
import { useCustomerOutstandingDetail } from "@/hooks/useAccountsFollowup"
import { useCustomer, useDuplicateContactWarning } from "@/hooks/useCustomers"
import { useProfile } from "@/hooks/useProfile"
import { formatCurrency } from "@/lib/sale-calc"
import type { OrgTask, PriorityLevel } from "@/services/tasks"
import { cn, focusChoice } from "@/lib/utils"
import { ChoiceSelect } from "@/components/shared/ChoiceSelect"
import { AMC_RENEWAL_TASK, AMC_SERVICE_TASK } from "@/lib/amcRenewal"
import { canEditTaskPlan, isCallResultTask, isOpsActor } from "@/lib/task-rules"
import { getIstNow } from "@/lib/ist"
import { TaskActionsPanel, TaskProofsSection, TaskStageChip, TaskTimeline, useProofCount } from "@/app/admin/tasks/TaskLifecycle"
import { hasLookupableContact, isCustomerNeedsReviewTask } from "@/lib/customerNeedsReviewTask"
import { TaskWorkLog } from "@/app/admin/tasks/TaskWorkLog"
import { AmcRenewalTaskPanel } from "@/app/admin/tasks/AmcRenewalTaskPanel"
import { ServiceVisitTaskPanel } from "@/app/admin/tasks/ServiceVisitTaskPanel"
import { WaterFollowupTaskPanel } from "@/app/admin/tasks/WaterFollowupTaskPanel"
import { IssueReportPanel } from "@/app/admin/tasks/IssueReportPanel"
import { isWaterFollowupTask } from "@/lib/waterFollowup"

const PRIORITIES: PriorityLevel[] = ["normal", "urgent", "very_urgent"]

// Local calendar date, matching toTimeOnly. iso.slice(0, 10) gave the UTC date, so a deadline before 05:30 IST came back a
// day early and saving any edit moved it.
function toDateOnly(iso: string) {
  const d = new Date(iso)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
}
function toTimeOnly(iso: string) {
  return new Date(iso).toTimeString().slice(0, 5)
}

/** Click-to-view/edit surface opened from the list row and calendar event click: the lifecycle actions (Start / Complete /
 *  Verify / Send back / Cancel), time tracking, proof files, and reassignment / priority / deadline. Tasks are never deleted. */
export function TaskDetailDialog({
  task,
  orgId,
  userId,
  onClose,
}: {
  task: OrgTask
  orgId: string
  userId: string
  onClose: () => void
}) {
  const { t } = useTranslation()
  const { toast } = useToast()
  const navigate = useNavigate()
  const { data: profile } = useProfile()
  const { data: assignableProfiles } = useAssignableProfiles(orgId)
  const updateTask = useUpdateTask()
  const proofCount = useProofCount(orgId, task.id)

  const isCustomerOutstandingTask = task.ref_type === "customer_outstanding"
  // Arrival Location Mismatch Alerts (build-docs/features/arrival-location-mismatch-alerts.md):
  // ref_id is the customer whose pin a technician couldn't reach, same ref_id-is-a-customer
  // shape as isCustomerNeedsReviewTask below.
  const isArrivalLocationMismatchTask = task.ref_type === "arrival_location_mismatch"
  // Water solution follow-up: its date moves only through Postpone (later date + reason), so the free date/recurring
  // fields are hidden for it. See build-docs/features/water-solution-followup.md.
  const isWaterFollowup = isWaterFollowupTask(task.ref_type)
  // AMC call (renewal or service visit): closed and moved only by saving a call result, so the date fields are hidden too
  const isAmcCall = isCallResultTask(task)
  const { data: outstandingDetail } = useCustomerOutstandingDetail(
    isCustomerOutstandingTask && profile?.role === "master" ? (task.ref_id ?? undefined) : undefined
  )

  // Item 5(c): "Customer needs account review" task (customer_auto_onboard() / the phone-OTP
  // merge-on-verify RPC flagged this customer because a sign-in matched multiple existing
  // records, or one already linked elsewhere, and the system deliberately did not guess).
  // Shows the matching records (reusing find_duplicate_contacts, same as the create-flow
  // warning) plus the existing MergeAutoCustomerPanel action -- via a link to that customer's
  // detail page, not a re-implementation of the merge flow here.
  const isCustomerNeedsReview = isCustomerNeedsReviewTask(task.ref_type)
  const { data: needsReviewCustomer } = useCustomer(isCustomerNeedsReview ? (task.ref_id ?? undefined) : undefined)
  const needsReviewHasContact = hasLookupableContact(needsReviewCustomer?.mobile, needsReviewCustomer?.email)
  const needsReviewMatches = useDuplicateContactWarning(
    isCustomerNeedsReview && needsReviewHasContact ? orgId : undefined,
    needsReviewCustomer?.mobile ?? "",
    needsReviewCustomer?.email ?? ""
  )

  const [title, setTitle] = useState(task.title)
  const [description, setDescription] = useState(task.description ?? "")
  const [assigneeId, setAssigneeId] = useState(task.assignee_id ?? "")
  const [priority, setPriority] = useState<PriorityLevel | "">(task.priority)
  const [priorityError, setPriorityError] = useState(false)
  const initialDueDate = task.due_at ? toDateOnly(task.due_at) : (task.due_date ?? "")
  const initialDueTime = task.due_at ? toTimeOnly(task.due_at) : ""
  const [dueDate, setDueDate] = useState(initialDueDate)
  const [dueTime, setDueTime] = useState(initialDueTime)
  const [isRecurring, setIsRecurring] = useState(task.is_recurring)
  const [proofRequired, setProofRequired] = useState(task.proof_required)

  const { data: me } = useProfile()
  const actor = me ? { id: me.id, role: me.role } : null
  const today = getIstNow().date
  const isCancelled = task.status === "cancelled"
  const isActive = task.status !== "done" && !isCancelled
  // mirrors tasks_update_assign: operations, the assignee or the assigner may edit; anyone else sees it read-only.
  // A cancelled task is read-only for everyone (guard_task_transitions).
  const canEdit = !isCancelled && !!me && (me.role === "master" || me.role === "operation_admin" || task.assignee_id === me.id || task.assigned_by === me.id)
  // deadline, priority and the proof rule belong to the assigner or operations (owner 2026-12-01)
  const canPlan = canEdit && canEditTaskPlan(task, actor)
  const canSubmit = canEdit && title.trim().length > 0 && assigneeId.length > 0 && !updateTask.isPending

  function handleSave() {
    if (!canSubmit) return
    if (!priority) {
      setPriorityError(true)
      focusChoice("detailPriority")
      return
    }
    // Someone who may not change the plan resends the stored values untouched, and an untouched date/time resends the
    // stored due_at, so a save never trips the deadline lock or shifts a deadline by re-deriving it.
    const dueUntouched = dueDate === initialDueDate && dueTime === initialDueTime
    const dueAt = dueUntouched ? task.due_at : dueDate && dueTime ? new Date(`${dueDate}T${dueTime}`).toISOString() : null
    const plan = canPlan
      ? { priority, dueDate: dueUntouched ? task.due_date : dueDate || null, dueAt, isRecurring: isRecurring && !!dueDate, proofRequired }
      : { priority: task.priority, dueDate: task.due_date, dueAt: task.due_at, isRecurring: task.is_recurring, proofRequired: task.proof_required }
    const reassigning = assigneeId !== (task.assignee_id ?? "")
    // owner D1 (audit 2026-12-01): the assignee handing their task on keeps the original assigner accountable
    const handOff = reassigning && !!me && task.assignee_id === me.id && task.assigned_by !== me.id && !isOpsActor(actor)
    updateTask.mutate(
      {
        id: task.id,
        title: title.trim(),
        description: description.trim() || null,
        assigneeId: handOff ? task.assignee_id! : assigneeId,
        // only a reassignment changes who assigned it; omitted (not resent) otherwise, so an unrelated edit can
        // never move tasks_update_assign's assigned_by-based update right off the original assigner
        ...(reassigning && !handOff ? { assignedBy: userId } : {}),
        ...(handOff ? { handOffTo: assigneeId } : {}),
        ...plan,
      },
      { onSuccess: () => onClose(), onError: (e) => toast.error(e instanceof Error && e.message ? e.message.replace(/^tasks: /, "") : t("common.actionFailed")) }
    )
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogTitle>{t("tasks.detailDialog.title")}</DialogTitle>
        <DialogDescription>{t("tasks.detailDialog.subtitle")}</DialogDescription>

        <div className="flex items-center gap-2">
          <TaskStageChip task={task} />
        </div>

        <TaskActionsPanel task={task} actor={actor} proofCount={proofCount} />
        <TaskTimeline task={task} today={today} />
        <TaskProofsSection task={task} orgId={orgId} canUpload={isActive && !!me && task.assignee_id === me.id} />

        <div className="space-y-1.5">
          <Label htmlFor="detailTitle">{t("tasks.assignDialog.taskTitle")}</Label>
          <Input id="detailTitle" value={title} onChange={(e) => setTitle(e.target.value)} disabled={!canEdit} />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="detailDescription">{t("tasks.assignDialog.description")}</Label>
          <Input id="detailDescription" value={description} onChange={(e) => setDescription(e.target.value)} disabled={!canEdit} />
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <Label htmlFor="detailAssignee">{t("tasks.assignDialog.assignTo")}</Label>
            {canEdit && isActive ? (
              <button type="button" onClick={() => setAssigneeId(userId)} className="text-xs font-semibold text-accent hover:underline">
                {t("tasks.assignDialog.assignToMe")}
              </button>
            ) : null}
          </div>
          {/* a completed or cancelled task cannot be reassigned (guard_task_transitions) */}
          <select
            id="detailAssignee"
            value={assigneeId}
            onChange={(e) => setAssigneeId(e.target.value)}
            disabled={!canEdit || !isActive}
            className="h-10 w-full rounded-xl border border-border bg-surface px-3 text-sm text-text outline-none disabled:opacity-60"
          >
            {/* a deactivated current assignee isn't in the pick list — keep them shown so the select never silently displays someone else */}
            {task.assignee && task.assignee_id && !(assignableProfiles ?? []).some((p) => p.id === task.assignee_id) ? (
              <option value={task.assignee_id}>{task.assignee.full_name}</option>
            ) : null}
            {(assignableProfiles ?? []).filter((p) => !isAmcCall || p.role !== "technician").map((p) => (
              <option key={p.id} value={p.id}>
                {p.full_name} · {t(`tasks.roleLabel.${p.role}`)}
              </option>
            ))}
          </select>
          {task.assigner ? <p className="text-xs text-text-muted">{t("tasks.assignedBy", { name: task.assigner.full_name })}</p> : null}
        </div>

        {/* payment-modes (2026-12-02): "Has cheque #… cleared?" — Cleared / Bounced */}
        {task.ref_type === "cheque_clearance" && task.ref_id ? (
          <ChequeTaskPanel chequeId={task.ref_id} canDecide={profile?.role === "master" || profile?.role === "sales_admin"} />
        ) : null}

        {/* payment-followup (2026-12-01): ref_id is the part-paid bill; the task closes itself when it's paid in full. */}
        {task.ref_type === "invoice_payment_followup" && task.ref_id ? (
          <div className="rounded-xl border border-border bg-surface-alt px-3 py-2.5 text-sm">
            <p className="font-medium text-text">{t("tasks.paymentFollowupTitle")}</p>
            <p className="text-xs text-text-muted">{t("tasks.paymentFollowupHint")}</p>
            <Link to={`/admin/sales/invoices/${task.ref_id}`} className="text-sm font-medium text-accent underline">
              {t("tasks.paymentFollowupOpenBill")}
            </Link>
          </div>
        ) : null}

        {/* sale-cancellation: pick-up / service-before-restock tasks point at the cancelled sale in Returns */}
        {task.ref_type === "sale_return_pickup" || task.ref_type === "sale_return_service" ? (
          <div className="rounded-xl border border-border bg-surface-alt px-3 py-2.5 text-sm">
            <p className="font-medium text-text">{t(task.ref_type === "sale_return_pickup" ? "saleCancel.taskPickupTitle" : "saleCancel.taskServiceTitle")}</p>
            <p className="text-xs text-text-muted">{t(task.ref_type === "sale_return_pickup" ? "saleCancel.taskPickupHint" : "saleCancel.taskServiceHint")}</p>
            {profile?.role !== "technician" ? (
              <Link to="/admin/returns" className="text-sm font-medium text-accent underline">
                {t("saleCancel.openReturns")}
              </Link>
            ) : null}
          </div>
        ) : null}

        {isCustomerOutstandingTask ? (
          <div className="rounded-xl border border-border bg-surface-alt px-3 py-2.5 text-sm">
            <p className="font-medium text-text">{t("tasks.outstandingLinkTitle")}</p>
            {profile?.role === "master" ? (
              outstandingDetail ? (
                <>
                  <p className="text-text-muted">
                    {t("tasks.outstandingLinkAmount", { amount: formatCurrency(outstandingDetail.outstanding_amount) })}
                  </p>
                  {outstandingDetail.outstanding_amount <= 0 ? (
                    <span className="mt-1 inline-block rounded-full bg-success/10 px-2 py-0.5 text-xs font-semibold text-success">
                      {t("tasks.outstandingBadgePaymentReceived")}
                    </span>
                  ) : null}
                </>
              ) : (
                <p className="text-text-muted">{t("common.loading")}</p>
              )
            ) : (
              <p className="text-text-muted">{t("tasks.outstandingLinkStaffNote")}</p>
            )}
          </div>
        ) : null}

        {isCustomerNeedsReview ? (
          <div className="space-y-2 rounded-xl border border-border bg-surface-alt px-3 py-2.5 text-sm">
            <p className="font-medium text-text">{t("tasks.needsReviewLinkTitle")}</p>
            {!needsReviewHasContact ? (
              <p className="text-text-muted">{t("tasks.needsReviewLinkNoContact")}</p>
            ) : needsReviewMatches.isLoading ? (
              <p className="text-text-muted">{t("common.loading")}</p>
            ) : (
              <ul className="space-y-1.5">
                {(needsReviewMatches.data ?? [])
                  .filter((m) => m.id !== task.ref_id)
                  .map((m) => (
                    <li key={`${m.source}-${m.id}`} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-text-muted">
                      <span className="text-text">{m.name}</span>
                      <span>{m.source === "customer" ? t("customers.duplicateContactWarning.sourceCustomer") : t("customers.duplicateContactWarning.sourceLead")}</span>
                      {m.mobile ? <span>{m.mobile}</span> : null}
                      <Link to={m.source === "customer" ? `/admin/customers/${m.id}` : `/admin/leads/${m.id}`} target="_blank" rel="noopener noreferrer" className="font-semibold text-accent hover:underline">
                        {t("customers.duplicateContactWarning.openExisting")}
                      </Link>
                    </li>
                  ))}
              </ul>
            )}
            {profile?.role === "master" && task.ref_id ? (
              <Button type="button" size="sm" variant="outline" onClick={() => navigate(`/admin/customers/${task.ref_id}`)}>
                {t("tasks.needsReviewLinkViewCustomer")}
              </Button>
            ) : null}
          </div>
        ) : null}

        {isArrivalLocationMismatchTask && task.ref_id ? (
          <div className="space-y-2 rounded-xl border border-border bg-surface-alt px-3 py-2.5 text-sm">
            <p className="font-medium text-text">{t("tasks.arrivalMismatchLinkTitle")}</p>
            <p className="text-text-muted">{t("tasks.arrivalMismatchLinkBody")}</p>
            <Button type="button" size="sm" variant="outline" onClick={() => navigate(`/admin/customers/${task.ref_id}`)}>
              {t("tasks.arrivalMismatchLinkViewCustomer")}
            </Button>
          </div>
        ) : null}

        {/* F7: technician "Problem?" report behind this task */}
        {task.ref_type === "technician_issue" && task.ref_id ? <IssueReportPanel reportId={task.ref_id} orgId={orgId} /> : null}

        {isWaterFollowup ? <WaterFollowupTaskPanel task={task} canAct={canEdit} onDone={onClose} /> : null}

        {task.ref_type === AMC_SERVICE_TASK && task.ref_id ? (
          <ServiceVisitTaskPanel commitmentId={task.ref_id} orgId={orgId} assigneeId={task.assignee_id} actor={actor} onDone={onClose} />
        ) : null}

        {task.ref_type === AMC_RENEWAL_TASK && task.ref_id ? (
          <AmcRenewalTaskPanel
            contractId={task.ref_id}
            orgId={orgId}
            canAct={!!me && (isOpsActor(actor) || (me.role === "sales_admin" && task.assignee_id === me.id))}
            onDone={onClose}
          />
        ) : null}

        <ChoiceSelect
          id="detailPriority"
          label={t("tasks.assignDialog.priority")}
          value={priority}
          options={PRIORITIES.map((p) => ({ value: p, label: t(`service.priority.${p}`) }))}
          onChange={(v) => {
            setPriority(v)
            setPriorityError(false)
          }}
          error={priorityError ? t("common.chooseOption") : undefined}
          className="w-56"
          disabled={!canPlan}
        />
        {canEdit && !canPlan && !isAmcCall ? <p className="text-xs text-text-muted">{t("tasks.planLockedHint")}</p> : null}

        {isWaterFollowup || isAmcCall ? null : (
        <>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="detailDueDate">{t("tasks.assignDialog.dueDate")}</Label>
            <DatePicker
              id="detailDueDate"
              className="w-44"
              disabled={!canPlan}
              value={dueDate}
              onChange={(value) => {
                setDueDate(value)
                if (!value) setIsRecurring(false)
              }}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="detailDueTime">{t("tasks.assignDialog.dueTime")}</Label>
            <Input id="detailDueTime" type="time" value={dueTime} onChange={(e) => setDueTime(e.target.value)} disabled={!dueDate || !canPlan} />
          </div>
        </div>

        <label className={cn("flex items-center gap-2.5 rounded-xl border border-border bg-surface-alt px-3.5 py-2.5 text-sm text-text", !dueDate && "opacity-50")}>
          <input
            type="checkbox"
            className="size-4 accent-accent"
            checked={isRecurring}
            disabled={!dueDate || !canPlan}
            onChange={(e) => setIsRecurring(e.target.checked)}
          />
          <span className="font-medium">{t("tasks.assignDialog.repeatMonthly")}</span>
        </label>
        {!dueDate ? <p className="text-xs text-text-muted">{t("tasks.assignDialog.repeatMonthlyHint")}</p> : null}
        </>
        )}

        <label className={cn("flex items-center gap-2.5 rounded-xl border border-border bg-surface-alt px-3.5 py-2.5 text-sm text-text", (!canPlan || !isActive) && "opacity-50")}>
          <input
            type="checkbox"
            className="size-4 accent-accent"
            checked={proofRequired}
            disabled={!canPlan || !isActive}
            onChange={(e) => setProofRequired(e.target.checked)}
          />
          <span className="font-medium">{t("tasks.assignDialog.proofRequired")}</span>
        </label>

        <TaskWorkLog orgId={orgId} taskId={task.id} isServiceCall={task.ref_type === AMC_SERVICE_TASK} />

        <div className="flex items-center justify-between gap-2 pt-1">
          {!canEdit ? <span className="text-xs text-text-muted">{t(isCancelled ? "tasks.detailDialog.cancelledReadOnly" : "tasks.detailDialog.readOnly")}</span> : <span />}
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              {t("common.close")}
            </Button>
            {canEdit ? (
              <Button type="button" onClick={handleSave} disabled={!canSubmit}>
                {updateTask.isPending ? <Loader2 className="size-3.5 animate-spin" /> : t("common.save")}
              </Button>
            ) : null}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
